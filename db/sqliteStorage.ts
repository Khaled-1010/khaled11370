import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const sqliteEngine = require('./sqliteEngine.cjs') as {
    ALLOWED_EXACT_KEYS: Set<string>;
    isAllowedStoreKey: (key: string) => boolean;
    initSqliteDatabase: (dbFilePath: string) => SqliteStorageEngine;
};

export interface SqliteDbStats {
    ok: boolean;
    engine: 'better-sqlite3';
    dbPath: string;
    sizeBytes: number;
    walSizeBytes: number;
    journalMode: string;
    integrityOk: boolean;
    integrityStatus: string;
    storeKeysCount: number;
    totalRows: number;
    storeCounts: Record<string, number>;
    lastUpdatedAt: string | null;
    migratedAt: string | null;
}

export interface SqliteLoadAllResult {
    ok: boolean;
    engine: 'better-sqlite3';
    dbPath: string;
    sizeBytes: number;
    stores: Record<string, unknown>;
    updatedAtByKey: Record<string, string>;
}

export interface EncryptedSecretStatus {
    configured: boolean;
    maskedHint: string;
    method: 'aes-256-gcm' | 'electron-safe-storage' | null;
    updatedAt: string | null;
}

export interface SqliteStorageEngine {
    dbPath: string;
    isAllowedStoreKey: (key: string) => boolean;
    loadAll: () => SqliteLoadAllResult;
    getItem: (key: string) => { ok: boolean; found: boolean; value: unknown; updatedAt?: string };
    setItem: (key: string, value: unknown) => { ok: boolean; key: string; updatedAt: string; recordCount: number };
    setBatch: (entries: Record<string, unknown>) => { ok: boolean; count: number; updatedAt: string };
    removeItem: (key: string) => { ok: boolean; key: string };
    migrateFromLegacy: (entries: Record<string, unknown>) => { ok: boolean; importedCount: number; migratedAt?: string };
    verifyIntegrity: () => { ok: boolean; status: string };
    getStats: () => SqliteDbStats;
    backupToPath: (
        baseDir: string,
        rawFileName?: string
    ) => Promise<{ ok: boolean; filePath: string; fileName: string; sizeBytes: number }>;
    importFromSqliteFile: (sourceFilePath: string, allowedRootDir?: string) => { ok: boolean; importedKeys: number };
    setEncryptedSecret: (
        name: 'gemini_api_key',
        plainValue: string,
        override?: { ciphertext: string; method: 'aes-256-gcm' | 'electron-safe-storage'; maskedHint?: string }
    ) => { ok: boolean; maskedHint: string; method: 'aes-256-gcm' | 'electron-safe-storage'; updatedAt: string };
    getEncryptedSecret: (name: 'gemini_api_key', customDecrypt?: (cipher: string) => string | null) => string | null;
    getEncryptedSecretStatus: (name: 'gemini_api_key') => EncryptedSecretStatus;
    deleteEncryptedSecret: (name: 'gemini_api_key') => { ok: boolean };
    checkpointAndClose: () => void;
}

export const ALLOWED_EXACT_KEYS = sqliteEngine.ALLOWED_EXACT_KEYS;
export const isAllowedStoreKey = sqliteEngine.isAllowedStoreKey;

export function resolveDefaultNodeDbPath(baseDir: string = process.cwd()): string {
    return path.resolve(baseDir, 'data', 'erp_database.sqlite');
}

export function createNodeSqliteStorage(dbFilePath?: string): SqliteStorageEngine {
    return sqliteEngine.initSqliteDatabase(dbFilePath || resolveDefaultNodeDbPath());
}
