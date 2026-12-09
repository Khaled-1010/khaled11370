#!/usr/bin/env node
'use strict';

/**
 * One-shot backup entry point for external schedulers (cron, Windows Task
 * Scheduler, NAS jobs). Reads the same environment variables as the built-in
 * scheduler so both paths stay consistent.
 *
 *   DATABASE_URL                   PostgreSQL connection string
 *   ERP_DATA_DIR                   default: ./data
 *   ERP_BACKUP_DIR                 default: <data dir>/backups
 *   ERP_BACKUP_RETENTION           default: 30
 *   ERP_BACKUP_REMOTE_DIR          optional mounted/NAS/off-device directory
 */

import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { loadEnvFile } = require('../utils/envLoader.cjs');
loadEnvFile();
const { performBackup } = require('../utils/backupScheduler.cjs');
const { createStorageEngine } = require('../db/storageEngine.cjs');

const backupDir = process.env.ERP_BACKUP_DIR?.trim()
    ? path.resolve(process.env.ERP_BACKUP_DIR.trim())
    : path.join(path.resolve(process.env.ERP_DATA_DIR?.trim() || path.join(process.cwd(), 'data')), 'backups');
const retention = Number(process.env.ERP_BACKUP_RETENTION || 30);
const remoteDir = process.env.ERP_BACKUP_REMOTE_DIR?.trim() || '';

let engine = null;
let exitCode = 0;
try {
    engine = await createStorageEngine();
    const result = await performBackup({
        db: engine,
        backupDir,
        retention,
        remoteDir,
        logger: (line) => console.log(line),
    });

    if (!result) {
        exitCode = 1;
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
