import React, { lazy, Suspense, useState, useEffect, useRef } from 'react';
import { buildReorderEmailPayloads, dispatchReorderEmail, isValidEmail } from './utils/reorderAlerts.ts';
import { CheckCircleIcon, XMarkIcon } from './components/icons/Icons.tsx';

import Sidebar from './components/Sidebar.tsx';
import Header from './components/Header.tsx';
const Dashboard = lazy(() => import('./components/Dashboard.tsx'));
const Items = lazy(() => import('./components/Items.tsx'));
const Warehouses = lazy(() => import('./components/Warehouses.tsx'));
const Transactions = lazy(() => import('./components/Transactions.tsx'));
const Stocktaking = lazy(() => import('./components/Stocktaking.tsx'));
const Purchases = lazy(() => import('./components/Purchases.tsx'));
const Sales = lazy(() => import('./components/Sales.tsx'));
const Invoices = lazy(() => import('./components/Invoices.tsx'));
const Vouchers = lazy(() => import('./components/Vouchers.tsx'));
const Accounts = lazy(() => import('./components/Accounts.tsx'));
const Reports = lazy(() => import('./components/Reports.tsx'));
const Users = lazy(() => import('./components/Users.tsx'));
const Barcode = lazy(() => import('./components/Barcode.tsx'));
const Backup = lazy(() => import('./components/Backup.tsx'));
const Settings = lazy(() => import('./components/Settings.tsx'));
import Login from './components/Login.tsx';
import type { ReportLaunchRequest } from './utils/reportsCatalog.ts';
import { appendAuditLog } from './utils/reportsCatalog.ts';
import {
    ACTIVE_REPORT_USER_STORAGE_KEY,
    canAccessPage,
    CURRENT_USER_STORAGE_KEY,
    getDefaultAllowedPage,
    loadRoles,
    mergeWithDefaultRoles,
    normalizeUsers,
    saveRoles,
    userCanRestoreBackup,
    userHasPermissions,
    userHasAnyPermission,
    USERS_STORAGE_KEY,
} from './utils/rbac.ts';
import { clearPrintHistory, DEFAULT_PRINT_SETTINGS } from './utils/printService.ts';
import { normalizeAppSettings } from './utils/settingsUtils.ts';
import {
    flushStorageWrites,
    getStoredJson,
    getStoredString,
    hasStoredKey,
    hydrateStorageEngine,
    logoutServerSession,
    removeStoredValue,
    setStoredValue,
    switchServerSessionUser,
    type StorageBootstrapInfo,
} from './utils/storageBridge.ts';
import type { Item, Warehouse, Transaction, Supplier, Customer, PurchaseInvoice, SalesInvoice, Account, JournalEntry, Voucher, User, Role, AppSettings } from './types.ts';

const defaultSettings: AppSettings = {
    companyName: '',
    companyPhone: '',
    companyAddress: '',
    taxNumber: '',
    currencyCode: 'EGP',
    currencySymbol: 'ج.م',
    taxRate: 14,
    invoicePrefixSales: 'SINV',
    invoicePrefixPurchase: 'PINV',
    invoiceFooterNote: '',
    lowStockAlertEnabled: true,
    defaultWarehouseId: '',
    emailReorderAlertEnabled: false,
    managerEmail: '',
    managerName: '',
    emailAlertTriggerLevel: 'reorder',
    emailAlertCooldownHours: 24,
    printSettings: DEFAULT_PRINT_SETTINGS,
    aiAnalysisEnabled: true,
    aiModel: 'gemini-4-hydrogen',
};

function loadStoredArray<T>(key: string, fallback: T[]): T[] {
    const parsed = getStoredJson<unknown>(key, fallback);
    return Array.isArray(parsed) ? (parsed as T[]) : fallback;
}

export type Page = 
    | 'dashboard' | 'items' | 'warehouses' | 'transactions' 
    | 'stocktaking' | 'purchases' | 'sales' | 'invoices' | 'vouchers' | 'accounts' 
    | 'reports' | 'users' | 'barcode' | 'backup' | 'settings';

