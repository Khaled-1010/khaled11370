'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createStorageEngine } = require('../db/storageEngine.cjs');
const { describeConnection, initPostgresDatabase } = require('../db/postgresEngine.cjs');
const { isAllowedStoreKey } = require('../db/storeKeys.cjs');
const { timestampName, pruneDirectory } = require('../utils/backupScheduler.cjs');
const { loadEnvFile, parseEnvContent } = require('../utils/envLoader.cjs');

function tempDir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'erp-storage-'));
}

async function withEnv(overrides, fn) {
    const saved = {};
    for (const key of Object.keys(overrides)) {
        saved[key] = process.env[key];
        if (overrides[key] === undefined) delete process.env[key];
        else process.env[key] = overrides[key];
    }
    try {
        return await fn();
    } finally {
        for (const [key, value] of Object.entries(saved)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    }
}

test('PostgreSQL is mandatory and legacy SQLite selection fails explicitly', async () => {
    await withEnv({ ERP_DB_BACKEND: 'sqlite' }, async () => {
        await assert.rejects(
            () => createStorageEngine(),
            /SQLite support has been removed/
        );
    });

    await withEnv({
        ERP_DB_BACKEND: undefined,
        DATABASE_URL: undefined,
        PGHOST: undefined,
        PGDATABASE: undefined,
        POSTGRES_DB: undefined,
        POSTGRES_USER: undefined,
        POSTGRES_PASSWORD: undefined,
    }, async () => {
        await assert.rejects(
            () => createStorageEngine({ connectAttempts: 1, retryDelayMs: 0 }),
            /PostgreSQL مطلوب لكن DATABASE_URL غير مضبوط/
        );
    });
});

test('connection descriptions never leak the database password', () => {
    const described = describeConnection('postgresql://erp:super-secret@db.internal:5433/erp');
    assert.match(described, /^postgres:\/\/erp@db\.internal:5433\/erp$/);
    assert.equal(described.includes('super-secret'), false);
});

test('store key validation rejects unknown and malformed keys', () => {
    assert.equal(isAllowedStoreKey('erp_items'), true);
    assert.equal(isAllowedStoreKey('erp_report_prefs_admin_dashboard'), true);
    assert.equal(isAllowedStoreKey('erp_report_prefs_../escape'), false);
    assert.equal(isAllowedStoreKey('erp_unknown'), false);
    assert.equal(isAllowedStoreKey(null), false);
});

test('PostgreSQL backup naming and pruning operate on JSON backups only', () => {
    const dir = tempDir();
    try {
        assert.match(timestampName(new Date('2026-01-02T03:04:05Z')), /^erp_backup_20260102_030405\.json$/);

        for (const name of [
            'erp_backup_20260101_000000.json',
            'erp_backup_20260102_000000.json',
            'erp_backup_20260103_000000.json',
            'erp_backup_20260104_000000.sqlite',
        ]) {
            fs.writeFileSync(path.join(dir, name), 'x');
        }

        assert.equal(pruneDirectory(dir, 2), 1);
        assert.deepEqual(fs.readdirSync(dir).sort(), [
            'erp_backup_20260102_000000.json',
            'erp_backup_20260103_000000.json',
            'erp_backup_20260104_000000.sqlite',
        ]);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('envLoader parses environment syntax and keeps explicitly supplied PostgreSQL settings', () => {
    const parsed = parseEnvContent(
        '\uFEFF# comment\nexport DATABASE_URL=postgresql://erp@127.0.0.1/erp\nPOSTGRES_PASSWORD="p@ss#word"\nEMPTY_VAL=\nINLINE=abc # trailing comment\n'
    );
    assert.equal(parsed.DATABASE_URL, 'postgresql://erp@127.0.0.1/erp');
    assert.equal(parsed.POSTGRES_PASSWORD, 'p@ss#word');
    assert.equal(parsed.EMPTY_VAL, '');
    assert.equal(parsed.INLINE, 'abc');

    const dir = tempDir();
    try {
        fs.writeFileSync(
            path.join(dir, '.env'),
            'SESSION_SECRET=from_file_secret\nPOSTGRES_DB=erp\nCUSTOM_KEY=loaded\n',
            'utf8'
        );

        const env = { NODE_ENV: 'development', DATABASE_URL: 'postgresql://provided/erp' };
        const result = loadEnvFile({ cwd: dir, env });
        assert.equal(result.loaded, true);
        assert.equal(env.DATABASE_URL, 'postgresql://provided/erp');
        assert.equal(env.CUSTOM_KEY, 'loaded');

        const testEnv = { NODE_ENV: 'test' };
        const testResult = loadEnvFile({ cwd: dir, env: testEnv });
        assert.equal(testResult.loaded, false);
        assert.equal(testEnv.CUSTOM_KEY, undefined);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('postgresEngine supports POSTGRES_* config and masks passwords in descriptions', async () => {
    await withEnv(
        {
            DATABASE_URL: undefined,
            PGHOST: undefined,
            PGPORT: undefined,
            PGDATABASE: undefined,
            PGUSER: undefined,
            POSTGRES_HOST: '127.0.0.1',
            POSTGRES_PORT: '59999',
            POSTGRES_USER: 'erp_user',
            POSTGRES_PASSWORD: 'secret-value',
            POSTGRES_DB: 'erp_db',
        },
        async () => {
            const desc = describeConnection('');
            assert.equal(desc, 'postgres://erp_user@127.0.0.1:59999/erp_db');
            assert.equal(desc.includes('secret-value'), false);

            await assert.rejects(
                () => initPostgresDatabase({ connectAttempts: 1, retryDelayMs: 0 }),
                /127\.0\.0\.1:59999\/erp_db/
            );
        }
    );
});

test('export filename resolution defaults to PostgreSQL JSON backups', async () => {
    const { resolveExportDownloadFilename } = await import('../utils/storageBridge.ts');
    assert.equal(
        resolveExportDownloadFilename('attachment; filename="erp_backup_12345.json"'),
        'erp_backup_12345.json'
    );
    assert.match(
        resolveExportDownloadFilename(null),
        /^erp_backup_\d{4}-\d{2}-\d{2}\.json$/
    );
});
