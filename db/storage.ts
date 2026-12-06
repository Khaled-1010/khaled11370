import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const storageEngine = require('./storageEngine.cjs') as {
    createStorageEngine: (options?: CreateStorageEngineOptions) => Promise<StorageEngine>;
    resolveBackendKind: () => StorageEngineKind;
};

export type StorageEngineKind = 'sqlite' | 'postgres';

export interface CreateStorageEngineOptions {
    dbPath?: string;
    connectionString?: string;
    ssl?: boolean | { rejectUnauthorized: boolean };
    maxConnections?: number;
    connectAttempts?: number;
}

export interface StorageItemResult {
    ok: boolean;
    found: boolean;
    value: unknown;
    updatedAt?: string;
    revision?: number;
}

export interface StorageLoadAllResult {
    ok: boolean;
    engine: string;
    dbPath: string;
    sizeBytes: number;
    stores: Record<string, unknown>;
    updatedAtByKey: Record<string, string>;
    revisionByKey: Record<string, number>;
}

export interface StorageStats {
    ok: boolean;
    engine: string;
    dbPath: string;
    sizeBytes: number;
    walSizeBytes: number;
    journalMode: string;
    integrityOk: boolean | null;
    integrityStatus: string;
    storeKeysCount: number;
    totalRows: number;
    storeCounts: Record<string, number>;
    lastUpdatedAt: string | null;
    migratedAt: string | null;
}

export interface StorageHealth {
    ok: boolean;
    engine: string;
    dbPath: string;
    sizeBytes: number;
    walSizeBytes: number;
}

export interface StorageBackupResult {
    ok: boolean;
    filePath: string;
    fileName: string;
    sizeBytes: number;
}

export interface EncryptedSecretStatus {
    configured: boolean;
    maskedHint: string;
    method: 'aes-256-gcm' | 'electron-safe-storage' | null;
    updatedAt: string | null;
}

export interface StorageEngine {
    kind: StorageEngineKind;
    dbPath: string;
    dataDir: string;
    backupFileExtension: '.sqlite' | '.json';
    isAllowedStoreKey: (key: string) => boolean;
    loadAll: () => Promise<StorageLoadAllResult>;
    getItem: (key: string) => Promise<StorageItemResult>;
    setItem: (
        key: string,
        value: unknown
    ) => Promise<{
        ok: boolean;
        key: string;
        updatedAt: string;
        recordCount: number;
        revision: number;
    }>;
    setBatch: (
        entries: Record<string, unknown>,
        expectedRevisions?: Record<string, number>
    ) => Promise<{ ok: boolean; count: number; updatedAt: string; revisions: Record<string, number> }>;
    removeItem: (key: string, expectedRevision?: number) => Promise<{ ok: boolean; key: string }>;
    migrateFromLegacy: (
        entries: Record<string, unknown>
    ) => Promise<{ ok: boolean; importedCount: number; migratedAt?: string }>;
    ping: () => Promise<boolean>;
    verifyIntegrity: () => Promise<{ ok: boolean; status: string }>;
    getStats: (options?: { skipIntegrity?: boolean }) => Promise<StorageStats>;
    health: () => Promise<StorageHealth>;
    backupToPath: (baseDir: string, rawFileName?: string) => Promise<StorageBackupResult>;
    importFromSqliteFile?: (
        sourceFilePath: string,
        allowedRootDir?: string
    ) => Promise<{ ok: boolean; importedKeys: number }>;
    importFromJsonFile?: (
        sourceFilePath: string,
        allowedRootDir?: string
    ) => Promise<{ ok: boolean; importedKeys: number }>;
    setEncryptedSecret: (
        name: 'gemini_api_key',
        plainValue: string,
        override?: {
            ciphertext: string;
            method: 'aes-256-gcm' | 'electron-safe-storage';
            maskedHint?: string;
        }
    ) => Promise<{
        ok: boolean;
        maskedHint: string;
        method: 'aes-256-gcm' | 'electron-safe-storage';
        updatedAt: string;
    }>;
    getEncryptedSecret: (
        name: 'gemini_api_key',
        customDecrypt?: (cipher: string) => string | null
    ) => Promise<string | null>;
    getEncryptedSecretStatus: (name: 'gemini_api_key') => Promise<EncryptedSecretStatus>;
    deleteEncryptedSecret: (name: 'gemini_api_key') => Promise<{ ok: boolean }>;
    importEncryptedSecretRecord?: (
        name: 'gemini_api_key',
        ciphertext: string,
        meta?: { method?: string; maskedHint?: string; updatedAt?: string }
    ) => Promise<{ ok: boolean }>;
    createSession: (sessionId: string, userId: string, expiresAt: number) => Promise<void>;
    isSessionActive: (sessionId: string, userId: string, expiresAt: number) => Promise<boolean>;
    revokeSession: (sessionId: string) => Promise<boolean>;
    close: () => Promise<void>;
}

export const ALLOWED_EXACT_KEYS: Set<string> = require('./storeKeys.cjs').ALLOWED_EXACT_KEYS;
export const isAllowedStoreKey: (key: string) => boolean = require('./storeKeys.cjs').isAllowedStoreKey;

export function resolveDefaultNodeDbPath(baseDir: string = process.cwd()): string {
    return path.resolve(baseDir, 'data', 'erp_database.sqlite');
}

export function createStorageEngine(
    options: CreateStorageEngineOptions = {}
): Promise<StorageEngine> {
    return storageEngine.createStorageEngine({
        ...options,
        dbPath: options.dbPath || resolveDefaultNodeDbPath(),
    });
}

export const resolveBackendKind = storageEngine.resolveBackendKind;