const AppWorkspace: React.FC<{ bootstrapInfo: StorageBootstrapInfo }> = ({ bootstrapInfo }) => {
    const [isAuthenticated, setIsAuthenticated] = useState<boolean>(() => Boolean(bootstrapInfo.authenticated));
    const [currentPage, setCurrentPage] = useState<Page>('dashboard');

    const [warehouses, setWarehouses] = useState<Warehouse[]>(() => loadStoredArray('erp_warehouses', []));
    const [items, setItems] = useState<Item[]>(() => loadStoredArray('erp_items', []));
    const [transactions, setTransactions] = useState<Transaction[]>(() => loadStoredArray('erp_transactions', []));
    const [suppliers, setSuppliers] = useState<Supplier[]>(() => loadStoredArray('erp_suppliers', []));
    const [customers, setCustomers] = useState<Customer[]>(() => loadStoredArray('erp_customers', []));
    const [purchaseInvoices, setPurchaseInvoices] = useState<PurchaseInvoice[]>(() => loadStoredArray('erp_purchase_invoices', []));
    const [salesInvoices, setSalesInvoices] = useState<SalesInvoice[]>(() => loadStoredArray('erp_sales_invoices', []));
    const [accounts, setAccounts] = useState<Account[]>(() => loadStoredArray('erp_accounts', []));
    const [journalEntries, setJournalEntries] = useState<JournalEntry[]>(() => loadStoredArray('erp_journal_entries', []));
    const [vouchers, setVouchers] = useState<Voucher[]>(() => loadStoredArray('erp_vouchers', []));

    const [roles, setRoles] = useState<Role[]>(() =>
        bootstrapInfo.activeRole ? mergeWithDefaultRoles([bootstrapInfo.activeRole]) : loadRoles()
    );

    const [users, setUsers] = useState<User[]>(() => {
        const parsed = getStoredJson<unknown>(USERS_STORAGE_KEY, null);
        const initialRoles = loadRoles();
        return Array.isArray(parsed) && parsed.length > 0
            ? normalizeUsers(parsed as User[], initialRoles)
            : bootstrapInfo.activeUser
                ? normalizeUsers([bootstrapInfo.activeUser], initialRoles)
                : [];
    });

    const [currentUserId, setCurrentUserId] = useState<string>(() => {
        if (bootstrapInfo.activeUserId) {
            return bootstrapInfo.activeUserId;
        }
        return getStoredString(CURRENT_USER_STORAGE_KEY, 'user_1') || 'user_1';
    });

    const currentUser =
        users.find(u => u.id === currentUserId) ||
        (isAuthenticated ? null : users.find(u => u.isActive !== false) || users[0] || null);

    const [settings, setSettings] = useState<AppSettings>(() => {
        const saved = getStoredJson<Partial<AppSettings> | null>('erp_settings', null);
        if (!saved || typeof saved !== 'object') {
            return normalizeAppSettings(defaultSettings, defaultSettings, warehouses);
        }
        return normalizeAppSettings(saved, defaultSettings, warehouses);
    });

    const persistReady = isAuthenticated;
    const persistInitializedRef = useRef(false);
    const skipInitialSyncKeysRef = useRef<Set<string>>(new Set());

    if (persistReady && !persistInitializedRef.current) {
        persistInitializedRef.current = true;
        if (bootstrapInfo.mode === 'server-api' || bootstrapInfo.mode === 'electron-ipc') {
            const skip = new Set<string>();
            for (const k of [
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
                'erp_roles',
                'erp_users',
                'erp_current_user_id',
                'erp_settings',
            ]) {
                if (hasStoredKey(k)) {
                    skip.add(k);
                }
            }
            skipInitialSyncKeysRef.current = skip;
        }
    } else if (!persistReady && persistInitializedRef.current) {
        persistInitializedRef.current = false;
        skipInitialSyncKeysRef.current.clear();
    }

    const shouldSkipInitialSync = (key: string): boolean => {
        if (skipInitialSyncKeysRef.current.has(key)) {
            skipInitialSyncKeysRef.current.delete(key);
            return true;
        }
        return false;
    };

    const canPersistStore = (permissions: Parameters<typeof userHasAnyPermission>[1]): boolean => {
        return userHasAnyPermission(currentUser, [...permissions, 'manage_backup'], roles) ||
            userCanRestoreBackup(currentUser, roles);
    };

    // Persist through PostgreSQL via the server API or Electron IPC.
    useEffect(() => { if (persistReady && !shouldSkipInitialSync('erp_auth')) setStoredValue('erp_auth', isAuthenticated ? 'true' : 'false'); }, [isAuthenticated, persistReady]);
    useEffect(() => { if (persistReady && canPersistStore(['manage_warehouses']) && !shouldSkipInitialSync('erp_warehouses')) setStoredValue('erp_warehouses', warehouses); }, [warehouses, persistReady, currentUser, roles]);
    useEffect(() => { if (persistReady && canPersistStore(['manage_items']) && !shouldSkipInitialSync('erp_items')) setStoredValue('erp_items', items); }, [items, persistReady, currentUser, roles]);
    useEffect(() => { if (persistReady && canPersistStore(['manage_transactions']) && !shouldSkipInitialSync('erp_transactions')) setStoredValue('erp_transactions', transactions); }, [transactions, persistReady, currentUser, roles]);
    useEffect(() => { if (persistReady && canPersistStore(['manage_purchases']) && !shouldSkipInitialSync('erp_suppliers')) setStoredValue('erp_suppliers', suppliers); }, [suppliers, persistReady, currentUser, roles]);
    useEffect(() => { if (persistReady && canPersistStore(['manage_sales']) && !shouldSkipInitialSync('erp_customers')) setStoredValue('erp_customers', customers); }, [customers, persistReady, currentUser, roles]);
    useEffect(() => { if (persistReady && canPersistStore(['manage_purchases']) && !shouldSkipInitialSync('erp_purchase_invoices')) setStoredValue('erp_purchase_invoices', purchaseInvoices); }, [purchaseInvoices, persistReady, currentUser, roles]);
    useEffect(() => { if (persistReady && canPersistStore(['manage_sales']) && !shouldSkipInitialSync('erp_sales_invoices')) setStoredValue('erp_sales_invoices', salesInvoices); }, [salesInvoices, persistReady, currentUser, roles]);
    useEffect(() => { if (persistReady && canPersistStore(['manage_accounts']) && !shouldSkipInitialSync('erp_accounts')) setStoredValue('erp_accounts', accounts); }, [accounts, persistReady, currentUser, roles]);
    useEffect(() => { if (persistReady && canPersistStore(['manage_accounts']) && !shouldSkipInitialSync('erp_journal_entries')) setStoredValue('erp_journal_entries', journalEntries); }, [journalEntries, persistReady, currentUser, roles]);
    useEffect(() => { if (persistReady && canPersistStore(['manage_vouchers']) && !shouldSkipInitialSync('erp_vouchers')) setStoredValue('erp_vouchers', vouchers); }, [vouchers, persistReady, currentUser, roles]);
    useEffect(() => { if (persistReady && canPersistStore(['manage_users']) && !shouldSkipInitialSync('erp_roles')) saveRoles(roles); }, [roles, persistReady, currentUser, roles]);
    useEffect(() => { if (persistReady && canPersistStore(['manage_users']) && !shouldSkipInitialSync('erp_users')) setStoredValue(USERS_STORAGE_KEY, users); }, [users, persistReady, currentUser, roles]);
    useEffect(() => {
        if (persistReady && currentUser?.id && !shouldSkipInitialSync('erp_current_user_id')) {
            setStoredValue(CURRENT_USER_STORAGE_KEY, currentUser.id);
            setStoredValue(ACTIVE_REPORT_USER_STORAGE_KEY, currentUser.id);
        }
    }, [currentUser?.id, persistReady]);
    useEffect(() => {
        if (isAuthenticated && (!currentUser || currentUser.isActive === false)) {
            setIsAuthenticated(false);
            if (persistReady) setStoredValue('erp_auth', 'false', true);
        }
    }, [isAuthenticated, currentUser, persistReady]);
    useEffect(() => {
        if (persistReady && canPersistStore(['manage_settings']) && !shouldSkipInitialSync('erp_settings')) setStoredValue('erp_settings', settings);
        if (typeof document !== 'undefined') {
            document.title = settings.companyName?.trim()
                ? `${settings.companyName.trim()} — نظام إدارة المخازن والمحاسبة`
                : 'نظام إدارة المخازن والمحاسبة';
        }
    }, [settings, persistReady, currentUser, roles]);

    useEffect(() => {
        const handleUnload = () => {
            void flushStorageWrites(true);
        };
        window.addEventListener('beforeunload', handleUnload);
        window.addEventListener('pagehide', handleUnload);
        return () => {
            window.removeEventListener('beforeunload', handleUnload);
            window.removeEventListener('pagehide', handleUnload);
        };
    }, []);

    const [emailAlertBanner, setEmailAlertBanner] = useState<{ text: string; mailtoUrl?: string } | null>(null);
    const [storageProblem, setStorageProblem] = useState<{ type: string; message: string } | null>(null);
    const isSendingEmailRef = useRef(false);

    useEffect(() => {
        const handleStorageProblem = (event: Event) => {
            const detail = (event as CustomEvent<{ type?: string; message?: string }>).detail;
            if (detail?.message) {
                setStorageProblem({ type: detail.type || 'error', message: detail.message });
            }
        };
        window.addEventListener('erp:storage-problem', handleStorageProblem);
        return () => window.removeEventListener('erp:storage-problem', handleStorageProblem);
    }, []);

    useEffect(() => {
        if (!emailAlertBanner) return;
        const timer = setTimeout(() => setEmailAlertBanner(null), 12000);
        return () => clearTimeout(timer);
    }, [emailAlertBanner]);

    // Automatic manager email notification when any item reaches reorderPoint
    useEffect(() => {
        if (!isAuthenticated) return;
        if (!settings.emailReorderAlertEnabled || !isValidEmail(settings.managerEmail)) return;

        const triggerLevel = settings.emailAlertTriggerLevel || 'reorder';
        const alertPayloads = buildReorderEmailPayloads(items, warehouses, triggerLevel);

        let sentLog = getStoredJson<Record<string, { lastNotifiedAt: number; lastStock: number }>>(
            'erp_email_alert_sent_log',
            {}
        );
        if (!sentLog || typeof sentLog !== 'object' || Array.isArray(sentLog)) {
            sentLog = {};
        } else {
            sentLog = { ...sentLog };
        }

        // Prune items whose stock has recovered above threshold
        const alertedIds = new Set(alertPayloads.map(p => p.id));
        let logChanged = false;
        for (const existingId of Object.keys(sentLog)) {
            if (!alertedIds.has(existingId)) {
                delete sentLog[existingId];
                logChanged = true;
            }
        }
        if (logChanged) {
            setStoredValue('erp_email_alert_sent_log', sentLog);
        }

        if (alertPayloads.length === 0) return;

        const cooldownHours = Number(settings.emailAlertCooldownHours ?? 24);
        const now = Date.now();
        const itemsToNotify = alertPayloads.filter(payload => {
            const entry = sentLog[payload.id];
            if (!entry) return true;
            if (payload.currentStock < entry.lastStock) return true;
            if (cooldownHours > 0 && now - entry.lastNotifiedAt >= cooldownHours * 3600_000) return true;
            return false;
        });

        if (itemsToNotify.length === 0 || isSendingEmailRef.current) return;

        let cancelled = false;
        isSendingEmailRef.current = true;

        dispatchReorderEmail({
            settings,
            alertItems: itemsToNotify,
            isTest: false,
        })
            .then(result => {
                if (cancelled) return;
                const updatedLog = { ...sentLog };
                const sentTime = Date.now();
                for (const payload of itemsToNotify) {
                    updatedLog[payload.id] = {
                        lastNotifiedAt: sentTime,
                        lastStock: payload.currentStock,
                    };
                }
                setStoredValue('erp_email_alert_sent_log', updatedLog);

                if (result.deliveryMode === 'smtp') {
                    setEmailAlertBanner({
                        text: `تم إرسال تنبيه بريد إلكتروني تلقائي إلى ${result.recipient} بخصوص ${itemsToNotify.length} صنف وصل لمستوى إعادة الطلب.`,
                    });
                } else {
                    setEmailAlertBanner({
                        text: `تنبيه إعادة الطلب جاهز للإرسال إلى ${result.recipient} (${itemsToNotify.length} صنف) — لإرسال تلقائي أضف إعدادات SMTP في الخادم، أو افتح مسودة البريد الآن.`,
                        mailtoUrl: result.mailtoUrl,
                    });
                }
            })
            .catch(err => {
                console.error('Auto reorder email alert error:', err);
            })
            .finally(() => {
                isSendingEmailRef.current = false;
            });

        return () => {
            cancelled = true;
        };
    }, [isAuthenticated, items, warehouses, settings]);

    const [reportLaunchRequest, setReportLaunchRequest] = useState<ReportLaunchRequest | null>(null);

    useEffect(() => {
        const handler = (e: Event) => {
            const custom = e as CustomEvent<ReportLaunchRequest>;
            if (custom.detail?.reportId) {
                if (currentUser && !canAccessPage(currentUser, 'reports', roles)) {
                    appendAuditLog({
                        userId: currentUser.id,
                        userName: currentUser.name,
                        roleId: currentUser.roleId,
                        action: 'محاولة فتح تقرير غير مصرح به',
                        domain: 'مركز التقارير',
                        documentRef: custom.detail.reportId,
                        status: 'مرفوض_صلاحيات',
                        details: 'تم رفض الانتقال إلى مركز التقارير لعدم توفر صلاحية عرض التقارير',
                    });
                    return;
                }
                setReportLaunchRequest(custom.detail);
                setCurrentPage('reports');
            }
        };
        window.addEventListener('erp:open-report', handler);
        return () => window.removeEventListener('erp:open-report', handler);
    }, [currentUser, roles]);

    const handleNavigate = (page: Page) => {
        if (currentUser && !canAccessPage(currentUser, page, roles)) {
            appendAuditLog({
                userId: currentUser.id,
                userName: currentUser.name,
                roleId: currentUser.roleId,
                action: 'محاولة فتح شاشة غير مصرح بها',
                domain: 'صلاحيات الشاشات',
                documentRef: page,
                status: 'مرفوض_صلاحيات',
                details: `تم حظر الوصول إلى شاشة "${page}" لعدم توفر الصلاحية المطلوبة`,
            });
            return;
        }
        setCurrentPage(page);
    };

    const applyHydratedStores = (stores: Record<string, unknown>, fallbackUserId?: string) => {
        const activeUser = stores.__activeUser && typeof stores.__activeUser === 'object'
            ? stores.__activeUser as User
            : bootstrapInfo.activeUser;
        const activeRole = stores.__activeRole && typeof stores.__activeRole === 'object'
            ? stores.__activeRole as Role
            : bootstrapInfo.activeRole;
        const fallbackWarehouses: Warehouse[] = [];
        const nextWarehouses = Array.isArray(stores.erp_warehouses)
            ? (stores.erp_warehouses as Warehouse[])
            : fallbackWarehouses;
        setWarehouses(nextWarehouses);
        const fallbackItems: Item[] = [];
        setItems(Array.isArray(stores.erp_items) ? (stores.erp_items as Item[]) : fallbackItems);
        setTransactions(Array.isArray(stores.erp_transactions) ? (stores.erp_transactions as Transaction[]) : []);
        setSuppliers(Array.isArray(stores.erp_suppliers) ? (stores.erp_suppliers as Supplier[]) : []);
        setCustomers(Array.isArray(stores.erp_customers) ? (stores.erp_customers as Customer[]) : []);
        setPurchaseInvoices(Array.isArray(stores.erp_purchase_invoices) ? (stores.erp_purchase_invoices as PurchaseInvoice[]) : []);
        setSalesInvoices(Array.isArray(stores.erp_sales_invoices) ? (stores.erp_sales_invoices as SalesInvoice[]) : []);
        setAccounts(Array.isArray(stores.erp_accounts) ? (stores.erp_accounts as Account[]) : []);
        setJournalEntries(Array.isArray(stores.erp_journal_entries) ? (stores.erp_journal_entries as JournalEntry[]) : []);
        setVouchers(Array.isArray(stores.erp_vouchers) ? (stores.erp_vouchers as Voucher[]) : []);

        const resolvedRoles =
            Array.isArray(stores.erp_roles) && stores.erp_roles.length > 0
                ? (stores.erp_roles as Role[])
                : activeRole
                    ? mergeWithDefaultRoles([activeRole])
                    : loadRoles();
        setRoles(resolvedRoles);

        const resolvedUsers =
            Array.isArray(stores.erp_users) && stores.erp_users.length > 0
                ? normalizeUsers(stores.erp_users as User[], resolvedRoles)
                : activeUser
                    ? normalizeUsers([activeUser], resolvedRoles)
                    : [];
        setUsers(resolvedUsers);

        if (stores.erp_settings && typeof stores.erp_settings === 'object' && !Array.isArray(stores.erp_settings)) {
            setSettings(normalizeAppSettings(stores.erp_settings as Partial<AppSettings>, defaultSettings, nextWarehouses));
        } else {
            setSettings(normalizeAppSettings(defaultSettings, defaultSettings, nextWarehouses));
        }

        const storedUid = typeof stores.erp_current_user_id === 'string' ? stores.erp_current_user_id : undefined;
        const resolvedUid = fallbackUserId || storedUid || resolvedUsers[0]?.id || 'user_1';
        setCurrentUserId(resolvedUid);
        return { resolvedRoles, resolvedUsers };
    };

    const handleLogin = (
        authenticatedUser: User,
        upgradedPasswordHash?: string,
        serverStores?: Record<string, unknown>
    ) => {
        const nowIso = new Date().toISOString();
        let activeRoles = roles;

        if (serverStores) {
            const applied = applyHydratedStores(serverStores, authenticatedUser.id);
            activeRoles = applied.resolvedRoles;
        } else {
            setUsers(prev =>
                prev.map(u =>
                    u.id === authenticatedUser.id
                        ? {
                              ...u,
                              lastLoginAt: nowIso,
                              ...(upgradedPasswordHash ? { passwordHash: upgradedPasswordHash } : {}),
                          }
                        : u
                )
            );
        }

        setCurrentUserId(authenticatedUser.id);
        setStoredValue(CURRENT_USER_STORAGE_KEY, authenticatedUser.id);
        setStoredValue(ACTIVE_REPORT_USER_STORAGE_KEY, authenticatedUser.id);
        setStoredValue('erp_auth', 'true', true);
        setIsAuthenticated(true);
        setCurrentPage(getDefaultAllowedPage(authenticatedUser, activeRoles));
    };

    const handleLogout = () => {
        if (currentUser) {
            appendAuditLog({
                userId: currentUser.id,
                userName: currentUser.name,
                roleId: currentUser.roleId,
                action: 'تسجيل خروج',
                domain: 'المصادقة والجلسات',
                documentRef: currentUser.username || currentUser.id,
                status: 'نجاح',
                details: `تسجيل خروج المستخدم "${currentUser.name}"`,
            });
        }
        setStoredValue('erp_auth', 'false', true);
        void logoutServerSession();
        setIsAuthenticated(false);
    };

    const handleSwitchSessionUser = async (targetUser: User) => {
        if (targetUser.isActive === false) return;
        const allowed = await switchServerSessionUser(targetUser.id);
        if (!allowed) return;
        setCurrentUserId(targetUser.id);
        setStoredValue(CURRENT_USER_STORAGE_KEY, targetUser.id);
        setStoredValue(ACTIVE_REPORT_USER_STORAGE_KEY, targetUser.id);
        appendAuditLog({
            userId: currentUser?.id || targetUser.id,
            userName: currentUser?.name || targetUser.name,
            roleId: currentUser?.roleId || targetUser.roleId,
            action: 'تبديل الجلسة لمعاينة صلاحيات مستخدم',
            domain: 'إدارة المستخدمين والصلاحيات',
            documentRef: targetUser.username || targetUser.id,
            status: 'نجاح',
            details: `تم تبديل الجلسة النشطة إلى "${targetUser.name}" (${targetUser.roleId})`,
        });
        if (!canAccessPage(targetUser, currentPage, roles)) {
            setCurrentPage(getDefaultAllowedPage(targetUser, roles));
        }
    };

    const renderPage = () => {
        if (currentUser && !canAccessPage(currentUser, currentPage, roles)) {
            const fallbackPage = getDefaultAllowedPage(currentUser, roles);
            return (
                <div className="max-w-xl mx-auto mt-12 bg-gray-800/90 border border-amber-500/40 rounded-2xl p-8 text-center space-y-4">
                    <h2 className="text-xl font-bold text-white">صلاحيات غير كافية للوصول إلى هذه الشاشة</h2>
                    <p className="text-sm text-gray-300 leading-relaxed">
                        لا يملك حسابك الحالي ({currentUser.name}) الصلاحية اللازمة لفتح هذه الشاشة. يمكنك العودة إلى الشاشة الافتراضية المصرح بها لحسابك أو مراجعة مدير النظام.
                    </p>
                    <button
                        type="button"
                        onClick={() => setCurrentPage(fallbackPage)}
                        className="px-5 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold transition-colors"
                    >
                        الانتقال إلى الشاشة المصرح بها
                    </button>
                </div>
            );
        }

        switch (currentPage) {
            case 'dashboard':
                return (
                    <Dashboard
                        items={items}
                        setItems={setItems}
                        warehouses={warehouses}
                        transactions={transactions}
                        setTransactions={setTransactions}
                        suppliers={suppliers}
                        customers={customers}
                        purchaseInvoices={purchaseInvoices}
                        setPurchaseInvoices={setPurchaseInvoices}
                        salesInvoices={salesInvoices}
                        setSalesInvoices={setSalesInvoices}
                        vouchers={vouchers}
                        setVouchers={setVouchers}
                        accounts={accounts}
                        journalEntries={journalEntries}
                        setJournalEntries={setJournalEntries}
                        settings={settings}
                        onNavigate={handleNavigate}
                        canViewCosts={userHasPermissions(currentUser, ['view_item_costs'], roles)}
                        allowedWarehouseIds={currentUser?.allowedWarehouseIds}
                        canAccessTargetPage={target => canAccessPage(currentUser, target, roles)}
                        currentUserName={currentUser?.name}
                    />
                );
            case 'items':
                return (
                    <Items
                        items={items}
                        setItems={setItems}
                        warehouses={warehouses}
                        transactions={transactions}
                        salesInvoices={salesInvoices}
                        purchaseInvoices={purchaseInvoices}
                        currencySymbol={settings.currencySymbol}
                        canViewCosts={userHasPermissions(currentUser, ['view_item_costs'], roles)}
                        lowStockAlertEnabled={settings.lowStockAlertEnabled}
                    />
                );
            case 'warehouses':
                return (
                    <Warehouses
                        warehouses={warehouses}
                        setWarehouses={setWarehouses}
                        items={items}
                        setItems={setItems}
                        transactions={transactions}
                        setTransactions={setTransactions}
                        salesInvoices={salesInvoices}
                        purchaseInvoices={purchaseInvoices}
                        currencySymbol={settings.currencySymbol}
                        defaultWarehouseId={settings.defaultWarehouseId}
                    />
                );
            case 'transactions':
                return (
                    <Transactions
                        transactions={transactions}
                        setTransactions={setTransactions}
                        items={items}
                        setItems={setItems}
                        warehouses={warehouses}
                        currencySymbol={settings.currencySymbol}
                        companyName={settings.companyName}
                        settings={settings}
                        currentUserName={currentUser?.name}
                        allowedWarehouseIds={currentUser?.allowedWarehouseIds}
                        canViewCosts={userHasPermissions(currentUser, ['view_item_costs'], roles)}
                    />
                );
            case 'stocktaking':
                return (
                    <Stocktaking
                        items={items}
                        warehouses={warehouses}
                        transactions={transactions}
                        setItems={setItems}
                        setTransactions={setTransactions}
                        currencySymbol={settings.currencySymbol}
                        companyName={settings.companyName}
                        defaultWarehouseId={settings.defaultWarehouseId}
                        settings={settings}
                        currentUserName={currentUser?.name}
                        allowedWarehouseIds={currentUser?.allowedWarehouseIds}
                        canViewCosts={userHasPermissions(currentUser, ['view_item_costs'], roles)}
                    />
                );
            case 'purchases':
                return (
                    <Purchases
                        suppliers={suppliers}
                        setSuppliers={setSuppliers}
                        purchaseInvoices={purchaseInvoices}
                        setPurchaseInvoices={setPurchaseInvoices}
                        items={items}
                        setItems={setItems}
                        warehouses={warehouses}
                        transactions={transactions}
                        setTransactions={setTransactions}
                        vouchers={vouchers}
                        setVouchers={setVouchers}
                        accounts={accounts}
                        journalEntries={journalEntries}
                        setJournalEntries={setJournalEntries}
                        settings={settings}
                        allowedWarehouseIds={currentUser?.allowedWarehouseIds}
                        canViewCosts={userHasPermissions(currentUser, ['view_item_costs'], roles)}
                        currentUserName={currentUser?.name}
                    />
                );
            case 'sales':
                return (
                    <Sales
                        customers={customers}
                        setCustomers={setCustomers}
                        salesInvoices={salesInvoices}
                        setSalesInvoices={setSalesInvoices}
                        items={items}
                        setItems={setItems}
                        warehouses={warehouses}
                        transactions={transactions}
                        setTransactions={setTransactions}
                        vouchers={vouchers}
                        setVouchers={setVouchers}
                        accounts={accounts}
                        journalEntries={journalEntries}
                        setJournalEntries={setJournalEntries}
                        settings={settings}
                        canViewCosts={userHasPermissions(currentUser, ['view_item_costs'], roles)}
                        allowedWarehouseIds={currentUser?.allowedWarehouseIds}
                        currentUserName={currentUser?.name}
                    />
                );
            case 'invoices':
                return (
                    <Invoices
                        salesInvoices={salesInvoices}
                        setSalesInvoices={setSalesInvoices}
                        purchaseInvoices={purchaseInvoices}
                        setPurchaseInvoices={setPurchaseInvoices}
                        items={items}
                        setItems={setItems}
                        warehouses={warehouses}
                        customers={customers}
                        suppliers={suppliers}
                        transactions={transactions}
                        setTransactions={setTransactions}
                        vouchers={vouchers}
                        setVouchers={setVouchers}
                        accounts={accounts}
                        journalEntries={journalEntries}
                        setJournalEntries={setJournalEntries}
                        settings={settings}
                        allowedWarehouseIds={currentUser?.allowedWarehouseIds}
                        canAccessSales={userHasPermissions(currentUser, ['manage_sales'], roles)}
                        canAccessPurchases={userHasPermissions(currentUser, ['manage_purchases'], roles)}
                        canViewCosts={userHasPermissions(currentUser, ['view_item_costs'], roles)}
                        currentUserName={currentUser?.name}
                    />
                );
            case 'vouchers':
                return (
                    <Vouchers
                        vouchers={vouchers}
                        setVouchers={setVouchers}
                        customers={customers}
                        suppliers={suppliers}
                        salesInvoices={salesInvoices}
                        setSalesInvoices={setSalesInvoices}
                        purchaseInvoices={purchaseInvoices}
                        setPurchaseInvoices={setPurchaseInvoices}
                        accounts={accounts}
                        journalEntries={journalEntries}
                        setJournalEntries={setJournalEntries}
                        currencySymbol={settings.currencySymbol}
                        companyName={settings.companyName}
                        taxNumber={settings.taxNumber}
                        settings={settings}
                        currentUserName={currentUser?.name}
                    />
                );
            case 'accounts':
                return (
                    <Accounts
                        accounts={accounts}
                        setAccounts={setAccounts}
                        journalEntries={journalEntries}
                        setJournalEntries={setJournalEntries}
                        salesInvoices={salesInvoices}
                        purchaseInvoices={purchaseInvoices}
                        vouchers={vouchers}
                        customers={customers}
                        suppliers={suppliers}
                        currencySymbol={settings.currencySymbol}
                        companyName={settings.companyName}
                        taxNumber={settings.taxNumber}
                        settings={settings}
                    />
                );
            case 'reports':
                return (
                    <Reports
                        items={items}
                        warehouses={warehouses}
                        transactions={transactions}
                        salesInvoices={salesInvoices}
                        purchaseInvoices={purchaseInvoices}
                        customers={customers}
                        suppliers={suppliers}
                        vouchers={vouchers}
                        accounts={accounts}
                        journalEntries={journalEntries}
                        users={users}
                        roles={roles}
                        currentUser={currentUser}
                        settings={settings}
                        currencySymbol={settings.currencySymbol}
                        onNavigate={handleNavigate}
                        launchRequest={reportLaunchRequest}
                    />
                );
            case 'users':
                return (
                    <Users
                        users={users}
                        setUsers={setUsers}
                        roles={roles}
                        setRoles={setRoles}
                        warehouses={warehouses}
                        transactions={transactions}
                        vouchers={vouchers}
                        currentUser={currentUser}
                        onSwitchSessionUser={handleSwitchSessionUser}
                    />
                );
            case 'barcode':
                return (
                    <Barcode
                        items={items}
                        currencySymbol={settings.currencySymbol}
                        companyName={settings.companyName}
                        settings={settings}
                    />
                );
            case 'backup':
                return (
                    <Backup
                        items={items}
                        warehouses={warehouses}
                        transactions={transactions}
                        suppliers={suppliers}
                        customers={customers}
                        purchaseInvoices={purchaseInvoices}
                        salesInvoices={salesInvoices}
                        accounts={accounts}
                        journalEntries={journalEntries}
                        vouchers={vouchers}
                        users={users}
                        roles={roles}
                        settings={settings}
                        currentUser={currentUser}
                        onNavigate={page => handleNavigate(page as Page)}
                        canAccessTargetPage={target => canAccessPage(currentUser, target, roles)}
                        onRestoreSessionUser={userId => setCurrentUserId(userId)}
                        onApplyPostgresStores={importedStores => {
                            applyHydratedStores(importedStores);
                        }}
                        setAllData={{
                            setItems,
                            setWarehouses,
                            setTransactions,
                            setSuppliers,
                            setCustomers,
                            setPurchaseInvoices,
                            setSalesInvoices,
                            setAccounts,
                            setJournalEntries,
                            setVouchers,
                            setUsers,
                            setRoles,
                            setSettings,
                        }}
                        onResetDefaults={() => {
                            setItems([]);
                            setWarehouses([]);
                            setTransactions([]);
                            setSuppliers([]);
                            setCustomers([]);
                            setPurchaseInvoices([]);
                            setSalesInvoices([]);
                            setAccounts([]);
                            setJournalEntries([]);
                            setVouchers([]);
                            setSettings(normalizeAppSettings(defaultSettings, defaultSettings, []));
                            removeStoredValue('erp_email_alert_sent_log');
                            removeStoredValue('erp_stocktaking_drafts');
                            removeStoredValue('erp_read_notifications');
                            clearPrintHistory();
                            void flushStorageWrites();
                        }}
                    />
                );
            case 'settings':
                return (
                    <Settings
                        settings={settings}
                        setSettings={setSettings}
                        defaultSettings={defaultSettings}
                        warehouses={warehouses}
                        items={items}
                        salesInvoices={salesInvoices}
                        purchaseInvoices={purchaseInvoices}
                        currentUser={currentUser}
                        onNavigate={page => handleNavigate(page as Page)}
                        canAccessTargetPage={target => canAccessPage(currentUser, target, roles)}
                    />
                );
            default:
                return (
                    <Dashboard
                        items={items}
                        setItems={setItems}
                        warehouses={warehouses}
                        transactions={transactions}
                        setTransactions={setTransactions}
                        suppliers={suppliers}
                        customers={customers}
                        purchaseInvoices={purchaseInvoices}
                        setPurchaseInvoices={setPurchaseInvoices}
                        salesInvoices={salesInvoices}
                        setSalesInvoices={setSalesInvoices}
                        vouchers={vouchers}
                        setVouchers={setVouchers}
                        accounts={accounts}
                        journalEntries={journalEntries}
                        setJournalEntries={setJournalEntries}
                        settings={settings}
                        onNavigate={handleNavigate}
                        canViewCosts={userHasPermissions(currentUser, ['view_item_costs'], roles)}
                        allowedWarehouseIds={currentUser?.allowedWarehouseIds}
                        canAccessTargetPage={target => canAccessPage(currentUser, target, roles)}
                        currentUserName={currentUser?.name}
                    />
                );
        }
    };
    
    if (!isAuthenticated) {
        return (
            <Login
                companyName={bootstrapInfo.companyName || settings.companyName}
                storageMode={bootstrapInfo.mode}
                requiresSetup={bootstrapInfo.requiresSetup}
                onLogin={handleLogin}
            />
        );
    }

    return (
        <div className="flex h-screen bg-gray-900 text-gray-200 font-sans selection:bg-indigo-500 selection:text-white" dir="rtl">
            <Sidebar
                currentPage={currentPage}
                setCurrentPage={handleNavigate}
                onLogout={handleLogout}
                currentUser={currentUser}
                roles={roles}
                companyName={settings.companyName}
            />
            <div className="flex-1 flex flex-col overflow-hidden">
                <Header
                    currentPage={currentPage}
                    onNavigate={handleNavigate}
                    items={items}
                    warehouses={warehouses}
                    salesInvoices={salesInvoices}
                    purchaseInvoices={purchaseInvoices}
                    customers={customers}
                    suppliers={suppliers}
                    vouchers={vouchers}
                    settings={settings}
                    currentUser={currentUser}
                    roles={roles}
                />
                <main className="flex-1 overflow-x-hidden overflow-y-auto bg-gray-900 p-8">
                    {storageProblem && (
                        <div
                            role="alert"
                            className={`mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 text-sm ${
                                storageProblem.type === 'conflict'
                                    ? 'border-amber-500/50 bg-amber-950/50 text-amber-100'
                                    : 'border-red-500/50 bg-red-950/50 text-red-100'
                            }`}
                        >
                            <span>{storageProblem.message}</span>
                            <div className="flex items-center gap-2">
                                {storageProblem.type === 'conflict' && (
                                    <button
                                        type="button"
                                        onClick={() => window.location.reload()}
                                        className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-500"
                                    >
                                        إعادة تحميل البيانات
                                    </button>
                                )}
                                <button
                                    type="button"
                                    onClick={() => setStorageProblem(null)}
                                    className="rounded-lg px-2 py-1 text-xs opacity-80 hover:opacity-100"
                                >
                                    إغلاق
                                </button>
                            </div>
                        </div>
                    )}
                    {emailAlertBanner && (
                        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/40 bg-emerald-950/50 px-4 py-3 text-sm text-emerald-200">
                            <div className="flex items-center gap-2.5">
                                <CheckCircleIcon className="w-5 h-5 text-emerald-400 shrink-0" />
                                <span>{emailAlertBanner.text}</span>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                                {emailAlertBanner.mailtoUrl && (
                                    <a
                                        href={emailAlertBanner.mailtoUrl}
                                        className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium whitespace-nowrap transition-colors"
                                    >
                                        فتح مسودة البريد
                                    </a>
                                )}
                                <button
                                    type="button"
                                    onClick={() => setEmailAlertBanner(null)}
                                    className="p-1 rounded-lg text-emerald-300/80 hover:text-white hover:bg-emerald-900/60 transition-colors"
                                    aria-label="إغلاق التنبيه"
                                >
                                    <XMarkIcon className="w-4 h-4" />
                                </button>
                            </div>
                        </div>
                    )}
                    <Suspense
                        fallback={
                            <div className="flex min-h-[280px] items-center justify-center rounded-xl border border-gray-800 bg-gray-900/40">
                                <div className="flex items-center gap-3 text-sm text-gray-400">
                                    <span className="w-6 h-6 rounded-full border-2 border-indigo-500 border-t-transparent animate-spin" />
                                    جاري تحميل الشاشة...
                                </div>
                            </div>
                        }
                    >
                        {renderPage()}
                    </Suspense>
                </main>
            </div>
        </div>
    );
};

