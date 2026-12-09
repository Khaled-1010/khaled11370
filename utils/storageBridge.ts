import type { ElectronDbStats } from '../types/electron.d.ts';
import type { Role, User } from '../types.ts';

export type StorageBackendMode = 'electron-ipc' | 'server-api';

export interface StorageBootstrapInfo {
    mode: StorageBackendMode;
    authenticated: boolean;
    activeUserId?: string;
    activeUser?: Omit<User, 'passwordHash'>;
    activeRole?: Role;
    hasConfiguredData: boolean;
    requiresSetup?: boolean;
    companyName?: string;
    dbKind: 'postgres';
    backupFileExtension: '.json';
    dbPath?: string;
    sizeBytes?: number;
}

const KNOWN_LEGACY_KEYS = [
    'erp_auth',
    'erp_warehouses',
    'erp_items',
    'erp_transactions',
    'erp_suppliers',
    'erp_customers',
    'erp_purchase_invoices',
    'erp_sales_invoices',
    'erp_accounts',
    'erp_journal_entries',
    'erp_vouchers',
    'erp_users',
    'erp_roles',
    'erp_current_user_id',
    'erp_active_report_user_id',
    'erp_settings',
    'erp_printer_profiles',
    'erp_printed_documents',
    'erp_audit_logs',
    'erp_stocktaking_drafts',
    'erp_backup_snapshots',
    'erp_last_backup_at',
    'erp_email_alert_sent_log',
    'erp_read_notifications',
];

const memoryCache = new Map<string, unknown>();
const pendingWrites = new Map<string, unknown>();
const storeRevisions = new Map<string, number>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let flushPromise: Promise<void> | null = null;
let consecutiveStorageFailures = 0;
let storageWritesBlocked = false;

// Held strictly in JS memory (never written to localStorage/sessionStorage)
let inMemoryServerToken: string | null = null;
let detectedMode: StorageBackendMode = 'server-api';
let lastKnownDbStats: ElectronDbStats | null = null;
let hydrateInFlight: Promise<StorageBootstrapInfo> | null = null;

function updateStoreRevisions(value: unknown): void {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return;
    for (const [key, revision] of Object.entries(value)) {
        if (Number.isSafeInteger(revision) && (revision as number) >= 0) {
            storeRevisions.set(key, revision as number);
        }
    }
}

function replaceStoreRevisions(value: unknown): void {
    storeRevisions.clear();
    updateStoreRevisions(value);
}

function notifyStorageProblem(type: 'conflict' | 'error' | 'auth', message: string): void {
    if (typeof window === 'undefined') return;
    window.dispatchEvent(new CustomEvent('erp:storage-problem', { detail: { type, message } }));
}

