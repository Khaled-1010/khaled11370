#!/usr/bin/env node
'use strict';

/**
 * One-shot backup entry point for external schedulers (cron, Windows Task
 * Scheduler, NAS jobs). Reads the same environment variables as the built-in
 * scheduler so both paths stay consistent.
 *
 *   ERP_DB_PATH                    default: ./data/erp_database.sqlite
 *   ERP_BACKUP_DIR                 default: <db dir>/backups
 *   ERP_BACKUP_RETENTION           default: 30
 *   ERP_BACKUP_REMOTE_DIR          optional mounted/NAS/off-device directory
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const { performBackup } = require('../utils/backupScheduler.cjs');

const dbPath = process.env.ERP_DB_PATH?.trim()
    ? path.resolve(process.env.ERP_DB_PATH.trim())
    : path.resolve(process.cwd(), 'data', 'erp_database.sqlite');

if (!fs.existsSync(dbPath)) {
    console.error(`[backup] database not found: ${dbPath}`);
    process.exit(1);
}

const backupDir = process.env.ERP_BACKUP_DIR?.trim()
    ? path.resolve(process.env.ERP_BACKUP_DIR.trim())
    : path.join(path.dirname(dbPath), 'backups');
const retention = Number(process.env.ERP_BACKUP_RETENTION || 30);
const remoteDir = process.env.ERP_BACKUP_REMOTE_DIR?.trim() || '';

const db = new Database(dbPath, { fileMustExist: true });
db.pragma('busy_timeout = 10000');

const wrapper = {
    async backupToPath(dir, fileName) {
        const destPath = path.join(dir, fileName);
        await db.backup(destPath);
        return {
            ok: true,
            filePath: destPath,
            fileName,
            sizeBytes: fs.statSync(destPath).size,
        };
    },
};

let exitCode = 0;
try {
    const result = await performBackup({
        db: wrapper,
        backupDir,
        retention,
        remoteDir,
        logger: (line) => console.log(line),
    });

    if (!result) {
        exitCode = 1;
    } else {
        // Verify the produced copy before claiming success.
        const verifyDb = new Database(result.filePath, { readonly: true });
        const check = verifyDb.pragma('quick_check', { simple: true });
        verifyDb.close();
        if (String(check).toLowerCase() !== 'ok') {
            console.error(`[backup] integrity check failed for ${result.filePath}: ${check}`);
            exitCode = 1;
        }
    }
} catch (error) {
    console.error(`[backup] failed: ${error instanceof Error ? error.message : error}`);
    exitCode = 1;
} finally {
    try {
        db.close();
    } catch {
        // ignore close errors
    }
}

process.exit(exitCode);
