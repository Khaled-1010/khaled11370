import type { Role, User } from '../types.ts';

export interface ElectronDbStats {
    ok: boolean;
    engine: 'postgres';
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
        engine: 'postgres';
        journalMode: string;
    }>;
    loadAll: () => Promise<{
        ok: boolean;
        engine: 'postgres';
        dbPath: string;
        sizeBytes: number;
        stores: Record<string, unknown>;
        updatedAtByKey: Record<string, string>;
        revisionByKey: Record<string, number>;
        sessionContext?: {
            user: Omit<User, 'passwordHash'>;
            role: Role | null;
        };
    }>;
    getItem: (key: string) => Promise<{
        ok: boolean;
        found: boolean;
        value: unknown;
        updatedAt?: string;
        revision?: number;
    }>;
    setItem: (
        key: string,
        value: unknown
    ) => Promise<{ ok: boolean; key: string; updatedAt: string; recordCount: number; revision: number }>;
    setBatch: (
        entries: Record<string, unknown>,
        expectedRevisions?: Record<string, number>
    ) => Promise<{
        ok: boolean;
        code?: string;
        key?: string;
        count?: number;
        updatedAt?: string;
        revisions?: Record<string, number>;
        error?: string;
        details?: unknown;
        permanent?: boolean;
    }>;
    removeItem: (key: string, expectedRevision?: number) => Promise<{
        ok: boolean;
        key?: string;
        code?: string;
        error?: string;
        details?: unknown;
        permanent?: boolean;
    }>;
    migrateFromLegacy: (
        entries: Record<string, unknown>
    ) => Promise<{
        ok: boolean;
        importedCount: number;
        migratedAt?: string;
        code?: string;
        error?: string;
        details?: unknown;
        permanent?: boolean;
    }>;
    getStats: () => Promise<ElectronDbStats>;
    verifyIntegrity: () => Promise<{ ok: boolean; status: string }>;
    exportBackupFile: (suggestedName?: string) => Promise<{
        ok: boolean;
        canceled?: boolean;
        filePath?: string;
        fileName?: string;
        sizeBytes?: number;
    }>;
    importBackupFile: () => Promise<{
        ok: boolean;
        canceled?: boolean;
        importedKeys?: number;
        stores?: Record<string, unknown>;
        revisionByKey?: Record<string, number>;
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
