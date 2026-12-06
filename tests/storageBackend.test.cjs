'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createStorageEngine, resolveBackendKind } = require('../db/storageEngine.cjs');
const { describeConnection } = require('../db/postgresEngine.cjs');
const { isAllowedStoreKey } = require('../db/storeKeys.cjs');
const { timestampName, pruneDirectory } = require('../utils/backupScheduler.cjs');

function tempDir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'erp-storage-'));
}

function withEnv(overrides, fn) {
    const saved = {};
    for (const key of Object.keys(overrides)) {
        saved[key] = process.env[key];
        if (overrides[key] === undefined) delete process.env[key];
        else process.env[key] = overrides[key];
    }
    try {
        return fn();
    } finally {
        for (const [key, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    }
}

test('backend selection defaults to SQLite and honours DATABASE_URL / ERP_DB_BACKEND', () => {
    withEnv({ DATABASE_URL: undefined, ERP_DB_BACKEND: undefined }, () => {
        assert.equal(resolveBackendKind(), 'sqlite');
    });
    withEnv({ DATABASE_URL: 'postgresql://u:p@db:5432/erp', ERP_DB_BACKEND: undefined }, () => {
        assert.equal(resolveBackendKind(), 'postgres');
    });
    withEnv({ DATABASE_URL: 'postgresql://u:p@db:5432/erp', ERP_DB_BACKEND: 'sqlite' }, () => {
        assert.equal(resolveBackendKind(), 'sqlite');
    });
    withEnv({ DATABASE_URL: undefined, ERP_DB_BACKEND: 'pg' }, () => {
        assert.equal(resolveBackendKind(), 'postgres');
    });
});

test('connection descriptions never leak the database password', () => {
    const described = describeConnection('postgresql://erp:super-secret@db.internal:5433/erp');
    assert.match(described, /^postgres:\/\/erp@db\.internal:5433\/erp$/);
    assert.equal(described.includes('super-secret'), false);
});

test('the unified facade keeps the SQLite contract but returns promises', async () => {
    const dir = tempDir();
    try {
        const engine = await withEnv({ DATABASE_URL: undefined, ERP_DB_BACKEND: 'sqlite' }, () =>
            createStorageEngine({ dbPath: path.join(dir, 'erp.sqlite') })
        );
        try {
            assert.equal(engine.kind, 'sqlite');
            assert.equal(engine.backupFileExtension, '.sqlite');
            assert.equal(engine.getItem('erp_items') instanceof Promise, true);

            const first = await engine.setItem('erp_items', [{ id: 'i1', quantity: 5 }]);
            assert.equal(first.revision, 1);

            const read = await engine.getItem('erp_items');
            assert.equal(read.found, true);
            assert.deepEqual(read.value, [{ id: 'i1', quantity: 5 }]);

            await assert.rejects(
                () => engine.setBatch({ erp_items: [] }, { erp_items: 0 }),
                (error) => error.code === 'STORE_REVISION_CONFLICT'
            );

            const batch = await engine.setBatch({ erp_items: [] }, { erp_items: 1 });
            assert.equal(batch.revisions.erp_items, 2);

            const loaded = await engine.loadAll();
            assert.deepEqual(loaded.stores.erp_items, []);
            assert.equal(loaded.revisionByKey.erp_items, 2);

            const stats = await engine.getStats({ skipIntegrity: true });
            assert.equal(stats.engine, 'better-sqlite3');
            assert.equal(stats.storeKeysCount, 1);
        } finally {
            await engine.close();
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('store allow-list is shared by both engines', () => {
    assert.equal(isAllowedStoreKey('erp_items'), true);
    assert.equal(isAllowedStoreKey('erp_report_prefs_admin_dashboard'), true);
    assert.equal(isAllowedStoreKey('erp_report_prefs_../escape'), false);
    assert.equal(isAllowedStoreKey('erp_unknown'), false);
    assert.equal(isAllowedStoreKey(null), false);
});

test('scheduled backup names and pruning follow the engine file extension', () => {
    const dir = tempDir();
    try {
        const sqliteName = timestampName(new Date('2026-01-02T03:04:05Z'));
        assert.match(sqliteName, /^erp_backup_20260102_030405\.sqlite$/);

        const jsonName = timestampName(new Date('2026-01-02T03:04:05Z'), '.json');
        assert.match(jsonName, /^erp_backup_20260102_030405\.json$/);

        for (const name of [
            'erp_backup_20260101_000000.json',
            'erp_backup_20260102_000000.json',
            'erp_backup_20260103_000000.json',
            'erp_backup_20260104_000000.sqlite',
        ]) {
            fs.writeFileSync(path.join(dir, name), 'x');
        }

        assert.equal(pruneDirectory(dir, 2, '.json'), 1);
        const remaining = fs.readdirSync(dir).sort();
        assert.deepEqual(remaining, [
            'erp_backup_20260102_000000.json',
            'erp_backup_20260103_000000.json',
            'erp_backup_20260104_000000.sqlite',
        ]);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