async function fetchWithTimeout(input: RequestInfo | URL, init: RequestInit, timeoutMs = 6000): Promise<globalThis.Response> {
    if (typeof AbortController === 'undefined') {
        return fetch(input, init);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(input, { ...init, signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
}

function isReportPrefsKey(key: string): boolean {
    return /^erp_report_prefs_[a-zA-Z0-9_-]{1,64}$/.test(key);
}

function collectLegacyLocalStorageEntries(): Record<string, unknown> {
    const entries: Record<string, unknown> = {};
    if (typeof window === 'undefined' || !window.localStorage) return entries;
    try {
        for (let i = 0; i < window.localStorage.length; i += 1) {
            const key = window.localStorage.key(i);
            if (!key) continue;
            if (!KNOWN_LEGACY_KEYS.includes(key) && !isReportPrefsKey(key)) continue;
            const raw = window.localStorage.getItem(key);
            if (raw === null) continue;
            if (key === 'erp_auth' || key === 'erp_current_user_id' || key === 'erp_active_report_user_id' || key === 'erp_last_backup_at') {
                entries[key] = raw;
                continue;
            }
            try {
                entries[key] = JSON.parse(raw);
            } catch {
                entries[key] = raw;
            }
        }
    } catch {
        // Ignore storage read errors
    }
    return entries;
}

function mirrorStoreIntoCache(key: string, value: unknown): void {
    memoryCache.set(key, value);
}

function serverHeaders(withJson = false): Record<string, string> {
    const headers: Record<string, string> = {
        'X-Requested-With': 'ERP-Storage-Bridge',
    };
    if (withJson) {
        headers['Content-Type'] = 'application/json';
    }
    if (inMemoryServerToken) {
        headers.Authorization = `Bearer ${inMemoryServerToken}`;
    }
    return headers;
}

export function getStorageAuthHeaders(withJson = false): Record<string, string> {
    return serverHeaders(withJson);
}

export function getStorageBackendMode(): StorageBackendMode {
    if (typeof window !== 'undefined' && window.electronStorage?.isElectron) {
        return 'electron-ipc';
    }
    return detectedMode;
}

export function getCachedDbStats(): ElectronDbStats | null {
    return lastKnownDbStats;
}

export function hasStoredKey(key: string): boolean {
    return memoryCache.has(key);
}

export function getStoredJson<T>(key: string, fallback: T): T {
    if (memoryCache.has(key)) {
        const cached = memoryCache.get(key);
        return (cached === undefined ? fallback : cached) as T;
    }
    if (typeof window !== 'undefined' && window.localStorage && !window.electronStorage?.isElectron) {
        try {
            const raw = window.localStorage.getItem(key);
            if (raw !== null) {
                const parsed = JSON.parse(raw) as T;
                memoryCache.set(key, parsed);
                return parsed;
            }
        } catch {
            // Fall through to fallback
        }
    }
    return fallback;
}

export function getStoredString(key: string, fallback = ''): string {
    if (memoryCache.has(key)) {
        const cached = memoryCache.get(key);
        return typeof cached === 'string' ? cached : fallback;
    }
    if (typeof window !== 'undefined' && window.localStorage && !window.electronStorage?.isElectron) {
        try {
            const raw = window.localStorage.getItem(key);
            if (raw !== null) {
                memoryCache.set(key, raw);
                return raw;
            }
        } catch {
            // Fall through
        }
    }
    return fallback;
}

export async function flushStorageWrites(keepalive = false): Promise<void> {
    if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = null;
    }
    if (flushPromise) {
        await flushPromise;
        if (pendingWrites.size > 0) return flushStorageWrites(keepalive);
        return;
    }
    if (storageWritesBlocked) return;
    if (pendingWrites.size === 0) return;

    const batch: Record<string, unknown> = {};
    for (const [k, v] of pendingWrites.entries()) {
        batch[k] = v;
    }
    pendingWrites.clear();

    const requeueBatch = () => {
        for (const [k, v] of Object.entries(batch)) {
            if (!pendingWrites.has(k)) pendingWrites.set(k, v);
        }
    };

    const run = async () => {
        if (typeof window !== 'undefined' && window.electronStorage?.isElectron) {
            const expectedRevisions = Object.fromEntries(
                Object.keys(batch).map((key) => [key, storeRevisions.get(key) ?? 0])
            );
            const result = await window.electronStorage.setBatch(batch, expectedRevisions);
            if (!result.ok && result.code === 'STORE_REVISION_CONFLICT') {
                requeueBatch();
                storageWritesBlocked = true;
                consecutiveStorageFailures = 0;
                notifyStorageProblem(
                    'conflict',
                    'حُفظ تعديل من جلسة أخرى أولاً. لم يُستبدل ذلك التعديل؛ أعد تحميل التطبيق ثم كرر عملك.'
                );
                return;
            }
            if (!result.ok) {
                if (result.permanent) {
                    storageWritesBlocked = true;
                    consecutiveStorageFailures = 0;
                    const reason = result.error || 'رفض الخادم حفظ البيانات لمخالفتها قواعد الترابط أو الأعمال.';
                    notifyStorageProblem('conflict', `${reason} أعد تحميل البيانات لمراجعة الحالة المحفوظة.`);
                    return;
                }
                throw new Error(`تعذر تأكيد حفظ البيانات عبر Electron (${result.code || 'UNKNOWN'}).`);
            }
            updateStoreRevisions(result.revisions);
            consecutiveStorageFailures = 0;
            return;
        }
        if (detectedMode === 'server-api') {
            const expectedRevisions = Object.fromEntries(
                Object.keys(batch).map((key) => [key, storeRevisions.get(key) ?? 0])
            );
            const res = await fetch('/api/storage/batch', {
                method: 'POST',
                credentials: 'include',
                keepalive,
                headers: serverHeaders(true),
                body: JSON.stringify({ entries: batch, expectedRevisions }),
            });
            if (res.status === 409) {
                requeueBatch();
                storageWritesBlocked = true;
                consecutiveStorageFailures = 0;
                notifyStorageProblem(
                    'conflict',
                    'حُفظ تعديل من جلسة أخرى أولاً. لم يُستبدل ذلك التعديل؛ أعد تحميل الصفحة ثم كرر عملك.'
                );
                return;
            }
            if (res.status === 401) {
                requeueBatch();
                storageWritesBlocked = true;
                consecutiveStorageFailures = 0;
                notifyStorageProblem('auth', 'انتهت الجلسة قبل تأكيد الحفظ. سجّل الدخول مجددًا وتحقق من البيانات.');
                return;
            }
            if (res.status === 428) {
                requeueBatch();
                storageWritesBlocked = true;
                consecutiveStorageFailures = 0;
                notifyStorageProblem(
                    'error',
                    'رفض الخادم الحفظ لغياب إصدار البيانات المتوقع. أعد تحميل التطبيق أو حدّث نسخته قبل المتابعة.'
                );
                return;
            }
            if (res.status === 422) {
                // A server-side business rule rejected the write (negative stock,
                // credit limit, invalid invoice...). Retrying cannot succeed, so
                // stop writing and surface the exact reason until the user reloads.
                storageWritesBlocked = true;
                consecutiveStorageFailures = 0;
                let reason = 'رفض الخادم حفظ البيانات لمخالفتها قواعد العمل.';
                try {
                    const payload = await res.json() as { error?: string; code?: string };
                    if (payload?.error) reason = payload.error;
                } catch {
                    // Keep the generic message when the body is not JSON.
                }
                notifyStorageProblem('conflict', `${reason} أعد تحميل البيانات لمراجعة الحالة المحفوظة.`);
                return;
            }
            if (!res.ok) {
                requeueBatch();
                consecutiveStorageFailures += 1;
                notifyStorageProblem('error', 'تعذر تأكيد حفظ البيانات. ستتم إعادة المحاولة تلقائيًا.');
                return;
            }
            const result = await res.json() as { revisions?: Record<string, number> };
            updateStoreRevisions(result.revisions);
            consecutiveStorageFailures = 0;
        }
    };

    flushPromise = run().catch((error: unknown) => {
        requeueBatch();
        consecutiveStorageFailures += 1;
        notifyStorageProblem(
            'error',
            error instanceof Error
                ? `تعذر الاتصال بقاعدة البيانات؛ لم يُؤكد الحفظ. ${error.message}`
                : 'تعذر الاتصال بقاعدة البيانات؛ لم يُؤكد الحفظ.'
        );
    }).finally(() => {
        flushPromise = null;
        if (pendingWrites.size > 0 && consecutiveStorageFailures <= 3) {
            if (flushTimer) clearTimeout(flushTimer);
            flushTimer = setTimeout(() => void flushStorageWrites(), 1000 * consecutiveStorageFailures);
        }
    });
    await flushPromise;
}

function scheduleFlush(): void {
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(() => {
        void flushStorageWrites();
    }, 45);
}

export function setStoredValue(key: string, value: unknown, immediate = false): void {
    mirrorStoreIntoCache(key, value);
    if (
        (typeof window !== 'undefined' && window.electronStorage?.isElectron || detectedMode === 'server-api') &&
        (key === 'erp_auth' || key === 'erp_current_user_id' || key === 'erp_active_report_user_id')
    ) {
        return;
    }
    consecutiveStorageFailures = 0;
    pendingWrites.set(key, value);
    if (immediate) {
        void flushStorageWrites();
    } else {
        scheduleFlush();
    }
}

export function removeStoredValue(key: string): void {
    memoryCache.delete(key);
    pendingWrites.delete(key);
    if (typeof window !== 'undefined' && window.localStorage) {
        try {
            window.localStorage.removeItem(key);
        } catch {
            // Ignore
        }
    }
    if (typeof window !== 'undefined' && window.electronStorage?.isElectron) {
        if (key === 'erp_auth' || key === 'erp_current_user_id' || key === 'erp_active_report_user_id') return;
        const expectedRevision = storeRevisions.get(key) ?? 0;
        void window.electronStorage.removeItem(key, expectedRevision).then(() => {
            storeRevisions.delete(key);
        }).catch((error: unknown) => {
            notifyStorageProblem(
                error instanceof Error && error.message.includes('STORE_REVISION_CONFLICT') ? 'conflict' : 'error',
                error instanceof Error && error.message.includes('STORE_REVISION_CONFLICT')
                    ? 'لم يُحذف القسم لأن جلسة أخرى عدّلته. أعد تحميل التطبيق ثم أعد المحاولة.'
                    : `تعذر تأكيد حذف البيانات عبر Electron${error instanceof Error ? `: ${error.message}` : '.'}`
            );
        });
        return;
    }
    if (detectedMode === 'server-api') {
        if (key === 'erp_auth' || key === 'erp_current_user_id' || key === 'erp_active_report_user_id') return;
        const expectedRevision = storeRevisions.get(key) ?? 0;
        void fetch('/api/storage/remove', {
            method: 'POST',
            credentials: 'include',
            headers: serverHeaders(true),
            body: JSON.stringify({ key, expectedRevision }),
        }).then(async (res) => {
            if (res.status === 409) {
                notifyStorageProblem('conflict', 'لم يُحذف القسم لأن مستخدمًا آخر عدّله. أعد تحميل الصفحة ثم أعد المحاولة.');
            } else if (res.status === 401) {
                notifyStorageProblem('auth', 'انتهت الجلسة قبل تأكيد الحذف. سجّل الدخول مجددًا.');
            } else if (!res.ok) {
                notifyStorageProblem('error', 'تعذر تأكيد حذف البيانات من قاعدة البيانات.');
            } else {
                storeRevisions.delete(key);
            }
        }).catch((error: unknown) => {
            notifyStorageProblem(
                'error',
                error instanceof Error
                    ? `تعذر الاتصال بقاعدة البيانات؛ لم يُؤكد الحذف. ${error.message}`
                    : 'تعذر الاتصال بقاعدة البيانات؛ لم يُؤكد الحذف.'
            );
        });
    }
}

export function hydrateStorageEngine(): Promise<StorageBootstrapInfo> {
    if (hydrateInFlight) {
        return hydrateInFlight;
    }
    hydrateInFlight = runHydrateStorageEngine().finally(() => {
        hydrateInFlight = null;
    });
    return hydrateInFlight;
}

async function runHydrateStorageEngine(): Promise<StorageBootstrapInfo> {
    // 1. Electron IPC path (direct desktop database)
    if (typeof window !== 'undefined' && window.electronStorage?.isElectron) {
        detectedMode = 'electron-ipc';
        replaceStoreRevisions({});
        if (!window.electronAuth) {
            throw new Error('Electron authentication bridge is unavailable.');
        }
        const auth = await window.electronAuth.getStatus();
        const engine = await window.electronStorage.ping();
        if (engine.engine !== 'postgres') {
            throw new Error('UNSUPPORTED_STORAGE_ENGINE: PostgreSQL is the only supported database.');
        }
        if (auth.authenticated) {
            await loadAllFromElectron();
            try {
                lastKnownDbStats = await window.electronStorage.getStats();
            } catch {
                // Ignore optional stats error
            }
        }
        return {
            mode: 'electron-ipc',
            authenticated: auth.authenticated,
            activeUserId: auth.activeUserId,
            activeUser: auth.activeUser,
            activeRole: auth.activeRole,
            hasConfiguredData: !auth.requiresSetup,
            requiresSetup: auth.requiresSetup,
            dbKind: 'postgres',
            backupFileExtension: '.json',
        };
    }

    // 2. Express API backed exclusively by PostgreSQL.
    try {
        const bootRes = await fetchWithTimeout('/api/storage/bootstrap', {
            method: 'GET',
            credentials: 'include',
            headers: serverHeaders(false),
        }, 6000);
        if (!bootRes.ok) {
            throw new Error(`POSTGRES_BOOTSTRAP_FAILED: HTTP ${bootRes.status}`);
        }
        const boot = (await bootRes.json()) as {
            ok: boolean;
            authenticated: boolean;
            activeUserId?: string;
            activeUser?: Omit<User, 'passwordHash'>;
            activeRole?: Role;
            token?: string;
            hasConfiguredData: boolean;
            companyName?: string;
            requiresSetup?: boolean;
            dbKind?: 'postgres';
            backupFileExtension?: '.json';
            dbPath?: string;
            sizeBytes?: number;
            revisionByKey?: Record<string, number>;
        };
        if (!boot.ok || boot.dbKind !== 'postgres') {
            throw new Error('UNSUPPORTED_STORAGE_ENGINE: The server is not using PostgreSQL.');
        }
        detectedMode = 'server-api';
        replaceStoreRevisions(boot.revisionByKey);
        storageWritesBlocked = false;
        if (boot.token) {
            inMemoryServerToken = boot.token;
        }
        if (boot.authenticated) {
            await loadAllFromServerApi();
        }
        return {
            mode: 'server-api',
            authenticated: Boolean(boot.authenticated),
            activeUserId: boot.activeUserId,
            activeUser: boot.activeUser,
            activeRole: boot.activeRole,
            hasConfiguredData: Boolean(boot.hasConfiguredData),
            requiresSetup: Boolean(boot.requiresSetup),
            companyName: boot.companyName,
            dbKind: 'postgres',
            backupFileExtension: '.json',
            dbPath: boot.dbPath,
            sizeBytes: boot.sizeBytes,
        };
    } catch (error) {
        detectedMode = 'server-api';
        replaceStoreRevisions({});
        const detail = error instanceof Error ? error.message : String(error);
        throw new Error(`تعذر الاتصال بخادم PostgreSQL. تحقق من تشغيل الخادم وإعدادات الاتصال. ${detail}`);
    }
}

export async function loadAllFromElectron(): Promise<Record<string, unknown>> {
    if (typeof window === 'undefined' || !window.electronStorage?.isElectron) {
        throw new Error('Electron storage bridge is unavailable.');
    }
    const loaded = await window.electronStorage.loadAll();
    replaceStoreRevisions(loaded.revisionByKey);
    storageWritesBlocked = false;
    for (const [key, value] of Object.entries(loaded.stores)) {
        mirrorStoreIntoCache(key, value);
    }
    return {
        ...loaded.stores,
        __activeUser: loaded.sessionContext?.user,
        __activeRole: loaded.sessionContext?.role,
    };
}

export async function loadAllFromServerApi(): Promise<Record<string, unknown>> {
    const res = await fetchWithTimeout('/api/storage/load', {
        method: 'GET',
        credentials: 'include',
        headers: serverHeaders(false),
    }, 10000);
    if (!res.ok) {
        throw new Error('تعذر تحميل البيانات من قاعدة البيانات.');
    }
    const data = (await res.json()) as {
        ok: boolean;
        stores: Record<string, unknown>;
        dbPath?: string;
        sizeBytes?: number;
        revisionByKey?: Record<string, number>;
        sessionContext?: { user?: Omit<User, 'passwordHash'>; role?: Role | null };
    };
    replaceStoreRevisions(data.revisionByKey);
    storageWritesBlocked = false;

    if (!('erp_items' in data.stores)) {
        const legacy = collectLegacyLocalStorageEntries();
        if (Object.keys(legacy).length > 0) {
            const migrateRes = await fetch('/api/storage/migrate', {
                method: 'POST',
                credentials: 'include',
                headers: serverHeaders(true),
                body: JSON.stringify({ entries: legacy }),
            });
            if (!migrateRes.ok) {
                let reason = 'تعذر ترحيل البيانات المحلية القديمة إلى PostgreSQL.';
                try {
                    const payload = await migrateRes.json() as { error?: string };
                    if (payload?.error) reason = payload.error;
                } catch {
                    // Keep the generic reason when the body is not JSON.
                }
                notifyStorageProblem('error', reason);
            }
            const reloaded = await fetch('/api/storage/load', {
                method: 'GET',
                credentials: 'include',
                headers: serverHeaders(false),
            });
            if (reloaded.ok) {
                const reloadedJson = (await reloaded.json()) as {
                    stores: Record<string, unknown>;
                    revisionByKey?: Record<string, number>;
                    sessionContext?: { user?: Omit<User, 'passwordHash'>; role?: Role | null };
                };
                replaceStoreRevisions(reloadedJson.revisionByKey);
                storageWritesBlocked = false;
                for (const [k, v] of Object.entries(reloadedJson.stores)) {
                    mirrorStoreIntoCache(k, v);
                }
                return {
                    ...reloadedJson.stores,
                    __activeUser: reloadedJson.sessionContext?.user,
                    __activeRole: reloadedJson.sessionContext?.role,
                };
            }
        }
    }

    for (const [k, v] of Object.entries(data.stores)) {
        mirrorStoreIntoCache(k, v);
    }
    return {
        ...data.stores,
        __activeUser: data.sessionContext?.user,
        __activeRole: data.sessionContext?.role,
    };
}

export async function loginWithServer(params: {
    username: string;
    password: string;
}): Promise<{
    ok: boolean;
    user?: User;
    upgradedPasswordHash?: string;
    stores?: Record<string, unknown>;
    error?: string;
    reasonCode?: string;
}> {
    const res = await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'include',
        headers: serverHeaders(true),
        body: JSON.stringify(params),
    });
    const data = (await res.json()) as {
        ok: boolean;
        token?: string;
        user?: User;
        upgradedPasswordHash?: string;
        error?: string;
        reasonCode?: string;
    };
    if (!res.ok || !data.ok) {
        return {
            ok: false,
            user: data.user,
            error: data.error || 'بيانات الدخول غير صحيحة.',
            reasonCode: data.reasonCode,
        };
    }
    if (data.token) {
        inMemoryServerToken = data.token;
    }
    const stores = await loadAllFromServerApi();
    return {
        ok: true,
        user: data.user,
        upgradedPasswordHash: data.upgradedPasswordHash,
        stores,
    };
}

