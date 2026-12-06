'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { validateJournalEntries } = require('../utils/ledgerValidation.cjs');
const { BUSINESS_KEYS, validateBusinessState } = require('../utils/businessRules.cjs');
const { maskGeminiApiKey, validateGeminiApiKeyFormat } = require('../utils/aiKeyHelpers.cjs');

const ALLOWED_SECRET_NAMES = new Set(['gemini_api_key']);

const ALLOWED_EXACT_KEYS = new Set([
    'erp_auth',
    'erp_warehouses',
    'erp_items',
    'erp_transactions',
    'erp_suppliers',
    'erp_customers',
    'erp_purchase_invoices',
    'erp_sales_invoices',
    'erp_accounts',
    'erp_journal_entries',
    'erp_vouchers',
    'erp_users',
    'erp_roles',
    'erp_current_user_id',
    'erp_active_report_user_id',
    'erp_settings',
    'erp_printer_profiles',
    'erp_printed_documents',
    'erp_audit_logs',
    'erp_stocktaking_drafts',
    'erp_backup_snapshots',
    'erp_last_backup_at',
    'erp_email_alert_sent_log',
    'erp_read_notifications',
    'erp_security_epoch',
]);

const REPORT_PREFS_KEY_REGEX = /^erp_report_prefs_[a-zA-Z0-9_-]{1,64}$/;
const MAX_PAYLOAD_BYTES = 25 * 1024 * 1024; // 25 MB safety cap per store entry

function isAllowedStoreKey(key) {
    if (typeof key !== 'string') return false;
    return ALLOWED_EXACT_KEYS.has(key) || REPORT_PREFS_KEY_REGEX.test(key);
}

function computeRecordCount(value) {
    if (Array.isArray(value)) return value.length;
    if (value && typeof value === 'object') return Object.keys(value).length;
    return value === null || value === undefined ? 0 : 1;
}

function safeFileSize(filePath) {
    try {
        return fs.statSync(filePath).size;
    } catch {
        return 0;
    }
}

