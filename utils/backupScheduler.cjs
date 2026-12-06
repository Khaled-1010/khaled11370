'use strict';

/**
 * Scheduled, off-device-capable database backups.
 *
 * Every interval it creates a consistent online backup via the storage engine
 * (`backupToPath`), writes a SHA-256 checksum, copies the pair to an optional
 * remote/mounted directory (NAS, external disk, cloud-synced folder) and prunes
 * old generations. The engine decides the file format: a binary SQLite copy or
 * a logical JSON snapshot for PostgreSQL. A failed backup is logged and retried
 * on the next tick instead of crashing the server.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const BACKUP_PREFIX = 'erp_backup_';
const BACKUP_SUFFIX = '.sqlite';

function normalizeExtension(rawExtension) {
    const ext = typeof rawExtension === 'string' ? rawExtension.trim() : '';
    if (ext === '.json') return '.json';
    return BACKUP_SUFFIX;
}

function timestampName(date = new Date(), extension = BACKUP_SUFFIX) {
    const pad = (value) => String(value).padStart(2, '0');
    return (
        `${BACKUP_PREFIX}${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
        `_${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}${normalizeExtension(extension)}`
    );
}

async function sha256File(filePath) {
    const hash = crypto.createHash('sha256');
    const buffer = await fs.promises.readFile(filePath);
    hash.update(buffer);
    return hash.digest('hex');
}

function listBackups(dir, extension = BACKUP_SUFFIX) {
    const suffix = normalizeExtension(extension);
    try {
        return fs
            .readdirSync(dir)
            .filter((name) => name.startsWith(BACKUP_PREFIX) && name.endsWith(suffix))
            .sort()
            .reverse();
    } catch {
        return [];
    }
}

function pruneDirectory(dir, retention, extension = BACKUP_SUFFIX) {
    if (!Number.isSafeInteger(retention) || retention < 1) return 0;
    const removed = [];
    for (const name of listBackups(dir, extension).slice(retention)) {
        const target = path.join(dir, name);
        try {
            fs.rmSync(target, { force: true });
            fs.rmSync(`${target}.sha256`, { force: true });
            removed.push(name);
        } catch (error) {
            console.error(`[backup] failed to prune ${target}: ${error instanceof Error ? error.message : error}`);
        }
    }
    return removed.length;
}

/**
 * Performs one backup generation. `db` only needs a `backupToPath(dir, name)`
 * method, which keeps this usable from both the live server engine and the
 * standalone CLI wrapper.
 */
async function performBackup(options) {
    const backupDir = path.resolve(options.backupDir);
    const retention = Number(options.retention);
    const remoteDir = options.remoteDir ? path.resolve(options.remoteDir) : '';
    const fileExtension = normalizeExtension(options.fileExtension);
    const logger = typeof options.logger === 'function' ? options.logger : console.log;
    const startedAt = Date.now();

    try {
        fs.mkdirSync(backupDir, { recursive: true });
        if (remoteDir) fs.mkdirSync(remoteDir, { recursive: true });

        const fileName = timestampName(new Date(), fileExtension);
        const result = await options.db.backupToPath(backupDir, fileName);
        const checksum = await sha256File(result.filePath);
        await fs.promises.writeFile(`${result.filePath}.sha256`, `${checksum}  ${result.fileName}\n`, 'utf8');

        let remotePath = null;
        if (remoteDir) {
            const remoteTarget = path.join(remoteDir, result.fileName);
            await fs.promises.copyFile(result.filePath, remoteTarget);
            await fs.promises.copyFile(`${result.filePath}.sha256`, `${remoteTarget}.sha256`);
            remotePath = remoteTarget;
        }

        const prunedLocal = pruneDirectory(backupDir, retention, fileExtension);
        const prunedRemote = remoteDir ? pruneDirectory(remoteDir, retention, fileExtension) : 0;

        logger(
            JSON.stringify({
                event: 'backup.completed',
                at: new Date().toISOString(),
                fileName: result.fileName,
                sizeBytes: result.sizeBytes,
                sha256: checksum,
                remotePath,
                prunedLocal,
                prunedRemote,
                durationMs: Date.now() - startedAt,
            })
        );
        return { ...result, checksum, remotePath, prunedLocal, prunedRemote };
    } catch (error) {
        logger(
            JSON.stringify({
                event: 'backup.failed',
                at: new Date().toISOString(),
                error: error instanceof Error ? error.message : String(error),
                durationMs: Date.now() - startedAt,
            })
        );
        return null;
    }
}

function createBackupScheduler(options) {
    const db = options.db;
    const intervalHours = Number(options.intervalHours);
    const runOnStart = options.runOnStart !== false;

    if (!db || typeof db.backupToPath !== 'function') {
        throw new Error('createBackupScheduler requires a storage engine with backupToPath().');
    }
    if (!Number.isFinite(intervalHours) || intervalHours <= 0) {
        throw new Error('Backup interval must be a positive number of hours.');
    }

    let timer = null;
    let startTimer = null;
    let running = false;
    let stopped = false;
    let lastSuccessAt = null;
    let lastFailureAt = null;
    let lastResult = null;
    let lastError = null;

    const runOnce = async () => {
        if (running || stopped) return null;
        running = true;
        try {
            const result = await performBackup(options);
            if (result) {
                lastSuccessAt = new Date().toISOString();
                lastResult = result;
                lastError = null;
            } else {
                lastFailureAt = new Date().toISOString();
                lastError = 'backup_failed';
            }
            return result;
        } catch (error) {
            lastFailureAt = new Date().toISOString();
            lastError = error instanceof Error ? error.message : String(error);
            console.error(`[backup] unexpected failure: ${lastError}`);
            return null;
        } finally {
            running = false;
        }
    };

    if (runOnStart) {
        // Give the app a moment to finish booting before the first backup.
        startTimer = setTimeout(() => {
            void runOnce();
        }, 60 * 1000);
        if (typeof startTimer.unref === 'function') startTimer.unref();
    }

    timer = setInterval(() => {
        void runOnce();
    }, Math.round(intervalHours * 60 * 60 * 1000));
    if (typeof timer.unref === 'function') timer.unref();

    return {
        runOnce,
        status() {
            return {
                running,
                lastSuccessAt,
                lastFailureAt,
                lastError,
                lastFileName: lastResult?.fileName || null,
                lastSizeBytes: lastResult?.sizeBytes || 0,
            };
        },
        stop() {
            stopped = true;
            if (timer) clearInterval(timer);
            if (startTimer) clearTimeout(startTimer);
            timer = null;
            startTimer = null;
        },
    };
}

module.exports = {
    createBackupScheduler,
    performBackup,
    pruneDirectory,
    timestampName,
};
