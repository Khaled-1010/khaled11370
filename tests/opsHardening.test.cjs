'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { performBackup, pruneDirectory } = require('../utils/backupScheduler.cjs');
const { createServerAuditLog } = require('../utils/serverAuditLog.cjs');

function tempDir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'erp-ops-'));
}

function fakeDb(fileNameHint) {
    return {
        async backupToPath(dir, name) {
            const filePath = path.join(dir, fileNameHint || name);
            fs.writeFileSync(filePath, 'sqlite-backup-bytes');
            return { ok: true, filePath, fileName: fileNameHint || name, sizeBytes: 'sqlite-backup-bytes'.length };
        },
    };
}

test('scheduled backup writes a checksum, copies off-device, and logs success', async () => {
    const root = tempDir();
    try {
        const localDir = path.join(root, 'local');
        const remoteDir = path.join(root, 'remote');
        const lines = [];
        const result = await performBackup({
            db: fakeDb(),
            backupDir: localDir,
            retention: 30,
            remoteDir,
            logger: (line) => lines.push(JSON.parse(line)),
        });

        assert.ok(result);
        const checksum = crypto.createHash('sha256').update('sqlite-backup-bytes').digest('hex');
        assert.equal(result.checksum, checksum);
        assert.equal(fs.readFileSync(`${result.filePath}.sha256`, 'utf8').split('  ')[0], checksum);
        assert.ok(fs.existsSync(path.join(remoteDir, result.fileName)));
        assert.equal(lines.at(-1).event, 'backup.completed');
        assert.equal(lines.at(-1).sha256, checksum);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('backup prunes oldest generations while keeping the configured retention', () => {
    const root = tempDir();
    try {
        for (let index = 1; index <= 5; index += 1) {
            const name = `erp_backup_2026010${index}_000000.sqlite`;
            fs.writeFileSync(path.join(root, name), name);
            fs.writeFileSync(path.join(root, `${name}.sha256`), 'x');
        }
        const removed = pruneDirectory(root, 2);
        assert.equal(removed, 3);
        const remaining = fs.readdirSync(root).filter((name) => name.endsWith('.sqlite'));
        assert.deepEqual(remaining.sort(), [
            'erp_backup_20260104_000000.sqlite',
            'erp_backup_20260105_000000.sqlite',
        ]);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});

test('server audit log appends JSON lines and rotates by size', () => {
    const root = tempDir();
    try {
        const filePath = path.join(root, 'erp_audit.log');
        const audit = createServerAuditLog({ filePath, maxBytes: 60, maxFiles: 3 });
        audit.log('auth.login.success', { userId: 'u1' }, { username: 'admin', ip: '127.0.0.1' });
        audit.log('auth.login.failed', { reason: 'invalid_password' }, { username: 'admin', ip: '127.0.0.1' });

        assert.ok(fs.existsSync(`${filePath}.1`));
        const current = fs.readFileSync(filePath, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
        assert.equal(current.at(-1).event, 'auth.login.failed');
        assert.equal(current.at(-1).reason, 'invalid_password');
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
