#!/usr/bin/env node
'use strict';

/**
 * One-off SQLite -> PostgreSQL migration for the ERP warehouse database.
 *
 * - Copies every allowed store document (`erp_store`) as JSON/JSONB.
 * - Copies the encrypted Gemini API key record verbatim (ciphertext + metadata)
 *   so the same SETTINGS_ENCRYPTION_KEY / .erp_secrets.key keeps working.
 * - Does NOT copy login sessions: users simply sign in again after the cutover.
 *
 * Usage:
 *   DATABASE_URL=postgresql://erp:...@host:5432/erp \
 *     node scripts/migrate-sqlite-to-postgres.mjs --source ./data/erp_database.sqlite
 *
 * Options:
 *   --source <path>   SQLite file (default: ERP_DB_PATH or ./data/erp_database.sqlite)
 *   --force           Overwrite non-empty PostgreSQL stores (still transactional)
 *   --dry-run         Print what would be migrated without writing
 *   --no-secrets      Skip encrypted secret records
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const { initPostgresDatabase } = require('../db/postgresEngine.cjs');
const { isAllowedStoreKey } = require('../db/storeKeys.cjs');

function parseArgs(argv) {
    const options = {
        source: process.env.ERP_DB_PATH?.trim()
            ? path.resolve(process.env.ERP_DB_PATH.trim())
            : path.resolve(process.cwd(), 'data', 'erp_database.sqlite'),
        force: false,
        dryRun: false,
        secrets: true,
    };
    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index];
        if (arg === '--source') {
            const value = argv[index + 1];
            if (!value) throw new Error('--source يتطلب مسار ملف SQLite.');
            options.source = path.resolve(value);
            index += 1;
        } else if (arg === '--force') {
            options.force = true;
        } else if (arg === '--dry-run') {
            options.dryRun = true;
        } else if (arg === '--no-secrets') {
            options.secrets = false;
        } else if (arg === '--help' || arg === '-h') {
            options.help = true;
        } else {
            throw new Error(`وسيط غير معروف: ${arg}`);
        }
    }
    return options;
}

function readStores(sourceDb) {
    const rows = sourceDb
        .prepare('SELECT store_key, payload FROM erp_store ORDER BY store_key')
        .all();
    const stores = {};
    const skipped = [];
    let totalRows = 0;
    for (const row of rows) {
        if (!isAllowedStoreKey(row.store_key)) {
            skipped.push(row.store_key);
            continue;
        }
        try {
            stores[row.store_key] = JSON.parse(row.payload);
            totalRows += 1;
        } catch {
            throw new Error(`السجل ${row.store_key} يحتوي JSON تالفاً؛ أصلحه قبل الترحيل.`);
        }
    }
    return { stores, skipped, totalRows };
}

function readSecretRecords(sourceDb) {
    const records = [];
    const rows = sourceDb
        .prepare("SELECT meta_key, meta_value FROM erp_meta WHERE meta_key LIKE 'secret:%'")
        .all();
    for (const row of rows) {
        const name = row.meta_key.slice('secret:'.length);
        if (name !== 'gemini_api_key') continue;
        const metaRow = sourceDb
            .prepare('SELECT meta_value FROM erp_meta WHERE meta_key = ?')
            .get(`secret_meta:${name}`);
        let meta = {};
        if (metaRow?.meta_value) {
            try {
                meta = JSON.parse(metaRow.meta_value);
            } catch {
                meta = {};
            }
        }
        records.push({ name, ciphertext: row.meta_value, meta });
    }
    return records;
}

async function main() {
    const options = parseArgs(process.argv.slice(2));
    if (options.help) {
        console.log(
            'الاستخدام: DATABASE_URL=... node scripts/migrate-sqlite-to-postgres.mjs ' +
                '[--source <sqlite>] [--force] [--dry-run] [--no-secrets]'
        );
        return 0;
    }

    if (!process.env.DATABASE_URL?.trim() && !(process.env.PGHOST && process.env.PGDATABASE)) {
        throw new Error('DATABASE_URL (أو PGHOST/PGDATABASE/PGUSER/PGPASSWORD) مطلوب لقاعدة PostgreSQL الهدف.');
    }
    if (!fs.existsSync(options.source)) {
        throw new Error(`ملف SQLite غير موجود: ${options.source}`);
    }

    const sourceDb = new Database(options.source, { readonly: true, fileMustExist: true });
    let engine = null;
    try {
        const { stores, skipped, totalRows } = readStores(sourceDb);
        const secretRecords = options.secrets ? readSecretRecords(sourceDb) : [];
        const keyCount = Object.keys(stores).length;

        console.log(`[migrate] source: ${options.source}`);
        console.log(`[migrate] stores: ${keyCount} keys / ${totalRows} top-level records`);
        if (skipped.length > 0) {
            console.warn(`[migrate] skipped non-allow-listed keys: ${skipped.join(', ')}`);
        }
        console.log(`[migrate] encrypted secrets: ${secretRecords.length}`);

        if (options.dryRun) {
            console.log('[migrate] dry-run only; nothing written.');
            return 0;
        }

        engine = await initPostgresDatabase({});
        const stats = await engine.getStats({ skipIntegrity: true });
        if (stats.storeKeysCount > 0 && !options.force) {
            throw new Error(
                `قاعدة PostgreSQL الهدف تحتوي بيانات (${stats.storeKeysCount} مفتاحاً). ` +
                    'استخدم --force للكتابة فوقها بعد أخذ نسخة احتياطية.'
            );
        }

        if (stats.storeKeysCount > 0) {
            const existing = await engine.loadAll();
            for (const key of Object.keys(existing.stores)) {
                if (!Object.prototype.hasOwnProperty.call(stores, key)) {
                    await engine.removeItem(key);
                }
            }
            console.log(`[migrate] cleared ${Object.keys(existing.stores).length} existing store keys`);
        }

        const result = await engine.setBatch(stores);
        console.log(`[migrate] wrote ${result.count} store keys`);

        for (const record of secretRecords) {
            await engine.importEncryptedSecretRecord(record.name, record.ciphertext, record.meta);
        }
        if (secretRecords.length > 0) {
            console.log(`[migrate] copied ${secretRecords.length} encrypted secret record(s)`);
        }

        const verify = await engine.verifyIntegrity();
        if (!verify.ok) {
            throw new Error(`فشل التحقق من التكامل بعد الترحيل: ${verify.status}`);
        }
        const after = await engine.getStats({ skipIntegrity: true });
        console.log(`[migrate] done: ${after.storeKeysCount} keys, ${after.totalRows} records, integrity=ok`);
        return 0;
    } finally {
        try {
            sourceDb.close();
        } catch {
            // ignore
        }
        if (engine) {
            try {
                await engine.close();
            } catch {
                // ignore
            }
        }
    }
}

main()
    .then((code) => process.exit(code))
    .catch((error) => {
        console.error(`[migrate] failed: ${error instanceof Error ? error.message : error}`);
        process.exit(1);
    });