const App: React.FC = () => {
    const [bootstrapInfo, setBootstrapInfo] = useState<StorageBootstrapInfo | null>(null);
    const [bootstrapError, setBootstrapError] = useState('');

    useEffect(() => {
        let active = true;
        hydrateStorageEngine()
            .then(info => {
                if (active) setBootstrapInfo(info);
            })
            .catch(error => {
                if (active) setBootstrapError(error instanceof Error ? error.message : String(error));
            });
        return () => {
            active = false;
        };
    }, []);

    if (bootstrapError) {
        return (
            <div className="flex items-center justify-center min-h-screen bg-gray-900 text-gray-200 p-6" dir="rtl">
                <div className="bg-gray-800 border border-red-500/40 rounded-2xl px-8 py-7 text-center space-y-3 shadow-2xl max-w-lg w-full">
                    <h2 className="text-base font-bold text-white">تعذر الاتصال بقاعدة PostgreSQL</h2>
                    <p className="text-sm text-red-300 break-words">{bootstrapError}</p>
                    <p className="text-xs text-gray-400">تحقق من اتصال الخادم وإعدادات DATABASE_URL ثم أعد تحميل التطبيق.</p>
                </div>
            </div>
        );
    }

    if (!bootstrapInfo) {
        return (
            <div className="flex items-center justify-center min-h-screen bg-gray-900 text-gray-200 p-6" dir="rtl">
                <div className="bg-gray-800 border border-gray-700 rounded-2xl px-8 py-7 text-center space-y-3 shadow-2xl max-w-sm w-full">
                    <div className="w-10 h-10 mx-auto rounded-full border-2 border-indigo-500 border-t-transparent animate-spin" />
                    <h2 className="text-base font-bold text-white">جاري الاتصال بقاعدة PostgreSQL</h2>
                    <p className="text-xs text-gray-400">يتم التحقق من الاتصال وتحميل بيانات النظام بأمان...</p>
                </div>
            </div>
        );
    }

    return <AppWorkspace bootstrapInfo={bootstrapInfo} />;
};

export default App;
