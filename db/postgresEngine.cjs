'use strict';

/**
 * PostgreSQL storage engine.
 *
 * The ERP data model is a small set of JSON documents (one row per store key),
 * so PostgreSQL is used as a durable, transactional key/value store with the
 * shared storage contract. Writes are serialised with a
 * transaction-scoped advisory lock so revision checks + business validation +
 * upserts happen atomically across multiple server instances.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
const { validateJournalEntries } = require('../utils/ledgerValidation.cjs');
const { BUSINESS_KEYS, validateBusinessState } = require('../utils/businessRules.cjs');
const { maskGeminiApiKey, validateGeminiApiKeyFormat } = require('../utils/aiKeyHelpers.cjs');
const {
    ALLOWED_SECRET_NAMES,
    MAX_PAYLOAD_BYTES,
    computeRecordCount,
    isAllowedStoreKey,
} = require('./storeKeys.cjs');

const WRITE_LOCK_SQL = "SELECT pg_advisory_xact_lock(hashtext('erp_store_write'))";

const SCHEMA_SQL = `
    CREATE TABLE IF NOT EXISTS erp_store (
        store_key text PRIMARY KEY,
        payload jsonb NOT NULL,
        record_count integer NOT NULL DEFAULT 0,
        updated_at timestamptz NOT NULL DEFAULT now(),
        revision bigint NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS erp_meta (
        meta_key text PRIMARY KEY,
        meta_value text NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS erp_sessions (
        session_id text PRIMARY KEY,
        user_id text NOT NULL,
        expires_at bigint NOT NULL
    );
    ALTER TABLE erp_store ADD COLUMN IF NOT EXISTS revision bigint NOT NULL DEFAULT 1;
    CREATE INDEX IF NOT EXISTS idx_erp_store_updated ON erp_store(updated_at);
    CREATE INDEX IF NOT EXISTS idx_erp_sessions_expires ON erp_sessions(expires_at);
`;

function toIso(value) {
    if (!value) return null;
    if (value instanceof Date) return value.toISOString();
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? String(value) : parsed.toISOString();
}

function safeFileSize(filePath) {
    try {
        return fs.statSync(filePath).size;
    } catch {
        return 0;
    }
}

function describeConnection(connectionString, fallback = {}) {
    if (connectionString) {
        try {
            const url = new URL(connectionString);
            const auth = url.username ? `${url.username}@` : '';
            const port = url.port ? `:${url.port}` : '';
            return `postgres://${auth}${url.hostname}${port}${url.pathname}`;
        } catch {
            return 'postgres';
        }
    }
    const host = fallback.host || process.env.PGHOST || process.env.POSTGRES_HOST || 'localhost';
    const port = fallback.port || process.env.PGPORT || process.env.POSTGRES_PORT || '5432';
    const database = fallback.database || process.env.PGDATABASE || process.env.POSTGRES_DB || 'erp';
    const user = fallback.user || process.env.PGUSER || process.env.POSTGRES_USER || '';
    const auth = user ? `${user}@` : '';
    return `postgres://${auth}${host}:${port}/${database}`;
}

function resolveSslConfig(rawValue) {
    if (rawValue === false) return false;
    if (rawValue === true) return { rejectUnauthorized: true };
    if (rawValue && typeof rawValue === 'object') return rawValue;
    const raw = typeof rawValue === 'string' ? rawValue.trim().toLowerCase() : '';
    if (!raw) return undefined;
    if (['false', '0', 'disable', 'disabled', 'off'].includes(raw)) return false;
    if (['no-verify', 'insecure', 'allow', 'prefer'].includes(raw)) {
        return { rejectUnauthorized: false };
    }
    return { rejectUnauthorized: true };
}

function assertAllowedSecretName(name) {
    if (typeof name !== 'string' || !ALLOWED_SECRET_NAMES.has(name)) {
        throw new Error(`INVALID_SECRET_NAME: ${String(name)}`);
    }
}

function initPostgresDatabase(options = {}) {
    const connectionString = String(
        options.connectionString || process.env.DATABASE_URL || ''
    ).trim();
    const hasPgDiscrete = Boolean(process.env.PGHOST && process.env.PGDATABASE);
    const hasComposeDiscrete = Boolean(
        process.env.POSTGRES_DB && (process.env.POSTGRES_USER || process.env.POSTGRES_PASSWORD)
    );
    if (!connectionString && !hasPgDiscrete && !hasComposeDiscrete) {
        throw new Error(
            'PostgreSQL مطلوب لكن DATABASE_URL غير مضبوط (أو استخدم PGHOST/PGDATABASE أو POSTGRES_USER/POSTGRES_PASSWORD/POSTGRES_DB).'
        );
    }

    const maxConnections = Number(options.maxConnections || process.env.ERP_PG_POOL_SIZE || 10);
    const connectAttempts = Math.max(
        1,
        Number(options.connectAttempts || process.env.ERP_PG_CONNECT_ATTEMPTS || 5)
    );
    const retryDelayMs = Math.max(
        0,
        Number(options.retryDelayMs || process.env.ERP_PG_RETRY_DELAY_MS || 1500)
    );

    const poolConfig = {
        max: Number.isFinite(maxConnections) && maxConnections > 0 ? maxConnections : 10,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 10000,
        application_name: 'erp-warehouse',
    };
    const discreteMeta = {};
    if (connectionString) {
        poolConfig.connectionString = connectionString;
    } else if (!hasPgDiscrete && hasComposeDiscrete) {
        const parsedPort = Number(process.env.POSTGRES_PORT || 5432);
        poolConfig.host = (process.env.POSTGRES_HOST || '127.0.0.1').trim();
        poolConfig.port = Number.isInteger(parsedPort) && parsedPort > 0 ? parsedPort : 5432;
        poolConfig.database = process.env.POSTGRES_DB.trim();
        poolConfig.user = (process.env.POSTGRES_USER || 'erp').trim();
        if (process.env.POSTGRES_PASSWORD !== undefined) {
            poolConfig.password = process.env.POSTGRES_PASSWORD;
        }
        discreteMeta.host = poolConfig.host;
        discreteMeta.port = String(poolConfig.port);
        discreteMeta.database = poolConfig.database;
        discreteMeta.user = poolConfig.user;
    }
    const ssl = resolveSslConfig(
        options.ssl !== undefined ? options.ssl : process.env.DATABASE_SSL
    );
    if (ssl !== undefined) poolConfig.ssl = ssl;

    const pool = new Pool(poolConfig);
    pool.on('error', (error) => {
        console.error(`[db] PostgreSQL idle client error: ${error instanceof Error ? error.message : error}`);
    });

    const dbPath = describeConnection(connectionString, discreteMeta);

    function serializeValue(value) {
        const serialized = JSON.stringify(value === undefined ? null : value);
        if (Buffer.byteLength(serialized, 'utf8') > MAX_PAYLOAD_BYTES) {
            throw new Error('حجم البيانات يتجاوز الحد الأقصى المسموح به للسجل الواحد.');
        }
        return serialized;
    }

    async function withWriteTransaction(work) {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await client.query(WRITE_LOCK_SQL);
            const result = await work(client);
            await client.query('COMMIT');
            return result;
        } catch (error) {
            try {
                await client.query('ROLLBACK');
            } catch {
                // The original error is more useful than a rollback failure.
            }
            throw error;
        } finally {
            client.release();
        }
    }

    async function readItem(client, key) {
        const { rows } = await client.query(
            'SELECT payload FROM erp_store WHERE store_key = $1',
            [key]
        );
        if (!rows[0]) return { ok: true, found: false, value: undefined };
        return { ok: true, found: true, value: rows[0].payload };
    }

    async function assertJournalIntegrity(client, overrides = {}) {
        const journalResult = Object.prototype.hasOwnProperty.call(overrides, 'erp_journal_entries')
            ? { found: true, value: overrides.erp_journal_entries }
            : await readItem(client, 'erp_journal_entries');
        if (!journalResult.found) return;

        const accountResult = Object.prototype.hasOwnProperty.call(overrides, 'erp_accounts')
            ? { found: true, value: overrides.erp_accounts }
            : await readItem(client, 'erp_accounts');
        const accountIds = accountResult.found && Array.isArray(accountResult.value)
            ? accountResult.value.map((account) => account && account.id).filter((id) => typeof id === 'string')
            : [];
        const validation = validateJournalEntries(journalResult.value, accountIds);
        if (!validation.ok) {
            throw Object.assign(new Error(validation.error || 'بيانات القيود اليومية غير صالحة.'), {
                code: 'INVALID_JOURNAL_ENTRY',
            });
        }
    }

    async function assertBusinessIntegrity(client, overrides = {}) {
        const changedKeys = Object.keys(overrides).filter((key) => BUSINESS_KEYS.has(key));
        if (changedKeys.length === 0) return;

        const keys = [...BUSINESS_KEYS];
        const { rows } = await client.query(
            'SELECT store_key, payload FROM erp_store WHERE store_key = ANY($1::text[])',
            [keys]
        );
        const currentByKey = new Map(rows.map((row) => [row.store_key, row.payload]));

        const previousState = {};
        const nextState = {};
        for (const key of keys) {
            const current = currentByKey.has(key) ? currentByKey.get(key) : [];
            previousState[key] = current;
            nextState[key] = Object.prototype.hasOwnProperty.call(overrides, key)
                ? overrides[key]
                : current;
        }

        const result = validateBusinessState(previousState, nextState, changedKeys);
        if (!result.ok) {
            throw Object.assign(new Error(result.error || 'BUSINESS_RULE_VIOLATION'), {
                code: result.code || 'BUSINESS_RULE_VIOLATION',
                details: result.details,
            });
        }
    }


    async function getMeta(client, key) {
        const { rows } = await client.query(
            'SELECT meta_value, updated_at FROM erp_meta WHERE meta_key = $1',
            [key]
        );
        return rows[0] || null;
    }

    async function setMeta(client, key, value, now) {
        await client.query(
            `INSERT INTO erp_meta (meta_key, meta_value, updated_at)
             VALUES ($1, $2, $3)
             ON CONFLICT (meta_key) DO UPDATE SET
                meta_value = EXCLUDED.meta_value,
                updated_at = EXCLUDED.updated_at`,
            [key, value, now]
        );
    }

    async function deleteMeta(client, key) {
        await client.query('DELETE FROM erp_meta WHERE meta_key = $1', [key]);
    }

    let cachedMasterKey = null;
    let cachedMasterKeySource = null;

    function resolveKeyFilePath() {
        const explicit = process.env.ERP_SECRETS_KEY_FILE?.trim();
        if (explicit) return path.resolve(explicit);
        const dataDir = process.env.ERP_DATA_DIR?.trim()
            ? path.resolve(process.env.ERP_DATA_DIR.trim())
            : path.resolve(path.join(process.cwd(), 'data'));
        return path.join(dataDir, '.erp_secrets.key');
    }

    function resolveMasterKey(createIfMissing = false) {
        const rawEnv = typeof process.env.SETTINGS_ENCRYPTION_KEY === 'string'
            ? process.env.SETTINGS_ENCRYPTION_KEY.trim()
            : '';
        const keyFilePath = resolveKeyFilePath();
        const source = rawEnv ? `env:${rawEnv}` : `file:${keyFilePath}`;
        if (cachedMasterKey && cachedMasterKeySource === source) {
            return cachedMasterKey;
        }

        if (rawEnv) {
            cachedMasterKey = crypto.scryptSync(rawEnv, 'erp-settings-secret-salt-v1', 32);
            cachedMasterKeySource = source;
            return cachedMasterKey;
        }

        try {
            if (fs.existsSync(keyFilePath)) {
                const hex = fs.readFileSync(keyFilePath, 'utf8').trim();
                if (/^[a-fA-F0-9]{64}$/.test(hex)) {
                    cachedMasterKey = Buffer.from(hex, 'hex');
                    cachedMasterKeySource = source;
                    return cachedMasterKey;
                }
            }
        } catch {
            // Fall through to "no key available" / key creation.
        }

        if (createIfMissing) {
            try {
                const generated = crypto.randomBytes(32);
                fs.mkdirSync(path.dirname(keyFilePath), { recursive: true });
                fs.writeFileSync(keyFilePath, generated.toString('hex'), {
                    mode: 0o600,
                    encoding: 'utf8',
                });
                try {
                    fs.chmodSync(keyFilePath, 0o600);
                } catch {
                    // Ignore chmod limitations on non-POSIX filesystems.
                }
                cachedMasterKey = generated;
                cachedMasterKeySource = source;
                return cachedMasterKey;
            } catch {
                // Fall through: setting a secret will report a clear error.
            }
        }

        cachedMasterKey = null;
        cachedMasterKeySource = source;
        return null;
    }

    function encryptAesGcm(plainText) {
        const key = resolveMasterKey(true);
        if (!key) {
            throw new Error(
                'SETTINGS_ENCRYPTION_KEY مطلوب لتشفير مفاتيح API عند استخدام PostgreSQL.'
            );
        }
        const iv = crypto.randomBytes(12);
        const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
        const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
        const authTag = cipher.getAuthTag();
        return `aes256gcm_v1:${iv.toString('base64url')}:${authTag.toString('base64url')}:${encrypted.toString('base64url')}`;
    }

    function decryptAesGcm(payload) {
        if (typeof payload !== 'string' || !payload.startsWith('aes256gcm_v1:')) {
            return null;
        }
        const parts = payload.split(':');
        if (parts.length !== 4) return null;
        const key = resolveMasterKey();
        if (!key) return null;
        const [, ivB64, tagB64, dataB64] = parts;
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'));
        decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
        const decrypted = Buffer.concat([
            decipher.update(Buffer.from(dataB64, 'base64url')),
            decipher.final(),
        ]);
        return decrypted.toString('utf8');
    }

    async function setEncryptedSecret(name, plainValue, override) {
        assertAllowedSecretName(name);
        const nowIso = new Date().toISOString();
        let ciphertext;
        let method;
        let maskedHint;

        if (override && typeof override === 'object' && typeof override.ciphertext === 'string') {
            ciphertext = override.ciphertext;
            method = override.method === 'electron-safe-storage' ? 'electron-safe-storage' : 'aes-256-gcm';
            maskedHint = typeof override.maskedHint === 'string' && override.maskedHint
                ? override.maskedHint
                : maskGeminiApiKey(plainValue);
        } else {
            const validation = validateGeminiApiKeyFormat(plainValue);
            if (!validation.ok) {
                throw new Error(validation.error);
            }
            ciphertext = encryptAesGcm(validation.apiKey);
            method = 'aes-256-gcm';
            maskedHint = maskGeminiApiKey(validation.apiKey);
        }

        const metaJson = JSON.stringify({ method, maskedHint, updatedAt: nowIso });
        await withWriteTransaction(async (client) => {
            await setMeta(client, `secret:${name}`, ciphertext, new Date(nowIso));
            await setMeta(client, `secret_meta:${name}`, metaJson, new Date(nowIso));
        });
        return {
            ok: true,
            maskedHint,
            method,
            updatedAt: nowIso,
        };
    }

    async function getEncryptedSecret(name, customDecrypt) {
        assertAllowedSecretName(name);
        const cipherRow = await getMeta(pool, `secret:${name}`);
        if (!cipherRow || !cipherRow.meta_value) {
            return null;
        }
        const metaRow = await getMeta(pool, `secret_meta:${name}`);
        let meta = {};
        if (metaRow && metaRow.meta_value) {
            try {
                meta = JSON.parse(metaRow.meta_value);
            } catch {
                meta = {};
            }
        }
        const payload = cipherRow.meta_value;
        try {
            if (payload.startsWith('safe_v1:') || meta.method === 'electron-safe-storage') {
                if (typeof customDecrypt === 'function') {
                    const plain = customDecrypt(payload);
                    return typeof plain === 'string' && plain.trim() ? plain.trim() : null;
                }
                return null;
            }
            const plain = decryptAesGcm(payload);
            return typeof plain === 'string' && plain.trim() ? plain.trim() : null;
        } catch {
            return null;
        }
    }

    async function getEncryptedSecretStatus(name) {
        assertAllowedSecretName(name);
        const cipherRow = await getMeta(pool, `secret:${name}`);
        if (!cipherRow || !cipherRow.meta_value) {
            return {
                configured: false,
                maskedHint: '',
                method: null,
                updatedAt: null,
            };
        }
        const metaRow = await getMeta(pool, `secret_meta:${name}`);
        let meta = {};
        if (metaRow && metaRow.meta_value) {
            try {
                meta = JSON.parse(metaRow.meta_value);
            } catch {
                meta = {};
            }
        }
        return {
            configured: true,
            maskedHint: typeof meta.maskedHint === 'string' && meta.maskedHint ? meta.maskedHint : '••••••••',
            method: meta.method || (String(cipherRow.meta_value).startsWith('safe_v1:') ? 'electron-safe-storage' : 'aes-256-gcm'),
            updatedAt: meta.updatedAt || toIso(cipherRow.updated_at) || null,
        };
    }

    async function deleteEncryptedSecret(name) {
        assertAllowedSecretName(name);
        await withWriteTransaction(async (client) => {
            await deleteMeta(client, `secret:${name}`);
            await deleteMeta(client, `secret_meta:${name}`);
        });
        return { ok: true };
    }

    async function loadAll() {
        const { rows } = await pool.query(
            'SELECT store_key, payload, updated_at, revision FROM erp_store'
        );
        const stores = {};
        const updatedAtByKey = {};
        const revisionByKey = {};
        for (const row of rows) {
            if (!isAllowedStoreKey(row.store_key)) continue;
            stores[row.store_key] = row.payload;
            updatedAtByKey[row.store_key] = toIso(row.updated_at);
            revisionByKey[row.store_key] = Number(row.revision);
        }
        return {
            ok: true,
            engine: 'postgres',
            dbPath,
            sizeBytes: await databaseSize(),
            stores,
            updatedAtByKey,
            revisionByKey,
        };
    }

    async function getItem(key) {
        if (!isAllowedStoreKey(key)) {
            throw new Error(`INVALID_STORAGE_KEY: ${String(key)}`);
        }
        const { rows } = await pool.query(
            'SELECT payload, updated_at, revision FROM erp_store WHERE store_key = $1',
            [key]
        );
        if (!rows[0]) {
            return { ok: true, found: false, value: undefined };
        }
        return {
            ok: true,
            found: true,
            value: rows[0].payload,
            updatedAt: toIso(rows[0].updated_at),
            revision: Number(rows[0].revision),
        };
    }

    async function setItem(key, value) {
        if (!isAllowedStoreKey(key)) {
            throw new Error(`INVALID_STORAGE_KEY: ${String(key)}`);
        }
        return withWriteTransaction(async (client) => {
            if (key === 'erp_journal_entries' || key === 'erp_accounts') {
                await assertJournalIntegrity(client, { [key]: value });
            }
            if (BUSINESS_KEYS.has(key)) {
                await assertBusinessIntegrity(client, { [key]: value });
            }
            const now = new Date();
            const payload = serializeValue(value);
            const count = computeRecordCount(value);
            const { rows } = await client.query(
                `INSERT INTO erp_store (store_key, payload, record_count, updated_at, revision)
                 VALUES ($1, $2::jsonb, $3, $4, 1)
                 ON CONFLICT (store_key) DO UPDATE SET
                    payload = EXCLUDED.payload,
                    record_count = EXCLUDED.record_count,
                    updated_at = EXCLUDED.updated_at,
                    revision = erp_store.revision + 1
                 RETURNING revision`,
                [key, payload, count, now]
            );
            return {
                ok: true,
                key,
                updatedAt: now.toISOString(),
                recordCount: count,
                revision: Number(rows[0].revision),
            };
        });
    }

    async function setBatch(entries, expectedRevisions) {
        if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
            throw new Error('INVALID_BATCH_PAYLOAD');
        }
        return withWriteTransaction(async (client) => {
            const keys = Object.keys(entries);
            if (expectedRevisions !== undefined) {
                for (const key of keys) {
                    if (!Object.prototype.hasOwnProperty.call(expectedRevisions, key)) {
                        throw Object.assign(new Error(`MISSING_STORE_REVISION:${key}`), {
                            code: 'MISSING_STORE_REVISION',
                            key,
                        });
                    }
                    const expected = expectedRevisions[key];
                    if (!Number.isSafeInteger(expected) || expected < 0) {
                        throw Object.assign(new Error(`INVALID_STORE_REVISION:${key}`), {
                            code: 'INVALID_STORE_REVISION',
                            key,
                        });
                    }
                }
                const { rows } = await client.query(
                    'SELECT store_key, revision FROM erp_store WHERE store_key = ANY($1::text[])',
                    [keys]
                );
                const revisionByKey = new Map(
                    rows.map((row) => [row.store_key, Number(row.revision)])
                );
                for (const key of keys) {
                    const expected = expectedRevisions[key];
                    const actual = revisionByKey.get(key) || 0;
                    if (expected !== actual) {
                        throw Object.assign(new Error(`STORE_REVISION_CONFLICT:${key}`), {
                            code: 'STORE_REVISION_CONFLICT',
                            key,
                            expected,
                            actual,
                        });
                    }
                }
            }
            if (
                Object.prototype.hasOwnProperty.call(entries, 'erp_journal_entries') ||
                Object.prototype.hasOwnProperty.call(entries, 'erp_accounts')
            ) {
                await assertJournalIntegrity(client, entries);
            }
            await assertBusinessIntegrity(client, entries);

            const now = new Date();
            let count = 0;
            const revisions = {};
            for (const [key, value] of Object.entries(entries)) {
                if (!isAllowedStoreKey(key)) {
                    throw new Error(`INVALID_STORAGE_KEY: ${String(key)}`);
                }
                if (value === undefined) continue;
                const payload = serializeValue(value);
                const recordCount = computeRecordCount(value);
                const { rows } = await client.query(
                    `INSERT INTO erp_store (store_key, payload, record_count, updated_at, revision)
                     VALUES ($1, $2::jsonb, $3, $4, 1)
                     ON CONFLICT (store_key) DO UPDATE SET
                        payload = EXCLUDED.payload,
                        record_count = EXCLUDED.record_count,
                        updated_at = EXCLUDED.updated_at,
                        revision = erp_store.revision + 1
                     RETURNING revision`,
                    [key, payload, recordCount, now]
                );
                revisions[key] = Number(rows[0].revision);
                count += 1;
            }
            return { ok: true, count, updatedAt: now.toISOString(), revisions };
        });
    }

    async function removeItem(key, expectedRevision) {
        if (!isAllowedStoreKey(key)) {
            throw new Error(`INVALID_STORAGE_KEY: ${String(key)}`);
        }
        await withWriteTransaction(async (client) => {
            if (expectedRevision !== undefined) {
                if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
                    throw Object.assign(new Error(`INVALID_STORE_REVISION:${key}`), {
                        code: 'INVALID_STORE_REVISION',
                        key,
                    });
                }
                const { rows } = await client.query(
                    'SELECT revision FROM erp_store WHERE store_key = $1',
                    [key]
                );
                const actual = rows[0] ? Number(rows[0].revision) : 0;
                if (expectedRevision !== actual) {
                    throw Object.assign(new Error(`STORE_REVISION_CONFLICT:${key}`), {
                        code: 'STORE_REVISION_CONFLICT',
                        key,
                        expected: expectedRevision,
                        actual,
                    });
                }
            }
            if (key === 'erp_accounts' || key === 'erp_journal_entries') {
                await assertJournalIntegrity(client, { [key]: [] });
            }
            if (BUSINESS_KEYS.has(key)) {
                await assertBusinessIntegrity(client, { [key]: [] });
            }
            await client.query('DELETE FROM erp_store WHERE store_key = $1', [key]);
        });
        return { ok: true, key };
    }

    async function migrateFromLegacy(entries) {
        if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
            return { ok: true, importedCount: 0 };
        }
        return withWriteTransaction(async (client) => {
            const now = new Date();
            const effectiveEntries = {};
            for (const [key, value] of Object.entries(entries)) {
                if (!isAllowedStoreKey(key) || value === undefined) continue;
                const existing = await readItem(client, key);
                if (!existing.found) effectiveEntries[key] = value;
            }
            if (
                Object.prototype.hasOwnProperty.call(effectiveEntries, 'erp_journal_entries') ||
                Object.prototype.hasOwnProperty.call(effectiveEntries, 'erp_accounts')
            ) {
                await assertJournalIntegrity(client, effectiveEntries);
            }
            await assertBusinessIntegrity(client, effectiveEntries);

            let importedCount = 0;
            for (const [key, value] of Object.entries(effectiveEntries)) {
                const payload = serializeValue(value);
                const recordCount = computeRecordCount(value);
                await client.query(
                    `INSERT INTO erp_store (store_key, payload, record_count, updated_at, revision)
                     VALUES ($1, $2::jsonb, $3, $4, 1)
                     ON CONFLICT (store_key) DO UPDATE SET
                        payload = EXCLUDED.payload,
                        record_count = EXCLUDED.record_count,
                        updated_at = EXCLUDED.updated_at,
                        revision = erp_store.revision + 1`,
                    [key, payload, recordCount, now]
                );
                importedCount += 1;
            }
            await setMeta(client, 'legacy_migrated_at', now.toISOString(), now);
            return { ok: true, importedCount, migratedAt: now.toISOString() };
        });
    }

    async function ping() {
        try {
            await pool.query('SELECT 1');
            return true;
        } catch {
            return false;
        }
    }

    async function databaseSize() {
        try {
            const { rows } = await pool.query(
                'SELECT pg_database_size(current_database()) AS size'
            );
            return Number(rows[0]?.size) || 0;
        } catch {
            return 0;
        }
    }

    async function health() {
        try {
            await pool.query('SELECT 1');
            return {
                ok: true,
                engine: 'postgres',
                dbPath,
                sizeBytes: await databaseSize(),
                walSizeBytes: 0,
            };
        } catch {
            return {
                ok: false,
                engine: 'postgres',
                dbPath,
                sizeBytes: 0,
                walSizeBytes: 0,
            };
        }
    }

    async function verifyIntegrity() {
        try {
            await pool.query('SELECT 1');
            await pool.query('SELECT count(*) FROM erp_store');
            return { ok: true, status: 'ok' };
        } catch (error) {
            return {
                ok: false,
                status: error instanceof Error ? error.message : String(error),
            };
        }
    }

    async function getStats(options = {}) {
        const { rows } = await pool.query(
            'SELECT store_key, record_count, updated_at FROM erp_store'
        );
        const storeCounts = {};
        let totalRows = 0;
        let lastUpdatedAt = null;
        for (const row of rows) {
            storeCounts[row.store_key] = Number(row.record_count) || 0;
            totalRows += Number(row.record_count) || 0;
            const updatedAt = toIso(row.updated_at);
            if (updatedAt && (!lastUpdatedAt || updatedAt > lastUpdatedAt)) {
                lastUpdatedAt = updatedAt;
            }
        }
        const integrity = options.skipIntegrity === true ? null : await verifyIntegrity();
        const migratedRow = await getMeta(pool, 'legacy_migrated_at');

        return {
            ok: true,
            engine: 'postgres',
            dbPath,
            sizeBytes: await databaseSize(),
            walSizeBytes: 0,
            journalMode: 'postgres',
            integrityOk: integrity ? integrity.ok : null,
            integrityStatus: integrity ? integrity.status : 'skipped',
            storeKeysCount: rows.length,
            totalRows,
            storeCounts,
            lastUpdatedAt,
            migratedAt: migratedRow ? migratedRow.meta_value : null,
        };
    }

    async function backupToPath(baseDir, rawFileName) {
        const cleanBaseDir = path.resolve(baseDir);
        fs.mkdirSync(cleanBaseDir, { recursive: true });
        const safeName = path.basename(String(rawFileName || `erp_backup_${Date.now()}.json`))
            .replace(/[^a-zA-Z0-9._-]/g, '_');
        const finalName = safeName.endsWith('.json') ? safeName : `${safeName}.json`;
        const destPath = path.resolve(cleanBaseDir, finalName);

        const basePrefix = cleanBaseDir.endsWith(path.sep) ? cleanBaseDir : cleanBaseDir + path.sep;
        if (!destPath.startsWith(basePrefix)) {
            throw new Error('PATH_OUTSIDE_CONFINED_DIRECTORY');
        }

        const client = await pool.connect();
        try {
            await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
            const stores = await client.query(
                'SELECT store_key, payload, record_count, updated_at, revision FROM erp_store ORDER BY store_key'
            );
            const meta = await client.query(
                'SELECT meta_key, meta_value, updated_at FROM erp_meta ORDER BY meta_key'
            );
            await client.query('COMMIT');

            const document = {
                format: 'erp-postgres-backup',
                version: 1,
                createdAt: new Date().toISOString(),
                database: dbPath,
                stores: stores.rows.map((row) => ({
                    key: row.store_key,
                    payload: row.payload,
                    recordCount: Number(row.record_count) || 0,
                    updatedAt: toIso(row.updated_at),
                    revision: Number(row.revision),
                })),
                meta: meta.rows.map((row) => ({
                    key: row.meta_key,
                    value: row.meta_value,
                    updatedAt: toIso(row.updated_at),
                })),
            };

            const tempPath = `${destPath}.tmp`;
            await fs.promises.writeFile(tempPath, JSON.stringify(document), 'utf8');
            await fs.promises.rename(tempPath, destPath);

            return {
                ok: true,
                filePath: destPath,
                fileName: finalName,
                sizeBytes: safeFileSize(destPath),
            };
        } catch (error) {
            try {
                await client.query('ROLLBACK');
            } catch {
                // Ignore rollback failures after a failed read-only snapshot.
            }
            throw error;
        } finally {
            client.release();
        }
    }

    /** Restore a logical JSON backup produced by backupToPath(). */
    async function importFromJsonFile(sourceFilePath, allowedRootDir) {
        const resolvedSource = path.resolve(sourceFilePath);
        if (allowedRootDir) {
            const cleanRoot = path.resolve(allowedRootDir);
            const rootPrefix = cleanRoot.endsWith(path.sep) ? cleanRoot : cleanRoot + path.sep;
            if (resolvedSource !== cleanRoot && !resolvedSource.startsWith(rootPrefix)) {
                throw new Error('PATH_OUTSIDE_CONFINED_DIRECTORY');
            }
        }
        if (!fs.existsSync(resolvedSource)) {
            throw new Error('SOURCE_BACKUP_NOT_FOUND');
        }

        const parsed = JSON.parse(await fs.promises.readFile(resolvedSource, 'utf8'));
        if (!parsed || parsed.format !== 'erp-postgres-backup' || !Array.isArray(parsed.stores)) {
            throw new Error('ملف النسخة الاحتياطية لا يطابق صيغة PostgreSQL المتوقعة.');
        }

        const incomingStores = {};
        for (const entry of parsed.stores) {
            if (!entry || !isAllowedStoreKey(entry.key)) continue;
            incomingStores[entry.key] = entry.payload;
        }
        if (Object.prototype.hasOwnProperty.call(incomingStores, 'erp_journal_entries')) {
            const accountIds = Array.isArray(incomingStores.erp_accounts)
                ? incomingStores.erp_accounts.map((account) => account && account.id).filter(Boolean)
                : [];
            const validation = validateJournalEntries(incomingStores.erp_journal_entries, accountIds);
            if (!validation.ok) {
                throw new Error(validation.error || 'بيانات القيود اليومية في النسخة غير صالحة.');
            }
        }
        const businessValidation = validateBusinessState({}, incomingStores, Object.keys(incomingStores));
        if (!businessValidation.ok) {
            throw Object.assign(new Error(businessValidation.error || 'BUSINESS_RULE_VIOLATION'), {
                code: businessValidation.code || 'BUSINESS_RULE_VIOLATION',
            });
        }

        return withWriteTransaction(async (client) => {
            await client.query('DELETE FROM erp_store');
            let importedKeys = 0;
            for (const entry of parsed.stores) {
                if (!entry || !isAllowedStoreKey(entry.key)) continue;
                const payload = serializeValue(entry.payload);
                await client.query(
                    `INSERT INTO erp_store (store_key, payload, record_count, updated_at, revision)
                     VALUES ($1, $2::jsonb, $3, $4, $5)`,
                    [
                        entry.key,
                        payload,
                        Number(entry.recordCount) || computeRecordCount(entry.payload),
                        entry.updatedAt ? new Date(entry.updatedAt) : new Date(),
                        Number.isSafeInteger(entry.revision) && entry.revision > 0 ? entry.revision : 1,
                    ]
                );
                importedKeys += 1;
            }
            for (const entry of Array.isArray(parsed.meta) ? parsed.meta : []) {
                if (!entry || typeof entry.key !== 'string') continue;
                await setMeta(
                    client,
                    entry.key,
                    String(entry.value ?? ''),
                    entry.updatedAt ? new Date(entry.updatedAt) : new Date()
                );
            }
            return { ok: true, importedKeys };
        });
    }

    async function createSession(sessionId, userId, expiresAt) {
        await pool.query('DELETE FROM erp_sessions WHERE expires_at <= $1', [Date.now()]);
        await pool.query(
            'INSERT INTO erp_sessions (session_id, user_id, expires_at) VALUES ($1, $2, $3)',
            [sessionId, userId, expiresAt]
        );
    }

    async function isSessionActive(sessionId, userId, expiresAt) {
        const { rows } = await pool.query(
            'SELECT user_id, expires_at FROM erp_sessions WHERE session_id = $1',
            [sessionId]
        );
        const row = rows[0];
        return Boolean(
            row &&
            row.user_id === userId &&
            Number(row.expires_at) === expiresAt &&
            Number(row.expires_at) > Date.now()
        );
    }

    async function revokeSession(sessionId) {
        const result = await pool.query('DELETE FROM erp_sessions WHERE session_id = $1', [
            sessionId,
        ]);
        return result.rowCount > 0;
    }

    async function close() {
        await pool.end();
    }

    function formatPostgresConnectError(error) {
        const code = error && typeof error === 'object' ? error.code : undefined;
        const message = error instanceof Error ? error.message : String(error);
        if (code === '28P01' || code === '28000') {
            return `فشلت مصادقة PostgreSQL (${dbPath}): اسم المستخدم أو كلمة المرور غير صحيحة (${code}).`;
        }
        if (code === '3D000') {
            return `قاعدة البيانات غير موجودة في PostgreSQL (${dbPath}). أنشئ القاعدة أولاً أو راجع DATABASE_URL / POSTGRES_DB.`;
        }
        if (code === 'ECONNREFUSED') {
            return `خادم PostgreSQL لا يستجيب على (${dbPath}) — تأكد من تشغيل الخدمة واستماعها على المنفذ.`;
        }
        return `تعذر الاتصال بقاعدة PostgreSQL (${dbPath}): ${message}`;
    }

    async function init() {
        const NON_RETRYABLE_PG_CODES = new Set(['28P01', '28000', '3D000']);
        let lastError = null;
        for (let attempt = 1; attempt <= connectAttempts; attempt += 1) {
            try {
                await pool.query('SELECT 1');
                lastError = null;
                break;
            } catch (error) {
                lastError = error;
                const code = error && typeof error === 'object' ? error.code : undefined;
                if (code && NON_RETRYABLE_PG_CODES.has(code)) {
                    break;
                }
                if (attempt < connectAttempts && retryDelayMs > 0) {
                    await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
                }
            }
        }
        if (lastError) {
            await pool.end().catch(() => {});
            throw new Error(formatPostgresConnectError(lastError));
        }

        await pool.query(SCHEMA_SQL);

        return {
            dbPath,
            engine: 'postgres',
            isAllowedStoreKey,
            loadAll,
            getItem,
            setItem,
            setBatch,
            removeItem,
            migrateFromLegacy,
            ping,
            verifyIntegrity,
            getStats,
            health,
            databaseSize,
            backupToPath,
            importFromJsonFile,
            setEncryptedSecret,
            getEncryptedSecret,
            getEncryptedSecretStatus,
            deleteEncryptedSecret,
            createSession,
            isSessionActive,
            revokeSession,
            close,
        };
    }

    return init();
}

module.exports = {
    initPostgresDatabase,
    describeConnection,
};
