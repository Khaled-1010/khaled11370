import type {
    Account,
    AppSettings,
    AuditLogEntry,
    Customer,
    Item,
    JournalEntry,
    PrinterProfile,
    PurchaseInvoice,
    Role,
    SalesInvoice,
    Supplier,
    Transaction,
    User,
    Voucher,
    Warehouse,
} from '../types.ts';
import {
    auditSystemIntegrity,
    type IntegrityAuditReport,
    type SystemStateBundle,
} from './erpIntegrity.ts';
import {
    ensureActiveAdminUser,
    mergeWithDefaultRoles,
    userHasPermissions,
} from './rbac.ts';
import { normalizeAppSettings } from './settingsUtils.ts';
import {
    loadPrinterProfiles,
    loadPrintHistoryMap,
    savePrinterProfiles,
    savePrintHistoryMap,
    type PrintedDocRecord,
} from './printService.ts';
import { loadAuditLogs, saveAuditLogs } from './reportsCatalog.ts';
import { getStoredJson, setStoredValue } from './storageBridge.ts';

export type CoreModuleKey =
    | 'items'
    | 'warehouses'
    | 'transactions'
    | 'suppliers'
    | 'customers'
    | 'purchaseInvoices'
    | 'salesInvoices'
    | 'accounts'
    | 'journalEntries'
    | 'vouchers'
    | 'users'
    | 'roles'
    | 'settings';

export type AuxiliaryModuleKey =
    | 'printerProfiles'
    | 'printHistory'
    | 'auditLogs'
    | 'stocktakingDrafts';

export type ModuleKey = CoreModuleKey | AuxiliaryModuleKey;

export type RestoreMode = 'replace' | 'merge_keep' | 'merge_overwrite';

export type ChecksumStatus = 'verified' | 'modified' | 'legacy_no_checksum';

export type StocktakingDraftEntry = number | { raw: string; reason?: string };

export type StocktakingDraftsMap = Record<string, Record<string, StocktakingDraftEntry>>;

export interface BackupManifest {
    totalRecords: number;
    moduleCounts: Partial<Record<ModuleKey, number>>;
}

export interface BackupPayload {
    schemaVersion?: number;
    appName?: string;
    exportDate?: string;
    exportedBy?: string;
    exportNote?: string;
    checksum?: string;
    manifest?: BackupManifest;
    // Core ERP Modules (13)
    items?: Item[];
    warehouses?: Warehouse[];
    transactions?: Transaction[];
    suppliers?: Supplier[];
    customers?: Customer[];
    purchaseInvoices?: PurchaseInvoice[];
    salesInvoices?: SalesInvoice[];
    accounts?: Account[];
    journalEntries?: JournalEntry[];
    vouchers?: Voucher[];
    users?: User[];
    roles?: Role[];
    settings?: AppSettings;
    // Auxiliary Operational Modules (4)
    printerProfiles?: PrinterProfile[];
    printHistory?: Record<string, PrintedDocRecord>;
    auditLogs?: AuditLogEntry[];
    stocktakingDrafts?: StocktakingDraftsMap;
}

export interface LocalSnapshot {
    id: string;
    kind: 'manual' | 'auto';
    label: string;
    createdAt: string;
    createdBy?: string;
    totalRecords: number;
    sizeKb: number;
    integrityScore?: number;
    payload: BackupPayload;
}

export const CORE_MODULES: CoreModuleKey[] = [
    'items',
    'warehouses',
    'transactions',
    'salesInvoices',
    'purchaseInvoices',
    'customers',
    'suppliers',
    'accounts',
    'journalEntries',
    'vouchers',
    'users',
    'roles',
    'settings',
];

export const AUXILIARY_MODULES: AuxiliaryModuleKey[] = [
    'printerProfiles',
    'printHistory',
    'auditLogs',
    'stocktakingDrafts',
];

export const ALL_MODULES: ModuleKey[] = [...CORE_MODULES, ...AUXILIARY_MODULES];

