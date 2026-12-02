import React, { useEffect, useMemo, useState } from 'react';
import type {
    Account,
    AppSettings,
    AuditLogEntry,
    Customer,
    Item,
    JournalEntry,
    PurchaseInvoice,
    ReportFilterPreset,
    ReportUserPreferences,
    Role,
    SalesInvoice,
    Supplier,
    Transaction,
    User,
    Voucher,
    Warehouse,
} from '../types.ts';
import type { Page } from '../App.tsx';
import {
    appendAuditLog,
    createDefaultFilters,
    loadAuditLogs,
    loadReportPreferences,
    REPORT_CATALOG,
    REPORT_MODULES,
    saveReportPreferences,
    type ReportDefinition,
    type ReportFilterKey,
    type ReportLaunchRequest,
    type ReportModuleId,
} from '../utils/reportsCatalog.ts';
import { setStoredValue } from '../utils/storageBridge.ts';
import {
    ACTIVE_REPORT_USER_STORAGE_KEY,
    DEFAULT_SYSTEM_ROLES,
    getAllowedWarehousesForUser,
    resolveRoleById,
    userHasPermissions,
} from '../utils/rbac.ts';
import { exportReportToCsv, exportReportToXlsx, generateReport, type SortDirection } from '../utils/reportsEngine.ts';
import type { ReportDrilldown, ReportTone } from '../utils/reportTypes.ts';
import {
    formatArabicNumber,
    toArabicDigits,
} from '../utils/arabicNumbers.ts';
import ArabicNumberInput from './ui/ArabicNumberInput.tsx';
import InvoicePreviewModal, { type UnifiedInvoiceRecord } from './InvoicePreviewModal.tsx';
import PrintPreviewModal from './ui/PrintPreviewModal.tsx';
import type { TablePrintPayload } from './print/PrintableDocuments.tsx';
import { resolvePrintSettings } from '../utils/printService.ts';
import {
    ArrowDownTrayIcon,
    ArrowPathIcon,
    ChartBarIcon,
    CheckCircleIcon,
    DocumentTextIcon,
    MagnifyingGlassIcon,
    PrinterIcon,
    SparklesIcon,
    UserIcon,
} from './icons/Icons.tsx';
import { GEMINI_ACTIVE_MODEL, getGeminiProResponse } from '../lib/gemini.ts';

interface ReportsProps {
    items: Item[];
    warehouses: Warehouse[];
    transactions: Transaction[];
    salesInvoices: SalesInvoice[];
    purchaseInvoices: PurchaseInvoice[];
    customers?: Customer[];
    suppliers?: Supplier[];
    vouchers?: Voucher[];
    accounts?: Account[];
    journalEntries?: JournalEntry[];
    users?: User[];
    roles?: Role[];
    currentUser?: User | null;
    settings?: AppSettings;
    currencySymbol?: string;
    onNavigate?: (page: Page) => void;
    launchRequest?: ReportLaunchRequest | null;
}

const DEFAULT_USERS: User[] = [];

const DEFAULT_SETTINGS: AppSettings = {
    companyName: '',
    companyPhone: '',
    companyAddress: '',
    taxNumber: '',
    currencyCode: 'EGP',
    currencySymbol: 'ج.م',
    taxRate: 14,
    invoicePrefixSales: 'SINV-',
    invoicePrefixPurchase: 'PINV-',
    invoiceFooterNote: '',
    lowStockAlertEnabled: true,
    defaultWarehouseId: '',
};

const TONE_CLASS_MAP: Record<ReportTone, string> = {
    default: 'text-gray-200 print:text-gray-900',
    positive: 'text-emerald-400 print:text-emerald-700',
    negative: 'text-rose-400 print:text-rose-700',
    warning: 'text-amber-400 print:text-amber-700',
    info: 'text-sky-400 print:text-sky-700',
    muted: 'text-gray-400 print:text-gray-600',
};

