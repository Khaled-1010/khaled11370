import type { Role, User } from '../types.ts';

export interface ElectronDbStats {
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

export interface ElectronAuthBridge {
    getStatus: () => Promise<{
        ok: boolean;
        authenticated: boolean;
        activeUserId?: string;
        activeUser?: Omit<User, 'passwordHash'>;
        activeRole?: Role;
        requiresSetup: boolean;
    }>;
    setupAdmin: (payload: { name: string; username: string; password: string; rememberMe?: boolean }) => Promise<{
        ok: boolean;
        user: Omit<User, 'passwordHash'>;
    }>;
    login: (username: string, password: string, rememberMe?: boolean) => Promise<{
        ok: boolean;
        user: Omit<User, 'passwordHash'>;
    }>;
    switchUser: (targetUserId: string) => Promise<{ ok: boolean; userId: string; switchedBy: string }>;
    logout: () => Promise<{ ok: boolean }>;
}

export interface ElectronStorageBridge {
    isElectron: boolean;
    platform: string;
    ping: () => Promise<{
        ok: boolean;
        engine: 'better-sqlite3';
        journalMode: string;
    }>;
    loadAll: () => Promise<{
        ok: boolean;
        engine: 'better-sqlite3';
        dbPath: string;
        sizeBytes: number;
        stores: Record<string, unknown>;
        updatedAtByKey: Record<string, string>;
        sessionContext?: {
            user: Omit<User, 'passwordHash'>;
            role: Role | null;
        };
    }>;
    getItem: (key: string) => Promise<{ ok: boolean; found: boolean; value: unknown; updatedAt?: string }>;
    setItem: (
        key: string,
        value: unknown
    ) => Promise<{ ok: boolean; key: string; updatedAt: string; recordCount: number }>;
    setBatch: (entries: Record<string, unknown>) => Promise<{ ok: boolean; count: number; updatedAt: string }>;
    removeItem: (key: string) => Promise<{ ok: boolean; key: string }>;
    migrateFromLegacy: (
        entries: Record<string, unknown>
    ) => Promise<{ ok: boolean; importedCount: number; migratedAt?: string }>;
    getStats: () => Promise<ElectronDbStats>;
    verifyIntegrity: () => Promise<{ ok: boolean; status: string }>;
    exportSqliteFile: (suggestedName?: string) => Promise<{
        ok: boolean;
        canceled?: boolean;
        filePath?: string;
        fileName?: string;
        sizeBytes?: number;
    }>;
    importSqliteFile: () => Promise<{
        ok: boolean;
        canceled?: boolean;
        importedKeys?: number;
        stores?: Record<string, unknown>;
        fileName?: string;
    }>;
}

export interface ElectronAiStatus {
    ok: boolean;
    model: string;
    keySource: 'encrypted-settings' | 'env' | 'none';
    encryptedKeyConfigured: boolean;
    decryptionFailed?: boolean;
    maskedHint: string;
    encryptionMethod: 'aes-256-gcm' | 'electron-safe-storage' | null;
    updatedAt: string | null;
    envConfigured: boolean;
    analysisEnabled?: boolean;
}

export interface ElectronAiBridge {
    isElectron: boolean;
    getStatus: () => Promise<ElectronAiStatus>;
    saveKey: (apiKey: string) => Promise<ElectronAiStatus>;
    deleteKey: () => Promise<ElectronAiStatus>;
    testConnection: (apiKey?: string) => Promise<{
        ok: boolean;
        model: string;
        keySource: 'encrypted-settings' | 'env' | 'unsaved-input';
        reply: string;
        latencyMs?: number;
    }>;
    generate: (prompt: string) => Promise<{ text: string }>;
}

export interface ElectronAlertsBridge {
    isElectron: boolean;
    sendReorderEmail: (payload: {
        managerEmail: string;
        managerName?: string;
        companyName: string;
        currencySymbol: string;
        alertItems: Array<{
            id: string;
            name: string;
            sku: string;
            currentStock: number;
            reorderPoint: number;
            suggestedQty: number;
            unitCost: number;
            lowestWarehouseName?: string;
        }>;
        isTest?: boolean;
    }) => Promise<{
        ok: boolean;
        deliveryMode: 'smtp' | 'preview';
        recipient: string;
        subject: string;
        textBody?: string;
        mailtoUrl?: string;
        messageId?: string;
        sentAt: string;
    }>;
}

declare global {
    interface Window {
        electronAuth?: ElectronAuthBridge;
        electronStorage?: ElectronStorageBridge;
        electronAi?: ElectronAiBridge;
        electronAlerts?: ElectronAlertsBridge;
    }
}

export {};