export const MODULE_LABELS: Record<ModuleKey, string> = {
    items: 'الأصناف والمخزون',
    warehouses: 'المستودعات',
    transactions: 'الحركات المخزنية',
    salesInvoices: 'فواتير المبيعات',
    purchaseInvoices: 'فواتير المشتريات',
    customers: 'العملاء',
    suppliers: 'الموردون',
    accounts: 'دليل الحسابات',
    journalEntries: 'القيود اليومية',
    vouchers: 'السندات والشيكات',
    users: 'المستخدمون',
    roles: 'الأدوار والصلاحيات',
    settings: 'إعدادات النظام',
    printerProfiles: 'ملفات الطابعات المخصصة',
    printHistory: 'سجل طباعة المستندات',
    auditLogs: 'سجل التدقيق والرقابة',
    stocktakingDrafts: 'مسودات الجرد الجارية',
};

export const BACKUP_PRESETS: {
    id: string;
    label: string;
    modules: ModuleKey[];
}[] = [
    {
        id: 'all_complete',
        label: 'نسخة شاملة (كامل النظام)',
        modules: ALL_MODULES,
    },
    {
        id: 'core_only',
        label: 'البيانات الأساسية فقط',
        modules: CORE_MODULES,
    },
    {
        id: 'finance_commercial',
        label: 'المالية والفواتير والعملاء',
        modules: [
            'salesInvoices',
            'purchaseInvoices',
            'customers',
            'suppliers',
            'accounts',
            'journalEntries',
            'vouchers',
        ],
    },
    {
        id: 'inventory_ops',
        label: 'المخزون والمستودعات والجرد',
        modules: ['items', 'warehouses', 'transactions', 'stocktakingDrafts'],
    },
];

export const STOCKTAKING_DRAFTS_KEY = 'erp_stocktaking_drafts';
export const SNAPSHOTS_KEY = 'erp_backup_snapshots';
export const LAST_BACKUP_KEY = 'erp_last_backup_at';
export const MAX_SNAPSHOTS = 12;

export function isAuxiliaryModule(key: ModuleKey): key is AuxiliaryModuleKey {
    return (AUXILIARY_MODULES as string[]).includes(key);
}

function fnv1a32(str: string, seed = 0x811c9dc5): string {
    let hash = seed >>> 0;
    for (let i = 0; i < str.length; i += 1) {
        hash ^= str.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).toUpperCase().padStart(8, '0');
}

function canonicalStringify(value: unknown): string {
    if (value === null || typeof value !== 'object') {
        return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
        return `[${value.map(v => canonicalStringify(v)).join(',')}]`;
    }
    const keys = Object.keys(value as Record<string, unknown>).sort();
    const entries = keys
        .filter(k => (value as Record<string, unknown>)[k] !== undefined)
        .map(k => `${JSON.stringify(k)}:${canonicalStringify((value as Record<string, unknown>)[k])}`);
    return `{${entries.join(',')}}`;
}

export function computePayloadChecksum(payload: BackupPayload): string {
    const body: Record<string, unknown> = {};
    for (const key of ALL_MODULES) {
        if (payload[key] !== undefined) {
            body[key] = payload[key];
        }
    }
    const canonical = canonicalStringify(body);
    const h1 = fnv1a32(canonical, 0x811c9dc5);
    const h2 = fnv1a32(canonical, 0x9e3779b1);
    return `ERP3-${h1}-${h2}`;
}

export function verifyPayloadChecksum(payload: BackupPayload): ChecksumStatus {
    if (!payload.checksum || typeof payload.checksum !== 'string') {
        return 'legacy_no_checksum';
    }
    const expected = computePayloadChecksum(payload);
    return payload.checksum.trim() === expected ? 'verified' : 'modified';
}

export function countPayloadRecords(payload: BackupPayload, keys: ModuleKey[] = ALL_MODULES): number {
    let total = 0;
    for (const key of keys) {
        const val = payload[key];
        if (val === undefined) continue;
        if (Array.isArray(val)) {
            total += val.length;
        } else if (key === 'printHistory' && typeof val === 'object' && val !== null) {
            total += Object.keys(val).length;
        } else if (key === 'stocktakingDrafts' && typeof val === 'object' && val !== null) {
            total += Object.keys(val).length;
        } else if (key === 'settings') {
            total += 1;
        }
    }
    return total;
}

export function getModuleCountFromPayload(payload: BackupPayload, key: ModuleKey): number {
    const val = payload[key];
    if (val === undefined || val === null) return 0;
    if (Array.isArray(val)) return val.length;
    if (key === 'printHistory' || key === 'stocktakingDrafts') {
        return typeof val === 'object' ? Object.keys(val).length : 0;
    }
    return key === 'settings' ? 1 : 0;
}