function initSqliteDatabase(dbFilePath) {
    const resolvedDbPath = path.resolve(dbFilePath);
    const parentDir = path.dirname(resolvedDbPath);
    fs.mkdirSync(parentDir, { recursive: true });

    const db = new Database(resolvedDbPath);
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = NORMAL');
    db.pragma('foreign_keys = ON');
    db.pragma('temp_store = MEMORY');

    db.exec(`
        CREATE TABLE IF NOT EXISTS erp_store (
            store_key TEXT PRIMARY KEY,
            payload TEXT NOT NULL,
            record_count INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL,
            revision INTEGER NOT NULL DEFAULT 1
        );
        CREATE TABLE IF NOT EXISTS erp_meta (
            meta_key TEXT PRIMARY KEY,
            meta_value TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS erp_sessions (
            session_id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            expires_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_erp_store_updated ON erp_store(updated_at);
        CREATE INDEX IF NOT EXISTS idx_erp_sessions_expires ON erp_sessions(expires_at);
    `);

    const storeColumns = db.pragma('table_info(erp_store)');
    if (!storeColumns.some((column) => column.name === 'revision')) {
        db.exec('ALTER TABLE erp_store ADD COLUMN revision INTEGER NOT NULL DEFAULT 1');
    }

    const stmtSelectOne = db.prepare(
        'SELECT store_key, payload, record_count, updated_at, revision FROM erp_store WHERE store_key = ?'
    );
    const stmtSelectAll = db.prepare(
        'SELECT store_key, payload, record_count, updated_at, revision FROM erp_store'
    );
    const stmtUpsert = db.prepare(`
        INSERT INTO erp_store (store_key, payload, record_count, updated_at, revision)
        VALUES (?, ?, ?, ?, 1)
        ON CONFLICT(store_key) DO UPDATE SET
            payload = excluded.payload,
            record_count = excluded.record_count,
            updated_at = excluded.updated_at,
            revision = erp_store.revision + 1
    `);
    const stmtDelete = db.prepare('DELETE FROM erp_store WHERE store_key = ?');
    const stmtClearAll = db.prepare('DELETE FROM erp_store');
    const stmtGetMeta = db.prepare('SELECT meta_value FROM erp_meta WHERE meta_key = ?');
    const stmtGetMetaWithUpdated = db.prepare('SELECT meta_value, updated_at FROM erp_meta WHERE meta_key = ?');
    const stmtSetMeta = db.prepare(`
        INSERT INTO erp_meta (meta_key, meta_value, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(meta_key) DO UPDATE SET
            meta_value = excluded.meta_value,
            updated_at = excluded.updated_at
    `);
    const stmtDeleteMeta = db.prepare('DELETE FROM erp_meta WHERE meta_key = ?');
    const stmtCreateSession = db.prepare(
        'INSERT INTO erp_sessions (session_id, user_id, expires_at) VALUES (?, ?, ?)'
    );
    const stmtFindSession = db.prepare(
        'SELECT user_id, expires_at FROM erp_sessions WHERE session_id = ?'
    );
    const stmtRevokeSession = db.prepare('DELETE FROM erp_sessions WHERE session_id = ?');
    const stmtDeleteExpiredSessions = db.prepare('DELETE FROM erp_sessions WHERE expires_at <= ?');

    function resolveMasterKey() {
        const rawEnv = typeof process.env.SETTINGS_ENCRYPTION_KEY === 'string'
            ? process.env.SETTINGS_ENCRYPTION_KEY.trim()
            : '';
        if (rawEnv) {
            return crypto.scryptSync(rawEnv, 'erp-settings-secret-salt-v1', 32);
        }
        const keyFilePath = path.resolve(parentDir, '.erp_secrets.key');
        try {
            if (fs.existsSync(keyFilePath)) {
                const hex = fs.readFileSync(keyFilePath, 'utf8').trim();
                if (/^[a-fA-F0-9]{64}$/.test(hex)) {
                    return Buffer.from(hex, 'hex');
                }
            }
        } catch {
            // Fall through to generate a new key file
        }
        const generated = crypto.randomBytes(32);
        fs.writeFileSync(keyFilePath, generated.toString('hex'), { mode: 0o600, encoding: 'utf8' });
        try {
            fs.chmodSync(keyFilePath, 0o600);
        } catch {
            // Ignore chmod limitations on non-POSIX filesystems
        }
        return generated;
    }

    function encryptAesGcm(plainText) {
        const key = resolveMasterKey();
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
        const [, ivB64, tagB64, dataB64] = parts;
        const key = resolveMasterKey();
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'));
        decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
        const decrypted = Buffer.concat([
            decipher.update(Buffer.from(dataB64, 'base64url')),
            decipher.final(),
        ]);
        return decrypted.toString('utf8');
    }

    function assertAllowedSecretName(name) {
        if (typeof name !== 'string' || !ALLOWED_SECRET_NAMES.has(name)) {
            throw new Error(`INVALID_SECRET_NAME: ${String(name)}`);
        }
    }

    const runSetSecretTx = db.transaction((name, ciphertext, metaJson, nowIso) => {
        stmtSetMeta.run(`secret:${name}`, ciphertext, nowIso);
        stmtSetMeta.run(`secret_meta:${name}`, metaJson, nowIso);
    });

    function setEncryptedSecret(name, plainValue, override) {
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
        runSetSecretTx(name, ciphertext, metaJson, nowIso);
        return {
            ok: true,
            maskedHint,
            method,
            updatedAt: nowIso,
        };
    }

    function getEncryptedSecret(name, customDecrypt) {
        assertAllowedSecretName(name);
        const cipherRow = stmtGetMeta.get(`secret:${name}`);
        if (!cipherRow || !cipherRow.meta_value) {
            return null;
        }
        const metaRow = stmtGetMeta.get(`secret_meta:${name}`);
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

    function getEncryptedSecretStatus(name) {
        assertAllowedSecretName(name);
        const cipherRow = stmtGetMetaWithUpdated.get(`secret:${name}`);
        if (!cipherRow || !cipherRow.meta_value) {
            return {
                configured: false,
                maskedHint: '',
                method: null,
                updatedAt: null,
            };
        }
        const metaRow = stmtGetMeta.get(`secret_meta:${name}`);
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
            updatedAt: meta.updatedAt || cipherRow.updated_at || null,
        };
    }

    const runDeleteSecretTx = db.transaction((name) => {
        stmtDeleteMeta.run(`secret:${name}`);
        stmtDeleteMeta.run(`secret_meta:${name}`);
    });

    function deleteEncryptedSecret(name) {
        assertAllowedSecretName(name);
        runDeleteSecretTx(name);
        return { ok: true };
    }

    function serializeValue(value) {
        const serialized = JSON.stringify(value === undefined ? null : value);
        if (Buffer.byteLength(serialized, 'utf8') > MAX_PAYLOAD_BYTES) {
            throw new Error('حجم البيانات يتجاوز الحد الأقصى المسموح به للسجل الواحد.');
        }
        return serialized;
    }

    function loadAll() {
        const rows = stmtSelectAll.all();
        const stores = {};
        const updatedAtByKey = {};
        const revisionByKey = {};
        for (const row of rows) {
            if (!isAllowedStoreKey(row.store_key)) continue;
            try {
                stores[row.store_key] = JSON.parse(row.payload);
                updatedAtByKey[row.store_key] = row.updated_at;
                revisionByKey[row.store_key] = row.revision;
            } catch {
                // Skip malformed entry cleanly
            }
        }
        return {
            ok: true,
            engine: 'better-sqlite3',
            dbPath: resolvedDbPath,
            sizeBytes: safeFileSize(resolvedDbPath),
            stores,
            updatedAtByKey,
            revisionByKey,
        };
    }

    function getItem(key) {
        if (!isAllowedStoreKey(key)) {
            throw new Error(`INVALID_STORAGE_KEY: ${String(key)}`);
        }
        const row = stmtSelectOne.get(key);
        if (!row) {
            return { ok: true, found: false, value: undefined };
        }
        return {
            ok: true,
            found: true,
            value: JSON.parse(row.payload),
            updatedAt: row.updated_at,
            revision: row.revision,
        };
    }

    function assertBusinessIntegrity(overrides = {}) {
        const changedKeys = Object.keys(overrides).filter((key) => BUSINESS_KEYS.has(key));
        if (changedKeys.length === 0) return;

        const previousState = {};
        const nextState = {};
        for (const key of BUSINESS_KEYS) {
            const row = stmtSelectOne.get(key);
            const current = row ? JSON.parse(row.payload) : [];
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

    function assertJournalIntegrity(overrides = {}) {
        const journalResult = Object.prototype.hasOwnProperty.call(overrides, 'erp_journal_entries')
            ? { found: true, value: overrides.erp_journal_entries }
            : getItem('erp_journal_entries');
        if (!journalResult.found) return;

        const accountResult = Object.prototype.hasOwnProperty.call(overrides, 'erp_accounts')
            ? { found: true, value: overrides.erp_accounts }
            : getItem('erp_accounts');
        const accountIds = accountResult.found && Array.isArray(accountResult.value)
            ? accountResult.value.map((account) => account && account.id).filter((id) => typeof id === 'string')
            : [];
        const validation = validateJournalEntries(journalResult.value, accountIds);
        if (!validation.ok) throw new Error(validation.error || 'بيانات القيود اليومية غير صالحة.');
    }

    function setItem(key, value) {
        if (!isAllowedStoreKey(key)) {
            throw new Error(`INVALID_STORAGE_KEY: ${String(key)}`);
        }
        if (key === 'erp_journal_entries' || key === 'erp_accounts') {
            assertJournalIntegrity({ [key]: value });
        }
        if (BUSINESS_KEYS.has(key)) {
            assertBusinessIntegrity({ [key]: value });
        }
        const nowIso = new Date().toISOString();
        const payload = serializeValue(value);
        const count = computeRecordCount(value);
        stmtUpsert.run(key, payload, count, nowIso);
        const row = stmtSelectOne.get(key);
        return { ok: true, key, updatedAt: nowIso, recordCount: count, revision: row.revision };
    }

    const runBatchTx = db.transaction((entries, expectedRevisions) => {
        if (expectedRevisions !== undefined) {
            for (const key of Object.keys(entries)) {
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
                const current = stmtSelectOne.get(key);
                const actual = current ? current.revision : 0;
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
        const nowIso = new Date().toISOString();
        let count = 0;
        const revisions = {};
        for (const [key, value] of Object.entries(entries)) {
            if (!isAllowedStoreKey(key)) {
                throw new Error(`INVALID_STORAGE_KEY: ${String(key)}`);
            }
            if (value === undefined) continue;
            const payload = serializeValue(value);
            const recordCount = computeRecordCount(value);
            stmtUpsert.run(key, payload, recordCount, nowIso);
            revisions[key] = stmtSelectOne.get(key).revision;
            count += 1;
        }
        return { count, updatedAt: nowIso, revisions };
    });

    function setBatch(entries, expectedRevisions) {
        if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
            throw new Error('INVALID_BATCH_PAYLOAD');
        }
        if (
            Object.prototype.hasOwnProperty.call(entries, 'erp_journal_entries') ||
            Object.prototype.hasOwnProperty.call(entries, 'erp_accounts')
        ) {
            assertJournalIntegrity(entries);
        }
        assertBusinessIntegrity(entries);
        const result = runBatchTx(entries, expectedRevisions);
        return { ok: true, ...result };
    }

    function removeItem(key, expectedRevision) {
        if (!isAllowedStoreKey(key)) {
            throw new Error(`INVALID_STORAGE_KEY: ${String(key)}`);
        }
        const removeTransaction = db.transaction(() => {
            if (expectedRevision !== undefined) {
                if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
                    throw Object.assign(new Error(`INVALID_STORE_REVISION:${key}`), {
                        code: 'INVALID_STORE_REVISION',
                        key,
                    });
                }
                const current = stmtSelectOne.get(key);
                const actual = current ? current.revision : 0;
                if (expectedRevision !== actual) {
                    throw Object.assign(new Error(`STORE_REVISION_CONFLICT:${key}`), {
                        code: 'STORE_REVISION_CONFLICT',
                        key,
                        expected: expectedRevision,
                        actual,
                    });
                }
            }
            stmtDelete.run(key);
        });
        removeTransaction();
        return { ok: true, key };
    }

    const runMigrateTx = db.transaction((entries) => {
        const nowIso = new Date().toISOString();
        let importedCount = 0;
        for (const [key, value] of Object.entries(entries)) {
            if (!isAllowedStoreKey(key) || value === undefined) continue;
            const existing = stmtSelectOne.get(key);
            if (existing) continue;
            const payload = serializeValue(value);
            const recordCount = computeRecordCount(value);
            stmtUpsert.run(key, payload, recordCount, nowIso);
            importedCount += 1;
        }
        stmtSetMeta.run('legacy_migrated_at', nowIso, nowIso);
        return { importedCount, migratedAt: nowIso };
    });

    function migrateFromLegacy(entries) {
        if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
            return { ok: true, importedCount: 0 };
        }
        const effectiveEntries = {};
        for (const [key, value] of Object.entries(entries)) {
            if (isAllowedStoreKey(key) && value !== undefined && !getItem(key).found) {
                effectiveEntries[key] = value;
            }
        }
        if (
            Object.prototype.hasOwnProperty.call(effectiveEntries, 'erp_journal_entries') ||
            Object.prototype.hasOwnProperty.call(effectiveEntries, 'erp_accounts')
        ) {
            assertJournalIntegrity(effectiveEntries);
        }
        const result = runMigrateTx(entries);
        return { ok: true, ...result };
    }

    /** Cheap liveness probe for /health: does not scan the whole database. */
    function ping() {
        try {
            const row = db.prepare('SELECT 1 AS ok').get();
            return Boolean(row && row.ok === 1);
        } catch {
            return false;
        }
    }

    function verifyIntegrity() {
        const checkRows = db.pragma('integrity_check');
        const messages = Array.isArray(checkRows)
            ? checkRows.map((r) => Object.values(r)[0]).filter(Boolean)
            : [];
        const status = messages.join(', ') || 'ok';
        const integrityOk = messages.length === 1 && String(messages[0]).toLowerCase() === 'ok';
        return { ok: integrityOk, status };
    }

    function getStats(options = {}) {
        const rows = stmtSelectAll.all();
        const storeCounts = {};
        let totalRows = 0;
        let lastUpdatedAt = '';
        for (const r of rows) {
            storeCounts[r.store_key] = r.record_count;
            totalRows += Number(r.record_count) || 0;
            if (!lastUpdatedAt || r.updated_at > lastUpdatedAt) {
                lastUpdatedAt = r.updated_at;
            }
        }
        const journalModeRow = db.pragma('journal_mode', { simple: true });
        // `integrity_check` scans the whole database; skip it on hot paths such
        // as bootstrap and let the explicit stats endpoint run it on demand.
        const integrity = options.skipIntegrity === true ? null : verifyIntegrity();
        const walPath = `${resolvedDbPath}-wal`;
        const migratedRow = stmtGetMeta.get('legacy_migrated_at');

        return {
            ok: true,
            engine: 'better-sqlite3',
            dbPath: resolvedDbPath,
            sizeBytes: safeFileSize(resolvedDbPath),
            walSizeBytes: safeFileSize(walPath),
            journalMode: String(journalModeRow || 'wal'),
            integrityOk: integrity ? integrity.ok : null,
            integrityStatus: integrity ? integrity.status : 'skipped',
            storeKeysCount: rows.length,
            totalRows,
            storeCounts,
            lastUpdatedAt: lastUpdatedAt || null,
            migratedAt: migratedRow ? migratedRow.meta_value : null,
        };
    }

    async function backupToPath(baseDir, rawFileName) {
        const cleanBaseDir = path.resolve(baseDir);
        fs.mkdirSync(cleanBaseDir, { recursive: true });
        const safeName = path.basename(String(rawFileName || `erp_backup_${Date.now()}.sqlite`))
            .replace(/[^a-zA-Z0-9._-]/g, '_');
        const finalName = safeName.endsWith('.sqlite') || safeName.endsWith('.db')
            ? safeName
            : `${safeName}.sqlite`;
        const destPath = path.resolve(cleanBaseDir, finalName);

        const basePrefix = cleanBaseDir.endsWith(path.sep) ? cleanBaseDir : cleanBaseDir + path.sep;
        if (!destPath.startsWith(basePrefix)) {
            throw new Error('PATH_OUTSIDE_CONFINED_DIRECTORY');
        }

        await db.backup(destPath);
        return {
            ok: true,
            filePath: destPath,
            fileName: finalName,
            sizeBytes: safeFileSize(destPath),
        };
    }

    function importFromSqliteFile(sourceFilePath, allowedRootDir) {
        const resolvedSource = path.resolve(sourceFilePath);
        if (allowedRootDir) {
            const cleanRoot = path.resolve(allowedRootDir);
            const rootPrefix = cleanRoot.endsWith(path.sep) ? cleanRoot : cleanRoot + path.sep;
            if (resolvedSource !== cleanRoot && !resolvedSource.startsWith(rootPrefix)) {
                throw new Error('PATH_OUTSIDE_CONFINED_DIRECTORY');
            }
        }
        if (!fs.existsSync(resolvedSource)) {
            throw new Error('SOURCE_DB_NOT_FOUND');
        }

        const sourceDb = new Database(resolvedSource, { readonly: true, fileMustExist: true });
        try {
            const checkRows = sourceDb.pragma('integrity_check');
            const status = Array.isArray(checkRows) && checkRows[0] ? Object.values(checkRows[0])[0] : '';
            if (String(status).toLowerCase() !== 'ok') {
                throw new Error('ملف قاعدة البيانات تالف أو فشل فحص سلامة SQLite.');
            }
            const tableCheck = sourceDb
                .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'erp_store'")
                .get();
            if (!tableCheck) {
                throw new Error('ملف SQLite المحدد لا يحتوي على جدول بيانات النظام (erp_store).');
            }

            const incomingRows = sourceDb
                .prepare('SELECT store_key, payload, record_count, updated_at FROM erp_store')
                .all();
            const incomingStores = {};
            for (const row of incomingRows) {
                if (!isAllowedStoreKey(row.store_key)) continue;
                incomingStores[row.store_key] = JSON.parse(row.payload);
            }
            if (Object.prototype.hasOwnProperty.call(incomingStores, 'erp_journal_entries')) {
                assertJournalIntegrity({
                    erp_journal_entries: incomingStores.erp_journal_entries,
                    erp_accounts: incomingStores.erp_accounts || [],
                });
            }

            const replaceTx = db.transaction((rows) => {
                stmtClearAll.run();
                let importedKeys = 0;
                for (const row of rows) {
                    if (!isAllowedStoreKey(row.store_key)) continue;
                    // Verify JSON payload before inserting
                    JSON.parse(row.payload);
                    stmtUpsert.run(
                        row.store_key,
                        row.payload,
                        Number(row.record_count) || 0,
                        row.updated_at || new Date().toISOString()
                    );
                    importedKeys += 1;
                }
                return importedKeys;
            });

            const importedKeys = replaceTx(incomingRows);
            return { ok: true, importedKeys };
        } finally {
            sourceDb.close();
        }
    }

    function checkpointAndClose() {
        try {
            db.pragma('wal_checkpoint(TRUNCATE)');
        } catch {
            // Ignore checkpoint errors on closing
        }
        db.close();
    }

    function createSession(sessionId, userId, expiresAt) {
        const now = Date.now();
        stmtDeleteExpiredSessions.run(now);
        stmtCreateSession.run(sessionId, userId, expiresAt);
    }

    function isSessionActive(sessionId, userId, expiresAt) {
        const row = stmtFindSession.get(sessionId);
        return Boolean(row && row.user_id === userId && row.expires_at === expiresAt && row.expires_at > Date.now());
    }

    function revokeSession(sessionId) {
        return stmtRevokeSession.run(sessionId).changes > 0;
    }

    return {
        dbPath: resolvedDbPath,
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
        backupToPath,
        importFromSqliteFile,
        setEncryptedSecret,
        getEncryptedSecret,
        getEncryptedSecretStatus,
        deleteEncryptedSecret,
        createSession,
        isSessionActive,
        revokeSession,
        checkpointAndClose,
    };
}

module.exports = {
    ALLOWED_EXACT_KEYS,
    ALLOWED_SECRET_NAMES,
    isAllowedStoreKey,
    initSqliteDatabase,
};
