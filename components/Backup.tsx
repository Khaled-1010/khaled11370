import React, { useEffect, useMemo, useState } from 'react';
import type {
    Account,
    AppSettings,
    Customer,
    Item,
    JournalEntry,
    PurchaseInvoice,
    Role,
    SalesInvoice,
    Supplier,
    Transaction,
    User,
    Voucher,
    Warehouse,
} from '../types.ts';
import { auditSystemIntegrity, repairSystemIntegrity } from '../utils/erpIntegrity.ts';
import {
    ensureActiveAdminUser,
    mergeWithDefaultRoles,
    userCanExportBackup,
    userCanExportSecurityData,
    userCanRestoreBackup,
    userHasPermissions,
    type ErpPageId,
} from '../utils/rbac.ts';
import { normalizeAppSettings } from '../utils/settingsUtils.ts';
import { appendAuditLog } from '../utils/reportsCatalog.ts';
import {
    ALL_MODULES,
    applyAuxiliaryModules,
    AUXILIARY_MODULES,
    BACKUP_PRESETS,
    computeImportDiff,
    CORE_MODULES,
    estimateLocalStorageStats,
    finalizeBackupPayload,
    getModuleCountFromPayload,
    LAST_BACKUP_KEY,
    loadAuxiliaryStores,
    loadSnapshotsSafe,
    mergeRecordsByMode,
    MODULE_LABELS,
    persistSnapshotsSafe,
    resolveSessionUserAfterRestore,
    simulateRestoredSystemState,
    validateBackupPayload,
    type BackupPayload,
    type ChecksumStatus,
    type LocalSnapshot,
    type ModuleKey,
    type RestoreMode,
} from '../utils/backupUtils.ts';
import {
    formatArabicAmount,
    formatArabicNumber,
    formatArabicPercent,
    toArabicDigits,
} from '../utils/arabicNumbers.ts';
import {
    ArrowDownTrayIcon,
    ArrowPathIcon,
    ArrowUpTrayIcon,
    CheckCircleIcon,
    TrashIcon,
} from './icons/Icons.tsx';
import type { ElectronDbStats } from '../types/electron.d.ts';
import {
    exportSqliteDatabaseFile,
    fetchDatabaseStats,
    flushStorageWrites,
    getStorageBackendMode,
    getStoredString,
    importSqliteDatabaseFileElectron,
    setStoredValue,
    verifyDatabaseIntegrity,
} from '../utils/storageBridge.ts';

interface BackupProps {
    items: Item[];
    warehouses: Warehouse[];
    transactions: Transaction[];
    suppliers: Supplier[];
    customers: Customer[];
    purchaseInvoices: PurchaseInvoice[];
    salesInvoices: SalesInvoice[];
    accounts: Account[];
    journalEntries: JournalEntry[];
    vouchers: Voucher[];
    users: User[];
    roles?: Role[];
    settings: AppSettings;
    currentUser?: User | null;
    onNavigate?: (page: ErpPageId) => void;
    canAccessTargetPage?: (page: ErpPageId) => boolean;
    onRestoreSessionUser?: (userId: string) => void;
    onApplySqliteStores?: (stores: Record<string, unknown>) => void;
    setAllData: {
        setItems: React.Dispatch<React.SetStateAction<Item[]>>;
        setWarehouses: React.Dispatch<React.SetStateAction<Warehouse[]>>;
        setTransactions: React.Dispatch<React.SetStateAction<Transaction[]>>;
        setSuppliers: React.Dispatch<React.SetStateAction<Supplier[]>>;
        setCustomers: React.Dispatch<React.SetStateAction<Customer[]>>;
        setPurchaseInvoices: React.Dispatch<React.SetStateAction<PurchaseInvoice[]>>;
        setSalesInvoices: React.Dispatch<React.SetStateAction<SalesInvoice[]>>;
        setAccounts: React.Dispatch<React.SetStateAction<Account[]>>;
        setJournalEntries: React.Dispatch<React.SetStateAction<JournalEntry[]>>;
        setVouchers: React.Dispatch<React.SetStateAction<Voucher[]>>;
        setUsers: React.Dispatch<React.SetStateAction<User[]>>;
        setRoles?: React.Dispatch<React.SetStateAction<Role[]>>;
        setSettings: React.Dispatch<React.SetStateAction<AppSettings>>;
    };
    onResetDefaults: () => void;
}

const DOMAIN_TARGET_PAGE: Record<string, ErpPageId> = {
    inventory: 'items',
    transactions: 'transactions',
    invoices: 'invoices',
    vouchers: 'vouchers',
    accounting: 'accounts',
    users: 'users',
};

const RESTORE_MODE_OPTIONS: { id: RestoreMode; label: string; hint: string }[] = [
    {
        id: 'replace',
        label: 'استبدال كامل',
        hint: 'استبدال سجلات الأقسام المحددة بالكامل بمحتوى النسخة.',
    },
    {
        id: 'merge_keep',
        label: 'دمج (الجديد فقط)',
        hint: 'إضافة السجلات الجديدة فقط مع الإبقاء على السجلات الحالية المتطابقة.',
    },
    {
        id: 'merge_overwrite',
        label: 'دمج وتحديث',
        hint: 'إضافة السجلات الجديدة وتحديث السجلات المتطابقة في المعرّف.',
    },
];

