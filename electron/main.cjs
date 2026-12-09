'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { app, BrowserWindow, Menu, dialog, ipcMain, safeStorage } = require('electron');
const { autoUpdater } = require('electron-updater');
const { fileURLToPath } = require('node:url');
const { GoogleGenAI } = require('@google/genai');
const { createStorageEngine } = require('../db/storageEngine.cjs');
const { parseEnvContent } = require('../utils/envLoader.cjs');

function loadDesktopEnv() {
    const explicit = typeof process.env.ERP_ENV_FILE === 'string' ? process.env.ERP_ENV_FILE.trim() : '';
    const candidates = [];
    if (explicit) candidates.push(explicit);

    // Packaged/portable installs: allow placing .env next to the executable.
    if (process.env.PORTABLE_EXECUTABLE_DIR) {
        candidates.push(path.join(process.env.PORTABLE_EXECUTABLE_DIR, '.env'));
    }
    try {
        const exeDir = path.dirname(process.execPath || '');
        if (exeDir) candidates.push(path.join(exeDir, '.env'));
    } catch { /* ignore */ }

    // Per-user config location (works for installed NSIS builds).
    let userDataDir = '';
    try {
        userDataDir = app.getPath('userData');
        if (userDataDir) candidates.push(path.join(userDataDir, '.env'));
    } catch { /* ignore */ }

    // Development / source checkout.
    candidates.push(path.join(__dirname, '..', '.env'));
    candidates.push(path.join(__dirname, '..', '.env.local'));

    const loaded = [];
    const seen = new Set();
    for (const filePath of candidates) {
        if (!filePath) continue;
        const resolved = path.resolve(filePath);
        if (seen.has(resolved) || !fs.existsSync(resolved)) continue;
        seen.add(resolved);
        try {
            const content = fs.readFileSync(resolved, 'utf8');
            const entries = parseEnvContent(content);
            for (const [key, value] of Object.entries(entries)) {
                // Existing process env wins; file fills missing values only.
                if (Object.prototype.hasOwnProperty.call(process.env, key)) continue;
                process.env[key] = value;
            }
            loaded.push(resolved);
        } catch { /* ignore malformed env file */ }
    }
    return { loaded, userDataDir };
}

const desktopEnvLoad = loadDesktopEnv();
const { sendOrPreviewReorderEmail } = require('../utils/reorderEmailService.cjs');
const {
    formatGeminiErrorMessage,
    maskGeminiApiKey,
    resolveGeminiKeyStatus,
    validateGeminiApiKeyFormat,
} = require('../utils/aiKeyHelpers.cjs');
const {
    clearRememberedSession,
    credentialFingerprint,
    readRememberedSession,
    saveRememberedSession,
} = require('./rememberedSession.cjs');
const { supportsAutomaticUpdates } = require('./updateConfig.cjs');

const GEMINI_MODEL = 'gemini-4-hydrogen';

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

const DEFAULT_ADMIN_USER = {
    id: 'user_1',
    name: 'مدير النظام',
    username: 'admin',
    roleId: 'admin',
    isActive: true,
};
const DEFAULT_ADMIN_ROLE = {
    id: 'admin',
    permissions: [
        'view_dashboard', 'manage_items', 'view_item_costs', 'manage_warehouses', 'manage_transactions',
        'perform_stocktaking', 'manage_purchases', 'manage_sales', 'manage_accounts', 'manage_vouchers',
        'view_reports', 'manage_users', 'manage_barcode', 'manage_backup', 'manage_settings',
    ],
};
const PASSWORD_HASH_ITERATIONS = 310000;
const LOGIN_ATTEMPT_LIMIT = 8;
const LOGIN_ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const LOCKOUT_THRESHOLD = 5;
const LOCKOUT_DURATION_MS = 30 * 60 * 1000; // 30 دقيقة
const STORE_PERMISSIONS = Object.freeze({
    erp_items: ['manage_items'],
    erp_warehouses: ['manage_warehouses'],
    erp_transactions: ['manage_transactions'],
    erp_stocktaking_drafts: ['perform_stocktaking'],
    erp_suppliers: ['manage_purchases'],
    erp_purchase_invoices: ['manage_purchases'],
    erp_customers: ['manage_sales'],
    erp_sales_invoices: ['manage_sales'],
    erp_accounts: ['manage_accounts'],
    erp_journal_entries: ['manage_accounts'],
    erp_vouchers: ['manage_vouchers'],
    erp_users: ['manage_users'],
    erp_roles: ['manage_users'],
    erp_settings: ['manage_settings'],
    erp_printer_profiles: ['manage_settings'],
    erp_printed_documents: ['view_dashboard'],
    erp_audit_logs: ['manage_users'],
    erp_backup_snapshots: ['manage_backup'],
    erp_last_backup_at: ['manage_backup'],
    erp_email_alert_sent_log: ['view_dashboard'],
    erp_read_notifications: ['view_dashboard'],
});
const SESSION_ONLY_KEYS = new Set(['erp_auth', 'erp_current_user_id', 'erp_active_report_user_id']);
const REMEMBERED_SESSION_FILE = path.join(app.getPath('userData'), 'remembered-session.bin');

function resolveAppEntry() {
    const distIndex = path.resolve(__dirname, '..', 'dist', 'index.html');
    const envDevUrl = typeof process.env.ELECTRON_DEV_URL === 'string' ? process.env.ELECTRON_DEV_URL.trim() : '';
    const hasDist = fs.existsSync(distIndex);
    const devUrl = envDevUrl || (!hasDist ? `http://127.0.0.1:${Number(process.env.PORT) || 3000}` : '');

    const allowedOrigins = new Set();
    if (devUrl) {
        try {
            const parsed = new URL(devUrl);
            if (parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')) {
                const portSuffix = parsed.port ? `:${parsed.port}` : '';
                allowedOrigins.add(`http://localhost${portSuffix}`);
                allowedOrigins.add(`http://127.0.0.1${portSuffix}`);
            } else {
                allowedOrigins.add(parsed.origin);
            }
        } catch {
            // Invalid dev URL ignored safely
        }
    }

    return { distIndex, devUrl, allowedOrigins };
}

let appEntryCache = null;
function getAppEntry() {
    if (!appEntryCache) {
        appEntryCache = resolveAppEntry();
    }
    return appEntryCache;
}