export async function setupAdminOnServer(params: {
    name: string;
    username: string;
    password: string;
}): Promise<{
    ok: boolean;
    user?: User;
    stores?: Record<string, unknown>;
    error?: string;
}> {
    const res = await fetch('/api/auth/setup', {
        method: 'POST',
        credentials: 'include',
        headers: serverHeaders(true),
        body: JSON.stringify(params),
    });
    const data = (await res.json()) as {
        ok: boolean;
        token?: string;
        user?: User;
        error?: string;
    };
    if (!res.ok || !data.ok || !data.user) {
        return { ok: false, error: data.error || 'تعذر إنشاء حساب مدير النظام.' };
    }
    if (data.token) inMemoryServerToken = data.token;
    return { ok: true, user: data.user, stores: await loadAllFromServerApi() };
}

export async function switchServerSessionUser(targetUserId: string): Promise<boolean> {
    if (typeof window !== 'undefined' && window.electronAuth) {
        const result = await window.electronAuth.switchUser(targetUserId);
        return Boolean(result.ok);
    }
    if (detectedMode !== 'server-api') return true;
    const res = await fetch('/api/auth/switch-user', {
        method: 'POST',
        credentials: 'include',
        headers: serverHeaders(true),
        body: JSON.stringify({ targetUserId }),
    });
    if (!res.ok) return false;
    const data = (await res.json()) as { ok: boolean; token?: string };
    if (data.token) inMemoryServerToken = data.token;
    return Boolean(data.ok);
}