export function finalizeBackupPayload(
    partial: Omit<BackupPayload, 'checksum' | 'manifest'>,
    selectedModules: ModuleKey[]
): BackupPayload {
    const counts: Partial<Record<ModuleKey, number>> = {};
    for (const key of selectedModules) {
        if (partial[key] !== undefined) {
            counts[key] = getModuleCountFromPayload(partial as BackupPayload, key);
        }
    }
    const base: BackupPayload = {
        ...partial,
        schemaVersion: 3,
        exportDate: partial.exportDate || new Date().toISOString(),
        manifest: {
            totalRecords: countPayloadRecords(partial as BackupPayload, selectedModules),
            moduleCounts: counts,
        },
    };
    return {
        ...base,
        checksum: computePayloadChecksum(base),
    };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
    return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function sanitizeArrayModule<T extends { id: string }>(
    key: ModuleKey,
    rawArray: unknown[]
): { valid: T[]; skippedCount: number } {
    const valid: T[] = [];
    let skippedCount = 0;

    for (const entry of rawArray) {
        if (!isPlainObject(entry) || typeof entry.id !== 'string' || !entry.id.trim()) {
            skippedCount += 1;
            continue;
        }
        const rec = { ...entry };

        switch (key) {
            case 'items': {
                if (typeof rec.name !== 'string' || !rec.name.trim()) {
                    skippedCount += 1;
                    continue;
                }
                const cleanStock: Record<string, number> = {};
                if (isPlainObject(rec.stock)) {
                    for (const [whId, q] of Object.entries(rec.stock)) {
                        cleanStock[whId] = Math.max(0, Math.floor(Number(q) || 0));
                    }
                }
                rec.stock = cleanStock;
                rec.reorderPoint = Math.max(0, Number(rec.reorderPoint) || 0);
                rec.purchasePrice = Math.max(0, Number(rec.purchasePrice) || 0);
                rec.salePrice = Math.max(0, Number(rec.salePrice) || 0);
                rec.sku = typeof rec.sku === 'string' ? rec.sku : '';
                rec.category = typeof rec.category === 'string' ? rec.category : 'عام';
                rec.description = typeof rec.description === 'string' ? rec.description : '';
                break;
            }
            case 'warehouses': {
                if (typeof rec.name !== 'string' || !rec.name.trim()) {
                    skippedCount += 1;
                    continue;
                }
                rec.location = typeof rec.location === 'string' ? rec.location : '';
                rec.isActive = rec.isActive !== false;
                break;
            }
            case 'transactions': {
                if (typeof rec.itemId !== 'string' || typeof rec.warehouseId !== 'string') {
                    skippedCount += 1;
                    continue;
                }
                rec.quantity = Math.max(0, Number(rec.quantity) || 0);
                break;
            }
            case 'salesInvoices':
            case 'purchaseInvoices': {
                if (!Array.isArray(rec.items)) {
                    skippedCount += 1;
                    continue;
                }
                rec.total = Math.max(0, Number(rec.total) || 0);
                if (rec.paidAmount !== undefined) {
                    rec.paidAmount = Math.max(0, Number(rec.paidAmount) || 0);
                }
                break;
            }
            case 'customers':
            case 'suppliers': {
                if (typeof rec.name !== 'string' || !rec.name.trim()) {
                    skippedCount += 1;
                    continue;
                }
                rec.contact = typeof rec.contact === 'string' ? rec.contact : '';
                break;
            }
            case 'accounts': {
                if (typeof rec.name !== 'string' || !rec.name.trim()) {
                    skippedCount += 1;
                    continue;
                }
                rec.openingBalance = Number(rec.openingBalance) || 0;
                break;
            }
            case 'journalEntries': {
                if (!Array.isArray(rec.lines)) {
                    skippedCount += 1;
                    continue;
                }
                break;
            }
            case 'vouchers': {
                if (typeof rec.voucherNumber !== 'string' || !rec.voucherNumber.trim()) {
                    skippedCount += 1;
                    continue;
                }
                rec.amount = Math.max(0, Number(rec.amount) || 0);
                break;
            }
            case 'users': {
                if (typeof rec.name !== 'string' || !rec.name.trim()) {
                    skippedCount += 1;
                    continue;
                }
                break;
            }
            case 'roles': {
                if (typeof rec.name !== 'string' || !rec.name.trim() || !Array.isArray(rec.permissions)) {
                    skippedCount += 1;
                    continue;
                }
                break;
            }
            case 'printerProfiles': {
                if (typeof rec.name !== 'string' || !rec.name.trim()) {
                    skippedCount += 1;
                    continue;
                }
                break;
            }
            case 'auditLogs': {
                if (typeof rec.action !== 'string') {
                    skippedCount += 1;
                    continue;
                }
                break;
            }
            default:
                break;
        }

        valid.push(rec as unknown as T);
    }

    return { valid, skippedCount };
}

export interface BackupValidationResult {
    valid: boolean;
    error?: string;
    payload?: BackupPayload;
    availableKeys: ModuleKey[];
    checksumStatus: ChecksumStatus;
    skippedByModule: Partial<Record<ModuleKey, number>>;
    totalSkipped: number;
}

export function validateBackupPayload(raw: unknown): BackupValidationResult {
    if (!isPlainObject(raw)) {
        return {
            valid: false,
            error: 'بنية الملف غير صالحة؛ يجب أن يكون الملف بصيغة JSON صالحة.',
            availableKeys: [],
            checksumStatus: 'legacy_no_checksum',
            skippedByModule: {},
            totalSkipped: 0,
        };
    }

    const rawChecksumStatus = verifyPayloadChecksum(raw as BackupPayload);

    const arrayModules: ModuleKey[] = [
        'items',
        'warehouses',
        'transactions',
        'suppliers',
        'customers',
        'purchaseInvoices',
        'salesInvoices',
        'accounts',
        'journalEntries',
        'vouchers',
        'users',
        'roles',
        'printerProfiles',
        'auditLogs',
    ];

    const availableKeys: ModuleKey[] = [];
    const sanitizedPayload: BackupPayload = {
        schemaVersion: typeof raw.schemaVersion === 'number' ? raw.schemaVersion : undefined,
        appName: typeof raw.appName === 'string' ? raw.appName : undefined,
        exportDate: typeof raw.exportDate === 'string' ? raw.exportDate : undefined,
        exportedBy: typeof raw.exportedBy === 'string' ? raw.exportedBy : undefined,
        exportNote: typeof raw.exportNote === 'string' ? raw.exportNote : undefined,
        checksum: typeof raw.checksum === 'string' ? raw.checksum : undefined,
        manifest: isPlainObject(raw.manifest) ? (raw.manifest as unknown as BackupManifest) : undefined,
    };

    const skippedByModule: Partial<Record<ModuleKey, number>> = {};
    let totalSkipped = 0;

    for (const key of arrayModules) {
        if (key in raw && raw[key] !== undefined) {
            if (!Array.isArray(raw[key])) {
                return {
                    valid: false,
                    error: `تنسيق قسم "${MODULE_LABELS[key]}" غير صالح (يجب أن يكون مصفوفة).`,
                    availableKeys: [],
                    checksumStatus: rawChecksumStatus,
                    skippedByModule: {},
                    totalSkipped: 0,
                };
            }
            const { valid, skippedCount } = sanitizeArrayModule(key, raw[key] as unknown[]);
            (sanitizedPayload as Record<string, unknown>)[key] = valid;
            if (skippedCount > 0) {
                skippedByModule[key] = skippedCount;
                totalSkipped += skippedCount;
            }
            availableKeys.push(key);
        }
    }

    if ('settings' in raw && raw.settings !== undefined) {
        if (!isPlainObject(raw.settings)) {
            return {
                valid: false,
                error: 'تنسيق قسم "إعدادات النظام" غير صالح.',
                availableKeys: [],
                checksumStatus: rawChecksumStatus,
                skippedByModule: {},
                totalSkipped: 0,
            };
        }
        sanitizedPayload.settings = raw.settings as unknown as AppSettings;
        availableKeys.push('settings');
    }

    if ('printHistory' in raw && raw.printHistory !== undefined) {
        if (!isPlainObject(raw.printHistory)) {
            return {
                valid: false,
                error: 'تنسيق قسم "سجل طباعة المستندات" غير صالح.',
                availableKeys: [],
                checksumStatus: rawChecksumStatus,
                skippedByModule: {},
                totalSkipped: 0,
            };
        }
        const cleanHistory: Record<string, PrintedDocRecord> = {};
        for (const [docKey, rec] of Object.entries(raw.printHistory)) {
            if (isPlainObject(rec) && typeof rec.docKey === 'string') {
                cleanHistory[docKey] = rec as unknown as PrintedDocRecord;
            } else {
                skippedByModule.printHistory = (skippedByModule.printHistory || 0) + 1;
                totalSkipped += 1;
            }
        }
        sanitizedPayload.printHistory = cleanHistory;
        availableKeys.push('printHistory');
    }

    if ('stocktakingDrafts' in raw && raw.stocktakingDrafts !== undefined) {
        if (!isPlainObject(raw.stocktakingDrafts)) {
            return {
                valid: false,
                error: 'تنسيق قسم "مسودات الجرد الجارية" غير صالح.',
                availableKeys: [],
                checksumStatus: rawChecksumStatus,
                skippedByModule: {},
                totalSkipped: 0,
            };
        }
        const cleanDrafts: StocktakingDraftsMap = {};
        for (const [whId, itemMap] of Object.entries(raw.stocktakingDrafts)) {
            if (!isPlainObject(itemMap)) {
                skippedByModule.stocktakingDrafts = (skippedByModule.stocktakingDrafts || 0) + 1;
                totalSkipped += 1;
                continue;
            }
            const cleanWhMap: Record<string, StocktakingDraftEntry> = {};
            for (const [itemId, entryVal] of Object.entries(itemMap)) {
                if (isPlainObject(entryVal) && typeof entryVal.raw === 'string') {
                    const cleanEntry: { raw: string; reason?: string } = { raw: entryVal.raw };
                    if (typeof entryVal.reason === 'string' && entryVal.reason.trim()) {
                        cleanEntry.reason = entryVal.reason;
                    }
                    cleanWhMap[itemId] = cleanEntry;
                } else {
                    const n = Number(entryVal);
                    if (Number.isFinite(n) && n >= 0) {
                        cleanWhMap[itemId] = Math.floor(n);
                    }
                }
            }
            cleanDrafts[whId] = cleanWhMap;
        }
        sanitizedPayload.stocktakingDrafts = cleanDrafts;
        availableKeys.push('stocktakingDrafts');
    }

    if (availableKeys.length === 0) {
        return {
            valid: false,
            error: 'الملف لا يحتوي على أي أقسام بيانات متوافقة مع النظام.',
            availableKeys: [],
            checksumStatus: rawChecksumStatus,
            skippedByModule: {},
            totalSkipped: 0,
        };
    }

    return {
        valid: true,
        payload: sanitizedPayload,
        availableKeys,
        checksumStatus: rawChecksumStatus,
        skippedByModule,
        totalSkipped,
    };
}

export function mergeRecordsByMode<T extends { id: string }>(
    existing: T[],
    incoming: T[],
    mode: RestoreMode
): T[] {
    if (mode === 'replace') {
        return incoming;
    }
    if (mode === 'merge_keep') {
        const existingIds = new Set(existing.map(item => item.id));
        const additions = incoming.filter(item => item && typeof item.id === 'string' && !existingIds.has(item.id));
        return [...existing, ...additions];
    }
    // merge_overwrite: update matching IDs in place, append new IDs
    const incomingMap = new Map<string, T>();
    for (const rec of incoming) {
        if (rec && typeof rec.id === 'string') {
            incomingMap.set(rec.id, rec);
        }
    }
    const mergedExisting = existing.map(item => (incomingMap.has(item.id) ? incomingMap.get(item.id)! : item));
    const existingIds = new Set(existing.map(item => item.id));
    const additions = incoming.filter(item => item && typeof item.id === 'string' && !existingIds.has(item.id));
    return [...mergedExisting, ...additions];
}

export interface ModuleImportDiff {
    key: ModuleKey;
    label: string;
    existingCount: number;
    incomingCount: number;
    addedCount: number;
    updatedCount: number;
    skippedDuplicatesCount: number;
    invalidSkippedCount: number;
}

export function computeImportDiff(
    currentBundle: SystemStateBundle & {
        printerProfiles: PrinterProfile[];
        printHistory: Record<string, PrintedDocRecord>;
        auditLogs: AuditLogEntry[];
        stocktakingDrafts: StocktakingDraftsMap;
    },
    payload: BackupPayload,
    selectedKeys: ModuleKey[],
    mode: RestoreMode,
    skippedByModule: Partial<Record<ModuleKey, number>> = {}
): ModuleImportDiff[] {
    return selectedKeys.map(key => {
        const invalidSkippedCount = skippedByModule[key] || 0;
        if (key === 'settings') {
            return {
                key,
                label: MODULE_LABELS[key],
                existingCount: 1,
                incomingCount: payload.settings ? 1 : 0,
                addedCount: 0,
                updatedCount: payload.settings ? 1 : 0,
                skippedDuplicatesCount: 0,
                invalidSkippedCount,
            };
        }
        if (key === 'printHistory') {
            const existingMap = currentBundle.printHistory || {};
            const incomingMap = payload.printHistory || {};
            const existingKeys = new Set(Object.keys(existingMap));
            const incomingKeys = Object.keys(incomingMap);
            let added = 0;
            let matched = 0;
            for (const k of incomingKeys) {
                if (existingKeys.has(k)) matched += 1;
                else added += 1;
            }
            return {
                key,
                label: MODULE_LABELS[key],
                existingCount: existingKeys.size,
                incomingCount: incomingKeys.length,
                addedCount: added,
                updatedCount: mode === 'merge_keep' ? 0 : matched,
                skippedDuplicatesCount: mode === 'merge_keep' ? matched : 0,
                invalidSkippedCount,
            };
        }
        if (key === 'stocktakingDrafts') {
            const existingMap = currentBundle.stocktakingDrafts || {};
            const incomingMap = payload.stocktakingDrafts || {};
            const existingKeys = new Set(Object.keys(existingMap));
            const incomingKeys = Object.keys(incomingMap);
            let added = 0;
            let matched = 0;
            for (const k of incomingKeys) {
                if (existingKeys.has(k)) matched += 1;
                else added += 1;
            }
            return {
                key,
                label: MODULE_LABELS[key],
                existingCount: existingKeys.size,
                incomingCount: incomingKeys.length,
                addedCount: added,
                updatedCount: mode === 'merge_keep' ? 0 : matched,
                skippedDuplicatesCount: mode === 'merge_keep' ? matched : 0,
                invalidSkippedCount,
            };
        }

        const existingArr = ((currentBundle as unknown as Record<string, unknown>)[key] as { id: string }[]) || [];
        const incomingArr = ((payload as unknown as Record<string, unknown>)[key] as { id: string }[]) || [];
        const existingIds = new Set(existingArr.map(r => r.id));

        if (mode === 'replace') {
            return {
                key,
                label: MODULE_LABELS[key],
                existingCount: existingArr.length,
                incomingCount: incomingArr.length,
                addedCount: incomingArr.length,
                updatedCount: 0,
                skippedDuplicatesCount: 0,
                invalidSkippedCount,
            };
        }

        let addedCount = 0;
        let matchedCount = 0;
        for (const rec of incomingArr) {
            if (existingIds.has(rec.id)) matchedCount += 1;
            else addedCount += 1;
        }

        return {
            key,
            label: MODULE_LABELS[key],
            existingCount: existingArr.length,
            incomingCount: incomingArr.length,
            addedCount,
            updatedCount: mode === 'merge_overwrite' ? matchedCount : 0,
            skippedDuplicatesCount: mode === 'merge_keep' ? matchedCount : 0,
            invalidSkippedCount,
        };
    });
}

export function simulateRestoredSystemState(
    currentState: SystemStateBundle,
    payload: BackupPayload,
    selectedKeys: ModuleKey[],
    mode: RestoreMode
): {
    simulatedState: SystemStateBundle;
    report: IntegrityAuditReport;
} {
    const warehouses =
        selectedKeys.includes('warehouses') && payload.warehouses
            ? mergeRecordsByMode(currentState.warehouses, payload.warehouses, mode)
            : currentState.warehouses;

    let resolvedRoles = mergeWithDefaultRoles(currentState.roles || []);
    if (selectedKeys.includes('roles') && payload.roles) {
        const merged = mergeRecordsByMode(resolvedRoles, payload.roles, mode);
        resolvedRoles = mergeWithDefaultRoles(merged);
    }

    let resolvedUsers = currentState.users || [];
    if (selectedKeys.includes('users') && payload.users) {
        const candidate = mergeRecordsByMode(resolvedUsers, payload.users, mode);
        resolvedUsers = ensureActiveAdminUser(candidate, resolvedRoles);
    } else if (selectedKeys.includes('roles') && payload.roles) {
        resolvedUsers = ensureActiveAdminUser(resolvedUsers, resolvedRoles);
    }

    const simulatedSettings =
        selectedKeys.includes('settings') && payload.settings
            ? normalizeAppSettings(payload.settings, currentState.settings, warehouses)
            : normalizeAppSettings(currentState.settings, currentState.settings, warehouses);

    const simulatedState: SystemStateBundle = {
        items:
            selectedKeys.includes('items') && payload.items
                ? mergeRecordsByMode(currentState.items, payload.items, mode)
                : currentState.items,
        warehouses,
        transactions:
            selectedKeys.includes('transactions') && payload.transactions
                ? mergeRecordsByMode(currentState.transactions, payload.transactions, mode)
                : currentState.transactions,
        suppliers:
            selectedKeys.includes('suppliers') && payload.suppliers
                ? mergeRecordsByMode(currentState.suppliers, payload.suppliers, mode)
                : currentState.suppliers,
        customers:
            selectedKeys.includes('customers') && payload.customers
                ? mergeRecordsByMode(currentState.customers, payload.customers, mode)
                : currentState.customers,
        purchaseInvoices:
            selectedKeys.includes('purchaseInvoices') && payload.purchaseInvoices
                ? mergeRecordsByMode(currentState.purchaseInvoices, payload.purchaseInvoices, mode)
                : currentState.purchaseInvoices,
        salesInvoices:
            selectedKeys.includes('salesInvoices') && payload.salesInvoices
                ? mergeRecordsByMode(currentState.salesInvoices, payload.salesInvoices, mode)
                : currentState.salesInvoices,
        accounts:
            selectedKeys.includes('accounts') && payload.accounts
                ? mergeRecordsByMode(currentState.accounts, payload.accounts, mode)
                : currentState.accounts,
        journalEntries:
            selectedKeys.includes('journalEntries') && payload.journalEntries
                ? mergeRecordsByMode(currentState.journalEntries, payload.journalEntries, mode)
                : currentState.journalEntries,
        vouchers:
            selectedKeys.includes('vouchers') && payload.vouchers
                ? mergeRecordsByMode(currentState.vouchers, payload.vouchers, mode)
                : currentState.vouchers,
        settings: simulatedSettings,
        users: resolvedUsers,
        roles: resolvedRoles,
    };

    return {
        simulatedState,
        report: auditSystemIntegrity(simulatedState),
    };
}

export function loadStocktakingDrafts(): StocktakingDraftsMap {
    const parsed = getStoredJson<unknown>(STOCKTAKING_DRAFTS_KEY, {});
    return isPlainObject(parsed) ? (parsed as StocktakingDraftsMap) : {};
}

export function saveStocktakingDrafts(drafts: StocktakingDraftsMap): void {
    setStoredValue(STOCKTAKING_DRAFTS_KEY, drafts);
}

export function loadAuxiliaryStores() {
    return {
        printerProfiles: loadPrinterProfiles(),
        printHistory: loadPrintHistoryMap(),
        auditLogs: loadAuditLogs(),
        stocktakingDrafts: loadStocktakingDrafts(),
    };
}

export function applyAuxiliaryModules(
    payload: BackupPayload,
    selectedKeys: ModuleKey[],
    mode: RestoreMode
): void {
    if (selectedKeys.includes('printerProfiles') && payload.printerProfiles) {
        const current = loadPrinterProfiles();
        const next = mergeRecordsByMode(current, payload.printerProfiles, mode);
        savePrinterProfiles(next);
    }

    if (selectedKeys.includes('printHistory') && payload.printHistory) {
        if (mode === 'replace') {
            savePrintHistoryMap(payload.printHistory);
        } else {
            const current = loadPrintHistoryMap();
            const merged: Record<string, PrintedDocRecord> = { ...current };
            for (const [docKey, rec] of Object.entries(payload.printHistory)) {
                if (!merged[docKey] || mode === 'merge_overwrite') {
                    merged[docKey] = rec;
                }
            }
            savePrintHistoryMap(merged);
        }
    }

    if (selectedKeys.includes('auditLogs') && payload.auditLogs) {
        const current = loadAuditLogs();
        const next = mergeRecordsByMode(current, payload.auditLogs, mode);
        next.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
        saveAuditLogs(next.slice(0, 250));
    }

    if (selectedKeys.includes('stocktakingDrafts') && payload.stocktakingDrafts) {
        if (mode === 'replace') {
            saveStocktakingDrafts(payload.stocktakingDrafts);
        } else {
            const current = loadStocktakingDrafts();
            const merged: StocktakingDraftsMap = { ...current };
            for (const [whId, whMap] of Object.entries(payload.stocktakingDrafts)) {
                if (!merged[whId]) {
                    merged[whId] = { ...whMap };
                } else if (mode === 'merge_overwrite') {
                    merged[whId] = { ...merged[whId], ...whMap };
                } else {
                    merged[whId] = { ...whMap, ...merged[whId] };
                }
            }
            saveStocktakingDrafts(merged);
        }
    }
}

export function resolveSessionUserAfterRestore(
    restoredUsers: User[],
    currentUser: User | null | undefined,
    roles: Role[]
): string | null {
    if (restoredUsers.length === 0) return null;

    if (currentUser) {
        const exactIdMatch = restoredUsers.find(u => u.id === currentUser.id && u.isActive !== false);
        if (exactIdMatch) return exactIdMatch.id;

        if (currentUser.username) {
            const usernameMatch = restoredUsers.find(
                u =>
                    u.isActive !== false &&
                    (u.username || '').toLowerCase() === currentUser.username!.toLowerCase()
            );
            if (usernameMatch) return usernameMatch.id;
        }
    }

    const activeBackupAdmin = restoredUsers.find(
        u => u.isActive !== false && userHasPermissions(u, ['manage_backup'], roles)
    );
    if (activeBackupAdmin) return activeBackupAdmin.id;

    const activeAdmin = restoredUsers.find(
        u => u.isActive !== false && userHasPermissions(u, ['manage_users'], roles)
    );
    if (activeAdmin) return activeAdmin.id;

    return restoredUsers.find(u => u.isActive !== false)?.id || restoredUsers[0].id;
}

export function estimateLocalStorageStats(): {
    usedKb: number;
    quotaKb: number;
    percentUsed: number;
} {
    const quotaKb = 5120; // Typical 5MB browser quota (unbounded in SQLite desktop/server mode)
    try {
        if (typeof localStorage === 'undefined') {
            return { usedKb: 0, quotaKb, percentUsed: 0 };
        }
        let totalChars = 0;
        for (let i = 0; i < localStorage.length; i += 1) {
            const key = localStorage.key(i);
            if (!key) continue;
            const val = localStorage.getItem(key) || '';
            totalChars += key.length + val.length;
        }
        const usedKb = Math.round(((totalChars * 2) / 1024) * 10) / 10;
        const percentUsed = Math.min(100, Math.round((usedKb / quotaKb) * 100));
        return { usedKb, quotaKb, percentUsed };
    } catch {
        return { usedKb: 0, quotaKb, percentUsed: 0 };
    }
}

export function loadSnapshotsSafe(): LocalSnapshot[] {
    const parsed = getStoredJson<unknown>(SNAPSHOTS_KEY, []);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(snap => ({
        ...snap,
        kind: snap.kind === 'auto' ? 'auto' : 'manual',
    }));
}

export function persistSnapshotsSafe(snapshots: LocalSnapshot[]): {
    ok: boolean;
    savedSnapshots: LocalSnapshot[];
    trimmedCount: number;
} {
    const candidate = [...snapshots].slice(0, MAX_SNAPSHOTS);
    try {
        setStoredValue(SNAPSHOTS_KEY, candidate);
        return { ok: true, savedSnapshots: candidate, trimmedCount: 0 };
    } catch {
        return { ok: false, savedSnapshots: candidate, trimmedCount: 0 };
    }
}