function isTrustedTargetUrl(parsed) {
    if (!parsed) return false;
    const { allowedOrigins, distIndex } = getAppEntry();
    if (parsed.protocol === 'file:') {
        try {
            return path.resolve(fileURLToPath(parsed)) === path.resolve(distIndex);
        } catch {
            return false;
        }
    }
    return allowedOrigins.has(parsed.origin);
}

function isLoginRateLimited(username) {
    const attempt = loginAttempts.get(username);
    if (!attempt) return false;
    if (attempt.resetAt <= Date.now()) {
        loginAttempts.delete(username);
        return false;
    }
    return attempt.count >= LOGIN_ATTEMPT_LIMIT;
}

function recordFailedLogin(username) {
    const now = Date.now();
    for (const [key, attempt] of loginAttempts) {
        if (attempt.resetAt <= now) loginAttempts.delete(key);
    }
    const current = loginAttempts.get(username);
    if (!current || current.resetAt <= now) {
        loginAttempts.set(username, { count: 1, resetAt: now + LOGIN_ATTEMPT_WINDOW_MS });
    } else {
        current.count += 1;
    }
}

function isAccountLocked(user) {
    if (!user) return { locked: false };
    if (!user.lockedUntil) return { locked: false };
    const lockTime = new Date(user.lockedUntil).getTime();
    if (isNaN(lockTime)) return { locked: false };
    if (Date.now() >= lockTime) {
        return { locked: false, lockedUntil: null };
    }
    return { locked: true, lockedUntil: user.lockedUntil };
}

async function recordFailedLoginToDb(username) {
    const engine = getDbEngine();
    const stored = await engine.getItem('erp_users');
    if (!stored.found || !Array.isArray(stored.value)) return;
    const users = stored.value;
    const matched = users.find((u) => (u.username || u.id).trim().toLowerCase() === username.trim().toLowerCase());
    if (!matched) return;
    const attempts = Number(matched.failedLoginAttempts || 0) + 1;
    const now = Date.now();
    let lockedUntil = null;
    if (attempts >= LOCKOUT_THRESHOLD) {
        lockedUntil = new Date(now + LOCKOUT_DURATION_MS).toISOString();
    }
    const updatedUsers = users.map((u) => {
        if (u.id === matched.id || (u.username && u.username.toLowerCase() === matched.username?.toLowerCase())) {
            return { ...u, failedLoginAttempts: attempts, lockedUntil };
        }
        return u;
    });
    await engine.setItem('erp_users', updatedUsers);
}

async function resetFailedLoginAttempts(userId) {
    const engine = getDbEngine();
    const stored = await engine.getItem('erp_users');
    if (!stored.found || !Array.isArray(stored.value)) return;
    const users = stored.value;
    const updatedUsers = users.map((u) => {
        if (u.id === userId) {
            return { ...u, failedLoginAttempts: 0, lockedUntil: null };
        }
        return u;
    });
    await engine.setItem('erp_users', updatedUsers);
}

let mainWindow = null;
let dbEngine = null;
let authSessionUserId = null;
const loginAttempts = new Map();

function getDbEngine() {
    if (!dbEngine) throw new Error('STORAGE_ENGINE_NOT_INITIALIZED');
    return dbEngine;
}

async function initializeDbEngine() {
    const userDataDir = app.getPath('userData');
    dbEngine = await createStorageEngine({ dataDir: path.resolve(userDataDir, 'data') });
    console.log(`[db] backend=postgres target=${dbEngine.dbPath}`);
}

function updateRememberedSession(user, rememberMe) {
    if (rememberMe) {
        saveRememberedSession({
            filePath: REMEMBERED_SESSION_FILE,
            safeStorage,
            user,
        });
    } else {
        clearRememberedSession(REMEMBERED_SESSION_FILE);
    }
}

async function restoreRememberedSession() {
    const remembered = readRememberedSession({
        filePath: REMEMBERED_SESSION_FILE,
        safeStorage,
    });
    if (!remembered) return;

    const users = await getAuthUsers();
    const user = users.find((entry) => entry.id === remembered.userId && entry.isActive !== false);
    if (!user?.passwordHash || credentialFingerprint(user.passwordHash) !== remembered.credentialFingerprint) {
        clearRememberedSession(REMEMBERED_SESSION_FILE);
        return;
    }
    authSessionUserId = user.id;
}

async function getAuthUsers() {
    const stored = await getDbEngine().getItem('erp_users');
    return stored.found && Array.isArray(stored.value) && stored.value.length > 0
        ? stored.value
        : [DEFAULT_ADMIN_USER];
}

async function getAuthRoles() {
    const stored = await getDbEngine().getItem('erp_roles');
    return stored.found && Array.isArray(stored.value) && stored.value.length > 0
        ? stored.value
        : [DEFAULT_ADMIN_ROLE];
}

async function getAuthRoleForUser(user) {
    const roles = await getAuthRoles();
    return roles.find((entry) => entry.id === user?.roleId) || null;
}

function withoutPasswordHash(user) {
    if (!user) return undefined;
    const { passwordHash, ...safeUser } = user;
    return safeUser;
}

async function hasPermission(user, permission) {
    if (!user || user.isActive === false) return false;
    const roles = await getAuthRoles();
    const role = roles.find((entry) => entry.id === user.roleId);
    const permissions = new Set(role && Array.isArray(role.permissions) ? role.permissions : []);
    for (const permission of Array.isArray(user.extraPermissions) ? user.extraPermissions : []) {
        permissions.add(permission);
    }
    for (const permission of Array.isArray(user.revokedPermissions) ? user.revokedPermissions : []) {
        permissions.delete(permission);
    }
    return permissions.has(permission);
}

async function hasAnyPermission(user, permissions) {
    for (const permission of permissions) {
        if (await hasPermission(user, permission)) return true;
    }
    return false;
}

async function getActiveAuthUser() {
    if (!authSessionUserId) return null;
    const users = await getAuthUsers();
    const user = users.find((entry) => entry.id === authSessionUserId);
    if (!user || user.isActive === false) {
        authSessionUserId = null;
        return null;
    }
    return user;
}

async function assertAuthenticated(event) {
    assertTrustedSender(event);
    const user = await getActiveAuthUser();
    if (!user) throw new Error('AUTHENTICATION_REQUIRED');
    return user;
}