export async function logoutServerSession(): Promise<void> {
    inMemoryServerToken = null;
    if (typeof window !== 'undefined' && window.electronAuth) {
        await window.electronAuth.logout();
        return;
    }
    if (detectedMode !== 'server-api') return;
    try {
        await fetch('/api/auth/logout', {
            method: 'POST',
            credentials: 'include',
            headers: serverHeaders(true),
        });
    } catch {
        // Ignore network errors during logout
    }
}

export async function seedInitialUsersRolesToServer(users: User[], roles: Role[]): Promise<void> {
    setStoredValue('erp_roles', roles);
    setStoredValue('erp_users', users, true);
}

export async function fetchDatabaseStats(): Promise<ElectronDbStats | null> {
    if (typeof window !== 'undefined' && window.electronStorage?.isElectron) {
        const stats = await window.electronStorage.getStats();
        lastKnownDbStats = stats;
        return stats;
    }
    if (detectedMode === 'server-api') {
        const res = await fetch('/api/storage/stats', {
            method: 'GET',
            credentials: 'include',
            headers: serverHeaders(false),
        });
        if (!res.ok) return null;
        const stats = (await res.json()) as ElectronDbStats;
        lastKnownDbStats = stats;
        return stats;
    }
    return null;
}

export async function verifyDatabaseIntegrity(): Promise<{ ok: boolean; status: string } | null> {
    if (typeof window !== 'undefined' && window.electronStorage?.isElectron) {
        return window.electronStorage.verifyIntegrity();
    }
    if (detectedMode === 'server-api') {
        const res = await fetch('/api/storage/verify', {
            method: 'POST',
            credentials: 'include',
            headers: serverHeaders(true),
        });
        if (!res.ok) return null;
        return (await res.json()) as { ok: boolean; status: string };
    }
    return null;
}

