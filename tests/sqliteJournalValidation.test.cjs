'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Database = require('better-sqlite3');
const { initSqliteDatabase } = require('../db/sqliteEngine.cjs');

function withTemporaryDatabase(run) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-ledger-validation-'));
    const engine = initSqliteDatabase(path.join(directory, 'test.sqlite'));
    try {
        run(engine);
    } finally {
        engine.checkpointAndClose();
        fs.rmSync(directory, { recursive: true, force: true });
    }
}

const accounts = [
    { id: 'cash', name: 'Cash' },
    { id: 'sales', name: 'Sales' },
];

const balancedEntry = {
    id: 'JE-0001',
    date: '2026-01-01',
    description: 'Balanced entry',
    lines: [
        { accountId: 'cash', debit: 12.5, credit: 0 },
        { accountId: 'sales', debit: 0, credit: 12.5 },
    ],
};

test('SQLite migrates existing stores and rejects stale revisions', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-revision-migration-'));
    const dbPath = path.join(directory, 'legacy.sqlite');
    const legacy = new Database(dbPath);
    legacy.exec(`
        CREATE TABLE erp_store (
            store_key TEXT PRIMARY KEY,
            payload TEXT NOT NULL,
            record_count INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL
        );
    `);
    legacy.prepare(
        'INSERT INTO erp_store (store_key, payload, record_count, updated_at) VALUES (?, ?, ?, ?)'
    ).run('erp_items', JSON.stringify([{ id: 'item-1', stock: {} }]), 1, new Date().toISOString());
    legacy.close();

    const engine = initSqliteDatabase(dbPath);
    try {
        const loaded = engine.loadAll();
        assert.equal(loaded.revisionByKey.erp_items, 1);
        const saved = engine.setBatch(
            { erp_items: [{ id: 'item-1', stock: {}, name: 'Updated' }] },
            { erp_items: 1 }
        );
        assert.equal(saved.revisions.erp_items, 2);
        assert.throws(
            () => engine.setBatch({ erp_items: [] }, { erp_items: 1 }),
            { code: 'STORE_REVISION_CONFLICT' }
        );
    } finally {
        engine.checkpointAndClose();
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

test('SQLite rejects unbalanced journal writes and keeps the previous value', () => {
    withTemporaryDatabase((engine) => {
        engine.setItem('erp_accounts', accounts);
        engine.setItem('erp_journal_entries', [balancedEntry]);

        assert.throws(
            () => engine.setItem('erp_journal_entries', [{
                ...balancedEntry,
                lines: [{ accountId: 'cash', debit: 10, credit: 0 }, { accountId: 'sales', debit: 0, credit: 9 }],
            }]),
            /إجمالي المدين لا يساوي/
        );
        assert.deepEqual(engine.getItem('erp_journal_entries').value, [balancedEntry]);
    });
});

test('SQLite validates batches and prevents removing accounts referenced by journal entries', () => {
    withTemporaryDatabase((engine) => {
        engine.setBatch({
            erp_accounts: accounts,
            erp_journal_entries: [balancedEntry],
        });

        assert.throws(
            () => engine.setBatch({ erp_accounts: [{ id: 'cash', name: 'Cash' }] }),
            /حساب غير موجود/
        );
        assert.deepEqual(engine.getItem('erp_accounts').value, accounts);
    });
});

test('legacy migration rejects invalid journals without partially importing data', () => {
    withTemporaryDatabase((engine) => {
        const invalidEntry = {
            ...balancedEntry,
            lines: [{ accountId: 'cash', debit: 10, credit: 0 }, { accountId: 'sales', debit: 0, credit: 9 }],
        };
        assert.throws(
            () => engine.migrateFromLegacy({
                erp_accounts: accounts,
                erp_journal_entries: [invalidEntry],
            }),
            /إجمالي المدين لا يساوي/
        );
        assert.equal(engine.getItem('erp_accounts').found, false);
        assert.equal(engine.getItem('erp_journal_entries').found, false);

        const migrated = engine.migrateFromLegacy({
            erp_accounts: accounts,
            erp_journal_entries: [balancedEntry],
        });
        assert.equal(migrated.importedCount, 2);
        assert.deepEqual(engine.getItem('erp_journal_entries').value, [balancedEntry]);
    });
});

test('SQLite backup restores data atomically and enforces the allowed import directory', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-ledger-backup-'));
    const source = initSqliteDatabase(path.join(directory, 'source.sqlite'));
    let restored;
    try {
        source.setBatch({
            erp_accounts: accounts,
            erp_journal_entries: [balancedEntry],
        });
        const backup = await source.backupToPath(directory, 'backup.sqlite');
        restored = initSqliteDatabase(path.join(directory, 'restored.sqlite'));

        assert.throws(
            () => restored.importFromSqliteFile(backup.filePath, path.join(directory, 'restricted')),
            /PATH_OUTSIDE_CONFINED_DIRECTORY/
        );
        const result = restored.importFromSqliteFile(backup.filePath, directory);
        assert.equal(result.ok, true);
        assert.deepEqual(restored.getItem('erp_accounts').value, accounts);
        assert.deepEqual(restored.getItem('erp_journal_entries').value, [balancedEntry]);
        assert.equal(restored.verifyIntegrity().ok, true);
    } finally {
        if (restored) restored.checkpointAndClose();
        source.checkpointAndClose();
        fs.rmSync(directory, { recursive: true, force: true });
    }
});