async function assertPermission(event, permissions) {
    const user = await assertAuthenticated(event);
    if (!(await hasAnyPermission(user, permissions))) throw new Error('PERMISSION_DENIED');
    return user;
}

function isSecuritySensitiveStoreKey(key) {
    return key === 'erp_users' || key === 'erp_roles' || key === 'erp_audit_logs';
}

async function preservePasswordHashes(key, value) {
    if (key !== 'erp_users' || !Array.isArray(value)) return value;
    const stored = await getDbEngine().getItem('erp_users');
    const existing = stored.found && Array.isArray(stored.value) ? stored.value : [];
    return value.map((entry) => {
        if (!entry || typeof entry !== 'object') return entry;
        if (typeof entry.passwordHash === 'string' && entry.passwordHash) return entry;
        const match = existing.find(
            (candidate) =>
                candidate &&
                (candidate.id === entry.id ||
                    (typeof entry.username === 'string' && candidate.username === entry.username))
        );
        return match?.passwordHash ? { ...entry, passwordHash: match.passwordHash } : entry;
    });
}

async function canAccessStore(user, key) {
    if (SESSION_ONLY_KEYS.has(key)) return true;
    if (isSecuritySensitiveStoreKey(key)) return hasPermission(user, 'manage_users');
    const required = STORE_PERMISSIONS[key];
    if (!required) {
        const prefsUserId = /^erp_report_prefs_([a-zA-Z0-9_-]{1,64})$/.exec(key)?.[1];
        return Boolean(prefsUserId && (prefsUserId === user.id || await hasPermission(user, 'manage_users')));
    }
    return hasAnyPermission(user, [...required, 'manage_backup']);
}

async function canReadStore(user, key) {
    if (key === 'erp_settings' || key === 'erp_printer_profiles' || key === 'erp_printed_documents') return true;
    if (key === 'erp_items') {
        return hasAnyPermission(user, [
            'manage_items', 'manage_transactions', 'perform_stocktaking', 'manage_sales', 'manage_purchases',
        ]);
    }
    if (key === 'erp_warehouses') {
        return hasAnyPermission(user, [
            'manage_warehouses', 'manage_transactions', 'perform_stocktaking', 'manage_items',
            'manage_sales', 'manage_purchases',
        ]);
    }
    return canAccessStore(user, key);
}

async function redactStoreValue(user, key, value) {
    if (key === 'erp_users' && Array.isArray(value)) {
        return value.map((entry) => {
            if (!entry || typeof entry !== 'object') return entry;
            const { passwordHash, ...safeUser } = entry;
            return safeUser;
        });
    }
    if (key !== 'erp_items' || await hasPermission(user, 'view_item_costs')) {
        return value;
    }
    if (!Array.isArray(value)) return value;
    return value.map((item) => {
        if (!item || typeof item !== 'object') return item;
        const { purchasePrice, ...visibleItem } = item;
        return visibleItem;
    });
}

async function canWriteStore(user, key, value) {
    if (key === 'erp_audit_logs') {
        if (!Array.isArray(value) || !(await hasPermission(user, 'view_dashboard'))) return false;
        if (!(await hasPermission(user, 'manage_users'))) {
            return value.every((entry) => entry && typeof entry === 'object' && typeof entry.id === 'string');
        }
        const stored = await getDbEngine().getItem(key);
        const previous = stored.found && Array.isArray(stored.value) ? stored.value : [];
        for (let added = 1; added <= Math.min(250, value.length); added += 1) {
            const retained = previous.slice(0, Math.max(0, previous.length - added));
            const prefixLength = Math.min(added, value.length);
            if (value.length !== Math.min(250, previous.length + added)) continue;
            const suffix = value.slice(prefixLength);
            if (JSON.stringify(suffix) === JSON.stringify(retained)) return true;
        }
        return false;
    }
    if (key === 'erp_auth') return value === 'true';
    if (key === 'erp_current_user_id' || key === 'erp_active_report_user_id') {
        return value === user.id;
    }
    return canAccessStore(user, key);
}

async function mergeAuditLogAppend(user, incoming) {
    if (await hasPermission(user, 'manage_users')) return incoming;
    const stored = await getDbEngine().getItem('erp_audit_logs');
    const previous = stored.found && Array.isArray(stored.value) ? stored.value : [];
    const previousIds = new Set(previous.map((entry) => entry?.id).filter(Boolean));
    const appended = incoming.filter((entry) => !previousIds.has(entry.id));
    return [...appended, ...previous].slice(0, 250);
}

async function filterAuthorizedStores(user, stores) {
    const filtered = {};
    for (const [key, value] of Object.entries(stores)) {
        if (await canReadStore(user, key)) {
            filtered[key] = await redactStoreValue(user, key, value);
        }
    }
    return filtered;
}

function derivePasswordHash(password, saltHex, iterations = PASSWORD_HASH_ITERATIONS) {
    const hash = crypto.pbkdf2Sync(password, Buffer.from(saltHex, 'hex'), iterations, 32, 'sha256');
    return `erp_v2$${iterations}$${saltHex}$${hash.toString('hex')}`;
}

function verifyPasswordHash(password, storedHash) {
    if (typeof storedHash !== 'string') return { valid: false, needsUpgrade: false };
    const parts = storedHash.split('$');
    if (parts[0] === 'erp_v1' && parts.length === 3 && /^[a-fA-F0-9]{32}$/.test(parts[1])) {
        const actual = crypto.createHash('sha256').update(`${parts[1]}:${password}`, 'utf8').digest();
        const expected = Buffer.from(parts[2], 'hex');
        return {
            valid: expected.length === actual.length && crypto.timingSafeEqual(actual, expected),
            needsUpgrade: true,
        };
    }
    if (parts[0] !== 'erp_v2' || parts.length !== 4) return { valid: false, needsUpgrade: false };
    const iterations = Number(parts[1]);
    if (!Number.isInteger(iterations) || iterations < 100000 || iterations > 1000000) {
        return { valid: false, needsUpgrade: false };
    }
    if (!/^[a-fA-F0-9]{32}$/.test(parts[2]) || !/^[a-fA-F0-9]{64}$/.test(parts[3])) {
        return { valid: false, needsUpgrade: false };
    }
    const actual = crypto.pbkdf2Sync(password, Buffer.from(parts[2], 'hex'), iterations, 32, 'sha256');
    const expected = Buffer.from(parts[3], 'hex');
    return {
        valid: crypto.timingSafeEqual(actual, expected),
        needsUpgrade: false,
    };
}

