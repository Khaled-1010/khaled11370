'use strict';

/**
 * Backend-agnostic storage engine facade.
 *
 * SQLite remains the default (desktop/Electron and small single-host LAN
 * installs). When DATABASE_URL is present — or ERP_DB_BACKEND=postgres — the
 * same asynchronous contract is served by the PostgreSQL engine. Every method
 * returns a Promise so the Express layer has one code path for both backends.
 */

const fs = require('node:fs');
const path = require('node:path');
const sqliteEngine = require('./sqliteEngine.cjs');
const { initPostgresDatabase } = require('./postgresEngine.cjs');

function safeFileSize(filePath) {
    try {
        return fs.statSync(filePath).size;
    } catch {
        return 0;
    }
}

function wrapSqlite(engine) {
    const call = (fn, ...args) => Promise.resolve().then(() => fn(...args));
    const dbPath = engine.dbPath;

    return {
        kind: 'sqlite',
        dbPath,
        dataDir: path.dirname(dbPath),
        backupFileExtension: '.sqlite',
        isAllowedStoreKey: engine.isAllowedStoreKey,
        loadAll: () => call(engine.loadAll),
        getItem: (key) => call(engine.getItem, key),
        setItem: (key, value) => call(engine.setItem, key, value),
        setBatch: (entries, expectedRevisions) => call(engine.setBatch, entries, expectedRevisions),
        removeItem: (key, expectedRevision) => call(engine.removeItem, key, expectedRevision),
        migrateFromLegacy: (entries) => call(engine.migrateFromLegacy, entries),
        ping: () => call(engine.ping),
        verifyIntegrity: () => call(engine.verifyIntegrity),
        getStats: (options) => call(engine.getStats, options),
        health: async () => {
            const ok = engine.ping();
            return {
                ok,
                engine: 'better-sqlite3',
                dbPath,
                sizeBytes: ok ? safeFileSize(dbPath) : 0,
                walSizeBytes: ok ? safeFileSize(`${dbPath}-wal`) : 0,
            };
        },
        backupToPath: (baseDir, rawFileName) => engine.backupToPath(baseDir, rawFileName),
        importFromSqliteFile: (sourceFilePath, allowedRootDir) =>
            call(engine.importFromSqliteFile, sourceFilePath, allowedRootDir),
        setEncryptedSecret: (name, plainValue, override) =>
            call(engine.setEncryptedSecret, name, plainValue, override),
        getEncryptedSecret: (name, customDecrypt) =>
            call(engine.getEncryptedSecret, name, customDecrypt),
        getEncryptedSecretStatus: (name) => call(engine.getEncryptedSecretStatus, name),
        deleteEncryptedSecret: (name) => call(engine.deleteEncryptedSecret, name),
        createSession: (sessionId, userId, expiresAt) =>
            call(engine.createSession, sessionId, userId, expiresAt),
        isSessionActive: (sessionId, userId, expiresAt) =>
            call(engine.isSessionActive, sessionId, userId, expiresAt),
        revokeSession: (sessionId) => call(engine.revokeSession, sessionId),
        close: () => call(engine.checkpointAndClose),
    };
}

function wrapPostgres(engine) {
    const fallbackDataDir = path.dirname(
        path.resolve(
            process.env.ERP_DB_PATH?.trim() ||
                path.join(process.cwd(), 'data', 'erp_database.sqlite')
        )
    );
    return {
        ...engine,
        kind: 'postgres',
        dataDir: path.resolve(process.env.ERP_DATA_DIR?.trim() || fallbackDataDir),
        backupFileExtension: '.json',
    };
}

function resolveBackendKind() {
    const configured = (process.env.ERP_DB_BACKEND || '').trim().toLowerCase();
    if (configured === 'postgres' || configured === 'postgresql' || configured === 'pg') {
        return 'postgres';
    }
    if (configured === 'sqlite' || configured === 'sqlite3') {
        return 'sqlite';
    }
    if (process.env.DATABASE_URL?.trim()) return 'postgres';
    return 'sqlite';
}

async function createStorageEngine(options = {}) {
    const kind = resolveBackendKind();
    if (kind === 'postgres') {
        const engine = await initPostgresDatabase({
            connectionString: options.connectionString || process.env.DATABASE_URL,
            ssl: options.ssl,
            maxConnections: options.maxConnections,
            connectAttempts: options.connectAttempts,
        });
        return wrapPostgres(engine);
    }

    const dbPath = path.resolve(options.dbPath || path.join(process.cwd(), 'data', 'erp_database.sqlite'));
    const engine = sqliteEngine.initSqliteDatabase(dbPath);
    return wrapSqlite(engine);
}

module.exports = {
    createStorageEngine,
    resolveBackendKind,
};
