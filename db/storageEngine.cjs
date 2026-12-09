'use strict';

/**
 * PostgreSQL-only storage facade shared by the Express server and Electron.
 */

const path = require('node:path');
const { initPostgresDatabase } = require('./postgresEngine.cjs');

async function createStorageEngine(options = {}) {
    const configuredBackend = String(process.env.ERP_DB_BACKEND || '').trim().toLowerCase();
    if (['sqlite', 'sqlite3'].includes(configuredBackend)) {
        throw new Error('SQLite support has been removed. Configure PostgreSQL using DATABASE_URL or POSTGRES_*.');
    }
    if (configuredBackend && !['postgres', 'postgresql', 'pg'].includes(configuredBackend)) {
        throw new Error(`Unsupported ERP_DB_BACKEND value: ${configuredBackend}. PostgreSQL is the only supported database.`);
    }

    const engine = await initPostgresDatabase({
        connectionString: options.connectionString,
        ssl: options.ssl,
        maxConnections: options.maxConnections,
        connectAttempts: options.connectAttempts,
        retryDelayMs: options.retryDelayMs,
    });

    return {
        ...engine,
        kind: 'postgres',
        dataDir: path.resolve(
            options.dataDir ||
                process.env.ERP_DATA_DIR?.trim() ||
                path.join(process.cwd(), 'data')
        ),
        backupFileExtension: '.json',
    };
}

module.exports = {
    createStorageEngine,
};