function decryptWithSafeStorage(payload) {
    if (typeof payload !== 'string' || !payload.startsWith('safe_v1:')) return null;
    if (!safeStorage || !safeStorage.isEncryptionAvailable()) return null;
    try {
        const buf = Buffer.from(payload.slice(8), 'base64');
        return safeStorage.decryptString(buf);
    } catch {
        return null;
    }
}

async function isElectronAiAnalysisEnabled() {
    const stored = await getDbEngine().getItem('erp_settings');
    if (
        stored.found &&
        stored.value &&
        typeof stored.value === 'object' &&
        stored.value.aiAnalysisEnabled === false
    ) {
        return false;
    }
    return true;
}

async function resolveElectronGeminiKeyInfo() {
    const engine = getDbEngine();
    const encryptedKey = await engine.getEncryptedSecret('gemini_api_key', decryptWithSafeStorage);
    const secretStatus = await engine.getEncryptedSecretStatus('gemini_api_key');
    return resolveGeminiKeyStatus({
        encryptedKey,
        secretStatus,
        rawEnv: process.env.GEMINI_API_KEY,
    });
}

async function buildElectronAiStatusPayload() {
    const info = await resolveElectronGeminiKeyInfo();
    return {
        ok: true,
        model: GEMINI_MODEL,
        keySource: info.keySource,
        encryptedKeyConfigured: info.encryptedKeyConfigured,
        decryptionFailed: info.decryptionFailed,
        maskedHint: info.maskedHint,
        encryptionMethod: info.encryptionMethod,
        updatedAt: info.updatedAt,
        envConfigured: info.envConfigured,
        analysisEnabled: await isElectronAiAnalysisEnabled(),
    };
}

async function createElectronGenAIClient(overrideApiKey) {
    if (typeof overrideApiKey === 'string' && overrideApiKey.trim()) {
        const validation = validateGeminiApiKeyFormat(overrideApiKey);
        if (!validation.ok) {
            throw new Error(validation.error);
        }
        return {
            keySource: 'unsaved-input',
            client: new GoogleGenAI({
                apiKey: validation.apiKey,
                httpOptions: {
                    headers: {
                        'User-Agent': 'aistudio-build',
                    },
                },
            }),
        };
    }

    const info = await resolveElectronGeminiKeyInfo();
    if (!info.apiKey || info.keySource === 'none') {
        throw new Error(
            info.decryptionFailed
                ? 'تعذر فك تشفير مفتاح Gemini API المحفوظ في البيئة الحالية. يرجى إعادة إدخال المفتاح وحفظه من الإعدادات.'
                : 'مفتاح Gemini API غير مضبوط. يرجى إضافته في الإعدادات > الذكاء الاصطناعي.'
        );
    }
    return {
        keySource: info.keySource,
        client: new GoogleGenAI({
            apiKey: info.apiKey,
            httpOptions: {
                headers: {
                    'User-Agent': 'aistudio-build',
                },
            },
        }),
    };
}

function assertTrustedSender(event) {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
        throw new Error('UNAUTHORIZED_IPC_SENDER');
    }
    const senderUrl = event.senderFrame?.url || '';
    if (!senderUrl) {
        throw new Error('MISSING_SENDER_FRAME_URL');
    }
    let parsed;
    try {
        parsed = new URL(senderUrl);
    } catch {
        throw new Error('INVALID_SENDER_URL');
    }
    if (!isTrustedTargetUrl(parsed)) {
        throw new Error('UNTRUSTED_IPC_ORIGIN');
    }
}