const Backup: React.FC<BackupProps> = ({
    items,
    warehouses,
    transactions,
    suppliers,
    customers,
    purchaseInvoices,
    salesInvoices,
    accounts,
    journalEntries,
    vouchers,
    users,
    roles = [],
    settings,
    currentUser = null,
    onNavigate,
    canAccessTargetPage,
    onRestoreSessionUser,
    onApplySqliteStores,
    setAllData,
    onResetDefaults,
}) => {
    const canExportBackup = userCanExportBackup(currentUser, roles);
    const canRestoreBackup = userCanRestoreBackup(currentUser, roles);
    const canExportSecurityData = userCanExportSecurityData(currentUser, roles);
    const canRestoreSecurityData = userHasPermissions(currentUser, ['manage_users'], roles);
    const exportableModules = canExportSecurityData
        ? ALL_MODULES
        : ALL_MODULES.filter(key => !['users', 'roles', 'auditLogs'].includes(key));
    const [selectedExportModules, setSelectedExportModules] = useState<ModuleKey[]>(() =>
        exportableModules
    );
    const [exportNote, setExportNote] = useState('');
    const [statusBanner, setStatusBanner] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);

    const storageMode = getStorageBackendMode();
    const [dbStats, setDbStats] = useState<ElectronDbStats | null>(null);
    const [isDbBusy, setIsDbBusy] = useState(false);

    const [lastBackupAt, setLastBackupAt] = useState<string>(() => getStoredString(LAST_BACKUP_KEY, ''));
    const [snapshots, setSnapshots] = useState<LocalSnapshot[]>(() => loadSnapshotsSafe());
    const [snapshotFilter, setSnapshotFilter] = useState<'all' | 'manual' | 'auto'>('all');

    const [snapshotLabel, setSnapshotLabel] = useState('');
    const [confirmSnapshotRestoreId, setConfirmSnapshotRestoreId] = useState<string | null>(null);
    const [confirmResetDefaults, setConfirmResetDefaults] = useState(false);

    // Import & Pre-restore simulation state
    const [pendingImport, setPendingImport] = useState<{
        sourceType: 'file' | 'snapshot';
        fileName: string;
        payload: BackupPayload;
        availableKeys: ModuleKey[];
        selectedKeys: ModuleKey[];
        mode: RestoreMode;
        checksumStatus: ChecksumStatus;
        skippedByModule: Partial<Record<ModuleKey, number>>;
        totalSkipped: number;
        autoRepairAfterRestore: boolean;
    } | null>(null);

    const [auxTick, setAuxTick] = useState(0);
    const auxStores = useMemo(() => loadAuxiliaryStores(), [auxTick, items, transactions, settings, users, roles]);
    const storageStats = useMemo(() => estimateLocalStorageStats(), [snapshots, auxTick, items, salesInvoices]);

    useEffect(() => {
        const res = persistSnapshotsSafe(snapshots);
        if (!res.ok) {
            setStatusBanner({
                type: 'error',
                text: 'تعذر حفظ اللقطة محلياً. يرجى حذف بعض اللقطات القديمة أو تصدير نسخة خارجية.',
            });
        } else if (res.trimmedCount > 0) {
            setSnapshots(res.savedSnapshots);
        }
    }, [snapshots]);

    const refreshDbStats = async () => {
        if (storageMode === 'browser-local') return;
        try {
            await flushStorageWrites();
            const stats = await fetchDatabaseStats();
            if (stats) setDbStats(stats);
        } catch {
            // Ignore optional stats polling errors
        }
    };

    useEffect(() => {
        void refreshDbStats();
    }, [storageMode, auxTick]);

    const showStatus = (type: 'success' | 'error' | 'info', text: string) => {
        setStatusBanner({ type, text });
        setTimeout(() => {
            setStatusBanner(prev => (prev?.text === text ? null : prev));
        }, 5500);
    };

    const recordBackupAudit = (action: string, details: string, status: 'نجاح' | 'تنبيه' = 'نجاح') => {
        if (!currentUser) return;
        appendAuditLog({
            userId: currentUser.id,
            userName: currentUser.name,
            roleId: currentUser.roleId,
            action,
            domain: 'النسخ الاحتياطي وسلامة البيانات',
            documentRef: 'BACKUP',
            status,
            details,
        });
        setAuxTick(t => t + 1);
    };

    const currentCoreState = useMemo(
        () => ({
            items,
            warehouses,
            transactions,
            suppliers,
            customers,
            purchaseInvoices,
            salesInvoices,
            accounts,
            journalEntries,
            vouchers,
            settings,
            ...(canExportSecurityData ? { users, roles } : {}),
        }),
        [
            items,
            warehouses,
            transactions,
            suppliers,
            customers,
            purchaseInvoices,
            salesInvoices,
            accounts,
            journalEntries,
            vouchers,
            settings,
            users,
            roles,
        ]
    );

    const currentPayload: BackupPayload = useMemo(
        () =>
            finalizeBackupPayload(
                {
                    appName: settings.companyName,
                    exportedBy: currentUser?.name || 'النظام',
                    exportNote: exportNote.trim() || undefined,
                    exportDate: new Date().toISOString(),
                    items,
                    warehouses,
                    transactions,
                    suppliers,
                    customers,
                    purchaseInvoices,
                    salesInvoices,
                    accounts,
                    journalEntries,
                    vouchers,
                    users,
                    roles,
                    settings,
                    printerProfiles: auxStores.printerProfiles,
                    printHistory: auxStores.printHistory,
                    ...(canExportSecurityData ? { auditLogs: auxStores.auditLogs } : {}),
                    stocktakingDrafts: auxStores.stocktakingDrafts,
                },
                ALL_MODULES
            ),
        [
            settings,
            currentUser?.name,
            exportNote,
            items,
            warehouses,
            transactions,
            suppliers,
            customers,
            purchaseInvoices,
            salesInvoices,
            accounts,
            journalEntries,
            vouchers,
            users,
            roles,
            auxStores,
            canExportSecurityData,
        ]
    );

    const moduleCounts: Record<ModuleKey, number> = useMemo(
        () => ({
            items: items.length,
            warehouses: warehouses.length,
            transactions: transactions.length,
            salesInvoices: salesInvoices.length,
            purchaseInvoices: purchaseInvoices.length,
            customers: customers.length,
            suppliers: suppliers.length,
            accounts: accounts.length,
            journalEntries: journalEntries.length,
            vouchers: vouchers.length,
            users: users.length,
            roles: roles.length,
            settings: 1,
            printerProfiles: auxStores.printerProfiles.length,
            printHistory: Object.keys(auxStores.printHistory).length,
            auditLogs: auxStores.auditLogs.length,
            stocktakingDrafts: Object.keys(auxStores.stocktakingDrafts).length,
        }),
        [
            items,
            warehouses,
            transactions,
            salesInvoices,
            purchaseInvoices,
            customers,
            suppliers,
            accounts,
            journalEntries,
            vouchers,
            users,
            roles,
            auxStores,
        ]
    );

    const totalCoreRecords = useMemo(
        () =>
            items.length +
            warehouses.length +
            transactions.length +
            salesInvoices.length +
            purchaseInvoices.length +
            customers.length +
            suppliers.length +
            accounts.length +
            journalEntries.length +
            vouchers.length +
            users.length +
            roles.length,
        [
            items,
            warehouses,
            transactions,
            salesInvoices,
            purchaseInvoices,
            customers,
            suppliers,
            accounts,
            journalEntries,
            vouchers,
            users,
            roles,
        ]
    );

    const totalAuxRecords = useMemo(
        () =>
            moduleCounts.printerProfiles +
            moduleCounts.printHistory +
            moduleCounts.auditLogs +
            moduleCounts.stocktakingDrafts,
        [moduleCounts]
    );

    const estimatedSizeKb = useMemo(() => {
        const bytes = new Blob([JSON.stringify(currentPayload)]).size;
        return Math.max(1, Math.round((bytes / 1024) * 10) / 10);
    }, [currentPayload]);

    const integrityReport = useMemo(() => auditSystemIntegrity(currentCoreState), [currentCoreState]);
    const [lastRepairActions, setLastRepairActions] = useState<string[]>([]);

    const importDiffList = useMemo(() => {
        if (!pendingImport) return [];
        return computeImportDiff(
            {
                ...currentCoreState,
                ...auxStores,
            },
            pendingImport.payload,
            pendingImport.selectedKeys,
            pendingImport.mode,
            pendingImport.skippedByModule
        );
    }, [pendingImport, currentCoreState, auxStores]);

    const importSimulation = useMemo(() => {
        if (!pendingImport) return null;
        return simulateRestoredSystemState(
            currentCoreState,
            pendingImport.payload,
            pendingImport.selectedKeys,
            pendingImport.mode
        );
    }, [pendingImport, currentCoreState]);

    const createLocalSnapshot = (label: string, kind: 'manual' | 'auto' = 'manual') => {
        const serialized = JSON.stringify(currentPayload);
        const sizeKb = Math.max(1, Math.round((new Blob([serialized]).size / 1024) * 10) / 10);
        const snap: LocalSnapshot = {
            id: `snap_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
            kind,
            label: label.trim() || (kind === 'auto' ? 'نقطة أمان تلقائية' : 'نقطة استعادة يدوية'),
            createdAt: new Date().toISOString(),
            createdBy: currentUser?.name || 'النظام',
            totalRecords: totalCoreRecords + totalAuxRecords,
            sizeKb,
            integrityScore: integrityReport.score,
            payload: currentPayload,
        };
        setSnapshots(prev => [snap, ...prev].slice(0, 12));
        return snap;
    };

    const toggleExportModule = (key: ModuleKey) => {
        if (!exportableModules.includes(key)) return;
        setSelectedExportModules(prev =>
            prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]
        );
    };

    const handleExportJson = () => {
        if (!canExportBackup) {
            showStatus('error', 'صلاحية تصدير النسخ الاحتياطية مطلوبة.');
            return;
        }
        if (selectedExportModules.length === 0) {
            showStatus('error', 'يرجى تحديد قسم واحد على الأقل لتصديره.');
            return;
        }

        const exportModules = selectedExportModules.filter(key =>
            canExportSecurityData || !['users', 'roles', 'auditLogs'].includes(key)
        );
        if (exportModules.length === 0) {
            showStatus('error', 'لا توجد أقسام متاحة للتصدير ضمن صلاحيات حسابك.');
            return;
        }
        const partial: Omit<BackupPayload, 'checksum' | 'manifest'> = {
            appName: settings.companyName,
            exportedBy: currentUser?.name || 'النظام',
            exportNote: exportNote.trim() || undefined,
            exportDate: new Date().toISOString(),
        };

        if (exportModules.includes('items')) partial.items = items;
        if (exportModules.includes('warehouses')) partial.warehouses = warehouses;
        if (exportModules.includes('transactions')) partial.transactions = transactions;
        if (exportModules.includes('suppliers')) partial.suppliers = suppliers;
        if (exportModules.includes('customers')) partial.customers = customers;
        if (exportModules.includes('purchaseInvoices')) partial.purchaseInvoices = purchaseInvoices;
        if (exportModules.includes('salesInvoices')) partial.salesInvoices = salesInvoices;
        if (exportModules.includes('accounts')) partial.accounts = accounts;
        if (exportModules.includes('journalEntries')) partial.journalEntries = journalEntries;
        if (exportModules.includes('vouchers')) partial.vouchers = vouchers;
        if (exportModules.includes('users') && canExportSecurityData) partial.users = users;
        if (exportModules.includes('roles') && canExportSecurityData) partial.roles = roles;
        if (exportModules.includes('settings')) partial.settings = settings;
        if (exportModules.includes('printerProfiles')) partial.printerProfiles = auxStores.printerProfiles;
        if (exportModules.includes('printHistory')) partial.printHistory = auxStores.printHistory;
        if (exportModules.includes('auditLogs') && canExportSecurityData) partial.auditLogs = auxStores.auditLogs;
        if (exportModules.includes('stocktakingDrafts')) partial.stocktakingDrafts = auxStores.stocktakingDrafts;

        const exportData = finalizeBackupPayload(partial, exportModules);

        const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `erp_backup_${new Date().toISOString().split('T')[0]}.json`;
        link.click();
        URL.revokeObjectURL(url);

        const nowIso = new Date().toISOString();
        setLastBackupAt(nowIso);
        setStoredValue(LAST_BACKUP_KEY, nowIso, true);
        recordBackupAudit(
            'تصدير نسخة احتياطية',
            `تم تصدير ${exportModules.length} قسم (${exportData.manifest?.totalRecords ?? 0} سجل) · البصمة: ${exportData.checksum}`
        );
        showStatus(
            'success',
            `تم تصدير النسخة الاحتياطية بنجاح (${formatArabicNumber(exportModules.length)} أقسام) مع بصمة تحقق رقمية.`
        );
    };

    const handleDownloadSnapshot = (snap: LocalSnapshot) => {
        if (!canExportBackup) {
            showStatus('error', 'صلاحية تصدير النسخ الاحتياطية مطلوبة.');
            return;
        }
        const { checksum: _checksum, manifest: _manifest, ...partial } = snap.payload;
        if (!canExportSecurityData) {
            delete partial.users;
            delete partial.roles;
            delete partial.auditLogs;
        }
        const modules = ALL_MODULES.filter(
            key => partial[key] !== undefined &&
                (canExportSecurityData || !['users', 'roles', 'auditLogs'].includes(key))
        );
        const finalized = finalizeBackupPayload(partial, modules);
        const blob = new Blob([JSON.stringify(finalized, null, 2)], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `erp_snapshot_${snap.createdAt.split('T')[0]}.json`;
        link.click();
        URL.revokeObjectURL(url);
    };

    const loadPayloadIntoPreview = (
        raw: unknown,
        sourceType: 'file' | 'snapshot',
        label: string
    ) => {
        const result = validateBackupPayload(raw);
        if (!result.valid || !result.payload) {
            showStatus('error', result.error || 'ملف النسخة الاحتياطية غير صالح.');
            return;
        }
        if (!canRestoreBackup) {
            showStatus('error', 'صلاحية استعادة النسخ الاحتياطية مطلوبة.');
            return;
        }
        if (!canRestoreSecurityData) {
            result.availableKeys = result.availableKeys.filter(key => !['users', 'roles', 'auditLogs'].includes(key));
        }
        const sim = simulateRestoredSystemState(
            currentCoreState,
            result.payload,
            result.availableKeys,
            'replace'
        );
        setPendingImport({
            sourceType,
            fileName: label,
            payload: result.payload,
            availableKeys: result.availableKeys,
            selectedKeys: result.availableKeys,
            mode: 'replace',
            checksumStatus: result.checksumStatus,
            skippedByModule: result.skippedByModule,
            totalSkipped: result.totalSkipped,
            autoRepairAfterRestore: sim.report.autoRepairableCount > 0,
        });
    };

    const handleFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        if (!canRestoreBackup) {
            showStatus('error', 'صلاحية استعادة النسخ الاحتياطية مطلوبة.');
            return;
        }

        const reader = new FileReader();
        reader.onload = event => {
            try {
                const parsed = JSON.parse(event.target?.result as string);
                loadPayloadIntoPreview(parsed, 'file', file.name);
            } catch {
                showStatus('error', 'تعذر قراءة الملف؛ يرجى التأكد من أنه ملف JSON صالح غير تالف.');
            }
        };
        reader.readAsText(file);
    };

    const commitRestore = (
        payload: BackupPayload,
        keysToApply: ModuleKey[],
        mode: RestoreMode,
        runAutoRepair: boolean,
        safetyLabel: string,
        sourceDesc: string
    ) => {
        createLocalSnapshot(safetyLabel, 'auto');

        const { simulatedState } = simulateRestoredSystemState(
            currentCoreState,
            payload,
            keysToApply,
            mode
        );

        let finalCoreState = simulatedState;
        let repairActions: string[] = [];

        if (runAutoRepair) {
            const repaired = repairSystemIntegrity(simulatedState);
            finalCoreState = repaired.nextState;
            repairActions = repaired.actions;
        }

        // Apply all affected core modules atomically
        if (keysToApply.includes('items') || repairActions.length > 0) {
            setAllData.setItems(finalCoreState.items);
        }
        if (keysToApply.includes('warehouses')) {
            setAllData.setWarehouses(finalCoreState.warehouses);
        }
        if (keysToApply.includes('transactions') || repairActions.length > 0) {
            setAllData.setTransactions(finalCoreState.transactions);
        }
        if (keysToApply.includes('suppliers')) {
            setAllData.setSuppliers(finalCoreState.suppliers);
        }
        if (keysToApply.includes('customers')) {
            setAllData.setCustomers(finalCoreState.customers);
        }
        if (keysToApply.includes('purchaseInvoices') || repairActions.length > 0) {
            setAllData.setPurchaseInvoices(finalCoreState.purchaseInvoices);
        }
        if (keysToApply.includes('salesInvoices') || repairActions.length > 0) {
            setAllData.setSalesInvoices(finalCoreState.salesInvoices);
        }
        if (keysToApply.includes('accounts')) {
            setAllData.setAccounts(finalCoreState.accounts);
        }
        if (keysToApply.includes('journalEntries') || repairActions.length > 0) {
            setAllData.setJournalEntries(finalCoreState.journalEntries);
        }
        if (keysToApply.includes('vouchers') || repairActions.length > 0) {
            setAllData.setVouchers(finalCoreState.vouchers);
        }

        const resolvedRoles = mergeWithDefaultRoles(finalCoreState.roles || roles);
        if (keysToApply.includes('roles') || repairActions.length > 0) {
            if (setAllData.setRoles) {
                setAllData.setRoles(resolvedRoles);
            }
        }
        if (keysToApply.includes('users') || keysToApply.includes('roles') || repairActions.length > 0) {
            const safeUsers = ensureActiveAdminUser(finalCoreState.users || users, resolvedRoles);
            setAllData.setUsers(safeUsers);
            if (onRestoreSessionUser) {
                const resolvedUserId = resolveSessionUserAfterRestore(safeUsers, currentUser, resolvedRoles);
                if (resolvedUserId && resolvedUserId !== currentUser?.id) {
                    onRestoreSessionUser(resolvedUserId);
                }
            }
        }

        if (keysToApply.includes('settings') || keysToApply.includes('warehouses') || repairActions.length > 0) {
            setAllData.setSettings(
                normalizeAppSettings(finalCoreState.settings, settings, finalCoreState.warehouses)
            );
        }

        // Apply auxiliary operational stores
        applyAuxiliaryModules(payload, keysToApply, mode);
        setAuxTick(t => t + 1);
        setLastRepairActions(repairActions);

        const modeLabel = RESTORE_MODE_OPTIONS.find(m => m.id === mode)?.label || mode;
        recordBackupAudit(
            'استعادة بيانات النظام',
            `المصدر: ${sourceDesc} · الطريقة: ${modeLabel} · الأقسام (${keysToApply.length})${
                repairActions.length > 0 ? ` · إصلاح آلي (${repairActions.length})` : ''
            }`
        );

        return repairActions.length;
    };

    const handleConfirmImport = () => {
        if (!canRestoreBackup) {
            showStatus('error', 'صلاحية استعادة النسخ الاحتياطية مطلوبة.');
            return;
        }
        if (!pendingImport || pendingImport.selectedKeys.length === 0) {
            showStatus('error', 'يرجى تحديد قسم واحد على الأقل للاستعادة.');
            return;
        }
        const repairCount = commitRestore(
            pendingImport.payload,
            pendingImport.selectedKeys,
            pendingImport.mode,
            pendingImport.autoRepairAfterRestore,
            `أمان قبل استعادة ${pendingImport.fileName}`,
            pendingImport.fileName
        );
        const restoredCount = pendingImport.selectedKeys.length;
        setPendingImport(null);
        showStatus(
            'success',
            `تمت استعادة البيانات بنجاح (${formatArabicNumber(restoredCount)} أقسام) مع حفظ نقطة أمان تلقائية${
                repairCount > 0 ? ` وتنفيذ ${formatArabicNumber(repairCount)} إصلاح ترابط.` : '.'
            }`
        );
    };

    const handleCreateManualSnapshot = (e: React.FormEvent) => {
        e.preventDefault();
        const created = createLocalSnapshot(snapshotLabel, 'manual');
        setSnapshotLabel('');
        recordBackupAudit('إنشاء نقطة استعادة محلية', `الوصف: ${created.label} (${created.totalRecords} سجل)`);
        showStatus('success', `تم إنشاء نقطة الاستعادة "${created.label}" بنجاح.`);
    };

    const handleRestoreSnapshot = (snap: LocalSnapshot) => {
        if (!canRestoreBackup) {
            showStatus('error', 'صلاحية استعادة النسخ الاحتياطية مطلوبة.');
            return;
        }
        const validation = validateBackupPayload(snap.payload);
        if (!validation.valid || !validation.payload) {
            showStatus('error', 'بيانات اللقطة غير صالحة.');
            setConfirmSnapshotRestoreId(null);
            return;
        }
        const keysToRestore = canRestoreSecurityData
            ? validation.availableKeys
            : validation.availableKeys.filter(key => !['users', 'roles', 'auditLogs'].includes(key));
        if (keysToRestore.length === 0) {
            showStatus('error', 'لا تحتوي اللقطة على أقسام يمكن لحسابك استعادتها.');
            return;
        }
        commitRestore(
            validation.payload,
            keysToRestore,
            'replace',
            true,
            `أمان قبل استعادة اللقطة: ${snap.label}`,
            `لقطة محلية (${snap.label})`
        );
        setConfirmSnapshotRestoreId(null);
        showStatus('success', `تمت استعادة اللقطة "${snap.label}" بنجاح مع حفظ نقطة أمان قبل التغيير.`);
    };

    const handleDeleteSnapshot = (id: string) => {
        const target = snapshots.find(s => s.id === id);
        setSnapshots(prev => prev.filter(s => s.id !== id));
        if (pendingImport?.sourceType === 'snapshot' && target && pendingImport.fileName === target.label) {
            setPendingImport(null);
        }
    };

    const handleFactoryReset = () => {
        if (!canRestoreBackup) {
            showStatus('error', 'صلاحية استعادة النسخ الاحتياطية مطلوبة.');
            return;
        }
        createLocalSnapshot('أمان قبل إعادة تهيئة بيانات التشغيل', 'auto');
        recordBackupAudit('إعادة تهيئة بيانات التشغيل', 'تم مسح بيانات التشغيل وإعادة إعدادات المنشأة؛ بقيت حسابات المستخدمين والأدوار كما هي.', 'تنبيه');
        onResetDefaults();
        setConfirmResetDefaults(false);
        setLastRepairActions([]);
        setAuxTick(t => t + 1);
        showStatus('success', 'تم مسح بيانات التشغيل وإعادة الإعدادات. حسابات المستخدمين والأدوار محفوظة.');
    };

    const handleRunAutoRepair = () => {
        if (!canRestoreBackup) {
            showStatus('error', 'صلاحية تعديل البيانات مطلوبة لتنفيذ الإصلاح التلقائي.');
            return;
        }
        createLocalSnapshot('أمان قبل إصلاح ترابط البيانات', 'auto');
        const { nextState, actions } = repairSystemIntegrity(currentCoreState);

        setAllData.setItems(nextState.items);
        setAllData.setTransactions(nextState.transactions);
        setAllData.setSalesInvoices(nextState.salesInvoices);
        setAllData.setPurchaseInvoices(nextState.purchaseInvoices);
        setAllData.setJournalEntries(nextState.journalEntries);
        setAllData.setVouchers(nextState.vouchers);
        setAllData.setSettings(normalizeAppSettings(nextState.settings, settings, nextState.warehouses));
        if (nextState.users) {
            setAllData.setUsers(nextState.users);
        }
        if (nextState.roles && setAllData.setRoles) {
            setAllData.setRoles(nextState.roles);
        }

        setLastRepairActions(actions);
        if (actions.length === 0) {
            showStatus('success', 'جميع العلاقات القابلة للإصلاح الآلي متزامنة وسليمة بالفعل.');
        } else {
            recordBackupAudit(
                'إصلاح ومزامنة ترابط البيانات',
                `تم تنفيذ ${actions.length} إجراء إصلاح آلي: ${actions.join(' | ')}`
            );
            showStatus(
                'success',
                `تم تنفيذ ${formatArabicNumber(actions.length)} عملية إصلاح ومزامنة للعلاقات مع حفظ نقطة استعادة تلقائية.`
            );
        }
    };

    const filteredSnapshots = useMemo(() => {
        if (snapshotFilter === 'all') return snapshots;
        return snapshots.filter(s => s.kind === snapshotFilter);
    }, [snapshots, snapshotFilter]);

    const manualSnapCount = useMemo(() => snapshots.filter(s => s.kind === 'manual').length, [snapshots]);
    const autoSnapCount = useMemo(() => snapshots.filter(s => s.kind === 'auto').length, [snapshots]);

    const backupDaysSince = useMemo(() => {
        if (!lastBackupAt) return null;
        const diffMs = Date.now() - new Date(lastBackupAt).getTime();
        if (!Number.isFinite(diffMs) || diffMs < 0) return 0;
        return Math.floor(diffMs / (1000 * 60 * 60 * 24));
    }, [lastBackupAt]);

    const canNav = (page: ErpPageId) => Boolean(onNavigate && (!canAccessTargetPage || canAccessTargetPage(page)));

    const handleVerifySqliteIntegrity = async () => {
        setIsDbBusy(true);
        try {
            await flushStorageWrites();
            const res = await verifyDatabaseIntegrity();
            await refreshDbStats();
            if (res?.ok) {
                showStatus('success', `تم فحص ملف قاعدة البيانات SQLite (PRAGMA integrity_check): الحالة سليمة (${res.status}).`);
            } else {
                showStatus('error', `تنبيه فحص قاعدة البيانات: ${res?.status || 'تعذر التحقق من قاعدة البيانات.'}`);
            }
        } finally {
            setIsDbBusy(false);
        }
    };

    const handleExportSqliteBinary = async () => {
        if (!canExportBackup || !canExportSecurityData) {
            showStatus('error', 'صلاحية تصدير النسخ الاحتياطية وبيانات الأمان مطلوبة.');
            return;
        }
        setIsDbBusy(true);
        try {
            const res = await exportSqliteDatabaseFile();
            if (res.canceled) return;
            if (!res.ok) {
                showStatus('error', res.error || 'تعذر تصدير ملف قاعدة البيانات (.sqlite).');
                return;
            }
            const nowIso = new Date().toISOString();
            setLastBackupAt(nowIso);
            setStoredValue(LAST_BACKUP_KEY, nowIso, true);
            recordBackupAudit(
                'تصدير قاعدة بيانات SQLite ثنائية',
                `تم إنشاء نسخة SQLite صافية (${res.sizeBytes ? `${Math.round(res.sizeBytes / 1024)} KB` : 'مكتمل'})`
            );
            showStatus('success', 'تم تصدير ملف قاعدة البيانات المحلي (.sqlite) بنجاح.');
            await refreshDbStats();
        } finally {
            setIsDbBusy(false);
        }
    };

    const handleImportSqliteBinaryElectron = async () => {
        if (!canRestoreBackup) {
            showStatus('error', 'صلاحية استعادة النسخ الاحتياطية مطلوبة.');
            return;
        }
        setIsDbBusy(true);
        try {
            const res = await importSqliteDatabaseFileElectron();
            if (res.canceled) return;
            if (!res.ok || !res.stores) {
                showStatus('error', res.error || 'تعذر استيراد ملف قاعدة البيانات (.sqlite).');
                return;
            }
            if (onApplySqliteStores) {
                onApplySqliteStores(res.stores);
            }
            setSnapshots(loadSnapshotsSafe());
            setLastBackupAt(getStoredString(LAST_BACKUP_KEY, ''));
            setAuxTick(t => t + 1);
            recordBackupAudit(
                'استيراد قاعدة بيانات SQLite ثنائية',
                `الملف: ${res.fileName || 'database.sqlite'} · الجداول المستعادة: ${res.importedKeys ?? 0}`
            );
            showStatus(
                'success',
                `تم استيراد قاعدة البيانات "${res.fileName || ''}" وتحديث جميع الشاشات (${formatArabicNumber(res.importedKeys || 0)} قسم).`
            );
            await refreshDbStats();
        } finally {
            setIsDbBusy(false);
        }
    };

    const dbTotalKb = dbStats
        ? Math.max(1, Math.round(((dbStats.sizeBytes + (dbStats.walSizeBytes || 0)) / 1024) * 10) / 10)
        : 0;

    return (
        <div className="space-y-6">
            {/* Header & Quick Cross-System Navigation */}
            <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
                <div>
                    <h2 className="text-3xl font-bold text-white">النسخ الاحتياطي واستعادة البيانات</h2>
                    <p className="text-gray-400 text-sm mt-1">
                        تصدير مؤمّن ببصمة تحقق رقمية، محاكاة ما قبل الاستعادة، مزامنة السجلات التشغيلية، وفحص الترابط الهيكلي
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    {canNav('reports') && (
                        <button
                            type="button"
                            onClick={() => onNavigate?.('reports')}
                            className="px-3 py-1.5 rounded-lg bg-gray-800 hover:bg-gray-700 border border-gray-700 text-xs font-medium text-gray-200 transition-colors"
                        >
                            سجل التدقيق والتقارير
                        </button>
                    )}
                    {canNav('accounts') && (
                        <button
                            type="button"
                            onClick={() => onNavigate?.('accounts')}
                            className="px-3 py-1.5 rounded-lg bg-gray-800 hover:bg-gray-700 border border-gray-700 text-xs font-medium text-gray-200 transition-colors"
                        >
                            الحسابات وميزان المراجعة
                        </button>
                    )}
                    {canNav('settings') && (
                        <button
                            type="button"
                            onClick={() => onNavigate?.('settings')}
                            className="px-3 py-1.5 rounded-lg bg-gray-800 hover:bg-gray-700 border border-gray-700 text-xs font-medium text-gray-200 transition-colors"
                        >
                            إعدادات النظام
                        </button>
                    )}
                </div>
            </div>

            {statusBanner && (
                <div
                    className={`p-4 rounded-xl border text-sm flex items-center gap-2.5 ${
                        statusBanner.type === 'success'
                            ? 'bg-emerald-950/50 border-emerald-500/40 text-emerald-300'
                            : statusBanner.type === 'info'
                            ? 'bg-indigo-950/50 border-indigo-500/40 text-indigo-300'
                            : 'bg-red-950/50 border-red-500/40 text-red-300'
                    }`}
                >
                    {statusBanner.type === 'success' && <CheckCircleIcon className="w-5 h-5 text-emerald-400 shrink-0" />}
                    <span>{statusBanner.text}</span>
                </div>
            )}

            {/* KPI Summary Strip */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">إجمالي السجلات الحالية</p>
                    <p className="text-2xl font-bold text-white font-mono tabular-nums mt-2">
                        {formatArabicNumber(totalCoreRecords)}
                    </p>
                    <p className="text-[11px] text-gray-400 mt-1 font-mono tabular-nums">
                        + {formatArabicNumber(totalAuxRecords)} سجل تشغيلي (طباعة/تدقيق/جرد)
                    </p>
                </div>
                <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">
                        {storageMode === 'browser-local' ? 'حجم النسخة / تخزين المتصفح' : 'حجم قاعدة البيانات (SQLite)'}
                    </p>
                    <p className="text-2xl font-bold text-indigo-400 font-mono tabular-nums mt-2">
                        {formatArabicNumber(storageMode !== 'browser-local' && dbStats ? dbTotalKb : estimatedSizeKb)} KB
                    </p>
                    {storageMode !== 'browser-local' && dbStats ? (
                        <p className="text-[11px] text-emerald-400 mt-1.5 font-mono tabular-nums">
                            وضع {dbStats.journalMode.toUpperCase()} · {formatArabicNumber(dbStats.storeKeysCount)} جداول · تخزين غير محدود
                        </p>
                    ) : (
                        <div className="mt-1.5 space-y-1">
                            <div className="w-full h-1.5 bg-gray-900 rounded-full overflow-hidden">
                                <div
                                    className={`h-full transition-all ${
                                        storageStats.percentUsed > 80
                                            ? 'bg-red-500'
                                            : storageStats.percentUsed > 55
                                            ? 'bg-amber-500'
                                            : 'bg-indigo-500'
                                    }`}
                                    style={{ width: `${storageStats.percentUsed}%` }}
                                />
                            </div>
                            <p className="text-[11px] text-gray-400 font-mono tabular-nums">
                                مستخدم {formatArabicNumber(storageStats.usedKb)} من {formatArabicNumber(storageStats.quotaKb)} KB ({formatArabicPercent(storageStats.percentUsed, 0)})
                            </p>
                        </div>
                    )}
                </div>
                <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">نقاط الاستعادة المحلية</p>
                    <p className="text-2xl font-bold text-emerald-400 font-mono tabular-nums mt-2">
                        {formatArabicNumber(snapshots.length)}
                    </p>
                    <p className="text-[11px] text-gray-400 mt-1 font-mono tabular-nums">
                        {formatArabicNumber(manualSnapCount)} يدوية · {formatArabicNumber(autoSnapCount)} تلقائية
                    </p>
                </div>
                <div className="bg-gray-800/90 p-5 rounded-xl border border-gray-700/70">
                    <p className="text-xs font-medium text-gray-400">آخر تصدير خارجي</p>
                    <p className="text-sm font-semibold text-gray-200 font-mono tabular-nums mt-2">
                        {lastBackupAt ? toArabicDigits(new Date(lastBackupAt).toLocaleString('ar-EG-u-nu-arab')) : 'لم يتم التصدير بعد'}
                    </p>
                    <p
                        className={`text-[11px] mt-1 font-medium ${
                            backupDaysSince === null || backupDaysSince >= 7
                                ? 'text-amber-400'
                                : 'text-emerald-400'
                        }`}
                    >
                        {backupDaysSince === null
                            ? 'يُنصح بتنزيل نسخة احتياطية خارجية دورياً'
                            : backupDaysSince === 0
                            ? 'محدّث اليوم'
                            : `منذ ${formatArabicNumber(backupDaysSince)} يوم`}
                    </p>
                </div>
            </div>

            {/* Local SQLite Engine Diagnostics & Binary Backup Panel */}
            <div className="bg-gray-800/90 rounded-xl border border-indigo-500/30 p-5 flex flex-col xl:flex-row xl:items-center justify-between gap-4">
                <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2.5">
                        <h3 className="text-base font-semibold text-white">محرك قاعدة البيانات المحلية (SQLite / better-sqlite3)</h3>
                        <span className="text-xs font-medium text-emerald-400">
                            {storageMode === 'electron-ipc'
                                ? '· متصل عبر Electron IPC الآمن'
                                : storageMode === 'node-sqlite'
                                ? '· متصل بملف SQLite المحلي على الخادم'
                                : '· وضع المتصفح الاحتياطي'}
                        </span>
                    </div>
                    {dbStats ? (
                        <p className="text-xs text-gray-400 font-mono break-all">
                            المسار: {dbStats.dbPath} · الحالة: {dbStats.integrityOk ? 'سليم (OK)' : dbStats.integrityStatus} · النمط: {dbStats.journalMode.toUpperCase()}
                        </p>
                    ) : (
                        <p className="text-xs text-gray-400">
                            يتم حفظ كافة السجلات والفواتير تلقائياً بنمط الكتابة المتقدمة WAL لحماية البيانات من الفقدان أو الانقطاع المفاجئ.
                        </p>
                    )}
                </div>

                {storageMode !== 'browser-local' && (
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                            type="button"
                            disabled={isDbBusy}
                            onClick={handleVerifySqliteIntegrity}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-gray-900 hover:bg-gray-700 border border-gray-700 text-xs font-medium text-gray-200 disabled:opacity-50 transition-colors"
                        >
                            <ArrowPathIcon className="w-4 h-4 text-emerald-400" />
                            فحص سلامة SQLite
                        </button>
                        <button
                            type="button"
                            disabled={isDbBusy}
                            onClick={handleExportSqliteBinary}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-xs font-semibold text-white disabled:opacity-50 transition-colors"
                        >
                            <ArrowDownTrayIcon className="w-4 h-4" />
                            تصدير ملف .sqlite
                        </button>
                        {storageMode === 'electron-ipc' && (
                            <button
                                type="button"
                                disabled={isDbBusy}
                                onClick={handleImportSqliteBinaryElectron}
                                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-xs font-semibold text-white disabled:opacity-50 transition-colors"
                            >
                                <ArrowUpTrayIcon className="w-4 h-4" />
                                استيراد ملف .sqlite
                            </button>
                        )}
                    </div>
                )}
            </div>

            {/* System Cross-Module Integrity Audit & Auto-Repair Panel */}
            <div className="bg-gray-800/90 rounded-xl border border-gray-700/70 overflow-hidden">
                <div className="p-5 border-b border-gray-700/70 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                    <div>
                        <div className="flex items-center gap-3">
                            <h3 className="text-lg font-semibold text-white">فحص سلامة وترابط البيانات بين الوحدات</h3>
                            <span
                                className={`font-mono tabular-nums text-sm font-bold ${
                                    integrityReport.score >= 95
                                        ? 'text-emerald-400'
                                        : integrityReport.score >= 75
                                        ? 'text-amber-400'
                                        : 'text-red-400'
                                }`}
                            >
                                {formatArabicPercent(integrityReport.score, 0)}
                            </span>
                        </div>
                        <p className="text-xs text-gray-400 mt-1">
                            تدقيق التطابق بين المخزون والمستودعات والحركات والفواتير والسندات وميزان المراجعة ودفاتر العملاء والموردين والصلاحيات
                        </p>
                    </div>
                    {integrityReport.autoRepairableCount > 0 && (
                        <button
                            type="button"
                            onClick={handleRunAutoRepair}
                            className="inline-flex items-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold py-2 px-4 rounded-lg text-xs transition-colors whitespace-nowrap shrink-0"
                        >
                            <ArrowPathIcon className="w-4 h-4" />
                            إصلاح ومزامنة العلاقات تلقائياً ({formatArabicNumber(integrityReport.autoRepairableCount)})
                        </button>
                    )}
                </div>

                <div className="p-5 space-y-4">
                    {/* Cross-Ledger Reconciliation Strip */}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                        <div className="bg-gray-900/60 p-3.5 rounded-lg border border-gray-700/70">
                            <p className="text-xs text-gray-400">توازن ميزان المراجعة</p>
                            <p
                                className={`font-mono tabular-nums text-sm font-bold mt-1 ${
                                    integrityReport.reconciliation.trialBalanceDiff < 0.05 ? 'text-emerald-400' : 'text-red-400'
                                }`}
                            >
                                {integrityReport.reconciliation.trialBalanceDiff < 0.05
                                    ? 'متوازن ١٠٠% (فرق ٠٫٠٠)'
                                    : `فرق: ${formatArabicAmount(integrityReport.reconciliation.trialBalanceDiff)} ${settings.currencySymbol}`}
                            </p>
                        </div>
                        <div className="bg-gray-900/60 p-3.5 rounded-lg border border-gray-700/70">
                            <p className="text-xs text-gray-400">مطابقة العملاء (فرعي ↔ أستاذ عام)</p>
                            <p className="font-mono tabular-nums text-xs text-gray-200 mt-1">
                                الفرعي: <span className="font-bold text-white">{formatArabicAmount(integrityReport.reconciliation.customerSubLedgerTotal)}</span>
                                <span className="mx-1.5 text-gray-600">|</span>
                                الأستاذ: <span className="font-bold text-white">{formatArabicAmount(integrityReport.reconciliation.customerGlBalance)}</span>
                            </p>
                        </div>
                        <div className="bg-gray-900/60 p-3.5 rounded-lg border border-gray-700/70">
                            <p className="text-xs text-gray-400">مطابقة الموردين (فرعي ↔ أستاذ عام)</p>
                            <p className="font-mono tabular-nums text-xs text-gray-200 mt-1">
                                الفرعي: <span className="font-bold text-white">{formatArabicAmount(integrityReport.reconciliation.supplierSubLedgerTotal)}</span>
                                <span className="mx-1.5 text-gray-600">|</span>
                                الأستاذ: <span className="font-bold text-white">{formatArabicAmount(integrityReport.reconciliation.supplierGlBalance)}</span>
                            </p>
                        </div>
                    </div>

                    {lastRepairActions.length > 0 && (
                        <div className="p-3.5 rounded-lg bg-emerald-950/40 border border-emerald-500/30 text-xs text-emerald-200 space-y-1">
                            <p className="font-semibold text-emerald-300">نتائج آخر عملية إصلاح تلقائي:</p>
                            <ul className="list-disc list-inside space-y-0.5">
                                {lastRepairActions.map((act, idx) => (
                                    <li key={idx}>{toArabicDigits(act)}</li>
                                ))}
                            </ul>
                        </div>
                    )}

                    {integrityReport.isHealthy ? (
                        <div className="flex items-center gap-2.5 p-3.5 rounded-lg bg-emerald-950/30 border border-emerald-500/30 text-sm text-emerald-300">
                            <CheckCircleIcon className="w-5 h-5 text-emerald-400 shrink-0" />
                            <span>جميع العلاقات بين الوحدات سليمة ومتطابقة بنسبة ١٠٠% دون أي تعارضات.</span>
                        </div>
                    ) : (
                        <div className="divide-y divide-gray-700/60 rounded-lg border border-gray-700/70 bg-gray-900/40">
                            {integrityReport.issues.map(issue => {
                                const targetPage = DOMAIN_TARGET_PAGE[issue.domain];
                                return (
                                    <div key={issue.id} className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                        <div className="space-y-0.5">
                                            <div className="flex items-center gap-2 text-xs">
                                                <span className={issue.severity === 'error' ? 'text-red-400 font-semibold' : 'text-amber-400 font-semibold'}>
                                                    {issue.severity === 'error' ? 'تعارض حرج' : 'تنبيه ترابط'}
                                                </span>
                                                <span className="text-gray-600" aria-hidden="true">·</span>
                                                <span className="text-indigo-300">{issue.domainLabel}</span>
                                            </div>
                                            <p className="text-sm font-semibold text-white">{toArabicDigits(issue.title)}</p>
                                            <p className="text-xs text-gray-400">{toArabicDigits(issue.details)}</p>
                                        </div>
                                        <div className="flex items-center gap-2 whitespace-nowrap shrink-0">
                                            <span className="text-xs text-gray-400">
                                                {issue.autoRepairable ? 'قابل للإصلاح الآلي' : 'يتطلب مراجعة يدوية'}
                                            </span>
                                            {targetPage && canNav(targetPage) && (
                                                <button
                                                    type="button"
                                                    onClick={() => onNavigate?.(targetPage)}
                                                    className="px-2.5 py-1 rounded bg-gray-800 hover:bg-gray-700 border border-gray-700 text-xs text-indigo-300"
                                                >
                                                    فتح القسم
                                                </button>
                                            )}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            </div>

            {/* Export & Import 2-Column Split */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
                {/* Export Panel */}
                <div className="bg-gray-800/90 p-6 rounded-xl border border-gray-700/70 flex flex-col justify-between space-y-5">
                    <div className="space-y-4">
                        <div className="flex items-center justify-between border-b border-gray-700/70 pb-3">
                            <div>
                                <h3 className="text-lg font-semibold text-white">تصدير نسخة احتياطية (JSON)</h3>
                                <p className="text-xs text-gray-400 mt-0.5">حدد الأقسام الأساسية والتشغيلية لتضمينها مع بصمة تحقق</p>
                            </div>
                            <button
                                type="button"
                                onClick={() =>
                                    setSelectedExportModules(
                                        selectedExportModules.length === exportableModules.length ? [] : exportableModules
                                    )
                                }
                                className="text-xs font-medium text-indigo-400 hover:text-indigo-300 whitespace-nowrap shrink-0"
                            >
                                {selectedExportModules.length === exportableModules.length ? 'إلغاء تحديد الكل' : 'تحديد الكل'}
                            </button>
                        </div>

                        {/* Preset Buttons */}
                        <div className="flex flex-wrap gap-1.5">
                            {BACKUP_PRESETS.map(preset => (
                                <button
                                    key={preset.id}
                                    type="button"
                                    onClick={() =>
                                        setSelectedExportModules(
                                            preset.modules.filter(key => exportableModules.includes(key))
                                        )
                                    }
                                    className="px-2.5 py-1 rounded-md bg-gray-900 hover:bg-gray-700 border border-gray-700 text-[11px] text-gray-300 hover:text-white transition-colors"
                                >
                                    {preset.label}
                                </button>
                            ))}
                        </div>

                        {/* Core Modules */}
                        <div className="space-y-2">
                            <p className="text-xs font-semibold text-gray-300">الوحدات الأساسية للنظام</p>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                {CORE_MODULES.map(key => {
                                    const checked = selectedExportModules.includes(key);
                                    return (
                                        <label
                                            key={key}
                                            className={`flex items-center justify-between p-2 rounded-lg border cursor-pointer transition-colors text-xs ${
                                                checked
                                                    ? 'bg-gray-900/80 border-indigo-500/50 text-white'
                                                    : 'bg-gray-900/30 border-gray-700/60 text-gray-400'
                                            }`}
                                        >
                                            <span className="flex items-center gap-2">
                                                <input
                                                    type="checkbox"
                                                    checked={checked}
                                                    onChange={() => toggleExportModule(key)}
                                                    disabled={!exportableModules.includes(key)}
                                                    className="rounded border-gray-600 bg-gray-800 text-indigo-600 focus:ring-indigo-500"
                                                />
                                                <span>{MODULE_LABELS[key]}</span>
                                            </span>
                                            <span className="font-mono tabular-nums text-gray-400">
                                                {formatArabicNumber(moduleCounts[key])}
                                            </span>
                                        </label>
                                    );
                                })}
                            </div>
                        </div>

                        {/* Auxiliary Operational Modules */}
                        <div className="space-y-2">
                            <p className="text-xs font-semibold text-indigo-300">البيانات التشغيلية والرقابية الملحقة</p>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                {AUXILIARY_MODULES.map(key => {
                                    const checked = selectedExportModules.includes(key);
                                    return (
                                        <label
                                            key={key}
                                            className={`flex items-center justify-between p-2 rounded-lg border cursor-pointer transition-colors text-xs ${
                                                checked
                                                    ? 'bg-gray-900/80 border-emerald-500/40 text-white'
                                                    : 'bg-gray-900/30 border-gray-700/60 text-gray-400'
                                            }`}
                                        >
                                            <span className="flex items-center gap-2">
                                                <input
                                                    type="checkbox"
                                                    checked={checked}
                                                    onChange={() => toggleExportModule(key)}
                                                    disabled={!exportableModules.includes(key)}
                                                    className="rounded border-gray-600 bg-gray-800 text-emerald-600 focus:ring-emerald-500"
                                                />
                                                <span>{MODULE_LABELS[key]}</span>
                                            </span>
                                            <span className="font-mono tabular-nums text-gray-400">
                                                {formatArabicNumber(moduleCounts[key])}
                                            </span>
                                        </label>
                                    );
                                })}
                            </div>
                        </div>

                        <div>
                            <label htmlFor="backup-export-note" className="block text-xs text-gray-400 mb-1">
                                ملاحظة توثيقية داخل ملف النسخة (اختياري)
                            </label>
                            <input
                                id="backup-export-note"
                                type="text"
                                value={exportNote}
                                onChange={e => setExportNote(e.target.value)}
                                placeholder="مثال: إقفال شهر نوفمبر قبل الجرد الشهري"
                                className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                            />
                        </div>
                    </div>

                    <button
                        type="button"
                        onClick={handleExportJson}
                        className="w-full inline-flex items-center justify-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold py-2.5 px-5 rounded-lg transition-colors text-sm whitespace-nowrap shrink-0"
                    >
                        <ArrowDownTrayIcon className="w-5 h-5" />
                        تحميل ملف النسخة الاحتياطية ({formatArabicNumber(selectedExportModules.length)} أقسام)
                    </button>
                </div>

                {/* Import & Pre-Restore Simulation Panel */}
                <div className="bg-gray-800/90 p-6 rounded-xl border border-gray-700/70 flex flex-col justify-between space-y-5">
                    {!pendingImport ? (
                        <>
                            <div className="space-y-4">
                                <div className="border-b border-gray-700/70 pb-3">
                                    <h3 className="text-lg font-semibold text-white">استعادة البيانات وفحص السلامة المسبق</h3>
                                    <p className="text-xs text-gray-400 mt-0.5">
                                        يتحقق النظام من البصمة الرقمية وسلامة السجلات ويحاكي أثر الاستعادة قبل التنفيذ
                                    </p>
                                </div>

                                <label className="flex flex-col items-center justify-center gap-3 p-10 rounded-xl border border-dashed border-gray-600 hover:border-indigo-500 bg-gray-900/40 cursor-pointer transition-colors text-center">
                                    <div className="p-3 rounded-lg bg-gray-800 text-indigo-400 border border-gray-700">
                                        <ArrowUpTrayIcon className="w-6 h-6" />
                                    </div>
                                    <div className="space-y-1">
                                        <p className="text-sm font-semibold text-white">اضغط لاختيار ملف نسخة احتياطية (.json)</p>
                                        <p className="text-xs text-gray-400">يدعم الإصدارات السابقة والحالية الكاملة والجزئية مع تنقية السجلات التالفة</p>
                                    </div>
                                    <input type="file" accept=".json,application/json" onChange={handleFileSelected} className="hidden" />
                                </label>
                            </div>

                            <div className="space-y-2 text-xs text-gray-400 leading-relaxed bg-gray-900/40 p-3.5 rounded-lg border border-gray-700/50">
                                <p>
                                    • يتم إنشاء <strong className="text-gray-200">نقطة أمان تلقائية</strong> قبل أي استعادة لتتمكن من التراجع الفوري في أي وقت.
                                </p>
                                <p>
                                    • يمكنك كذلك فتح أي نقطة استعادة محلية من الجدول أدناه للمعاينة الانتقائية قبل تطبيقها.
                                </p>
                            </div>
                        </>
                    ) : (
                        <div className="space-y-4">
                            <div className="flex items-start justify-between border-b border-gray-700/70 pb-3 gap-2">
                                <div className="space-y-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <h3 className="text-lg font-semibold text-white">معاينة ومحاكاة الاستعادة</h3>
                                        <span
                                            className={`text-[11px] font-semibold ${
                                                pendingImport.checksumStatus === 'verified'
                                                    ? 'text-emerald-400'
                                                    : pendingImport.checksumStatus === 'modified'
                                                    ? 'text-amber-400'
                                                    : 'text-gray-400'
                                            }`}
                                        >
                                            {pendingImport.checksumStatus === 'verified'
                                                ? '· بصمة رقمية موثّقة'
                                                : pendingImport.checksumStatus === 'modified'
                                                ? '· تنبيه: تم تعديل الملف يدوياً'
                                                : '· نسخة قديمة بدون بصمة'}
                                        </span>
                                    </div>
                                    <p className="text-xs text-gray-400 font-mono">
                                        {pendingImport.fileName}
                                        {pendingImport.payload.exportDate &&
                                            ` · ${toArabicDigits(new Date(pendingImport.payload.exportDate).toLocaleString('ar-EG-u-nu-arab'))}`}
                                        {pendingImport.payload.exportedBy && ` · بواسطة: ${pendingImport.payload.exportedBy}`}
                                    </p>
                                    {pendingImport.payload.exportNote && (
                                        <p className="text-xs text-indigo-300">ملاحظة النسخة: {pendingImport.payload.exportNote}</p>
                                    )}
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setPendingImport(null)}
                                    className="text-xs text-gray-400 hover:text-white px-2 py-1 shrink-0"
                                >
                                    إلغاء
                                </button>
                            </div>

                            {pendingImport.totalSkipped > 0 && (
                                <div className="p-2.5 rounded-lg bg-amber-950/40 border border-amber-500/40 text-xs text-amber-200">
                                    تم استبعاد {formatArabicNumber(pendingImport.totalSkipped)} سجل تالف أو ناقص الحقول الإلزامية لضمان استقرار النظام.
                                </div>
                            )}

                            {/* 3-Way Restore Mode */}
                            <div className="space-y-1.5">
                                <div className="flex items-center justify-between gap-2">
                                    <span className="text-xs font-medium text-gray-300">طريقة الاستعادة</span>
                                    <button
                                        type="button"
                                        onClick={() =>
                                            setPendingImport({
                                                ...pendingImport,
                                                selectedKeys:
                                                    pendingImport.selectedKeys.length === pendingImport.availableKeys.length
                                                        ? []
                                                        : pendingImport.availableKeys,
                                            })
                                        }
                                        className="text-[11px] text-indigo-400 hover:text-indigo-300"
                                    >
                                        {pendingImport.selectedKeys.length === pendingImport.availableKeys.length
                                            ? 'إلغاء تحديد الأقسام'
                                            : 'تحديد جميع الأقسام المتاحة'}
                                    </button>
                                </div>
                                <div className="grid grid-cols-3 gap-1.5 bg-gray-900 p-1 rounded-lg border border-gray-700">
                                    {RESTORE_MODE_OPTIONS.map(opt => (
                                        <button
                                            key={opt.id}
                                            type="button"
                                            onClick={() => setPendingImport({ ...pendingImport, mode: opt.id })}
                                            className={`px-2 py-1.5 text-xs font-medium rounded-md transition-colors ${
                                                pendingImport.mode === opt.id
                                                    ? 'bg-indigo-600 text-white'
                                                    : 'text-gray-400 hover:text-white'
                                            }`}
                                        >
                                            {opt.label}
                                        </button>
                                    ))}
                                </div>
                                <p className="text-[11px] text-gray-400">
                                    {RESTORE_MODE_OPTIONS.find(m => m.id === pendingImport.mode)?.hint}
                                </p>
                            </div>

                            {/* Available Sections with Per-Module Diff */}
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-52 overflow-y-auto pr-0.5">
                                {pendingImport.availableKeys.map(key => {
                                    const checked = pendingImport.selectedKeys.includes(key);
                                    const count = getModuleCountFromPayload(pendingImport.payload, key);
                                    const diff = importDiffList.find(d => d.key === key);
                                    return (
                                        <label
                                            key={key}
                                            className={`flex flex-col gap-1 p-2 rounded-lg border cursor-pointer text-xs ${
                                                checked
                                                    ? 'bg-gray-900/80 border-emerald-500/40 text-white'
                                                    : 'bg-gray-900/30 border-gray-700/60 text-gray-400'
                                            }`}
                                        >
                                            <div className="flex items-center justify-between">
                                                <span className="flex items-center gap-2">
                                                    <input
                                                        type="checkbox"
                                                        checked={checked}
                                                        onChange={() => {
                                                            const next = checked
                                                                ? pendingImport.selectedKeys.filter(k => k !== key)
                                                                : [...pendingImport.selectedKeys, key];
                                                            setPendingImport({ ...pendingImport, selectedKeys: next });
                                                        }}
                                                        className="rounded border-gray-600 bg-gray-800 text-emerald-600"
                                                    />
                                                    <span>{MODULE_LABELS[key]}</span>
                                                </span>
                                                <span className="font-mono tabular-nums text-gray-300">
                                                    {formatArabicNumber(count)}
                                                </span>
                                            </div>
                                            {checked && diff && pendingImport.mode !== 'replace' && key !== 'settings' && (
                                                <div className="text-[10px] text-gray-400 font-mono tabular-nums pr-5">
                                                    +{formatArabicNumber(diff.addedCount)} جديد
                                                    {diff.updatedCount > 0 && ` · ${formatArabicNumber(diff.updatedCount)} تحديث`}
                                                    {diff.skippedDuplicatesCount > 0 && ` · ${formatArabicNumber(diff.skippedDuplicatesCount)} متطابق`}
                                                </div>
                                            )}
                                        </label>
                                    );
                                })}
                            </div>

                            {/* Pre-Restore Integrity Simulation */}
                            {importSimulation && (
                                <div className="p-3 rounded-lg bg-gray-900/70 border border-gray-700/70 space-y-2 text-xs">
                                    <div className="flex items-center justify-between">
                                        <span className="text-gray-300 font-medium">محاكاة سلامة البيانات بعد الاستعادة:</span>
                                        <span
                                            className={`font-mono tabular-nums font-bold ${
                                                importSimulation.report.score >= 95
                                                    ? 'text-emerald-400'
                                                    : importSimulation.report.score >= 75
                                                    ? 'text-amber-400'
                                                    : 'text-red-400'
                                            }`}
                                        >
                                            {formatArabicPercent(importSimulation.report.score, 0)}
                                        </span>
                                    </div>
                                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-gray-400 font-mono tabular-nums">
                                        <span>
                                            ميزان المراجعة المتوقع:{' '}
                                            {importSimulation.report.reconciliation.trialBalanceDiff < 0.05
                                                ? 'متوازن (٠٫٠٠)'
                                                : `فرق ${formatArabicAmount(importSimulation.report.reconciliation.trialBalanceDiff)}`}
                                        </span>
                                        <span>
                                            تنبيهات مكتشفة: {formatArabicNumber(importSimulation.report.issues.length)}
                                        </span>
                                    </div>
                                    <label className="flex items-center gap-2 pt-1 text-gray-300 cursor-pointer">
                                        <input
                                            type="checkbox"
                                            checked={pendingImport.autoRepairAfterRestore}
                                            onChange={e =>
                                                setPendingImport({
                                                    ...pendingImport,
                                                    autoRepairAfterRestore: e.target.checked,
                                                })
                                            }
                                            className="rounded border-gray-600 bg-gray-800 text-emerald-600"
                                        />
                                        <span>تشغيل الإصلاح والمزامنة الآلية للعلاقات تلقائياً فور الاستعادة</span>
                                    </label>
                                </div>
                            )}

                            <div className="flex items-center gap-3 pt-1">
                                <button
                                    type="button"
                                    onClick={handleConfirmImport}
                                    className="flex-1 inline-flex items-center justify-center gap-2 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold py-2.5 px-4 rounded-lg transition-colors text-sm"
                                >
                                    <CheckCircleIcon className="w-4 h-4" />
                                    تأكيد الاستعادة الآن
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setPendingImport(null)}
                                    className="px-4 py-2.5 bg-gray-700 hover:bg-gray-600 text-white rounded-lg text-sm font-medium"
                                >
                                    إلغاء
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            </div>

            {/* Local Restore Points */}
            <div className="bg-gray-800/90 rounded-xl border border-gray-700/70 overflow-hidden">
                <div className="p-5 border-b border-gray-700/70 flex flex-col xl:flex-row xl:items-center justify-between gap-4">
                    <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-3">
                            <h3 className="text-lg font-semibold text-white">نقاط الاستعادة المحلية السريعة</h3>
                            <div className="inline-flex bg-gray-900 p-0.5 rounded-lg border border-gray-700 text-xs">
                                {(
                                    [
                                        { id: 'all', label: `الكل (${formatArabicNumber(snapshots.length)})` },
                                        { id: 'manual', label: `يدوية (${formatArabicNumber(manualSnapCount)})` },
                                        { id: 'auto', label: `تلقائية (${formatArabicNumber(autoSnapCount)})` },
                                    ] as const
                                ).map(f => (
                                    <button
                                        key={f.id}
                                        type="button"
                                        onClick={() => setSnapshotFilter(f.id)}
                                        className={`px-2.5 py-1 rounded-md transition-colors ${
                                            snapshotFilter === f.id
                                                ? 'bg-indigo-600 text-white font-medium'
                                                : 'text-gray-400 hover:text-white'
                                        }`}
                                    >
                                        {f.label}
                                    </button>
                                ))}
                            </div>
                        </div>
                        <p className="text-xs text-gray-400">
                            لقطات فورية محفوظة بالمتصفح تتيح المعاينة الانتقائية أو الرجوع الكامل قبل أي عملية كبيرة
                        </p>
                    </div>
                    <form onSubmit={handleCreateManualSnapshot} className="flex items-center gap-2">
                        <input
                            type="text"
                            placeholder="وصف اللقطة (مثال: قبل جرد نهاية الشهر)"
                            value={snapshotLabel}
                            onChange={e => setSnapshotLabel(e.target.value)}
                            className="bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-xs w-64 focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                        />
                        <button
                            type="submit"
                            className="inline-flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold py-2 px-4 rounded-lg text-xs transition-colors whitespace-nowrap shrink-0"
                        >
                            <ArrowPathIcon className="w-4 h-4" />
                            حفظ نقطة استعادة
                        </button>
                    </form>
                </div>

                {filteredSnapshots.length === 0 ? (
                    <div className="p-8 text-center text-sm text-gray-400">
                        لا توجد نقاط استعادة مطابقة حالياً. يمكنك حفظ نقطة استعادة سريعة في أي وقت.
                    </div>
                ) : (
                    <div className="overflow-x-auto">
                        <table className="w-full text-right text-sm">
                            <thead className="bg-gray-900/50 border-b border-gray-700 text-gray-400 text-xs">
                                <tr>
                                    <th className="py-3 px-4 font-medium">الوصف والنوع</th>
                                    <th className="py-3 px-4 font-medium">التاريخ والوقت</th>
                                    <th className="py-3 px-4 font-medium text-center">السجلات</th>
                                    <th className="py-3 px-4 font-medium text-center">السلامة</th>
                                    <th className="py-3 px-4 font-medium text-center">الحجم</th>
                                    <th className="py-3 px-4 font-medium text-center">إجراءات</th>
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-gray-700/70">
                                {filteredSnapshots.map(snap => {
                                    const isConfirming = confirmSnapshotRestoreId === snap.id;
                                    return (
                                        <tr key={snap.id} className="hover:bg-gray-700/30 transition-colors">
                                            <td className="py-3 px-4">
                                                <div className="font-medium text-white">{snap.label}</div>
                                                <div className="text-[11px] text-gray-400 mt-0.5">
                                                    <span className={snap.kind === 'auto' ? 'text-amber-300' : 'text-indigo-300'}>
                                                        {snap.kind === 'auto' ? 'أمان تلقائية' : 'يدوية'}
                                                    </span>
                                                    {snap.createdBy && ` · ${snap.createdBy}`}
                                                </div>
                                            </td>
                                            <td className="py-3 px-4 font-mono tabular-nums text-xs text-gray-300">
                                                {toArabicDigits(new Date(snap.createdAt).toLocaleString('ar-EG-u-nu-arab'))}
                                            </td>
                                            <td className="py-3 px-4 text-center font-mono tabular-nums text-gray-300">
                                                {formatArabicNumber(snap.totalRecords)}
                                            </td>
                                            <td className="py-3 px-4 text-center font-mono tabular-nums text-xs">
                                                {snap.integrityScore !== undefined ? (
                                                    <span
                                                        className={
                                                            snap.integrityScore >= 95 ? 'text-emerald-400' : 'text-amber-400'
                                                        }
                                                    >
                                                        {formatArabicPercent(snap.integrityScore, 0)}
                                                    </span>
                                                ) : (
                                                    <span className="text-gray-500">—</span>
                                                )}
                                            </td>
                                            <td className="py-3 px-4 text-center font-mono tabular-nums text-gray-400">
                                                {formatArabicNumber(snap.sizeKb)} KB
                                            </td>
                                            <td className="py-3 px-4 text-center whitespace-nowrap">
                                                {isConfirming ? (
                                                    <div className="inline-flex items-center gap-1.5">
                                                        <button
                                                            type="button"
                                                            onClick={() => handleRestoreSnapshot(snap)}
                                                            className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold"
                                                        >
                                                            تأكيد الاستعادة
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => setConfirmSnapshotRestoreId(null)}
                                                            className="px-2.5 py-1 rounded bg-gray-700 hover:bg-gray-600 text-gray-200 text-xs"
                                                        >
                                                            إلغاء
                                                        </button>
                                                    </div>
                                                ) : (
                                                    <div className="inline-flex items-center gap-1.5">
                                                        <button
                                                            type="button"
                                                            onClick={() => loadPayloadIntoPreview(snap.payload, 'snapshot', snap.label)}
                                                            className="px-2 py-1 rounded-md bg-gray-700/70 hover:bg-indigo-600 text-gray-200 hover:text-white text-xs transition-colors"
                                                            title="معاينة واستعادة أقسام محددة"
                                                        >
                                                            استعادة انتقائية
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => setConfirmSnapshotRestoreId(snap.id)}
                                                            className="p-1.5 rounded-md bg-gray-700/70 hover:bg-emerald-600 text-gray-300 hover:text-white transition-colors"
                                                            title="استعادة كاملة سريعة"
                                                        >
                                                            <ArrowPathIcon className="w-4 h-4" />
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => handleDownloadSnapshot(snap)}
                                                            className="p-1.5 rounded-md bg-gray-700/70 hover:bg-indigo-600 text-gray-300 hover:text-white transition-colors"
                                                            title="تحميل كملف JSON"
                                                        >
                                                            <ArrowDownTrayIcon className="w-4 h-4" />
                                                        </button>
                                                        <button
                                                            type="button"
                                                            onClick={() => handleDeleteSnapshot(snap.id)}
                                                            className="p-1.5 rounded-md bg-gray-700/70 hover:bg-red-600 text-gray-300 hover:text-white transition-colors"
                                                            title="حذف اللقطة"
                                                        >
                                                            <TrashIcon className="w-4 h-4" />
                                                        </button>
                                                    </div>
                                                )}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>

            {/* Danger Zone / Factory Reset */}
            <div className="bg-gray-800/90 p-5 rounded-xl border border-red-900/50 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                    <h3 className="text-base font-semibold text-red-300">إعادة تهيئة بيانات التشغيل</h3>
                    <p className="text-xs text-gray-400 mt-0.5">
                        مسح المخزون والفواتير والقيود والسندات وإعادة إعدادات المنشأة. تبقى حسابات المستخدمين والأدوار محفوظة، وتُحفظ نقطة استعادة تلقائية قبل المسح.
                    </p>
                </div>
                <div>
                    {confirmResetDefaults ? (
                        <div className="inline-flex items-center gap-2">
                            <button
                                type="button"
                                onClick={handleFactoryReset}
                                className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold whitespace-nowrap shrink-0"
                            >
                                تأكيد مسح بيانات التشغيل
                            </button>
                            <button
                                type="button"
                                onClick={() => setConfirmResetDefaults(false)}
                                className="px-3 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-gray-200 text-xs"
                            >
                                إلغاء
                            </button>
                        </div>
                    ) : (
                        <button
                            type="button"
                            onClick={() => setConfirmResetDefaults(true)}
                            className="px-4 py-2 rounded-lg bg-red-950/60 hover:bg-red-900/70 text-red-300 border border-red-800/60 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                        >
                            مسح بيانات التشغيل
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
};

export default Backup;