export function resolveExportDownloadFilename(
    contentDisposition: string | null
): string {
    if (contentDisposition) {
        const utf8Match = /filename\*=UTF-8''([^;\s]+)/i.exec(contentDisposition);
        if (utf8Match?.[1]) {
            try {
                const decoded = decodeURIComponent(utf8Match[1]).replace(/[/\\]/g, '_').trim();
                if (decoded) return decoded;
            } catch {
                // Fall through to standard filename parsing
            }
        }
        const basicMatch = /filename="?([^";\r\n]+)"?/i.exec(contentDisposition);
        if (basicMatch?.[1]) {
            const clean = basicMatch[1].replace(/[/\\]/g, '_').trim();
            if (clean) return clean;
        }
    }
    const today = new Date().toISOString().split('T')[0];
    return `erp_backup_${today}.json`;
}

export async function exportDatabaseBackup(): Promise<{
    ok: boolean;
    canceled?: boolean;
    filePath?: string;
    fileName?: string;
    sizeBytes?: number;
    error?: string;
}> {
    await flushStorageWrites();
    if (typeof window !== 'undefined' && window.electronStorage?.isElectron) {
        return window.electronStorage.exportBackupFile();
    }
    if (detectedMode === 'server-api') {
        const res = await fetch('/api/storage/export-db', {
            method: 'GET',
            credentials: 'include',
            headers: serverHeaders(false),
        });
        if (!res.ok) {
            return { ok: false, error: 'تعذر تصدير نسخة PostgreSQL من الخادم.' };
        }
        const fileName = resolveExportDownloadFilename(
            res.headers.get('content-disposition')
        );
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = fileName;
        link.click();
        URL.revokeObjectURL(url);
        return { ok: true, fileName, sizeBytes: blob.size };
    }
    return { ok: false, error: 'تعذر الاتصال بخادم PostgreSQL لتصدير النسخة.' };
}

export async function importPostgresBackupElectron(): Promise<{
    ok: boolean;
    canceled?: boolean;
    importedKeys?: number;
    stores?: Record<string, unknown>;
    revisionByKey?: Record<string, number>;
    fileName?: string;
    error?: string;
}> {
    if (typeof window !== 'undefined' && window.electronStorage?.isElectron) {
        const res = await window.electronStorage.importBackupFile();
        if (res.ok && res.stores) {
            replaceStoreRevisions(res.revisionByKey);
            for (const [k, v] of Object.entries(res.stores)) {
                mirrorStoreIntoCache(k, v);
            }
        }
        return res;
    }
    return { ok: false, error: 'استيراد نسخة قاعدة PostgreSQL متاح داخل تطبيق سطح المكتب.' };
}