function registerSecureIpcHandlers() {
    ipcMain.handle(AUTH_CHANNELS.STATUS, async (event) => {
        assertTrustedSender(event);
        const users = await getAuthUsers();
        const user = await getActiveAuthUser();
        const role = await getAuthRoleForUser(user);
        const requiresSetup = !users.some((entry) => Boolean(entry.passwordHash));
        return {
            ok: true,
            authenticated: Boolean(user),
            activeUserId: user?.id,
            activeUser: withoutPasswordHash(user),
            activeRole: role || undefined,
            requiresSetup,
        };
    });

    ipcMain.handle(AUTH_CHANNELS.SETUP_ADMIN, async (event, payload) => {
        assertTrustedSender(event);
        const users = await getAuthUsers();
        if (users.some((entry) => Boolean(entry.passwordHash))) {
            throw new Error('INITIAL_SETUP_ALREADY_COMPLETED');
        }
        const name = typeof payload?.name === 'string' ? payload.name.trim() : '';
        const username = typeof payload?.username === 'string'
            ? payload.username.trim().replace(/\s+/g, '_').toLowerCase()
            : '';
        const password = typeof payload?.password === 'string' ? payload.password : '';
        const rememberMe = payload?.rememberMe === true;
        if (name.length < 2 || name.length > 100) throw new Error('INVALID_ACCOUNT_NAME');
        if (!/^[a-zA-Z0-9._-]{3,64}$/.test(username)) throw new Error('INVALID_USERNAME');
        if (password.length < 12 || password.length > 256) throw new Error('PASSWORD_POLICY_FAILED');
        const admin = users.find((entry) => entry.roleId === 'admin' && entry.isActive !== false) || {
            ...DEFAULT_ADMIN_USER,
        };
        if (users.some((entry) => entry.id !== admin.id && (entry.username || entry.id).toLowerCase() === username)) {
            throw new Error('USERNAME_ALREADY_EXISTS');
        }
        const configured = {
            ...admin,
            name,
            username,
            roleId: 'admin',
            isActive: true,
            passwordHash: derivePasswordHash(password, crypto.randomBytes(16).toString('hex')),
            lastLoginAt: new Date().toISOString(),
        };
        const updatedUsers = users.some((entry) => entry.id === configured.id)
            ? users.map((entry) => entry.id === configured.id ? configured : entry)
            : [configured, ...users];
        await getDbEngine().setItem('erp_users', updatedUsers);
        updateRememberedSession(configured, rememberMe);
        authSessionUserId = configured.id;
        await getDbEngine().setItem('erp_current_user_id', configured.id);
        await getDbEngine().setItem('erp_active_report_user_id', configured.id);
        return { ok: true, user: withoutPasswordHash(configured) };
    });

    ipcMain.handle(AUTH_CHANNELS.LOGIN, async (event, payload) => {
        assertTrustedSender(event);
        const username = typeof payload?.username === 'string' ? payload.username.trim().toLowerCase() : '';
        const password = typeof payload?.password === 'string' ? payload.password : '';
        const rememberMe = payload?.rememberMe === true;
        if (!username || !password) throw new Error('CREDENTIALS_REQUIRED');
        if (isLoginRateLimited(username)) throw new Error('LOGIN_RATE_LIMITED');
        const users = await getAuthUsers();
        const lockedUser = users.find((entry) => (entry.username || entry.id).trim().toLowerCase() === username);
        if (lockedUser) {
            const lockStatus = isAccountLocked(lockedUser);
            if (lockStatus.locked) {
                throw new Error('ACCOUNT_LOCKED');
            }
        }
        const user = users.find((entry) => (entry.username || entry.id).trim().toLowerCase() === username);
        if (!user || user.isActive === false) {
            recordFailedLogin(username);
            await recordFailedLoginToDb(username);
            throw new Error('INVALID_CREDENTIALS');
        }
        const result = verifyPasswordHash(password, user.passwordHash);
        if (!result.valid) {
            recordFailedLogin(username);
            await recordFailedLoginToDb(username);
            throw new Error(user.passwordHash ? 'INVALID_CREDENTIALS' : 'PASSWORD_NOT_SET');
        }
        loginAttempts.delete(username);
        await resetFailedLoginAttempts(user.id);

        const updatedUser = {
            ...user,
            ...(result.needsUpgrade
                ? { passwordHash: derivePasswordHash(password, crypto.randomBytes(16).toString('hex')) }
                : {}),
            lastLoginAt: new Date().toISOString(),
        };
        await getDbEngine().setItem('erp_users', users.map((entry) => entry.id === user.id ? updatedUser : entry));
        updateRememberedSession(updatedUser, rememberMe);
        authSessionUserId = user.id;
        await getDbEngine().setItem('erp_current_user_id', user.id);
        await getDbEngine().setItem('erp_active_report_user_id', user.id);
        return { ok: true, user: withoutPasswordHash(updatedUser) };
    });

    ipcMain.handle(AUTH_CHANNELS.LOGOUT, async (event) => {
        assertTrustedSender(event);
        clearRememberedSession(REMEMBERED_SESSION_FILE);
        authSessionUserId = null;
        return { ok: true };
    });

    ipcMain.handle(AUTH_CHANNELS.SWITCH_USER, async (event, targetUserId) => {
        const caller = await assertPermission(event, ['manage_users']);
        const users = await getAuthUsers();
        const target = users.find((entry) => entry.id === targetUserId && entry.isActive !== false);
        if (!target) throw new Error('TARGET_USER_UNAVAILABLE');
        const remembered = readRememberedSession({
            filePath: REMEMBERED_SESSION_FILE,
            safeStorage,
        });
        if (remembered) updateRememberedSession(target, true);
        authSessionUserId = target.id;
        await getDbEngine().setItem('erp_current_user_id', target.id);
        await getDbEngine().setItem('erp_active_report_user_id', target.id);
        return { ok: true, userId: target.id, switchedBy: caller.id };
    });

    const STORAGE_BUSINESS_ERROR_CODES = new Set([
        'NEGATIVE_STOCK',
        'INVALID_STOCK_QUANTITY',
        'INVALID_INVOICE',
        'INVALID_INVOICE_TOTAL',
        'INVALID_INVOICE_PAID',
        'INVOICE_OVERPAID',
        'INVALID_INVOICE_ITEMS',
        'INVALID_INVOICE_ITEM',
        'INVALID_INVOICE_QUANTITY',
        'INVALID_INVOICE_PRICE',
        'INVALID_INVOICE_DISCOUNT',
        'INVALID_INVOICE_PARTY',
        'CREDIT_LIMIT_EXCEEDED',
        'MISSING_WAREHOUSE_REFERENCE',
        'MISSING_ITEM_REFERENCE',
        'MISSING_CUSTOMER_REFERENCE',
        'MISSING_SUPPLIER_REFERENCE',
        'MISSING_INVOICE_REFERENCE',
        'MISSING_ACCOUNT_REFERENCE',
        'MISSING_ROLE_REFERENCE',
        'DUPLICATE_ID',
        'INVOICE_TOTAL_MISMATCH',
        'VOUCHER_PARTY_MISMATCH',
        'INVALID_JOURNAL_ENTRY',
        'BUSINESS_RULE_VIOLATION',
    ]);

    /**
     * Turns a data-integrity rejection from the storage engine into an IPC
     * result the renderer can display without retrying. Transient/unexpected
     * errors return null so the caller rethrows and the write bridge retries.
     */
    function toStorageBusinessFailure(error) {
        const code = error && typeof error === 'object' ? error.code : undefined;
        if (typeof code === 'string' && STORAGE_BUSINESS_ERROR_CODES.has(code)) {
            return {
                ok: false,
                permanent: true,
                code,
                error: error instanceof Error ? error.message : String(error?.message || code),
                details: error && typeof error === 'object' ? error.details : undefined,
            };
        }
        return null;
    }

    ipcMain.handle(CHANNELS.PING, async (event) => {
        assertTrustedSender(event);
        const stats = await getDbEngine().getStats();
        return {
            ok: true,
            engine: stats.engine,
            journalMode: stats.journalMode,
        };
    });    ipcMain.handle(CHANNELS.LOAD_ALL, async (event) => {
        const user = await assertAuthenticated(event);
        const loaded = await getDbEngine().loadAll();
        const stores = await filterAuthorizedStores(user, loaded.stores);
        const revisionByKey = {};
        for (const key of Object.keys(stores)) {
            if (Number.isSafeInteger(loaded.revisionByKey?.[key])) {
                revisionByKey[key] = loaded.revisionByKey[key];
            }
        }
        return {
            ...loaded,
            stores,
            revisionByKey,
            sessionContext: { user: withoutPasswordHash(user), role: await getAuthRoleForUser(user) },
        };
    });

    ipcMain.handle(CHANNELS.GET_ITEM, async (event, key) => {
        const user = await assertAuthenticated(event);
        if (typeof key !== 'string' || !(await canReadStore(user, key))) throw new Error('PERMISSION_DENIED');
        const result = await getDbEngine().getItem(key);
        return result.found ? { ...result, value: await redactStoreValue(user, key, result.value) } : result;
    });

    ipcMain.handle(CHANNELS.SET_ITEM, async (event, payload) => {
        const user = await assertAuthenticated(event);
        if (!payload || typeof payload !== 'object') {
            throw new Error('INVALID_SET_PAYLOAD');
        }
        if (typeof payload.key !== 'string' || !(await canWriteStore(user, payload.key, payload.value))) {
            throw new Error('PERMISSION_DENIED');
        }
        const value = payload.key === 'erp_audit_logs'
            ? await mergeAuditLogAppend(user, payload.value)
            : await preservePasswordHashes(payload.key, payload.value);
        try {
            return await getDbEngine().setItem(payload.key, value);
        } catch (error) {
            const failure = toStorageBusinessFailure(error);
            if (failure) return failure;
            throw error;
        }
    });

    ipcMain.handle(CHANNELS.SET_BATCH, async (event, payload) => {
        const user = await assertAuthenticated(event);
        const entries = payload?.entries;
        const expectedRevisions = payload?.expectedRevisions;
        if (!entries || typeof entries !== 'object' || Array.isArray(entries)) throw new Error('INVALID_BATCH_PAYLOAD');
        if (
            expectedRevisions !== undefined &&
            (!expectedRevisions || typeof expectedRevisions !== 'object' || Array.isArray(expectedRevisions))
        ) {
            throw new Error('INVALID_STORE_REVISIONS');
        }
        for (const [key, value] of Object.entries(entries)) {
            if (!(await canWriteStore(user, key, value))) throw new Error('PERMISSION_DENIED');
        }
        const safeEntries = { ...entries };
        if (Object.prototype.hasOwnProperty.call(safeEntries, 'erp_audit_logs')) {
            safeEntries.erp_audit_logs = await mergeAuditLogAppend(user, safeEntries.erp_audit_logs);
        }
        for (const key of Object.keys(safeEntries)) {
            safeEntries[key] = await preservePasswordHashes(key, safeEntries[key]);
        }
        try {
            return await getDbEngine().setBatch(safeEntries, expectedRevisions);
        } catch (error) {
            if (error?.code === 'STORE_REVISION_CONFLICT') {
                return { ok: false, code: error.code, key: error.key };
            }
            const failure = toStorageBusinessFailure(error);
            if (failure) return failure;
            throw error;
        }
    });

    ipcMain.handle(CHANNELS.REMOVE_ITEM, async (event, payload) => {
        const user = await assertAuthenticated(event);
        const key = payload?.key;
        const expectedRevision = payload?.expectedRevision;
        if (typeof key !== 'string' || SESSION_ONLY_KEYS.has(key) || key === 'erp_audit_logs' || !(await canAccessStore(user, key))) {
            throw new Error('PERMISSION_DENIED');
        }
        try {
            return await getDbEngine().removeItem(key, expectedRevision);
        } catch (error) {
            const failure = toStorageBusinessFailure(error);
            if (failure) return failure;
            throw error;
        }
    });

    ipcMain.handle(CHANNELS.MIGRATE_LEGACY, async (event, entries) => {
        await assertPermission(event, ['manage_backup', 'manage_users']);
        try {
            return await getDbEngine().migrateFromLegacy(entries);
        } catch (error) {
            const failure = toStorageBusinessFailure(error);
            if (failure) return failure;
            throw error;
        }
    });

    ipcMain.handle(CHANNELS.STATS, async (event) => {
        await assertPermission(event, ['manage_backup', 'manage_settings']);
        return await getDbEngine().getStats();
    });

    ipcMain.handle(CHANNELS.VERIFY_INTEGRITY, async (event) => {
        await assertPermission(event, ['manage_backup', 'manage_settings']);
        return await getDbEngine().verifyIntegrity();
    });

    ipcMain.handle(CHANNELS.EXPORT_BACKUP, async (event, suggestedName) => {
        await assertPermission(event, ['manage_backup']);
        const engine = getDbEngine();
        const defaultName =
            typeof suggestedName === 'string' && suggestedName.trim()
                ? path.basename(suggestedName.trim()).replace(/[^a-zA-Z0-9._-]/g, '_')
                : `erp_backup_${new Date().toISOString().split('T')[0]}.json`;

        const result = await dialog.showSaveDialog(mainWindow, {
            title: 'حفظ نسخة قاعدة البيانات (PostgreSQL)',
            defaultPath: path.join(app.getPath('documents'), defaultName),
            filters: [{ name: 'PostgreSQL Backup', extensions: ['json'] }],
        });

        if (result.canceled || !result.filePath) {
            return { ok: false, canceled: true };
        }

        const chosenDir = path.dirname(path.resolve(result.filePath));
        const chosenFile = path.basename(result.filePath);
        return await engine.backupToPath(chosenDir, chosenFile);
    });

    ipcMain.handle(CHANNELS.IMPORT_BACKUP, async (event) => {
        const user = await assertPermission(event, ['manage_backup']);
        const engine = getDbEngine();
        const result = await dialog.showOpenDialog(mainWindow, {
            title: 'استيراد نسخة قاعدة البيانات (PostgreSQL)',
            defaultPath: app.getPath('documents'),
            properties: ['openFile'],
            filters: [{ name: 'PostgreSQL Backup', extensions: ['json'] }],
        });

        if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
            return { ok: false, canceled: true };
        }

        const chosenPath = path.resolve(result.filePaths[0]);
        const chosenDir = path.dirname(chosenPath);
        const autoSafetyDir = path.resolve(app.getPath('userData'), 'data', 'pre_import_backups');
        await engine.backupToPath(autoSafetyDir, `pre_import_${Date.now()}.json`);

        const imported = await engine.importFromJsonFile(chosenPath, chosenDir);
        if (!(await getAuthUsers()).some((entry) => entry.id === user.id && entry.isActive !== false)) {
            authSessionUserId = null;
        }
        const loaded = await engine.loadAll();
        const stores = authSessionUserId ? await filterAuthorizedStores(user, loaded.stores) : {};
        const revisionByKey = {};
        for (const key of Object.keys(stores)) {
            if (Number.isSafeInteger(loaded.revisionByKey?.[key])) {
                revisionByKey[key] = loaded.revisionByKey[key];
            }
        }
        return {
            ok: true,
            importedKeys: imported.importedKeys,
            stores,
            revisionByKey,
            fileName: path.basename(chosenPath),
        };
    });

    ipcMain.handle(AI_CHANNELS.GET_STATUS, async (event) => {
        await assertPermission(event, ['manage_settings', 'view_reports']);
        return await buildElectronAiStatusPayload();
    });

    ipcMain.handle(AI_CHANNELS.SAVE_KEY, async (event, rawApiKey) => {
        await assertPermission(event, ['manage_settings']);
        const validation = validateGeminiApiKeyFormat(rawApiKey);
        if (!validation.ok) {
            throw new Error(validation.error);
        }
        const clean = validation.apiKey;
        const engine = getDbEngine();
        if (safeStorage && safeStorage.isEncryptionAvailable()) {
            try {
                const cipherBuf = safeStorage.encryptString(clean);
                const maskedHint = maskGeminiApiKey(clean);
                await engine.setEncryptedSecret('gemini_api_key', '', {
                    ciphertext: `safe_v1:${cipherBuf.toString('base64')}`,
                    method: 'electron-safe-storage',
                    maskedHint,
                });
            } catch {
                await engine.setEncryptedSecret('gemini_api_key', clean);
            }
        } else {
            await engine.setEncryptedSecret('gemini_api_key', clean);
        }
        return await buildElectronAiStatusPayload();
    });

    ipcMain.handle(AI_CHANNELS.DELETE_KEY, async (event) => {
        await assertPermission(event, ['manage_settings']);
        await getDbEngine().deleteEncryptedSecret('gemini_api_key');
        return await buildElectronAiStatusPayload();
    });

    ipcMain.handle(AI_CHANNELS.TEST, async (event, rawApiKey) => {
        await assertPermission(event, ['manage_settings']);
        try {
            const { client, keySource } = await createElectronGenAIClient(rawApiKey);
            const startedAt = Date.now();
            const response = await client.models.generateContent({
                model: GEMINI_MODEL,
                contents: 'أجب بكلمة واحدة فقط: جاهز',
            });
            return {
                ok: true,
                model: GEMINI_MODEL,
                keySource,
                reply: (response.text ?? '').trim() || 'جاهز',
                latencyMs: Date.now() - startedAt,
            };
        } catch (err) {
            throw new Error(formatGeminiErrorMessage(err).message);
        }
    });

    ipcMain.handle(AI_CHANNELS.GENERATE, async (event, prompt) => {
        await assertPermission(event, ['manage_settings', 'view_reports']);
        if (!(await isElectronAiAnalysisEnabled())) {
            throw new Error('تم تعطيل التحليل الذكي من إعدادات النظام (الإعدادات > الذكاء الاصطناعي).');
        }
        if (typeof prompt !== 'string' || !prompt.trim()) {
            throw new Error('نص الطلب (Prompt) مطلوب.');
        }
        try {
            const { client } = await createElectronGenAIClient();
            const response = await client.models.generateContent({
                model: GEMINI_MODEL,
                contents: prompt,
            });
            return { text: response.text ?? '' };
        } catch (err) {
            throw new Error(formatGeminiErrorMessage(err, 'حدث خطأ أثناء الاتصال بخدمة Gemini.').message);
        }
    });

    ipcMain.handle(ALERT_CHANNELS.REORDER_EMAIL, async (event, payload) => {
        await assertPermission(event, [
            'manage_settings', 'view_dashboard', 'manage_items', 'manage_transactions',
            'perform_stocktaking', 'manage_sales', 'manage_purchases',
        ]);
        return sendOrPreviewReorderEmail(payload);
    });
}

