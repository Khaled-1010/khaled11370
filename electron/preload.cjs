'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const CHANNELS = Object.freeze({
    PING: 'erp-db:ping',
    LOAD_ALL: 'erp-db:load-all',
    GET_ITEM: 'erp-db:get-item',
    SET_ITEM: 'erp-db:set-item',
    SET_BATCH: 'erp-db:set-batch',
    REMOVE_ITEM: 'erp-db:remove-item',
    MIGRATE_LEGACY: 'erp-db:migrate-legacy',
    STATS: 'erp-db:stats',
    VERIFY_INTEGRITY: 'erp-db:verify-integrity',
    EXPORT_BACKUP: 'erp-db:export-backup-file',
    IMPORT_BACKUP: 'erp-db:import-backup-file',
});

const AI_CHANNELS = Object.freeze({
    GET_STATUS: 'erp-ai:get-status',
    SAVE_KEY: 'erp-ai:save-key',
    DELETE_KEY: 'erp-ai:delete-key',
    TEST: 'erp-ai:test',
    GENERATE: 'erp-ai:generate',
});

const ALERT_CHANNELS = Object.freeze({
    REORDER_EMAIL: 'erp-alerts:reorder-email',
});

const AUTH_CHANNELS = Object.freeze({
    STATUS: 'erp-auth:status',
    SETUP_ADMIN: 'erp-auth:setup-admin',
    LOGIN: 'erp-auth:login',
    SWITCH_USER: 'erp-auth:switch-user',
    LOGOUT: 'erp-auth:logout',
});

contextBridge.exposeInMainWorld('electronAuth', Object.freeze({
    getStatus: () => ipcRenderer.invoke(AUTH_CHANNELS.STATUS),
    setupAdmin: (payload) => ipcRenderer.invoke(AUTH_CHANNELS.SETUP_ADMIN, payload),
    login: (username, password, rememberMe) =>
        ipcRenderer.invoke(AUTH_CHANNELS.LOGIN, { username, password, rememberMe: rememberMe === true }),
    switchUser: (targetUserId) => ipcRenderer.invoke(AUTH_CHANNELS.SWITCH_USER, targetUserId),
    logout: () => ipcRenderer.invoke(AUTH_CHANNELS.LOGOUT),
}));

contextBridge.exposeInMainWorld('electronStorage', Object.freeze({
    isElectron: true,
    platform: process.platform,
    ping: () => ipcRenderer.invoke(CHANNELS.PING),
    loadAll: () => ipcRenderer.invoke(CHANNELS.LOAD_ALL),
    getItem: (key) => {
        if (typeof key !== 'string' || !key.trim()) {
            return Promise.reject(new Error('INVALID_STORAGE_KEY'));
        }
        return ipcRenderer.invoke(CHANNELS.GET_ITEM, key);
    },
    setItem: (key, value) => {
        if (typeof key !== 'string' || !key.trim()) {
            return Promise.reject(new Error('INVALID_STORAGE_KEY'));
        }
        return ipcRenderer.invoke(CHANNELS.SET_ITEM, { key, value });
    },
    setBatch: (entries, expectedRevisions) => {
        if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
            return Promise.reject(new Error('INVALID_BATCH_PAYLOAD'));
        }
        if (
            expectedRevisions !== undefined &&
            (!expectedRevisions || typeof expectedRevisions !== 'object' || Array.isArray(expectedRevisions))
        ) {
            return Promise.reject(new Error('INVALID_STORE_REVISIONS'));
        }
        return ipcRenderer.invoke(CHANNELS.SET_BATCH, { entries, expectedRevisions });
    },
    removeItem: (key, expectedRevision) => {
        if (typeof key !== 'string' || !key.trim()) {
            return Promise.reject(new Error('INVALID_STORAGE_KEY'));
        }
        return ipcRenderer.invoke(CHANNELS.REMOVE_ITEM, { key, expectedRevision });
    },
    migrateFromLegacy: (entries) => {
        if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
            return Promise.resolve({ ok: true, importedCount: 0 });
        }
        return ipcRenderer.invoke(CHANNELS.MIGRATE_LEGACY, entries);
    },
    getStats: () => ipcRenderer.invoke(CHANNELS.STATS),
    verifyIntegrity: () => ipcRenderer.invoke(CHANNELS.VERIFY_INTEGRITY),
    exportBackupFile: (suggestedName) =>
        ipcRenderer.invoke(CHANNELS.EXPORT_BACKUP, typeof suggestedName === 'string' ? suggestedName : undefined),
    importBackupFile: () => ipcRenderer.invoke(CHANNELS.IMPORT_BACKUP),
}));

contextBridge.exposeInMainWorld('electronAi', Object.freeze({
    isElectron: true,
    getStatus: () => ipcRenderer.invoke(AI_CHANNELS.GET_STATUS),
    saveKey: (apiKey) => {
        if (typeof apiKey !== 'string' || !apiKey.trim()) {
            return Promise.reject(new Error('INVALID_API_KEY'));
        }
        return ipcRenderer.invoke(AI_CHANNELS.SAVE_KEY, apiKey);
    },
    deleteKey: () => ipcRenderer.invoke(AI_CHANNELS.DELETE_KEY),
    testConnection: (apiKey) =>
        ipcRenderer.invoke(AI_CHANNELS.TEST, typeof apiKey === 'string' && apiKey.trim() ? apiKey.trim() : undefined),
    generate: (prompt) => {
        if (typeof prompt !== 'string' || !prompt.trim()) {
            return Promise.reject(new Error('INVALID_PROMPT'));
        }
        return ipcRenderer.invoke(AI_CHANNELS.GENERATE, prompt);
    },
}));

contextBridge.exposeInMainWorld('electronAlerts', Object.freeze({
    isElectron: true,
    sendReorderEmail: (payload) => {
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
            return Promise.reject(new Error('INVALID_ALERT_PAYLOAD'));
        }
        return ipcRenderer.invoke(ALERT_CHANNELS.REORDER_EMAIL, payload);
    },
}));
