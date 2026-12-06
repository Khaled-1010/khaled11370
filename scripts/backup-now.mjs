#!/usr/bin/env node
'use strict';

/**
 * One-shot backup entry point for external schedulers (cron, Windows Task
 * Scheduler, NAS jobs). Reads the same environment variables as the built-in
 * scheduler so both paths stay consistent.
 *
 *   ERP_DB_BACKEND                 sqlite (default) or postgres
 *   DATABASE_URL                   postgres connection string (enables postgres)
 *   ERP_DB_PATH                    default: ./data/erp_database.sqlite
 *   ERP_BACKUP_DIR                 default: <data dir>/backups
 *   ERP_BACKUP_RETENTION           default: 30
 *   ERP_BACKUP_REMOTE_DIR          optional mounted/NAS/off-device directory
 */

import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { performBackup } = require('../utils/backupScheduler.cjs');
const { createStorageEngine } = require('../db/storageEngine.cjs');

const dbPath = process.env.ERP_DB_PATH?.trim()
    ? path.resolve(process.env.ERP_DB_PATH.trim())
    : path.resolve(process.cwd(), 'data', 'erp_database.sqlite');

const backupDir = process.env.ERP_BACKUP_DIR?.trim()
    ? path.resolve(process.env.ERP_BACKUP_DIR.trim())
    : path.join(path.dirname(dbPath), 'backups');
const retention = Number(process.env.ERP_BACKUP_RETENTION || 30);
const remoteDir = process.env.ERP_BACKUP_REMOTE_DIR?.trim() || '';

let engine = null;
let exitCode = 0;
try {
    engine = await createStorageEngine({ dbPath });
    const result = await performBackup({
        db: engine,
        backupDir,
        retention,
        remoteDir,
        fileExtension: engine.backupFileExtension,
        logger: (line) => console.log(line),
    });

    if (!result) {
        exitCode = 1;
    } else if (engine.kind === 'sqlite') {
        // Verify the produced SQLite copy before claiming success.
        const Database = require('better-sqlite3');
        const verifyDb = new Database(result.filePath, { readonly: true });
        const check = verifyDb.pragma('quick_check', { simple: true });
        verifyDb.close();
        if (String(check).toLowerCase() !== 'ok') {
            console.error(`[backup] integrity check failed for ${result.filePath}: ${check}`);
            exitCode = 1;
        }
    } else {
        const integrity = await engine.verifyIntegrity();
        if (!integrity.ok) {
            console.error(`[backup] integrity check failed: ${integrity.status}`);
            exitCode = 1;
        }
    }
} catch (error) {
    console.error(`[backup] failed: ${error instanceof Error ? error.message : error}`);
    exitCode = 1;
} finally {
    try {
        await engine?.close();
    } catch {
        // ignore close errors
    }
}

process.exit(exitCode);