const Reports: React.FC<ReportsProps> = ({
    items,
    warehouses,
    transactions,
    salesInvoices,
    purchaseInvoices,
    customers = [],
    suppliers = [],
    vouchers = [],
    accounts = [],
    journalEntries = [],
    users = DEFAULT_USERS,
    roles = DEFAULT_SYSTEM_ROLES,
    currentUser = null,
    settings = DEFAULT_SETTINGS,
    currencySymbol = settings.currencySymbol || 'ج.م',
    onNavigate,
    launchRequest = null,
}) => {
    const resolvedSettings = useMemo<AppSettings>(
        () => ({ ...settings, currencySymbol }),
        [settings, currencySymbol]
    );

    const activeUserList = useMemo(
        () => (users.length > 0 ? users : currentUser ? [currentUser] : DEFAULT_USERS),
        [users, currentUser]
    );
    const canSwitchReportUser = useMemo(
        () => (currentUser ? userHasPermissions(currentUser, ['manage_users'], roles) : true),
        [currentUser, roles]
    );
    const [activeUserId, setActiveUserId] = useState<string>(
        () => currentUser?.id || activeUserList[0].id
    );

    useEffect(() => {
        if (currentUser?.id) {
            setActiveUserId(currentUser.id);
        }
    }, [currentUser?.id]);

    const activeUser = useMemo(() => {
        if (!canSwitchReportUser && currentUser) return currentUser;
        return activeUserList.find(u => u.id === activeUserId) || currentUser || activeUserList[0];
    }, [canSwitchReportUser, currentUser, activeUserList, activeUserId]);

    useEffect(() => {
        setStoredValue(ACTIVE_REPORT_USER_STORAGE_KEY, activeUser.id);
    }, [activeUser.id]);

    const scopedWarehouses = useMemo(
        () => getAllowedWarehousesForUser(activeUser, warehouses),
        [activeUser, warehouses]
    );

    const [prefs, setPrefs] = useState<ReportUserPreferences>(() =>
        loadReportPreferences(activeUser.id)
    );
    const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>(() => loadAuditLogs());

    const [activeModule, setActiveModule] = useState<ReportModuleId | 'all' | 'favorites'>('all');
    const [catalogSearch, setCatalogSearch] = useState('');
    const [activeReportId, setActiveReportId] = useState<string>('acc_trial_balance');

    const [draftFilters, setDraftFilters] = useState<ReportFilterPreset>(() =>
        createDefaultFilters()
    );
    const [appliedFilters, setAppliedFilters] = useState<ReportFilterPreset>(() =>
        createDefaultFilters()
    );
    const [sortState, setSortState] = useState<{ key: string; dir: SortDirection } | null>(null);
    const [showFiltersPanel, setShowFiltersPanel] = useState<boolean>(true);
    const [presetNotice, setPresetNotice] = useState<string>('');
    const [previewInvoice, setPreviewInvoice] = useState<UnifiedInvoiceRecord | null>(null);
    const [printStudioState, setPrintStudioState] = useState<{ open: boolean; autoPrint: boolean }>({
        open: false,
        autoPrint: false,
    });

    const [aiAnalysis, setAiAnalysis] = useState<string>('');
    const [loadingAi, setLoadingAi] = useState(false);

    // Sync user preferences when active user changes
    useEffect(() => {
        const nextPrefs = loadReportPreferences(activeUser.id);
        setPrefs(nextPrefs);
        const savedForCurrent = nextPrefs.savedFiltersByReport[activeReportId];
        const merged = { ...createDefaultFilters(), ...(savedForCurrent || {}) };
        setDraftFilters(merged);
        setAppliedFilters(merged);
        setSortState(null);
    }, [activeUser.id]);

    // Deep-link launch from source documents (invoices, vouchers, accounts, items, stocktaking)
    useEffect(() => {
        if (!launchRequest?.reportId) return;
        const target = REPORT_CATALOG.find(r => r.id === launchRequest.reportId);
        if (!target) return;

        setActiveReportId(target.id);
        setActiveModule(target.module);
        setSortState(null);
        const merged = { ...createDefaultFilters(), ...(launchRequest.filters || {}) };
        setDraftFilters(merged);
        setAppliedFilters(merged);
        setPresetNotice('تم فتح التقرير المرتبط بالمستند المصدر وتطبيق التصفية تلقائياً.');

        const nextRecent = [target.id, ...prefs.recent.filter(id => id !== target.id)].slice(0, 10);
        const updatedPrefs: ReportUserPreferences = { ...prefs, recent: nextRecent };
        setPrefs(updatedPrefs);
        saveReportPreferences(activeUser.id, updatedPrefs);

        const allowed = userHasPermissions(activeUser, target.requiredPermissions, roles);
        const nextLogs = appendAuditLog({
            userId: activeUser.id,
            userName: activeUser.name,
            roleId: activeUser.roleId,
            action: allowed ? 'فتح تقرير من مستند مصدر' : 'رفض فتح تقرير من مستند مصدر',
            domain: 'مركز التقارير',
            documentRef: launchRequest.filters?.searchQuery || target.id,
            status: allowed ? 'نجاح' : 'مرفوض_صلاحيات',
            details: allowed
                ? `فتح ${target.title} مباشرة من المستند المرتبط`
                : `رفض فتح ${target.title} من المستند لعدم توفر الصلاحيات`,
        });
        setAuditLogs(nextLogs);
    }, [launchRequest?.token]);

    const activeDef: ReportDefinition = useMemo(
        () => REPORT_CATALOG.find(r => r.id === activeReportId) || REPORT_CATALOG[0],
        [activeReportId]
    );

    const canAccessReport = useMemo(
        () => userHasPermissions(activeUser, activeDef.requiredPermissions, roles),
        [activeUser, roles, activeDef.requiredPermissions]
    );

    const canViewCosts = useMemo(
        () => userHasPermissions(activeUser, ['view_item_costs'], roles),
        [activeUser, roles]
    );

    const itemCategories = useMemo(() => {
        const set = new Set<string>();
        items.forEach(i => {
            if (i.category) set.add(i.category);
        });
        return Array.from(set);
    }, [items]);

    const performersList = useMemo(() => {
        const set = new Set<string>();
        transactions.forEach(t => {
            if (t.performedBy) set.add(t.performedBy);
        });
        vouchers.forEach(v => {
            if (v.performedBy) set.add(v.performedBy);
        });
        auditLogs.forEach(a => {
            if (a.userName) set.add(a.userName);
        });
        set.add('النظام');
        return Array.from(set);
    }, [transactions, vouchers, auditLogs]);

    const filteredCatalog = useMemo(() => {
        const q = catalogSearch.trim().toLowerCase();
        return REPORT_CATALOG.filter(rep => {
            if (activeModule === 'favorites') {
                if (!prefs.favorites.includes(rep.id)) return false;
            } else if (activeModule !== 'all' && rep.module !== activeModule) {
                return false;
            }
            if (!q) return true;
            return (
                rep.title.toLowerCase().includes(q) ||
                rep.description.toLowerCase().includes(q) ||
                rep.dataSource.toLowerCase().includes(q)
            );
        });
    }, [activeModule, catalogSearch, prefs.favorites]);

    const recentReports = useMemo(
        () =>
            prefs.recent
                .map(id => REPORT_CATALOG.find(r => r.id === id))
                .filter((r): r is ReportDefinition => Boolean(r))
                .slice(0, 6),
        [prefs.recent]
    );

    const handleSelectReport = (rep: ReportDefinition) => {
        setActiveReportId(rep.id);
        setSortState(null);
        setPresetNotice('');

        const saved = prefs.savedFiltersByReport[rep.id];
        const nextFilters = { ...createDefaultFilters(), ...(saved || {}) };
        setDraftFilters(nextFilters);
        setAppliedFilters(nextFilters);

        const nextRecent = [rep.id, ...prefs.recent.filter(id => id !== rep.id)].slice(0, 10);
        const updatedPrefs: ReportUserPreferences = { ...prefs, recent: nextRecent };
        setPrefs(updatedPrefs);
        saveReportPreferences(activeUser.id, updatedPrefs);

        const allowed = userHasPermissions(activeUser, rep.requiredPermissions, roles);
        const nextLogs = appendAuditLog({
            userId: activeUser.id,
            userName: activeUser.name,
            roleId: activeUser.roleId,
            action: allowed ? 'تشغيل تقرير' : 'محاولة تشغيل تقرير محظور',
            domain: 'مركز التقارير',
            documentRef: rep.id,
            status: allowed ? 'نجاح' : 'مرفوض_صلاحيات',
            details: allowed
                ? `فتح التقرير: ${rep.title}`
                : `رفض فتح التقرير (${rep.title}) لعدم توفر الصلاحيات: ${rep.requiredPermissions.join(', ')}`,
        });
        setAuditLogs(nextLogs);
    };

    const handleToggleFavorite = (reportId: string) => {
        const exists = prefs.favorites.includes(reportId);
        const favorites = exists
            ? prefs.favorites.filter(id => id !== reportId)
            : [...prefs.favorites, reportId];
        const nextPrefs = { ...prefs, favorites };
        setPrefs(nextPrefs);
        saveReportPreferences(activeUser.id, nextPrefs);
    };

    const handleApplyFilters = (e?: React.FormEvent) => {
        if (e) e.preventDefault();
        setAppliedFilters(draftFilters);
        setPresetNotice('');
    };

    const handleResetFilters = () => {
        const def = createDefaultFilters();
        setDraftFilters(def);
        setAppliedFilters(def);
        setSortState(null);
        setPresetNotice('تمت إعادة ضبط جميع معايير التصفية.');
    };

    const handleSavePreset = () => {
        const nextPrefs: ReportUserPreferences = {
            ...prefs,
            savedFiltersByReport: {
                ...prefs.savedFiltersByReport,
                [activeDef.id]: draftFilters,
            },
        };
        setPrefs(nextPrefs);
        saveReportPreferences(activeUser.id, nextPrefs);
        setAppliedFilters(draftFilters);
        setPresetNotice('تم حفظ إعدادات التصفية والوضع المفضل لهذا التقرير.');
    };

    const reportResult = useMemo(() => {
        if (!canAccessReport) return null;
        return generateReport(
            activeDef.id,
            {
                items,
                warehouses,
                transactions,
                salesInvoices,
                purchaseInvoices,
                customers,
                suppliers,
                vouchers,
                accounts,
                journalEntries,
                users: activeUserList,
                settings: resolvedSettings,
                auditLogs,
            },
            appliedFilters,
            canViewCosts,
            sortState
        );
    }, [
        canAccessReport,
        activeDef.id,
        items,
        warehouses,
        transactions,
        salesInvoices,
        purchaseInvoices,
        customers,
        suppliers,
        vouchers,
        accounts,
        journalEntries,
        activeUserList,
        resolvedSettings,
        auditLogs,
        appliedFilters,
        canViewCosts,
        sortState,
    ]);

    const handleColumnSort = (colKey: string) => {
        setSortState(prev => {
            if (!prev || prev.key !== colKey) return { key: colKey, dir: 'desc' };
            if (prev.dir === 'desc') return { key: colKey, dir: 'asc' };
            return null;
        });
    };

    const handleDrilldown = (drill?: ReportDrilldown) => {
        if (!drill) return;
        if (drill.kind === 'sales_invoice' && drill.invoiceId) {
            const inv = salesInvoices.find(i => i.id === drill.invoiceId);
            if (inv) {
                setPreviewInvoice({ kind: 'sales', invoice: inv });
                return;
            }
            if (onNavigate) onNavigate('sales');
        } else if (drill.kind === 'purchase_invoice' && drill.invoiceId) {
            const inv = purchaseInvoices.find(i => i.id === drill.invoiceId);
            if (inv) {
                setPreviewInvoice({ kind: 'purchase', invoice: inv });
                return;
            }
            if (onNavigate) onNavigate('purchases');
        } else if (drill.kind === 'page' && drill.page && onNavigate) {
            onNavigate(drill.page);
        }
    };

    const handleExportCsv = () => {
        if (!canAccessReport || !reportResult) {
            const nextLogs = appendAuditLog({
                userId: activeUser.id,
                userName: activeUser.name,
                roleId: activeUser.roleId,
                action: 'تصدير مرفوض',
                domain: 'مركز التقارير',
                documentRef: activeDef.id,
                status: 'مرفوض_صلاحيات',
                details: `محاولة تصدير التقرير ${activeDef.title} بدون صلاحية`,
            });
            setAuditLogs(nextLogs);
            return;
        }
        exportReportToCsv(activeDef, reportResult);
        const nextLogs = appendAuditLog({
            userId: activeUser.id,
            userName: activeUser.name,
            roleId: activeUser.roleId,
            action: 'تصدير CSV',
            domain: 'مركز التقارير',
            documentRef: activeDef.id,
            status: 'نجاح',
            details: `تصدير (${reportResult.rows.length}) سجل من ${activeDef.title}`,
        });
        setAuditLogs(nextLogs);
    };

    const handleExportExcel = () => {
        if (!canAccessReport || !reportResult) {
            const nextLogs = appendAuditLog({
                userId: activeUser.id,
                userName: activeUser.name,
                roleId: activeUser.roleId,
                action: 'تصدير Excel مرفوض',
                domain: 'مركز التقارير',
                documentRef: activeDef.id,
                status: 'مرفوض_صلاحيات',
                details: `محاولة تصدير التقرير ${activeDef.title} إلى Excel بدون صلاحية`,
            });
            setAuditLogs(nextLogs);
            return;
        }
        exportReportToXlsx(activeDef, reportResult, appliedCriteriaSummary);
        const nextLogs = appendAuditLog({
            userId: activeUser.id,
            userName: activeUser.name,
            roleId: activeUser.roleId,
            action: 'تصدير Excel (.xlsx)',
            domain: 'مركز التقارير',
            documentRef: activeDef.id,
            status: 'نجاح',
            details: `تصدير (${reportResult.rows.length}) سجل إلى ملف Excel من ${activeDef.title}`,
        });
        setAuditLogs(nextLogs);
    };

    const aiEnabled = resolvedSettings.aiAnalysisEnabled !== false;

    const handleGenerateAiReport = async () => {
        if (!reportResult) return;
        if (!aiEnabled) {
            setAiAnalysis('تم تعطيل التحليل الذكي من إعدادات النظام (الإعدادات > الذكاء الاصطناعي).');
            return;
        }
        setLoadingAi(true);
        try {
            const kpiText = reportResult.kpis.map(k => `- ${k.label}: ${k.value}`).join('\n');
            const sampleRows = reportResult.rows
                .slice(0, 12)
                .map(r => reportResult.columns.map(c => `${c.label}: ${r.cells[c.key]?.csvValue || ''}`).join(' | '))
                .join('\n');

            const prompt = `أنت مستشار مالي ومدير أنظمة ERP محترف. قم بتحليل التقرير الحقيقي التالي بدقة وقدم قراءة تنفيذية واضحة ومختصرة باللغة العربية:

اسم التقرير: ${activeDef.title}
المصدر: ${activeDef.dataSource}
عدد السجلات المطابقة للتصفية: ${reportResult.rows.length}
المؤشرات الرئيسية:
${kpiText || 'لا توجد مؤشرات'}

عينة من السجلات الفعلية:
${sampleRows || 'لا توجد بيانات'}

المطلوب:
1. أبرز الملاحظات الرقمية والانحرافات المهمة في هذا التقرير.
2. المخاطر أو الفرص المتعلقة بالسيولة أو المخزون أو التحصيل.
3. خطوات عملية مقترحة لاتخاذ قرار إداري مبني على الأرقام المذكورة فقط.`;

            const res = await getGeminiProResponse(prompt);
            setAiAnalysis(res.text || 'لم يتم استلام رد من المحلل الذكي.');
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : 'خطأ غير معروف';
            setAiAnalysis('تعذر إجراء التحليل الذكي حالياً: ' + message);
        } finally {
            setLoadingAi(false);
        }
    };

    const appliedCriteriaSummary = useMemo(() => {
        const parts: string[] = [];
        if (appliedFilters.dateFrom || appliedFilters.dateTo) {
            parts.push(
                `الفترة: ${toArabicDigits(appliedFilters.dateFrom || 'البداية')} إلى ${toArabicDigits(appliedFilters.dateTo || 'الآن')}`
            );
        }
        if (appliedFilters.warehouseId !== 'all') {
            parts.push(`المستودع: ${warehouses.find(w => w.id === appliedFilters.warehouseId)?.name || ''}`);
        }
        if (appliedFilters.customerId !== 'all') {
            parts.push(`العميل: ${customers.find(c => c.id === appliedFilters.customerId)?.name || ''}`);
        }
        if (appliedFilters.supplierId !== 'all') {
            parts.push(`المورد: ${suppliers.find(s => s.id === appliedFilters.supplierId)?.name || ''}`);
        }
        if (appliedFilters.itemId !== 'all') {
            parts.push(`الصنف: ${items.find(i => i.id === appliedFilters.itemId)?.name || ''}`);
        }
        if (appliedFilters.category !== 'all') {
            parts.push(`التصنيف: ${appliedFilters.category}`);
        }
        if (appliedFilters.paymentMethod !== 'all') {
            parts.push(`الدفع: ${appliedFilters.paymentMethod}`);
        }
        if (activeDef.supportsSummary) {
            parts.push(appliedFilters.viewMode === 'summary' ? 'العرض: إجمالي' : 'العرض: تفصيلي');
        }
        return parts.length > 0 ? parts.join(' · ') : 'كل البيانات المتاحة بالنظام';
    }, [appliedFilters, warehouses, customers, suppliers, items, activeDef.supportsSummary]);

    const supportsFilter = (key: ReportFilterKey) => activeDef.supportedFilters.includes(key);
    const activeModuleMeta = REPORT_MODULES.find(m => m.id === activeDef.module);
    const isFav = prefs.favorites.includes(activeDef.id);

    const salesRatioPct = useMemo(() => {
        const total = salesInvoices.reduce((s, i) => s + i.total, 0);
        const collected = salesInvoices.reduce((s, i) => s + (i.paidAmount ?? (i.status === 'مدفوعة' ? i.total : 0)), 0);
        return total > 0 ? Math.round((collected / total) * 100) : 100;
    }, [salesInvoices]);

    return (
        <div className="space-y-5">
            {/* Unified Header */}
            <div className="no-print flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
                <div>
                    <h2 className="text-2xl lg:text-3xl font-bold text-white flex items-center gap-2.5">
                        <ChartBarIcon className="w-7 h-7 text-indigo-400" />
                        مركز التقارير الموحد
                    </h2>
                    <p className="text-gray-400 text-xs sm:text-sm mt-1">
                        {formatArabicNumber(REPORT_CATALOG.length)} تقارير تشغيلية ومالية مرتبطة بالدفاتر · نسبة تحصيل المبيعات {formatArabicNumber(salesRatioPct)}%
                    </p>
                </div>

                {/* Role Switcher & Primary Toolbar */}
                <div className="flex flex-wrap items-center gap-2.5">
                    <div className="flex items-center gap-2 bg-gray-800/90 border border-gray-700/70 rounded-lg px-3 py-1.5">
                        <UserIcon className="w-4 h-4 text-sky-400 shrink-0" />
                        <span className="text-xs text-gray-400 whitespace-nowrap">المستخدم النشط:</span>
                        {canSwitchReportUser ? (
                            <select
                                value={activeUser.id}
                                onChange={e => setActiveUserId(e.target.value)}
                                className="bg-transparent text-xs font-semibold text-white focus:outline-none cursor-pointer"
                                aria-label="المستخدم النشط وصلاحيات التقارير"
                            >
                                {activeUserList.map(u => (
                                    <option key={u.id} value={u.id} className="bg-gray-900 text-white">
                                        {u.name} ({resolveRoleById(u.roleId, roles).name})
                                    </option>
                                ))}
                            </select>
                        ) : (
                            <span className="text-xs font-semibold text-white">
                                {activeUser.name} ({resolveRoleById(activeUser.roleId, roles).name})
                            </span>
                        )}
                    </div>

                    <button
                        type="button"
                        onClick={handleGenerateAiReport}
                        disabled={loadingAi || !canAccessReport || !aiEnabled}
                        title={
                            !aiEnabled
                                ? 'التحليل الذكي معطل من إعدادات النظام'
                                : `تحليل التقرير باستخدام نموذج ${GEMINI_ACTIVE_MODEL}`
                        }
                        className="flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white text-xs sm:text-sm font-semibold py-2 px-3.5 rounded-lg transition-colors whitespace-nowrap shrink-0"
                    >
                        <SparklesIcon className="w-4 h-4" />
                        {loadingAi
                            ? 'جاري التحليل...'
                            : !aiEnabled
                            ? 'التحليل الذكي معطل'
                            : 'تحليل هذا التقرير بالذكاء الاصطناعي'}
                    </button>
                </div>
            </div>

            {/* Module Navigation Tabs */}
            <div className="no-print bg-gray-800/90 border border-gray-700/70 rounded-xl p-2 flex items-center gap-1.5 overflow-x-auto">
                <button
                    type="button"
                    onClick={() => setActiveModule('all')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                        activeModule === 'all'
                            ? 'bg-indigo-600 text-white'
                            : 'text-gray-300 hover:bg-gray-700/70'
                    }`}
                >
                    كل التقارير ({formatArabicNumber(REPORT_CATALOG.length)})
                </button>
                <button
                    type="button"
                    onClick={() => setActiveModule('favorites')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                        activeModule === 'favorites'
                            ? 'bg-amber-600 text-white'
                            : 'text-gray-300 hover:bg-gray-700/70'
                    }`}
                >
                    ★ المفضلة ({formatArabicNumber(prefs.favorites.length)})
                </button>
                {REPORT_MODULES.map(mod => {
                    const count = REPORT_CATALOG.filter(r => r.module === mod.id).length;
                    return (
                        <button
                            key={mod.id}
                            type="button"
                            onClick={() => setActiveModule(mod.id)}
                            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
                                activeModule === mod.id
                                    ? 'bg-indigo-600 text-white'
                                    : 'text-gray-300 hover:bg-gray-700/70'
                            }`}
                        >
                            {mod.label} ({formatArabicNumber(count)})
                        </button>
                    );
                })}
            </div>

            {/* Main Grid: Catalog Rail + Active Report Workspace */}
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
                {/* Report Catalog & Recents Rail */}
                <aside className="no-print xl:col-span-3 space-y-4">
                    <div className="bg-gray-800/90 border border-gray-700/70 rounded-xl p-3.5 space-y-3">
                        <div className="relative">
                            <MagnifyingGlassIcon className="w-4 h-4 text-gray-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                                type="text"
                                value={catalogSearch}
                                onChange={e => setCatalogSearch(e.target.value)}
                                placeholder="بحث سريع في اسم أو وصف التقرير..."
                                className="w-full bg-gray-900/70 border border-gray-700 rounded-lg pr-9 pl-3 py-2 text-xs text-white placeholder-gray-500 focus:outline-none focus:border-indigo-500"
                            />
                        </div>

                        <div className="space-y-1 max-h-[420px] overflow-y-auto pl-1">
                            {filteredCatalog.length === 0 ? (
                                <p className="text-xs text-gray-500 text-center py-4">لا توجد تقارير مطابقة للبحث.</p>
                            ) : (
                                filteredCatalog.map(rep => {
                                    const isSelected = rep.id === activeDef.id;
                                    const allowed = userHasPermissions(activeUser, rep.requiredPermissions, roles);
                                    const repFav = prefs.favorites.includes(rep.id);
                                    const modLabel = REPORT_MODULES.find(m => m.id === rep.module)?.label || '';
                                    return (
                                        <div
                                            key={rep.id}
                                            className={`flex items-start justify-between gap-2 rounded-lg p-2.5 transition-colors border ${
                                                isSelected
                                                    ? 'bg-indigo-600/20 border-indigo-500/60 text-white'
                                                    : 'bg-gray-900/30 border-transparent hover:bg-gray-700/40 text-gray-300'
                                            }`}
                                        >
                                            <button
                                                type="button"
                                                onClick={() => handleSelectReport(rep)}
                                                className="text-right flex-1 min-w-0"
                                            >
                                                <div className="text-xs font-semibold leading-snug truncate">
                                                    {rep.title}
                                                </div>
                                                <div className="text-[11px] text-gray-400 mt-0.5 truncate">
                                                    {modLabel}
                                                    {!allowed && ' · مقيد الصلاحية'}
                                                </div>
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => handleToggleFavorite(rep.id)}
                                                title={repFav ? 'إزالة من المفضلة' : 'إضافة للمفضلة'}
                                                className={`text-sm leading-none px-1 shrink-0 ${
                                                    repFav ? 'text-amber-400' : 'text-gray-600 hover:text-gray-300'
                                                }`}
                                            >
                                                {repFav ? '★' : '☆'}
                                            </button>
                                        </div>
                                    );
                                })
                            )}
                        </div>
                    </div>

                    {/* Recent Reports List */}
                    {recentReports.length > 0 && (
                        <div className="bg-gray-800/90 border border-gray-700/70 rounded-xl p-3.5 space-y-2">
                            <div className="flex items-center justify-between">
                                <span className="text-xs font-semibold text-gray-300">المستخدمة مؤخراً</span>
                                <span className="text-[11px] text-gray-500 tabular-nums">
                                    {formatArabicNumber(recentReports.length)}
                                </span>
                            </div>
                            <div className="space-y-1">
                                {recentReports.map(rep => (
                                    <button
                                        key={rep.id}
                                        type="button"
                                        onClick={() => handleSelectReport(rep)}
                                        className={`w-full text-right text-xs px-2.5 py-1.5 rounded-md truncate transition-colors ${
                                            rep.id === activeDef.id
                                                ? 'bg-indigo-600/20 text-indigo-300 font-semibold'
                                                : 'text-gray-400 hover:bg-gray-700/50 hover:text-gray-200'
                                        }`}
                                    >
                                        {rep.title}
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}
                </aside>

                {/* Active Report Workspace */}
                <section className="xl:col-span-9 space-y-4 min-w-0">
                    {/* AI Strategic Insights Banner (when triggered) */}
                    {aiAnalysis && (
                        <div className="no-print bg-indigo-950/40 border border-indigo-500/30 p-5 rounded-xl space-y-2">
                            <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2 text-indigo-300 font-bold text-sm">
                                    <SparklesIcon className="w-5 h-5" />
                                    <span>قراءة تنفيذية ذكية للتقرير: {activeDef.title}</span>
                                    <span className="text-[11px] font-mono bg-indigo-900/60 border border-indigo-500/40 px-2 py-0.5 rounded text-indigo-200">
                                        {resolvedSettings.aiModel || GEMINI_ACTIVE_MODEL}
                                    </span>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => setAiAnalysis('')}
                                    className="text-xs text-gray-400 hover:text-white"
                                >
                                    إخفاء
                                </button>
                            </div>
                            <div className="text-gray-200 whitespace-pre-line leading-relaxed text-xs sm:text-sm bg-gray-900/60 p-3.5 rounded-lg border border-indigo-900/40">
                                {aiAnalysis}
                            </div>
                        </div>
                    )}

                    {/* Multi-Criteria Filter Panel */}
                    <form
                        onSubmit={handleApplyFilters}
                        className="no-print bg-gray-800/90 border border-gray-700/70 rounded-xl p-4 space-y-3"
                    >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                                <span className="text-xs font-bold text-white">معايير التصفية والعرض</span>
                                <span className="text-[11px] text-gray-400">· تصفية حية ومعتمدة على البيانات الفعلية</span>
                            </div>
                            <div className="flex items-center gap-2">
                                <button
                                    type="button"
                                    onClick={() => setShowFiltersPanel(v => !v)}
                                    className="text-xs text-gray-400 hover:text-white px-2 py-1"
                                >
                                    {showFiltersPanel ? 'طي التصفية' : 'إظهار التصفية'}
                                </button>
                            </div>
                        </div>

                        {showFiltersPanel && (
                            <>
                                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                                    {supportsFilter('dateRange') && (
                                        <>
                                            <div>
                                                <label className="block text-[11px] text-gray-400 mb-1">من تاريخ</label>
                                                <input
                                                    type="date"
                                                    value={draftFilters.dateFrom}
                                                    onChange={e => setDraftFilters(p => ({ ...p, dateFrom: e.target.value }))}
                                                    className="w-full bg-gray-900/70 border border-gray-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
                                                />
                                            </div>
                                            <div>
                                                <label className="block text-[11px] text-gray-400 mb-1">إلى تاريخ</label>
                                                <input
                                                    type="date"
                                                    value={draftFilters.dateTo}
                                                    onChange={e => setDraftFilters(p => ({ ...p, dateTo: e.target.value }))}
                                                    className="w-full bg-gray-900/70 border border-gray-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
                                                />
                                            </div>
                                        </>
                                    )}

                                    {supportsFilter('comparePeriod') && (
                                        <>
                                            <div>
                                                <label className="block text-[11px] text-gray-400 mb-1">مقارنة من تاريخ</label>
                                                <input
                                                    type="date"
                                                    value={draftFilters.compareDateFrom}
                                                    onChange={e => setDraftFilters(p => ({ ...p, compareDateFrom: e.target.value }))}
                                                    className="w-full bg-gray-900/70 border border-gray-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
                                                />
                                            </div>
                                            <div>
                                                <label className="block text-[11px] text-gray-400 mb-1">مقارنة إلى تاريخ</label>
                                                <input
                                                    type="date"
                                                    value={draftFilters.compareDateTo}
                                                    onChange={e => setDraftFilters(p => ({ ...p, compareDateTo: e.target.value }))}
                                                    className="w-full bg-gray-900/70 border border-gray-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
                                                />
                                            </div>
                                        </>
                                    )}

                                    {supportsFilter('warehouse') && (
                                        <div>
                                            <label className="block text-[11px] text-gray-400 mb-1">المستودع / الفرع</label>
                                            <select
                                                value={draftFilters.warehouseId}
                                                onChange={e => setDraftFilters(p => ({ ...p, warehouseId: e.target.value }))}
                                                className="w-full bg-gray-900/70 border border-gray-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
                                            >
                                                <option value="all">كل المستودعات المتاحة</option>
                                                {scopedWarehouses.map(w => (
                                                    <option key={w.id} value={w.id}>
                                                        {w.name}
                                                    </option>
                                                ))}
                                            </select>
                                        </div>
                                    )}

                                    {supportsFilter('account') && (
                                        <div>
                                            <label className="block text-[11px] text-gray-400 mb-1">الحساب المحاسبي</label>
                                            <select
                                                value={draftFilters.accountId}
                                                onChange={e => setDraftFilters(p => ({ ...p, accountId: e.target.value }))}
                                                className="w-full bg-gray-900/70 border border-gray-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
                                            >
                                                <option value="all">كل الحسابات</option>
                                                {accounts.map(a => (
                                                    <option key={a.id} value={a.id}>
                                                        [{toArabicDigits(a.code || a.id)}] {a.name}
                                                    </option>
                                                ))}
                                            </select>
                                        </div>
                                    )}

                                    {supportsFilter('customer') && (
                                        <div>
                                            <label className="block text-[11px] text-gray-400 mb-1">العميل</label>
                                            <select
                                                value={draftFilters.customerId}
                                                onChange={e => setDraftFilters(p => ({ ...p, customerId: e.target.value }))}
                                                className="w-full bg-gray-900/70 border border-gray-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
                                            >
                                                <option value="all">كل العملاء</option>
                                                {customers.map(c => (
                                                    <option key={c.id} value={c.id}>
                                                        {c.name}
                                                    </option>
                                                ))}
                                            </select>
                                        </div>
                                    )}

                                    {supportsFilter('supplier') && (
                                        <div>
                                            <label className="block text-[11px] text-gray-400 mb-1">المورد</label>
                                            <select
                                                value={draftFilters.supplierId}
                                                onChange={e => setDraftFilters(p => ({ ...p, supplierId: e.target.value }))}
                                                className="w-full bg-gray-900/70 border border-gray-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
                                            >
                                                <option value="all">كل الموردين</option>
                                                {suppliers.map(s => (
                                                    <option key={s.id} value={s.id}>
                                                        {s.name}
                                                    </option>
                                                ))}
                                            </select>
                                        </div>
                                    )}

                                    {supportsFilter('item') && (
                                        <div>
                                            <label className="block text-[11px] text-gray-400 mb-1">الصنف</label>
                                            <select
                                                value={draftFilters.itemId}
                                                onChange={e => setDraftFilters(p => ({ ...p, itemId: e.target.value }))}
                                                className="w-full bg-gray-900/70 border border-gray-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
                                            >
                                                <option value="all">كل الأصناف</option>
                                                {items.map(i => (
                                                    <option key={i.id} value={i.id}>
                                                        {i.name} ({toArabicDigits(i.sku)})
                                                    </option>
                                                ))}
                                            </select>
                                        </div>
                                    )}

                                    {supportsFilter('category') && (
                                        <div>
                                            <label className="block text-[11px] text-gray-400 mb-1">تصنيف الصنف</label>
                                            <select
                                                value={draftFilters.category}
                                                onChange={e => setDraftFilters(p => ({ ...p, category: e.target.value }))}
                                                className="w-full bg-gray-900/70 border border-gray-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
                                            >
                                                <option value="all">كل التصنيفات</option>
                                                {itemCategories.map(cat => (
                                                    <option key={cat} value={cat}>
                                                        {cat}
                                                    </option>
                                                ))}
                                            </select>
                                        </div>
                                    )}

                                    {supportsFilter('paymentMethod') && (
                                        <div>
                                            <label className="block text-[11px] text-gray-400 mb-1">وسيلة الدفع</label>
                                            <select
                                                value={draftFilters.paymentMethod}
                                                onChange={e => setDraftFilters(p => ({ ...p, paymentMethod: e.target.value }))}
                                                className="w-full bg-gray-900/70 border border-gray-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
                                            >
                                                <option value="all">الكل</option>
                                                <option value="نقدي">نقدي</option>
                                                <option value="تحويل بنكي">تحويل بنكي</option>
                                                <option value="بطاقة">بطاقة</option>
                                                <option value="آجل">آجل</option>
                                                <option value="شيك">شيك</option>
                                            </select>
                                        </div>
                                    )}

                                    {supportsFilter('invoiceStatus') && (
                                        <div>
                                            <label className="block text-[11px] text-gray-400 mb-1">حالة السداد</label>
                                            <select
                                                value={draftFilters.invoiceStatus}
                                                onChange={e => setDraftFilters(p => ({ ...p, invoiceStatus: e.target.value }))}
                                                className="w-full bg-gray-900/70 border border-gray-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
                                            >
                                                <option value="all">كل الحالات</option>
                                                <option value="مدفوعة">مدفوعة</option>
                                                <option value="جزئية">جزئية</option>
                                                <option value="آجلة">آجلة</option>
                                            </select>
                                        </div>
                                    )}

                                    {supportsFilter('checkStatus') && (
                                        <div>
                                            <label className="block text-[11px] text-gray-400 mb-1">حالة الشيك</label>
                                            <select
                                                value={draftFilters.checkStatus}
                                                onChange={e => setDraftFilters(p => ({ ...p, checkStatus: e.target.value }))}
                                                className="w-full bg-gray-900/70 border border-gray-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
                                            >
                                                <option value="all">كل حالات الشيكات</option>
                                                <option value="تحت التحصيل">تحت التحصيل</option>
                                                <option value="قيد السداد">قيد السداد</option>
                                                <option value="محصّل جزئياً">محصّل جزئياً</option>
                                                <option value="مسدد جزئياً">مسدد جزئياً</option>
                                                <option value="محصّل بالكامل">محصّل بالكامل</option>
                                                <option value="مسدد بالكامل">مسدد بالكامل</option>
                                                <option value="مرتد">مرتد</option>
                                            </select>
                                        </div>
                                    )}

                                    {supportsFilter('voucherType') && (
                                        <div>
                                            <label className="block text-[11px] text-gray-400 mb-1">نوع السند</label>
                                            <select
                                                value={draftFilters.voucherType}
                                                onChange={e => setDraftFilters(p => ({ ...p, voucherType: e.target.value }))}
                                                className="w-full bg-gray-900/70 border border-gray-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
                                            >
                                                <option value="all">كل السندات</option>
                                                <option value="دفعة عميل">دفعة عميل</option>
                                                <option value="دفعة مورد">دفعة مورد</option>
                                                <option value="قبض نقدي">قبض نقدي</option>
                                                <option value="صرف نقدي">صرف نقدي</option>
                                                <option value="قبض شيك">قبض شيك</option>
                                                <option value="صرف شيك">صرف شيك</option>
                                                <option value="سند مصروفات">سند مصروفات</option>
                                                <option value="سند تحويل">سند تحويل</option>
                                                <option value="تحويل نقدي">تحويل نقدي</option>
                                            </select>
                                        </div>
                                    )}

                                    {supportsFilter('journalSource') && (
                                        <div>
                                            <label className="block text-[11px] text-gray-400 mb-1">مصدر القيد</label>
                                            <select
                                                value={draftFilters.journalSource}
                                                onChange={e => setDraftFilters(p => ({ ...p, journalSource: e.target.value }))}
                                                className="w-full bg-gray-900/70 border border-gray-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
                                            >
                                                <option value="all">كل المصادر</option>
                                                <option value="opening">قيد افتتاحي</option>
                                                <option value="manual">قيد يدوي</option>
                                                <option value="sales">مبيعات آلية</option>
                                                <option value="purchase">مشتريات آلية</option>
                                                <option value="voucher">سندات مالية</option>
                                            </select>
                                        </div>
                                    )}

                                    {supportsFilter('performedBy') && (
                                        <div>
                                            <label className="block text-[11px] text-gray-400 mb-1">المستخدم المنفذ</label>
                                            <select
                                                value={draftFilters.performedBy}
                                                onChange={e => setDraftFilters(p => ({ ...p, performedBy: e.target.value }))}
                                                className="w-full bg-gray-900/70 border border-gray-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
                                            >
                                                <option value="all">كل المنفذين</option>
                                                {performersList.map(pName => (
                                                    <option key={pName} value={pName}>
                                                        {pName}
                                                    </option>
                                                ))}
                                            </select>
                                        </div>
                                    )}

                                    {supportsFilter('amountRange') && (
                                        <>
                                            <div>
                                                <label className="block text-[11px] text-gray-400 mb-1">الحد الأدنى للمبلغ</label>
                                                <ArabicNumberInput
                                                    value={draftFilters.minAmount === '' ? '' : Number(draftFilters.minAmount)}
                                                    onChange={val => setDraftFilters(p => ({ ...p, minAmount: val === '' ? '' : String(val) }))}
                                                    allowEmpty
                                                    placeholder="٠٫٠٠"
                                                    className="w-full bg-gray-900/70 border border-gray-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
                                                />
                                            </div>
                                            <div>
                                                <label className="block text-[11px] text-gray-400 mb-1">الحد الأقصى للمبلغ</label>
                                                <ArabicNumberInput
                                                    value={draftFilters.maxAmount === '' ? '' : Number(draftFilters.maxAmount)}
                                                    onChange={val => setDraftFilters(p => ({ ...p, maxAmount: val === '' ? '' : String(val) }))}
                                                    allowEmpty
                                                    placeholder="غير محدود"
                                                    className="w-full bg-gray-900/70 border border-gray-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
                                                />
                                            </div>
                                        </>
                                    )}

                                    {supportsFilter('viewMode') && (
                                        <div>
                                            <label className="block text-[11px] text-gray-400 mb-1">نمط التقرير</label>
                                            <select
                                                value={draftFilters.viewMode}
                                                onChange={e =>
                                                    setDraftFilters(p => ({
                                                        ...p,
                                                        viewMode: e.target.value === 'summary' ? 'summary' : 'detailed',
                                                    }))
                                                }
                                                className="w-full bg-gray-900/70 border border-gray-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
                                            >
                                                <option value="detailed">تفصيلي كامل</option>
                                                <option value="summary">إجمالي / ملخص</option>
                                            </select>
                                        </div>
                                    )}

                                    {supportsFilter('groupingPeriod') && draftFilters.viewMode === 'summary' && (
                                        <div>
                                            <label className="block text-[11px] text-gray-400 mb-1">التجميع الزمني</label>
                                            <select
                                                value={draftFilters.groupingPeriod}
                                                onChange={e =>
                                                    setDraftFilters(p => ({
                                                        ...p,
                                                        groupingPeriod:
                                                            e.target.value === 'daily'
                                                                ? 'daily'
                                                                : e.target.value === 'yearly'
                                                                ? 'yearly'
                                                                : 'monthly',
                                                    }))
                                                }
                                                className="w-full bg-gray-900/70 border border-gray-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-indigo-500"
                                            >
                                                <option value="daily">يومي</option>
                                                <option value="monthly">شهري</option>
                                                <option value="yearly">سنوي</option>
                                            </select>
                                        </div>
                                    )}

                                    {supportsFilter('search') && (
                                        <div>
                                            <label className="block text-[11px] text-gray-400 mb-1">بحث في النتائج</label>
                                            <input
                                                type="text"
                                                value={draftFilters.searchQuery}
                                                onChange={e => setDraftFilters(p => ({ ...p, searchQuery: e.target.value }))}
                                                placeholder="رقم مستند، اسم، كود..."
                                                className="w-full bg-gray-900/70 border border-gray-700 rounded-lg px-2.5 py-1.5 text-xs text-white placeholder-gray-500 focus:outline-none focus:border-indigo-500"
                                            />
                                        </div>
                                    )}
                                </div>

                                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-gray-700/60">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <button
                                            type="submit"
                                            className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold px-4 py-1.5 rounded-lg transition-colors whitespace-nowrap shrink-0"
                                        >
                                            <CheckCircleIcon className="w-4 h-4" />
                                            تطبيق التصفية
                                        </button>
                                        <button
                                            type="button"
                                            onClick={handleResetFilters}
                                            className="flex items-center gap-1.5 bg-gray-700 hover:bg-gray-600 text-gray-200 text-xs font-semibold px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap shrink-0"
                                        >
                                            <ArrowPathIcon className="w-3.5 h-3.5" />
                                            إعادة ضبط
                                        </button>
                                        <button
                                            type="button"
                                            onClick={handleSavePreset}
                                            className="bg-gray-900/60 hover:bg-gray-700 border border-gray-700 text-gray-200 text-xs font-semibold px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap shrink-0"
                                        >
                                            حفظ التصفية للمستخدم
                                        </button>
                                    </div>
                                    {presetNotice && (
                                        <span className="text-xs text-emerald-400">{presetNotice}</span>
                                    )}
                                </div>
                            </>
                        )}
                    </form>

                    {/* Main Printable & Interactive Report Sheet */}
                    <div className="ledger-print-sheet bg-gray-800/90 print:bg-white border border-gray-700/70 print:border-none rounded-xl overflow-hidden space-y-4 p-4 sm:p-5">
                        {/* Report Metadata & Actions Header */}
                        <div className="flex flex-col md:flex-row justify-between items-start gap-3 pb-4 border-b border-gray-700/70 print:border-gray-300">
                            <div className="space-y-1">
                                <div className="hidden print:block text-xs font-bold text-gray-700 mb-1">
                                    {resolvedSettings.companyName} {resolvedSettings.taxNumber ? `· ر.ض ${toArabicDigits(resolvedSettings.taxNumber)}` : ''}
                                </div>
                                <div className="flex flex-wrap items-center gap-2">
                                    <h3 className="text-lg sm:text-xl font-bold text-white print:text-black">
                                        {activeDef.title}
                                    </h3>
                                    <button
                                        type="button"
                                        onClick={() => handleToggleFavorite(activeDef.id)}
                                        className={`no-print text-base leading-none ${
                                            isFav ? 'text-amber-400' : 'text-gray-500 hover:text-amber-300'
                                        }`}
                                        title={isFav ? 'إزالة من المفضلة' : 'إضافة للمفضلة'}
                                    >
                                        {isFav ? '★' : '☆'}
                                    </button>
                                </div>
                                <p className="text-xs text-gray-300 print:text-gray-700">{activeDef.description}</p>
                                <div className="text-[11px] text-gray-400 print:text-gray-600 flex flex-wrap gap-x-2 gap-y-0.5 tabular-nums">
                                    <span>الوحدة: {activeModuleMeta?.label}</span>
                                    <span>·</span>
                                    <span>المصدر: {activeDef.dataSource}</span>
                                    <span>·</span>
                                    <span>آخر تحديث: {toArabicDigits((reportResult?.generatedAtIso || new Date().toISOString()).slice(0, 16).replace('T', ' '))}</span>
                                </div>
                                <div className="text-[11px] text-sky-400 print:text-gray-700">
                                    التصفية المطبقة: {appliedCriteriaSummary}
                                </div>
                            </div>

                            <div className="no-print flex flex-wrap items-center gap-2 shrink-0">
                                <button
                                    type="button"
                                    onClick={handleExportExcel}
                                    disabled={!canAccessReport || !reportResult || reportResult.rows.length === 0}
                                    className="flex items-center gap-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-xs font-semibold px-3 py-2 rounded-lg transition-colors whitespace-nowrap shrink-0"
                                >
                                    <ArrowDownTrayIcon className="w-4 h-4" />
                                    تصدير Excel
                                </button>
                                <button
                                    type="button"
                                    onClick={handleExportCsv}
                                    disabled={!canAccessReport || !reportResult || reportResult.rows.length === 0}
                                    className="flex items-center gap-1.5 bg-gray-700 hover:bg-gray-600 disabled:opacity-40 text-white text-xs font-semibold px-3 py-2 rounded-lg transition-colors whitespace-nowrap shrink-0"
                                >
                                    <ArrowDownTrayIcon className="w-4 h-4" />
                                    تصدير CSV
                                </button>
                                <button
                                    type="button"
                                    onClick={() =>
                                        setPrintStudioState({
                                            open: true,
                                            autoPrint: !resolvePrintSettings(resolvedSettings).showPreviewBeforePrint,
                                        })
                                    }
                                    disabled={!canAccessReport || !reportResult}
                                    className="flex items-center gap-1.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white text-xs font-semibold px-3 py-2 rounded-lg transition-colors whitespace-nowrap shrink-0"
                                >
                                    <PrinterIcon className="w-4 h-4" />
                                    معاينة وطباعة / PDF
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setPrintStudioState({ open: true, autoPrint: true })}
                                    disabled={!canAccessReport || !reportResult}
                                    className="flex items-center gap-1.5 bg-gray-800 hover:bg-gray-700 border border-indigo-500/40 disabled:opacity-40 text-indigo-300 text-xs font-semibold px-3 py-2 rounded-lg transition-colors whitespace-nowrap shrink-0"
                                >
                                    <PrinterIcon className="w-4 h-4" />
                                    طباعة مباشرة
                                </button>
                            </div>
                        </div>

                        {/* Permission Restricted Gate */}
                        {!canAccessReport ? (
                            <div className="bg-rose-950/30 border border-rose-500/40 rounded-xl p-6 text-center space-y-2">
                                <p className="text-sm font-bold text-rose-300">
                                    غير مصرح بعرض هذا التقرير للدور الوظيفي الحالي ({resolveRoleById(activeUser.roleId, roles).name})
                                </p>
                                <p className="text-xs text-gray-400">
                                    يتطلب هذا التقرير الصلاحيات: {activeDef.requiredPermissions.join(' · ')}، وقد تم تسجيل المحاولة في سجل التدقيق والرقابة.
                                </p>
                            </div>
                        ) : reportResult ? (
                            <>
                                {/* KPI Summary Strip */}
                                {reportResult.kpis.length > 0 && (
                                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                                        {reportResult.kpis.map((kpi, idx) => (
                                            <div
                                                key={idx}
                                                className="bg-gray-900/60 print:bg-gray-50 border border-gray-700/60 print:border-gray-300 rounded-lg p-3.5"
                                            >
                                                <div className="text-[11px] text-gray-400 print:text-gray-600 font-medium">
                                                    {kpi.label}
                                                </div>
                                                <div
                                                    className={`text-base sm:text-lg font-bold font-mono tabular-nums mt-1 ${
                                                        TONE_CLASS_MAP[kpi.tone || 'default']
                                                    }`}
                                                >
                                                    {kpi.value}
                                                </div>
                                                {kpi.subtext && (
                                                    <div className="text-[11px] text-gray-500 mt-0.5 tabular-nums">{kpi.subtext}</div>
                                                )}
                                            </div>
                                        ))}
                                    </div>
                                )}

                                {/* Audit / Methodology Notices */}
                                {reportResult.notices && reportResult.notices.length > 0 && (
                                    <div className="bg-gray-900/50 print:bg-gray-100 border border-gray-700/60 print:border-gray-300 rounded-lg px-3.5 py-2.5 text-xs text-gray-300 print:text-gray-700 space-y-1">
                                        {reportResult.notices.map((n, i) => (
                                            <div key={i} className="flex items-start gap-2">
                                                <DocumentTextIcon className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" />
                                                <span>{n}</span>
                                            </div>
                                        ))}
                                    </div>
                                )}

                                {/* Tabular Result Set */}
                                {reportResult.rows.length === 0 ? (
                                    <div className="py-12 text-center border border-dashed border-gray-700 rounded-xl">
                                        <p className="text-sm text-gray-300 font-medium">
                                            {reportResult.emptyReason || 'لا توجد سجلات مطابقة لمعايير التصفية المحددة.'}
                                        </p>
                                    </div>
                                ) : (
                                    <div className="overflow-x-auto border border-gray-700/60 print:border-gray-300 rounded-lg">
                                        <table className="w-full text-right text-xs sm:text-sm border-collapse">
                                            <thead className="bg-gray-900/70 print:bg-gray-100 text-gray-400 print:text-gray-700 text-[11px] sm:text-xs border-b border-gray-700 print:border-gray-300">
                                                <tr>
                                                    {reportResult.columns.map(col => {
                                                        const isSorted = sortState?.key === col.key;
                                                        const alignCls =
                                                            col.align === 'left'
                                                                ? 'text-left'
                                                                : col.align === 'center'
                                                                ? 'text-center'
                                                                : 'text-right';
                                                        return (
                                                            <th
                                                                key={col.key}
                                                                onClick={() => handleColumnSort(col.key)}
                                                                className={`p-3 font-semibold cursor-pointer select-none hover:text-white print:hover:text-black whitespace-nowrap ${alignCls}`}
                                                                title="اضغط للفرز تصاعدياً أو تنازلياً"
                                                            >
                                                                {col.label}
                                                                {isSorted && (
                                                                    <span className="mr-1 text-indigo-400">
                                                                        {sortState.dir === 'asc' ? '▲' : '▼'}
                                                                    </span>
                                                                )}
                                                            </th>
                                                        );
                                                    })}
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-gray-700/60 print:divide-gray-200">
                                                {reportResult.rows.map(row => (
                                                    <tr
                                                        key={row.id}
                                                        className="hover:bg-gray-700/30 print:hover:bg-transparent transition-colors"
                                                    >
                                                        {reportResult.columns.map(col => {
                                                            const cell = row.cells[col.key];
                                                            if (!cell) {
                                                                return <td key={col.key} className="p-3 text-gray-500">—</td>;
                                                            }
                                                            const alignCls =
                                                                (cell.align || col.align) === 'left'
                                                                    ? 'text-left'
                                                                    : (cell.align || col.align) === 'center'
                                                                    ? 'text-center'
                                                                    : 'text-right';
                                                            const toneCls = TONE_CLASS_MAP[cell.tone || 'default'];
                                                            const fontCls = cell.mono ? 'font-mono tabular-nums' : 'tabular-nums';

                                                            return (
                                                                <td
                                                                    key={col.key}
                                                                    className={`p-3 ${alignCls} ${toneCls} ${fontCls} whitespace-nowrap`}
                                                                >
                                                                    {cell.drilldown ? (
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => handleDrilldown(cell.drilldown)}
                                                                            className="underline decoration-dotted underline-offset-4 hover:text-indigo-300 print:no-underline cursor-pointer"
                                                                            title="اضغط لفتح المستند المصدر أو الشاشة المرتبطة"
                                                                        >
                                                                            {cell.display}
                                                                        </button>
                                                                    ) : (
                                                                        cell.display
                                                                    )}
                                                                </td>
                                                            );
                                                        })}
                                                    </tr>
                                                ))}
                                            </tbody>
                                            {reportResult.totalsRow && (
                                                <tfoot className="bg-gray-900/80 print:bg-gray-100 border-t-2 border-gray-600 print:border-gray-400 font-bold text-white print:text-black">
                                                    <tr>
                                                        {reportResult.columns.map(col => {
                                                            const cell = reportResult.totalsRow?.[col.key];
                                                            const alignCls =
                                                                (cell?.align || col.align) === 'left'
                                                                    ? 'text-left'
                                                                    : (cell?.align || col.align) === 'center'
                                                                    ? 'text-center'
                                                                    : 'text-right';
                                                            return (
                                                                <td key={col.key} className={`p-3 ${alignCls} tabular-nums whitespace-nowrap`}>
                                                                    {cell?.display || ''}
                                                                </td>
                                                            );
                                                        })}
                                                    </tr>
                                                </tfoot>
                                            )}
                                        </table>
                                    </div>
                                )}
                            </>
                        ) : null}
                    </div>
                </section>
            </div>

            {/* Source Invoice Drilldown Modal */}
            <InvoicePreviewModal
                record={previewInvoice}
                onClose={() => setPreviewInvoice(null)}
                items={items}
                warehouses={warehouses}
                customers={customers}
                suppliers={suppliers}
                transactions={transactions}
                vouchers={vouchers}
                settings={resolvedSettings}
                hideReportLink
            />

            {/* Print Preview & PDF Studio Modal */}
            <PrintPreviewModal
                isOpen={printStudioState.open}
                onClose={() => setPrintStudioState({ open: false, autoPrint: false })}
                payload={
                    reportResult
                        ? ({
                              kind: 'table',
                              domain: 'report',
                              docKey: `report:${activeDef.id}`,
                              title: activeDef.title,
                              subtitle: `${activeDef.description} (${appliedCriteriaSummary})`,
                              docRef: activeDef.id,
                              currencySymbol,
                              companyName: resolvedSettings.companyName,
                              taxNumber: resolvedSettings.taxNumber,
                              companyPhone: resolvedSettings.companyPhone,
                              companyAddress: resolvedSettings.companyAddress,
                              metaPairs: [
                                  { label: 'الوحدة', value: activeModuleMeta?.label || activeDef.module },
                                  { label: 'مصدر البيانات', value: activeDef.dataSource },
                                  { label: 'المستخدم', value: activeUser.name },
                                  { label: 'التصفية', value: appliedCriteriaSummary },
                              ],
                              kpis: reportResult.kpis.map(k => ({
                                  label: k.label,
                                  value: k.value,
                                  tone:
                                      k.tone === 'positive'
                                          ? 'emerald'
                                          : k.tone === 'warning'
                                          ? 'amber'
                                          : k.tone === 'negative'
                                          ? 'rose'
                                          : k.tone === 'accent'
                                          ? 'indigo'
                                          : 'default',
                              })),
                              notices: reportResult.notices,
                              columns: reportResult.columns.map(c => ({
                                  key: c.key,
                                  label: c.label,
                                  align: c.align,
                                  mono: c.numeric,
                              })),
                              rows: reportResult.rows.map(r => ({
                                  id: r.id,
                                  cells: Object.fromEntries(
                                      reportResult.columns.map(col => {
                                          const cell = r.cells[col.key];
                                          const mappedTone =
                                              cell?.tone === 'positive'
                                                  ? 'emerald'
                                                  : cell?.tone === 'warning'
                                                  ? 'amber'
                                                  : cell?.tone === 'negative'
                                                  ? 'rose'
                                                  : cell?.tone === 'accent'
                                                  ? 'indigo'
                                                  : 'default';
                                          return [
                                              col.key,
                                              {
                                                  display: cell?.display || '—',
                                                  tone: mappedTone,
                                              },
                                          ];
                                      })
                                  ),
                              })),
                              totalsRow: reportResult.totalsRow
                                  ? Object.fromEntries(
                                        reportResult.columns.map(col => [
                                            col.key,
                                            { display: reportResult.totalsRow?.[col.key]?.display || '' },
                                        ])
                                    )
                                  : undefined,
                              emptyMessage: reportResult.emptyReason,
                          } as TablePrintPayload)
                        : null
                }
                settings={resolvedSettings}
                autoExecutePrintOnOpen={printStudioState.autoPrint}
            />
        </div>
    );
};

export default Reports;