function createMainWindow() {
    const { distIndex, devUrl } = getAppEntry();
    const windowIconPath = path.resolve(
        __dirname,
        '..',
        'build',
        process.platform === 'win32' ? 'icon.ico' : 'icon.png'
    );

    if (!devUrl) {
        Menu.setApplicationMenu(null);
    }

    mainWindow = new BrowserWindow({
        width: 1360,
        height: 860,
        minWidth: 1024,
        minHeight: 700,
        show: false,
        title: 'نظام إدارة المخازن والمحاسبة',
        backgroundColor: '#111827',
        ...(fs.existsSync(windowIconPath) ? { icon: windowIconPath } : {}),
        webPreferences: {
            preload: path.join(__dirname, 'preload.cjs'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
            webSecurity: true,
            allowRunningInsecureContent: false,
        },
    });

    let revealed = false;
    const revealWindow = () => {
        if (revealed || !mainWindow || mainWindow.isDestroyed()) return;
        revealed = true;
        mainWindow.maximize();
        mainWindow.show();
    };
    const revealTimer = setTimeout(revealWindow, 1500);
    mainWindow.once('ready-to-show', () => {
        clearTimeout(revealTimer);
        revealWindow();
    });

    mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

    mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
        try {
            const parsed = new URL(targetUrl);
            if (!isTrustedTargetUrl(parsed)) {
                event.preventDefault();
            }
        } catch {
            event.preventDefault();
        }
    });

    mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
        if (!isMainFrame || errorCode === -3) return;
        clearTimeout(revealTimer);
        revealWindow();
        const retryHref = devUrl || `file://${distIndex.replace(/\\/g, '/')}`;
        const safeUrl = String(validatedURL || '').replace(/[<>&"]/g, '');
        const safeErr = String(errorDescription || 'تعذر تحميل واجهة التطبيق').replace(/[<>&"]/g, '');
        const fallbackHtml = `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>خطأ في تشغيل التطبيق</title></head><body style="margin:0;background:#111827;color:#e5e7eb;font-family:Segoe UI,Tahoma,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;"><div style="max-width:460px;background:#1f2937;border:1px solid #374151;border-radius:16px;padding:28px;text-align:center;"><h2 style="margin:0 0 10px;color:#fff;font-size:20px;">تعذر تشغيل واجهة النظام</h2><p style="margin:0 0 12px;color:#9ca3af;font-size:14px;line-height:1.6;">تأكد من بناء حزمة الإنتاج عبر <code style="color:#a5b4fc;">npm run build</code> أو تشغيل الخادم المحلي.</p><div style="background:#111827;border-radius:8px;padding:10px;font-size:12px;color:#f87171;margin-bottom:18px;direction:ltr;">${safeErr} (${errorCode})<br/>${safeUrl}</div><a href="${retryHref}" style="display:inline-block;background:#4f46e5;color:#fff;text-decoration:none;padding:10px 20px;border-radius:10px;font-weight:bold;font-size:14px;">إعادة المحاولة</a></div></body></html>`;
        mainWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(fallbackHtml)}`);
    });

    if (devUrl) {
        mainWindow.loadURL(devUrl);
    } else {
        mainWindow.loadFile(distIndex);
    }
}

function startAutomaticUpdates() {
    if (!app.isPackaged || process.platform !== 'win32') return;

    const updateConfigPath = path.join(process.resourcesPath, 'app-update.yml');
    if (!fs.existsSync(updateConfigPath)) {
        console.info('[updater] Disabled: no release provider is configured.');
        return;
    }
    const updateConfig = fs.readFileSync(updateConfigPath, 'utf8');

    // لا توجد شهادة Authenticode في هذا الإصدار، لذلك نسمح صراحةً بالتحديثات
    // غير الموقّعة. عند إضافة publisherName إلى app-update.yml يتحقق
    // electron-updater من توقيع المثبت تلقائيًا قبل تثبيت التحديث.
    const allowUnsignedUpdates = true;
    if (!supportsAutomaticUpdates(updateConfig, { allowUnsignedUpdates })) {
        console.warn('[updater] Disabled: release provider must be GitHub or an HTTPS generic feed.');
        return;
    }
    if (!/^\s*publisherName:\s*["']?[^"'\s][^"']*["']?\s*$/m.test(updateConfig)) {
        console.warn('[updater] WARNING: updates are unsigned and their Authenticode signature will not be verified.');
    }

    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.allowPrerelease = false;
    autoUpdater.on('error', (error) => {
        console.error('[updater] Update check failed:', error);
    });
    autoUpdater.on('update-available', (info) => {
        console.info(`[updater] Downloading version ${info.version}.`);
        if (mainWindow && !mainWindow.isDestroyed()) {
            void dialog.showMessageBox(mainWindow, {
                type: 'info',
                title: 'تحديث متاح',
                message: `يتوفر تحديث جديد (${info.version}) وسيتم تنزيله في الخلفية.`,
                buttons: ['حسنًا'],
            });
        }
    });
    autoUpdater.on('update-downloaded', async (info) => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        const { response } = await dialog.showMessageBox(mainWindow, {
            type: 'info',
            title: 'التحديث جاهز',
            message: `تم تنزيل الإصدار ${info.version}.`,
            detail: 'أعد تشغيل التطبيق لتثبيت التحديث. ستبقى قاعدة البيانات وملفات المستخدم محفوظة.',
            buttons: ['إعادة التشغيل الآن', 'لاحقًا'],
            defaultId: 0,
            cancelId: 1,
        });
        if (response === 0) autoUpdater.quitAndInstall();
    });

    let updateCheckInProgress = false;
    const checkForUpdates = async () => {
        if (updateCheckInProgress) return;
        updateCheckInProgress = true;
        try {
            await autoUpdater.checkForUpdates();
        } catch (error) {
            console.error('[updater] Update check failed:', error);
        } finally {
            updateCheckInProgress = false;
        }
    };
    setTimeout(() => void checkForUpdates(), 15000).unref();
    setInterval(() => void checkForUpdates(), 6 * 60 * 60 * 1000).unref();
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
    app.quit();
} else {
    app.on('second-instance', () => {
        if (mainWindow) {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.focus();
        }
    });

    app.whenReady().then(async () => {
        try {
            // Re-scan once more now that Electron can resolve userData reliably.
            loadDesktopEnv();
            await initializeDbEngine();
            await restoreRememberedSession();
            registerSecureIpcHandlers();
            createMainWindow();
            startAutomaticUpdates();

            app.on('activate', () => {
                if (BrowserWindow.getAllWindows().length === 0) {
                    createMainWindow();
                }
            });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            console.error('[startup] Failed to initialize the storage engine:', error);
            const userDataDir = desktopEnvLoad.userDataDir || (() => { try { return app.getPath('userData'); } catch { return ''; } })();
            const envHint = userDataDir
                ? `\n\nضع ملف .env في أحد هذه المسارات ثم أعد تشغيل البرنامج:\n- ${path.join(userDataDir, '.env')}\n- ${path.join(path.dirname(process.execPath || ''), '.env')} (بجوار ملف البرنامج)\n\nأقل القيم المطلوبة:\nDATABASE_URL=postgresql://user:password@HOST:5432/erp\n(أو POSTGRES_HOST / POSTGRES_PORT / POSTGRES_DB / POSTGRES_USER / POSTGRES_PASSWORD)\nSESSION_SECRET=<قيمة عشوائية بطول 32 بايت على الأقل>\n\nأو عيّن متغير البيئة ERP_ENV_FILE بمسار ملف .env ثم شغّل البرنامج.`
                : '';
            dialog.showErrorBox(
                'تعذر بدء النظام',
                `تعذر تهيئة PostgreSQL. تحقق من DATABASE_URL أو إعدادات POSTGRES_* واتصال الخادم.${envHint}\n\nالتفاصيل: ${message}`
            );
            app.quit();
        }
    });
}

let dbCloseComplete = false;
let dbCloseInProgress = false;
app.on('before-quit', (event) => {
    if (!dbEngine || dbCloseComplete) return;
    event.preventDefault();
    if (dbCloseInProgress) return;
    dbCloseInProgress = true;
    void dbEngine.close().then(() => {
        dbEngine = null;
        dbCloseComplete = true;
        app.quit();
    }).catch((error) => {
        console.error('[shutdown] Failed to close the storage engine:', error);
        dbEngine = null;
        dbCloseComplete = true;
        app.quit();
    });
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
        app.quit();
    }
});
