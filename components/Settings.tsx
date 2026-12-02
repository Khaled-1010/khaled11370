import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
    AppSettings,
    CurrencyCode,
    EmailAlertTriggerLevel,
    Item,
    PrintDomain,
    PrintMarginsPreset,
    PrintOrientation,
    PrintPaperSize,
    PrintTemplateId,
    PrinterProfile,
    PurchaseInvoice,
    SalesInvoice,
    User,
    Warehouse,
} from '../types.ts';
import {
    buildReorderEmailPayloads,
    dispatchReorderEmail,
    isValidEmail,
    type ReorderEmailDispatchResult,
} from '../utils/reorderAlerts.ts';
import {
    DEFAULT_PRINT_SETTINGS,
    DEFAULT_PRINTER_PROFILES,
    getTemplatesForDomain,
    loadPrinterProfiles,
    MARGIN_PRESETS_MM,
    PAPER_DIMENSIONS_MM,
    resolvePrintSettings,
    savePrinterProfiles,
} from '../utils/printService.ts';
import {
    CURRENCY_OPTIONS,
    evaluateSettingsReadiness,
    getNextSequentialInvoicePreview,
    normalizeAppSettings,
    sanitizeInvoicePrefix,
} from '../utils/settingsUtils.ts';
import { appendAuditLog } from '../utils/reportsCatalog.ts';
import { getStoredJson, removeStoredValue } from '../utils/storageBridge.ts';
import {
    amountToArabicWords,
    formatArabicAmount,
    formatArabicNumber,
    toArabicDigits,
} from '../utils/arabicNumbers.ts';
import ArabicNumberInput from './ui/ArabicNumberInput.tsx';
import {
    ArrowDownTrayIcon,
    ArrowPathIcon,
    ArrowUpTrayIcon,
    BellIcon,
    CheckCircleIcon,
    Cog6ToothIcon,
    EyeIcon,
    EyeSlashIcon,
    PrinterIcon,
    SparklesIcon,
    TrashIcon,
} from './icons/Icons.tsx';
import {
    deleteEncryptedGeminiApiKey,
    fetchAiIntegrationStatus,
    GEMINI_ACTIVE_MODEL,
    saveEncryptedGeminiApiKey,
    testGeminiConnection,
    type AiIntegrationStatus,
} from '../lib/gemini.ts';

interface SettingsProps {
    settings: AppSettings;
    setSettings: React.Dispatch<React.SetStateAction<AppSettings>>;
    defaultSettings: AppSettings;
    warehouses: Warehouse[];
    items?: Item[];
    salesInvoices?: SalesInvoice[];
    purchaseInvoices?: PurchaseInvoice[];
    currentUser?: User | null;
    onNavigate?: (page: 'warehouses' | 'reports' | 'backup') => void;
    canAccessTargetPage?: (page: 'warehouses' | 'reports' | 'backup') => boolean;
}

type SettingsTab = 'company' | 'currency' | 'invoices' | 'printing' | 'alerts' | 'ai';

const DEFAULT_PRINTER_IDS = new Set(DEFAULT_PRINTER_PROFILES.map(p => p.id));

const TAX_PRESETS = [
    { label: '٠٪ (معفى)', rate: 0 },
    { label: '٥٪ (الإمارات)', rate: 5 },
    { label: '١٤٪ (مصر)', rate: 14 },
    { label: '١٥٪ (السعودية)', rate: 15 },
];

const Settings: React.FC<SettingsProps> = ({
    settings,
    setSettings,
    defaultSettings,
    warehouses,
    items = [],
    salesInvoices = [],
    purchaseInvoices = [],
    currentUser = null,
    onNavigate,
    canAccessTargetPage,
}) => {
    const [activeTab, setActiveTab] = useState<SettingsTab>('company');
    const [draft, setDraft] = useState<AppSettings>(() =>
        normalizeAppSettings(settings, defaultSettings, warehouses)
    );
    const [savedMsg, setSavedMsg] = useState('');
    const [formError, setFormError] = useState('');
    const [confirmReset, setConfirmReset] = useState(false);

    // Email test / manual dispatch & cooldown state
    const [isSendingTest, setIsSendingTest] = useState(false);
    const [emailResult, setEmailResult] = useState<ReorderEmailDispatchResult | null>(null);
    const [emailError, setEmailError] = useState('');
    const [cooldownCount, setCooldownCount] = useState<number>(() => {
        const parsed = getStoredJson<unknown>('erp_email_alert_sent_log', null);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? Object.keys(parsed as Record<string, unknown>).length
            : 0;
    });

    // Workstation Printer Profiles state
    const [printerProfiles, setPrinterProfiles] = useState<PrinterProfile[]>(() => loadPrinterProfiles());
    const [newPrinterName, setNewPrinterName] = useState('');
    const [newPrinterPaper, setNewPrinterPaper] = useState<PrintPaperSize>('A4');

    // Encrypted Gemini AI configuration state (never stores plaintext key in AppSettings or localStorage)
    const [aiStatus, setAiStatus] = useState<AiIntegrationStatus | null>(null);
    const [aiStatusLoading, setAiStatusLoading] = useState(false);
    const [aiKeyInput, setAiKeyInput] = useState('');
    const [showAiKeyInput, setShowAiKeyInput] = useState(false);
    const [aiActionBusy, setAiActionBusy] = useState<'save' | 'delete' | 'test' | null>(null);
    const [aiNotice, setAiNotice] = useState('');
    const [aiError, setAiError] = useState('');
    const [aiTestReply, setAiTestReply] = useState('');
    const [confirmDeleteAiKey, setConfirmDeleteAiKey] = useState(false);

    const importInputRef = useRef<HTMLInputElement | null>(null);

    useEffect(() => {
        setDraft(normalizeAppSettings(settings, defaultSettings, warehouses));
    }, [settings, defaultSettings, warehouses]);

    useEffect(() => {
        const parsed = getStoredJson<unknown>('erp_email_alert_sent_log', null);
        setCooldownCount(
            parsed && typeof parsed === 'object' && !Array.isArray(parsed)
                ? Object.keys(parsed as Record<string, unknown>).length
                : 0
        );
    }, [activeTab, items, settings]);

    const refreshAiStatus = async () => {
        setAiError('');
        setAiStatusLoading(true);
        try {
            const status = await fetchAiIntegrationStatus();
            setAiStatus(status);
        } catch (err: unknown) {
            setAiError(err instanceof Error ? err.message : 'تعذر قراءة حالة الذكاء الاصطناعي.');
        } finally {
            setAiStatusLoading(false);
        }
    };

    useEffect(() => {
        setConfirmDeleteAiKey(false);
        if (activeTab === 'ai') {
            void refreshAiStatus();
        }
    }, [activeTab]);

    const draftPrint = useMemo(() => resolvePrintSettings(draft), [draft]);

    const hasUnsavedChanges = useMemo(() => {
        const normalizedCurrent = normalizeAppSettings(settings, defaultSettings, warehouses);
        const normalizedDraft = normalizeAppSettings(draft, defaultSettings, warehouses);
        return JSON.stringify(normalizedCurrent) !== JSON.stringify(normalizedDraft);
    }, [settings, draft, defaultSettings, warehouses]);

    const readiness = useMemo(
        () => evaluateSettingsReadiness(draft, warehouses),
        [draft, warehouses]
    );

    const nextSalesNumberPreview = useMemo(
        () => getNextSequentialInvoicePreview(draft.invoicePrefixSales, salesInvoices),
        [draft.invoicePrefixSales, salesInvoices]
    );

    const nextPurchaseNumberPreview = useMemo(
        () => getNextSequentialInvoicePreview(draft.invoicePrefixPurchase, purchaseInvoices),
        [draft.invoicePrefixPurchase, purchaseInvoices]
    );

    const selectedDefaultWarehouse = useMemo(
        () => warehouses.find(w => w.id === draft.defaultWarehouseId),
        [warehouses, draft.defaultWarehouseId]
    );

    const activeWarehouses = useMemo(
        () => warehouses.filter(w => w.isActive !== false),
        [warehouses]
    );

    const updatePrintConfig = (patch: Partial<typeof draftPrint>) => {
        setDraft(prev => ({
            ...prev,
            printSettings: {
                ...resolvePrintSettings(prev),
                ...patch,
            },
        }));
    };

    const showNotice = (message: string) => {
        setSavedMsg(message);
        setTimeout(() => {
            setSavedMsg(prev => (prev === message ? '' : prev));
        }, 4200);
    };

    const recordSettingsAudit = (action: string, details: string) => {
        if (!currentUser) return;
        appendAuditLog({
            userId: currentUser.id,
            userName: currentUser.name,
            roleId: currentUser.roleId,
            action,
            domain: 'إعدادات النظام',
            documentRef: 'SETTINGS',
            status: 'نجاح',
            details,
        });
    };

    const handleAddCustomPrinter = () => {
        const cleanName = newPrinterName.trim();
        if (!cleanName) return;
        const created: PrinterProfile = {
            id: `custom_prn_${Date.now()}`,
            name: cleanName,
            kind: newPrinterPaper === '80mm' ? 'thermal_pos' : 'office_laser',
            description: 'طابعة مضافة مخصصة لمحطة العمل الحالية',
            defaultPaperSize: newPrinterPaper,
            defaultOrientation: 'portrait',
            defaultMargins: newPrinterPaper === '80mm' ? 'narrow' : 'normal',
        };
        const next = [...printerProfiles, created];
        setPrinterProfiles(next);
        savePrinterProfiles(next);
        updatePrintConfig({
            defaultPrinterProfileId: created.id,
            defaultPaperSize: created.defaultPaperSize,
            defaultOrientation: created.defaultOrientation,
            defaultMargins: created.defaultMargins,
        });
        setNewPrinterName('');
        showNotice(`تمت إضافة الطابعة "${cleanName}" وتعيينها في مسودة الطباعة.`);
    };

    const handleDeleteCustomPrinter = (printerId: string) => {
        if (DEFAULT_PRINTER_IDS.has(printerId)) return;
        const target = printerProfiles.find(p => p.id === printerId);
        const next = printerProfiles.filter(p => p.id !== printerId);
        setPrinterProfiles(next);
        savePrinterProfiles(next);
        if (draftPrint.defaultPrinterProfileId === printerId) {
            updatePrintConfig({
                defaultPrinterProfileId: DEFAULT_PRINT_SETTINGS.defaultPrinterProfileId,
                defaultPaperSize: DEFAULT_PRINT_SETTINGS.defaultPaperSize,
                defaultOrientation: DEFAULT_PRINT_SETTINGS.defaultOrientation,
                defaultMargins: DEFAULT_PRINT_SETTINGS.defaultMargins,
            });
        }
        if (target) {
            showNotice(`تم حذف ملف الطابعة المخصص "${target.name}".`);
        }
    };

    const currentTriggerLevel: EmailAlertTriggerLevel = draft.emailAlertTriggerLevel || 'reorder';
    const currentLowStockPayloads = useMemo(
        () => buildReorderEmailPayloads(items, warehouses, currentTriggerLevel),
        [items, warehouses, currentTriggerLevel]
    );

    const handleCurrencyChange = (code: CurrencyCode) => {
        const found = CURRENCY_OPTIONS.find(c => c.code === code);
        setDraft(prev => ({
            ...prev,
            currencyCode: code,
            currencySymbol: found ? found.symbol : prev.currencySymbol,
        }));
    };

    const handleSave = (e: React.FormEvent) => {
        e.preventDefault();
        setFormError('');

        if (!draft.companyName.trim()) {
            setActiveTab('company');
            setFormError('يرجى إدخال اسم المنشأة / الشركة قبل الحفظ.');
            return;
        }

        if (!draft.currencySymbol.trim()) {
            setActiveTab('currency');
            setFormError('يرجى إدخال رمز العملة المعروض.');
            return;
        }

        const cleanSalesPrefix = sanitizeInvoicePrefix(draft.invoicePrefixSales, 'SINV');
        const cleanPurchasePrefix = sanitizeInvoicePrefix(draft.invoicePrefixPurchase, 'PINV');
        if (cleanSalesPrefix.toLowerCase() === cleanPurchasePrefix.toLowerCase()) {
            setActiveTab('invoices');
            setFormError('لا يمكن تطابق بادئة فواتير المبيعات مع بادئة فواتير المشتريات منعاً لتداخل الترقيم.');
            return;
        }

        if (
            warehouses.length > 0 &&
            activeWarehouses.length > 0 &&
            (!selectedDefaultWarehouse || selectedDefaultWarehouse.isActive === false)
        ) {
            setActiveTab('invoices');
            setFormError(
                selectedDefaultWarehouse
                    ? `المستودع الافتراضي المختار ("${selectedDefaultWarehouse.name}") موقوف حالياً. يرجى اختيار مستودع نشط.`
                    : 'يرجى اختيار مستودع افتراضي نشط للنظام.'
            );
            return;
        }

        if (draft.emailReorderAlertEnabled && !isValidEmail(draft.managerEmail)) {
            setActiveTab('alerts');
            setFormError('يرجى إدخال بريد إلكتروني صحيح للمدير لتفعيل التنبيهات التلقائية.');
            return;
        }

        const normalized = normalizeAppSettings(
            {
                ...draft,
                invoicePrefixSales: cleanSalesPrefix,
                invoicePrefixPurchase: cleanPurchasePrefix,
            },
            defaultSettings,
            warehouses
        );

        setDraft(normalized);
        setSettings(normalized);
        recordSettingsAudit(
            'تحديث إعدادات النظام',
            `المنشأة: ${normalized.companyName} · العملة: ${normalized.currencySymbol} · الضريبة: ${normalized.taxRate}%`
        );
        showNotice('تم حفظ وتطبيق الإعدادات على جميع وحدات النظام بنجاح.');
    };

    const handleDiscardDraft = () => {
        setDraft(normalizeAppSettings(settings, defaultSettings, warehouses));
        setFormError('');
        setEmailError('');
    };

    const handleResetDefaults = () => {
        const normalizedDefaults = normalizeAppSettings(defaultSettings, defaultSettings, warehouses);
        setDraft(normalizedDefaults);
        setSettings(normalizedDefaults);
        setConfirmReset(false);
        setFormError('');
        setEmailResult(null);
        setEmailError('');
        recordSettingsAudit(
            'استعادة الإعدادات الافتراضية',
            `تمت استعادة الإعدادات الافتراضية (${normalizedDefaults.currencySymbol})`
        );
        showNotice('تمت استعادة الإعدادات الافتراضية وتطبيقها على النظام.');
    };

    const handleExportSettingsJson = () => {
        const payload = {
            exportedAt: new Date().toISOString(),
            companyName: draft.companyName,
            settings: normalizeAppSettings(draft, defaultSettings, warehouses),
        };
        const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `erp_settings_${new Date().toISOString().split('T')[0]}.json`;
        link.click();
        URL.revokeObjectURL(url);
        showNotice('تم تصدير ملف إعدادات النظام (JSON).');
    };

    const handleImportSettingsJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;

        setFormError('');
        try {
            const text = await file.text();
            const parsed = JSON.parse(text);
            const rawSettings =
                parsed && typeof parsed === 'object' && 'settings' in parsed && parsed.settings
                    ? parsed.settings
                    : parsed;

            if (!rawSettings || typeof rawSettings !== 'object' || Array.isArray(rawSettings)) {
                setFormError('ملف الإعدادات غير صالح ولا يحتوي على بنية إعدادات معروفة.');
                return;
            }

            const normalized = normalizeAppSettings(rawSettings as Partial<AppSettings>, defaultSettings, warehouses);
            setDraft(normalized);
            setSettings(normalized);
            recordSettingsAudit('استيراد إعدادات من ملف JSON', `تم استيراد وتطبيق الإعدادات من "${file.name}"`);
            showNotice(`تم استيراد وتطبيق الإعدادات من "${file.name}" بنجاح.`);
        } catch {
            setFormError('تعذر قراءة ملف JSON. تأكد من سلامة تنسيق الملف.');
        }
    };

    const handleClearCooldownLog = () => {
        removeStoredValue('erp_email_alert_sent_log');
        setCooldownCount(0);
        showNotice('تم تصفير سجل الإرسال المؤقت لتنبيهات البريد.');
    };

    const handleSendEmailCheck = async (forceTestSample: boolean) => {
        setEmailError('');
        setEmailResult(null);

        if (!isValidEmail(draft.managerEmail)) {
            setEmailError('يرجى إدخال بريد إلكتروني صحيح للمدير أولاً.');
            return;
        }

        const hasRealAlerts = currentLowStockPayloads.length > 0;
        const payloads =
            !forceTestSample && hasRealAlerts
                ? currentLowStockPayloads
                : hasRealAlerts
                ? currentLowStockPayloads
                : [
                      {
                          id: 'sample_test',
                          name: items[0]?.name || 'صنف تجريبي لاختبار التنبيه',
                          sku: items[0]?.sku || 'TEST-1001',
                          currentStock: items[0]?.reorderPoint ?? 3,
                          reorderPoint: items[0]?.reorderPoint ?? 5,
                          suggestedQty: 10,
                          unitCost: items[0]?.purchasePrice ?? 150,
                          lowestWarehouseName: warehouses[0]?.name || 'المخزن الرئيسي',
                      },
                  ];

        setIsSendingTest(true);
        try {
            const res = await dispatchReorderEmail({
                settings: draft,
                alertItems: payloads,
                isTest: forceTestSample || !hasRealAlerts,
            });
            setEmailResult(res);
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : 'تعذر إرسال تنبيه البريد الإلكتروني.';
            setEmailError(msg);
        } finally {
            setIsSendingTest(false);
        }
    };

    const handleSaveEncryptedAiKey = async () => {
        setAiError('');
        setAiNotice('');
        setAiTestReply('');
        setConfirmDeleteAiKey(false);
        const trimmed = aiKeyInput.trim();
        if (!trimmed) {
            setAiError('يرجى لصق مفتاح Gemini API أولاً.');
            return;
        }
        setAiActionBusy('save');
        try {
            const nextStatus = await saveEncryptedGeminiApiKey(trimmed);
            setAiStatus(nextStatus);
            setAiKeyInput('');
            setShowAiKeyInput(false);
            recordSettingsAudit(
                'حفظ مفتاح Gemini API مشفراً',
                `النموذج: ${nextStatus.model} · التشفير: ${nextStatus.encryptionMethod || 'aes-256-gcm'} (${nextStatus.maskedHint || '••••'})`
            );
            setAiNotice('تم تشفير وحفظ مفتاح Gemini API بأمان داخل الإعدادات المشفرة بقاعدة البيانات.');
        } catch (err: unknown) {
            setAiError(err instanceof Error ? err.message : 'تعذر تشفير وحفظ مفتاح API.');
        } finally {
            setAiActionBusy(null);
        }
    };

    const handleDeleteEncryptedAiKey = async () => {
        setAiError('');
        setAiNotice('');
        setAiTestReply('');
        setConfirmDeleteAiKey(false);
        setAiActionBusy('delete');
        try {
            const nextStatus = await deleteEncryptedGeminiApiKey();
            setAiStatus(nextStatus);
            recordSettingsAudit(
                'حذف مفتاح Gemini API المشفر',
                'تمت إزالة المفتاح المشفر من قاعدة البيانات'
            );
            setAiNotice('تم حذف المفتاح المشفر بنجاح.');
        } catch (err: unknown) {
            setAiError(err instanceof Error ? err.message : 'تعذر حذف المفتاح المشفر.');
        } finally {
            setAiActionBusy(null);
        }
    };

    const handleTestAiConnection = async () => {
        setAiError('');
        setAiNotice('');
        setAiTestReply('');
        setConfirmDeleteAiKey(false);
        const candidateInput = aiKeyInput.trim();
        setAiActionBusy('test');
        try {
            const res = await testGeminiConnection(candidateInput || undefined);
            const sourceLabel =
                res.keySource === 'unsaved-input'
                    ? 'المفتاح المُدخل غير المحفوظ'
                    : res.keySource === 'encrypted-settings'
                    ? 'من المفتاح المشفر'
                    : 'من متغير البيئة';
            const latencyText =
                typeof res.latencyMs === 'number'
                    ? ` · زمن الاستجابة: ${formatArabicNumber(res.latencyMs)} مللي ثانية`
                    : '';
            const saveHint =
                res.keySource === 'unsaved-input'
                    ? ' — اضغط «تشفير وحفظ المفتاح» لتخزينه.'
                    : '';
            setAiTestReply(
                `اتصال ناجح بنموذج ${res.model} (${sourceLabel}${latencyText}) — الرد: ${res.reply}${saveHint}`
            );
        } catch (err: unknown) {
            setAiError(err instanceof Error ? err.message : 'فشل الاتصال بنموذج Gemini.');
        } finally {
            setAiActionBusy(null);
        }
    };

    const previewAmount = 1250;
    const previewTaxValue = previewAmount * ((Number(draft.taxRate) || 0) / 100);
    const previewGross = previewAmount + previewTaxValue;
    const activePrinterName =
        printerProfiles.find(p => p.id === draftPrint.defaultPrinterProfileId)?.name ||
        'الطابعة الافتراضية للنظام';

    return (
        <div className="space-y-6 max-w-6xl">
            {/* Header & Tab Switcher */}
            <div className="flex flex-col xl:flex-row justify-between items-start xl:items-center gap-4">
                <div>
                    <h2 className="text-3xl font-bold text-white">إعدادات النظام</h2>
                    <p className="text-gray-400 text-sm mt-1">
                        إدارة بيانات المنشأة، العملة والضرائب، ترقيم الفواتير، منظومة الطباعة، والتكامل الشامل مع وحدات النظام
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    <button
                        type="button"
                        onClick={handleExportSettingsJson}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-gray-800 hover:bg-gray-700 border border-gray-700 text-gray-200 text-xs font-medium transition-colors whitespace-nowrap"
                    >
                        <ArrowDownTrayIcon className="w-4 h-4" />
                        تصدير الإعدادات
                    </button>
                    <button
                        type="button"
                        onClick={() => importInputRef.current?.click()}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-gray-800 hover:bg-gray-700 border border-gray-700 text-gray-200 text-xs font-medium transition-colors whitespace-nowrap"
                    >
                        <ArrowUpTrayIcon className="w-4 h-4" />
                        استيراد ملف إعدادات
                    </button>
                    <input
                        ref={importInputRef}
                        type="file"
                        accept=".json,application/json"
                        className="hidden"
                        onChange={handleImportSettingsJson}
                    />
                </div>
            </div>

            {/* System Integration & Readiness Strip */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
                <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-xs text-gray-400">الملف الضريبي والهوية</span>
                        <span
                            className={`text-[11px] font-semibold px-2 py-0.5 rounded border ${
                                readiness.taxProfileComplete
                                    ? 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300'
                                    : 'bg-amber-950/60 border-amber-500/40 text-amber-300'
                            }`}
                        >
                            {readiness.taxProfileComplete ? 'مكتمل' : 'ناقص'}
                        </span>
                    </div>
                    <p className="text-sm font-bold text-white truncate" title={draft.companyName}>
                        {draft.companyName || 'غير محدد'}
                    </p>
                    <p className="text-[11px] text-gray-400 truncate">
                        {readiness.taxProfileComplete
                            ? `ر.ض: ${toArabicDigits(draft.taxNumber)}`
                            : `ينقص: ${readiness.missingTaxFields.join('، ')}`}
                    </p>
                </div>

                <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-xs text-gray-400">المستودع الافتراضي</span>
                        <span
                            className={`text-[11px] font-semibold px-2 py-0.5 rounded border ${
                                readiness.defaultWarehouseValid
                                    ? 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300'
                                    : 'bg-red-950/60 border-red-500/40 text-red-300'
                            }`}
                        >
                            {readiness.defaultWarehouseValid ? 'نشط ومربوط' : 'يحتاج ضبط'}
                        </span>
                    </div>
                    <p className="text-sm font-bold text-white truncate">{readiness.defaultWarehouseName}</p>
                    <div className="flex items-center justify-between gap-2 text-[11px] text-gray-400">
                        <span>يُطبّق في الفواتير والجرد</span>
                        {!readiness.defaultWarehouseValid && activeWarehouses[0] && (
                            <button
                                type="button"
                                onClick={() => setDraft(prev => ({ ...prev, defaultWarehouseId: activeWarehouses[0].id }))}
                                className="text-indigo-400 hover:text-indigo-300 font-semibold whitespace-nowrap"
                            >
                                إصلاح تلقائي
                            </button>
                        )}
                    </div>
                </div>

                <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-xs text-gray-400">العملة والضريبة والترقيم</span>
                        <span className="text-[11px] font-semibold px-2 py-0.5 rounded border bg-indigo-950/60 border-indigo-500/40 text-indigo-300 tabular-nums">
                            {formatArabicNumber(draft.taxRate, draft.taxRate % 1 === 0 ? 0 : 1)}%
                        </span>
                    </div>
                    <p className="text-sm font-bold text-white tabular-nums">
                        {draft.currencyCode} ({draft.currencySymbol || 'ج.م'})
                    </p>
                    <p className="text-[11px] text-gray-400 font-mono tabular-nums truncate">
                        {toArabicDigits(nextSalesNumberPreview)} · {toArabicDigits(nextPurchaseNumberPreview)}
                    </p>
                </div>

                <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                        <span className="text-xs text-gray-400">تنبيهات المخزون والبريد</span>
                        <span
                            className={`text-[11px] font-semibold px-2 py-0.5 rounded border ${
                                draft.lowStockAlertEnabled
                                    ? 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300'
                                    : 'bg-gray-700 border-gray-600 text-gray-300'
                            }`}
                        >
                            {draft.lowStockAlertEnabled ? 'مفعّلة' : 'معطلة'}
                        </span>
                    </div>
                    <p className="text-sm font-bold text-white tabular-nums">
                        {formatArabicNumber(currentLowStockPayloads.length)} صنف تحت الحد
                    </p>
                    <p className="text-[11px] text-gray-400 truncate">
                        {readiness.emailConfigured
                            ? `بريد تلقائي: ${draft.managerEmail}`
                            : 'البريد التلقائي غير مفعّل'}
                    </p>
                </div>
            </div>

            {/* Segmented Section Switcher */}
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="inline-flex flex-wrap bg-gray-800 p-1 rounded-lg border border-gray-700/70 gap-1">
                    {(
                        [
                            { id: 'company', label: 'بيانات المنشأة' },
                            { id: 'currency', label: 'العملة والضرائب' },
                            { id: 'invoices', label: 'الفواتير والمستودع' },
                            { id: 'printing', label: 'الطباعة والطابعات' },
                            { id: 'alerts', label: 'التنبيهات والبريد' },
                            { id: 'ai', label: 'الذكاء الاصطناعي' },
                        ] as const
                    ).map(tab => (
                        <button
                            key={tab.id}
                            type="button"
                            onClick={() => setActiveTab(tab.id)}
                            className={`px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                                activeTab === tab.id ? 'bg-indigo-600 text-white' : 'text-gray-400 hover:text-white'
                            }`}
                        >
                            {tab.label}
                        </button>
                    ))}
                </div>

                {onNavigate && (
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                        {(!canAccessTargetPage || canAccessTargetPage('warehouses')) && (
                            <button
                                type="button"
                                onClick={() => onNavigate('warehouses')}
                                className="px-3 py-1.5 rounded-lg bg-gray-800 hover:bg-gray-700 border border-gray-700 text-gray-300 transition-colors"
                            >
                                إدارة المخازن
                            </button>
                        )}
                        {(!canAccessTargetPage || canAccessTargetPage('reports')) && (
                            <button
                                type="button"
                                onClick={() => onNavigate('reports')}
                                className="px-3 py-1.5 rounded-lg bg-gray-800 hover:bg-gray-700 border border-gray-700 text-gray-300 transition-colors"
                            >
                                سجل التدقيق والتقارير
                            </button>
                        )}
                        {(!canAccessTargetPage || canAccessTargetPage('backup')) && (
                            <button
                                type="button"
                                onClick={() => onNavigate('backup')}
                                className="px-3 py-1.5 rounded-lg bg-gray-800 hover:bg-gray-700 border border-gray-700 text-gray-300 transition-colors"
                            >
                                النسخ الاحتياطي وسلامة البيانات
                            </button>
                        )}
                    </div>
                )}
            </div>

            {savedMsg && (
                <div className="p-4 bg-emerald-950/50 border border-emerald-500/40 text-emerald-300 rounded-xl flex items-center gap-2.5 text-sm">
                    <CheckCircleIcon className="w-5 h-5 text-emerald-400 shrink-0" />
                    <span>{savedMsg}</span>
                </div>
            )}

            {formError && (
                <div className="p-4 bg-red-950/50 border border-red-500/40 text-red-300 rounded-xl text-sm">
                    {formError}
                </div>
            )}

            {hasUnsavedChanges && (
                <div className="p-3.5 bg-amber-950/40 border border-amber-500/40 text-amber-200 rounded-xl flex flex-wrap items-center justify-between gap-3 text-xs">
                    <span>يوجد تعديلات غير محفوظة في مسودة الإعدادات. اضغط «حفظ الإعدادات» لتطبيقها عبر النظام.</span>
                    <button
                        type="button"
                        onClick={handleDiscardDraft}
                        className="px-3 py-1.5 rounded-lg bg-gray-800 hover:bg-gray-700 border border-gray-600 text-gray-200 font-semibold transition-colors whitespace-nowrap"
                    >
                        تجاهل التعديلات
                    </button>
                </div>
            )}

            <form onSubmit={handleSave} className="space-y-6">
                {activeTab === 'company' && (
                    <div className="bg-gray-800/90 p-6 md:p-8 rounded-xl border border-gray-700/70 space-y-6">
                        <div className="border-b border-gray-700/70 pb-4 flex flex-wrap items-start justify-between gap-3">
                            <div>
                                <h3 className="text-lg font-semibold text-white">الهوية والبيانات الرسمية للمنشأة</h3>
                                <p className="text-xs text-gray-400 mt-1">
                                    تنعكس هذه البيانات تلقائياً في الشريط الجانبي، عنوان النظام، ترويسة الفواتير الضريبية، السندات، والتقارير.
                                </p>
                            </div>
                            <span className="text-xs text-indigo-300 bg-indigo-950/50 border border-indigo-500/30 px-2.5 py-1 rounded-md tabular-nums">
                                جاهزية الملف: {formatArabicNumber(readiness.scorePercent)}%
                            </span>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                            <div>
                                <label className="block text-xs font-medium text-gray-400 mb-1.5">اسم المنشأة / الشركة *</label>
                                <input
                                    type="text"
                                    required
                                    value={draft.companyName}
                                    onChange={e => setDraft({ ...draft, companyName: e.target.value })}
                                    className="w-full bg-gray-900 text-white px-3.5 py-2.5 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-medium text-gray-400 mb-1.5">رقم التسجيل الضريبي / السجل التجاري</label>
                                <input
                                    type="text"
                                    value={draft.taxNumber}
                                    onChange={e => setDraft({ ...draft, taxNumber: e.target.value })}
                                    placeholder="مثال: 300-450-789"
                                    className="w-full bg-gray-900 text-white px-3.5 py-2.5 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm font-mono tabular-nums"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-medium text-gray-400 mb-1.5">رقم الهاتف</label>
                                <input
                                    type="text"
                                    value={draft.companyPhone}
                                    onChange={e => setDraft({ ...draft, companyPhone: e.target.value })}
                                    placeholder="مثال: 01001234567"
                                    className="w-full bg-gray-900 text-white px-3.5 py-2.5 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm font-mono tabular-nums"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-medium text-gray-400 mb-1.5">العنوان الرسمي</label>
                                <input
                                    type="text"
                                    value={draft.companyAddress}
                                    onChange={e => setDraft({ ...draft, companyAddress: e.target.value })}
                                    placeholder="القاهرة، مدينة نصر"
                                    className="w-full bg-gray-900 text-white px-3.5 py-2.5 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm"
                                />
                            </div>
                        </div>

                        {/* Live Print Letterhead Preview */}
                        <div className="p-4 rounded-xl bg-gray-900/70 border border-gray-700/80 space-y-2">
                            <p className="text-[11px] font-semibold text-gray-400">
                                معاينة ترويسة المنشأة كما ستظهر في الفواتير والتقارير المطبوعة:
                            </p>
                            <div className="bg-white text-gray-900 rounded-lg p-4 border border-gray-300 flex flex-wrap items-center justify-between gap-3">
                                <div>
                                    <p className="text-base font-bold text-gray-900">
                                        {draft.companyName?.trim() || 'اسم المنشأة غير محدد'}
                                    </p>
                                    <p className="text-xs text-gray-600 mt-0.5 tabular-nums">
                                        {[
                                            draft.taxNumber ? `الرقم الضريبي: ${toArabicDigits(draft.taxNumber)}` : '',
                                            draft.companyPhone ? `هاتف: ${toArabicDigits(draft.companyPhone)}` : '',
                                            draft.companyAddress || '',
                                        ]
                                            .filter(Boolean)
                                            .join(' · ') || 'يرجى استكمال الرقم الضريبي والهاتف والعنوان'}
                                    </p>
                                </div>
                                <span className="text-[11px] text-gray-500 font-medium">
                                    {draftPrint.showCompanyBanner ? 'الترويسة مفعّلة في المطبوعات' : 'الترويسة مخفية (ورق مطبوع مسبقاً)'}
                                </span>
                            </div>
                        </div>
                    </div>
                )}

                {activeTab === 'currency' && (
                    <div className="bg-gray-800/90 p-6 md:p-8 rounded-xl border border-gray-700/70 space-y-6">
                        <div className="border-b border-gray-700/70 pb-4">
                            <h3 className="text-lg font-semibold text-white">إعدادات العملة وضريبة القيمة المضافة</h3>
                            <p className="text-xs text-gray-400 mt-1">
                                تُطبق العملة المختارة تلقائياً على الأصناف، الفواتير، السندات، التفقيط بالعربية، لوحة التحكم، والتقارير.
                            </p>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
                            <div>
                                <label className="block text-xs font-medium text-gray-400 mb-1.5">العملة الافتراضية</label>
                                <select
                                    value={draft.currencyCode}
                                    onChange={e => handleCurrencyChange(e.target.value as CurrencyCode)}
                                    className="w-full bg-gray-900 text-white px-3.5 py-2.5 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm"
                                >
                                    {CURRENCY_OPTIONS.map(c => (
                                        <option key={c.code} value={c.code}>
                                            {c.label}
                                        </option>
                                    ))}
                                </select>
                            </div>
                            <div>
                                <label className="block text-xs font-medium text-gray-400 mb-1.5">رمز العملة المعروض</label>
                                <input
                                    type="text"
                                    required
                                    value={draft.currencySymbol}
                                    onChange={e => setDraft({ ...draft, currencySymbol: e.target.value })}
                                    className="w-full bg-gray-900 text-white px-3.5 py-2.5 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm text-center font-semibold"
                                />
                            </div>
                            <div>
                                <label className="block text-xs font-medium text-gray-400 mb-1.5">نسبة ضريبة القيمة المضافة (%)</label>
                                <ArabicNumberInput
                                    min={0}
                                    max={100}
                                    step={0.5}
                                    value={draft.taxRate}
                                    onValueChange={val => setDraft({ ...draft, taxRate: val })}
                                    className="w-full bg-gray-900 text-white px-3.5 py-2.5 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm"
                                />
                                <div className="flex flex-wrap gap-1.5 mt-2">
                                    {TAX_PRESETS.map(p => (
                                        <button
                                            key={p.rate}
                                            type="button"
                                            onClick={() => setDraft(prev => ({ ...prev, taxRate: p.rate }))}
                                            className={`px-2 py-0.5 rounded text-[11px] border transition-colors ${
                                                Number(draft.taxRate) === p.rate
                                                    ? 'bg-indigo-600/30 border-indigo-400 text-indigo-200 font-semibold'
                                                    : 'bg-gray-900 border-gray-700 text-gray-400 hover:text-white'
                                            }`}
                                        >
                                            {p.label}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        </div>

                        {draft.currencyCode !== settings.currencyCode && (
                            <div className="p-3.5 rounded-xl bg-amber-950/35 border border-amber-500/35 text-xs text-amber-200">
                                ملاحظة محاسبية: تغيير رمز العملة يحدّث عرض العملة والتفقيط عبر الشاشات والفواتير الجديدة، ولا يضرب الأرصدة التاريخية المسجلة في القيود أو الفواتير السابقة بأي معامل تحويل.
                            </div>
                        )}

                        <div className="p-4 rounded-xl bg-gray-900/60 border border-gray-700/70 space-y-2.5 text-sm">
                            <div className="flex flex-wrap items-center justify-between gap-4">
                                <span className="text-gray-400 text-xs">معاينة تنسيق المبالغ في الفواتير والضريبة:</span>
                                <div className="flex flex-wrap items-center gap-4 tabular-nums">
                                    <span className="text-gray-300 text-xs">
                                        قبل الضريبة: {formatArabicAmount(previewAmount)} {draft.currencySymbol || 'ج.م'}
                                    </span>
                                    <span aria-hidden="true" className="text-gray-600">·</span>
                                    <span className="text-amber-300 text-xs">
                                        الضريبة ({formatArabicNumber(draft.taxRate, draft.taxRate % 1 === 0 ? 0 : 1)}%):{' '}
                                        {formatArabicAmount(previewTaxValue)} {draft.currencySymbol || 'ج.م'}
                                    </span>
                                    <span aria-hidden="true" className="text-gray-600">·</span>
                                    <span className="text-emerald-400 font-bold text-sm">
                                        الإجمالي: {formatArabicAmount(previewGross)} {draft.currencySymbol || 'ج.م'}
                                    </span>
                                </div>
                            </div>
                            <div className="pt-2 border-t border-gray-800 flex flex-wrap items-center justify-between gap-2 text-xs">
                                <span className="text-gray-400">معاينة التفقيط في السندات والفواتير:</span>
                                <span className="font-semibold text-indigo-300">
                                    {amountToArabicWords(previewGross, draft.currencySymbol || 'ج.م')}
                                </span>
                            </div>
                        </div>
                    </div>
                )}

                {activeTab === 'invoices' && (
                    <div className="bg-gray-800/90 p-6 md:p-8 rounded-xl border border-gray-700/70 space-y-6">
                        <div className="border-b border-gray-700/70 pb-4">
                            <h3 className="text-lg font-semibold text-white">تخصيص الفواتير والمستودع الافتراضي</h3>
                            <p className="text-xs text-gray-400 mt-1">
                                ضبط بادئات ترقيم فواتير المبيعات والمشتريات، اختيار المستودع الافتراضي للعمليات، وتذييل الفواتير المطبوعة.
                            </p>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
                            <div>
                                <label className="block text-xs font-medium text-gray-400 mb-1.5">بادئة فواتير المبيعات</label>
                                <input
                                    type="text"
                                    value={draft.invoicePrefixSales}
                                    onChange={e => setDraft({ ...draft, invoicePrefixSales: e.target.value })}
                                    className="w-full bg-gray-900 text-white px-3.5 py-2.5 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm font-mono"
                                />
                                <p className="text-[11px] text-gray-400 mt-1.5 font-mono tabular-nums">
                                    نموذج الرقم القادم: <span className="text-indigo-300 font-semibold">{toArabicDigits(nextSalesNumberPreview)}</span>
                                </p>
                            </div>
                            <div>
                                <label className="block text-xs font-medium text-gray-400 mb-1.5">بادئة فواتير المشتريات</label>
                                <input
                                    type="text"
                                    value={draft.invoicePrefixPurchase}
                                    onChange={e => setDraft({ ...draft, invoicePrefixPurchase: e.target.value })}
                                    className="w-full bg-gray-900 text-white px-3.5 py-2.5 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm font-mono"
                                />
                                <p className="text-[11px] text-gray-400 mt-1.5 font-mono tabular-nums">
                                    نموذج الرقم القادم: <span className="text-emerald-300 font-semibold">{toArabicDigits(nextPurchaseNumberPreview)}</span>
                                </p>
                            </div>
                            <div>
                                <label className="block text-xs font-medium text-gray-400 mb-1.5">المستودع الافتراضي للنظام</label>
                                <select
                                    value={draft.defaultWarehouseId}
                                    onChange={e => setDraft({ ...draft, defaultWarehouseId: e.target.value })}
                                    className="w-full bg-gray-900 text-white px-3.5 py-2.5 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm"
                                >
                                    {warehouses.length === 0 && <option value="">لا توجد مستودعات مسجلة</option>}
                                    {warehouses.map(wh => (
                                        <option key={wh.id} value={wh.id} disabled={wh.isActive === false}>
                                            {wh.name}
                                            {wh.isActive === false ? ' (موقوف)' : ''}
                                        </option>
                                    ))}
                                </select>
                                <p className="text-[11px] text-gray-400 mt-1.5">
                                    يُستخدم تلقائياً عند فتح فاتورة أو جرد أو إذن مخزني جديد.
                                </p>
                            </div>
                        </div>

                        {!readiness.prefixesDistinct && (
                            <div className="p-3 rounded-lg bg-red-950/50 border border-red-500/40 text-red-300 text-xs">
                                تحذير: بادئة فواتير المبيعات وبادئة فواتير المشتريات متطابقتان حالياً. يجب اختيار بادئة مميزة لكل نوع لتجنب تداخل الفواتير.
                            </div>
                        )}

                        {selectedDefaultWarehouse && selectedDefaultWarehouse.isActive === false && (
                            <div className="p-3 rounded-lg bg-amber-950/50 border border-amber-500/40 text-amber-200 text-xs flex flex-wrap items-center justify-between gap-2">
                                <span>المستودع المختار حالياً موقوف ({selectedDefaultWarehouse.name}). اختر مستودعاً نشطاً لضمان سلامة العمليات.</span>
                                {activeWarehouses[0] && (
                                    <button
                                        type="button"
                                        onClick={() => setDraft(prev => ({ ...prev, defaultWarehouseId: activeWarehouses[0].id }))}
                                        className="px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-700 text-white font-semibold"
                                    >
                                        تعيين «{activeWarehouses[0].name}»
                                    </button>
                                )}
                            </div>
                        )}

                        <div>
                            <label className="block text-xs font-medium text-gray-400 mb-1.5">تذييل الفاتورة المطبوعة</label>
                            <textarea
                                rows={2}
                                value={draft.invoiceFooterNote}
                                onChange={e => setDraft({ ...draft, invoiceFooterNote: e.target.value })}
                                placeholder="مثال: البضاعة المباعة ترد وتستبدل خلال ١٤ يوماً وفق الشروط..."
                                className="w-full bg-gray-900 text-white px-3.5 py-2.5 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm"
                            />
                        </div>
                    </div>
                )}

                {activeTab === 'printing' && (
                    <div className="bg-gray-800/90 p-6 md:p-8 rounded-xl border border-gray-700/70 space-y-6">
                        <div className="border-b border-gray-700/70 pb-4 flex items-start justify-between gap-4">
                            <div>
                                <h3 className="text-lg font-semibold text-white">إعدادات منظومة الطباعة والطابعات والنماذج</h3>
                                <p className="text-xs text-gray-400 mt-1">
                                    تخصيص الطابعة الافتراضية، مقاسات الورق، الهوامش، القوالب الافتراضية لكل مستند، وإظهار الترويسة والمعاينة.
                                </p>
                            </div>
                            <PrinterIcon className="w-5 h-5 text-indigo-400 shrink-0 mt-1" />
                        </div>

                        <div className="p-3.5 rounded-xl bg-indigo-950/30 border border-indigo-500/30 text-xs text-indigo-200 leading-relaxed flex flex-wrap items-center justify-between gap-2">
                            <span>
                                الإعداد النشط حالياً: <strong className="text-white">{activePrinterName}</strong> · الورق:{' '}
                                {PAPER_DIMENSIONS_MM[draftPrint.defaultPaperSize]?.label} · النسخ: {formatArabicNumber(draftPrint.defaultCopies)}
                            </span>
                            <span className="text-indigo-300">
                                الطباعة وإعادة الطباعة لا تعدّل الأرصدة أو القيود المحاسبية.
                            </span>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                            <div className="md:col-span-2">
                                <label className="block text-xs font-medium text-gray-400 mb-1.5">ملف الطابعة الافتراضي</label>
                                <select
                                    value={draftPrint.defaultPrinterProfileId}
                                    onChange={e => {
                                        const prof = printerProfiles.find(p => p.id === e.target.value);
                                        updatePrintConfig({
                                            defaultPrinterProfileId: e.target.value,
                                            ...(prof
                                                ? {
                                                      defaultPaperSize: prof.defaultPaperSize,
                                                      defaultOrientation: prof.defaultOrientation,
                                                      defaultMargins: prof.defaultMargins,
                                                  }
                                                : {}),
                                        });
                                    }}
                                    className="w-full bg-gray-900 text-white px-3.5 py-2.5 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm"
                                >
                                    {printerProfiles.map(p => (
                                        <option key={p.id} value={p.id}>
                                            {p.name}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            <div>
                                <label className="block text-xs font-medium text-gray-400 mb-1.5">حجم الورق الافتراضي</label>
                                <select
                                    value={draftPrint.defaultPaperSize}
                                    onChange={e => updatePrintConfig({ defaultPaperSize: e.target.value as PrintPaperSize })}
                                    className="w-full bg-gray-900 text-white px-3.5 py-2.5 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm"
                                >
                                    {(Object.keys(PAPER_DIMENSIONS_MM) as PrintPaperSize[]).map(sz => (
                                        <option key={sz} value={sz}>
                                            {PAPER_DIMENSIONS_MM[sz].label}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            <div>
                                <label className="block text-xs font-medium text-gray-400 mb-1.5">عدد النسخ الافتراضي</label>
                                <ArabicNumberInput
                                    allowDecimal={false}
                                    min={1}
                                    max={50}
                                    value={draftPrint.defaultCopies}
                                    onValueChange={val =>
                                        updatePrintConfig({ defaultCopies: Math.max(1, Math.min(50, Math.round(val || 1))) })
                                    }
                                    className="w-full bg-gray-900 text-white px-3.5 py-2.5 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm"
                                />
                            </div>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                            <div>
                                <label className="block text-xs font-medium text-gray-400 mb-1.5">اتجاه الورق الافتراضي</label>
                                <select
                                    value={draftPrint.defaultOrientation}
                                    onChange={e => updatePrintConfig({ defaultOrientation: e.target.value as PrintOrientation })}
                                    className="w-full bg-gray-900 text-white px-3.5 py-2.5 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm"
                                >
                                    <option value="portrait">عمودي (Portrait)</option>
                                    <option value="landscape">أفقي (Landscape)</option>
                                </select>
                            </div>

                            <div>
                                <label className="block text-xs font-medium text-gray-400 mb-1.5">الهوامش الافتراضية</label>
                                <select
                                    value={draftPrint.defaultMargins}
                                    onChange={e => updatePrintConfig({ defaultMargins: e.target.value as PrintMarginsPreset })}
                                    className="w-full bg-gray-900 text-white px-3.5 py-2.5 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm"
                                >
                                    {(Object.keys(MARGIN_PRESETS_MM) as PrintMarginsPreset[]).map(m => (
                                        <option key={m} value={m}>
                                            {MARGIN_PRESETS_MM[m].label}
                                        </option>
                                    ))}
                                </select>
                            </div>
                        </div>

                        {/* Add & Manage Custom Workstation Printer Profiles */}
                        <div className="p-4 rounded-xl bg-gray-900/60 border border-gray-700/70 space-y-3">
                            <p className="text-xs font-semibold text-white">إدارة طابعات Windows المخصصة لمحطة العمل</p>
                            <div className="flex flex-wrap items-center gap-3">
                                <input
                                    type="text"
                                    value={newPrinterName}
                                    onChange={e => setNewPrinterName(e.target.value)}
                                    placeholder="مثال: طابعة الكاشير - فرع القاهرة (EPSON TM-T20)"
                                    className="flex-1 min-w-[220px] bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                />
                                <select
                                    value={newPrinterPaper}
                                    onChange={e => setNewPrinterPaper(e.target.value as PrintPaperSize)}
                                    className="bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-xs"
                                >
                                    <option value="A4">ورق A4</option>
                                    <option value="A5">ورق A5</option>
                                    <option value="80mm">رول ٨٠ مم</option>
                                </select>
                                <button
                                    type="button"
                                    onClick={handleAddCustomPrinter}
                                    disabled={!newPrinterName.trim()}
                                    className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 text-white text-xs font-semibold transition-colors"
                                >
                                    إضافة وتعيين كافتراضي
                                </button>
                            </div>

                            {printerProfiles.some(p => !DEFAULT_PRINTER_IDS.has(p.id)) && (
                                <div className="pt-2 border-t border-gray-800 space-y-1.5">
                                    <p className="text-[11px] text-gray-400">الطابعات المخصصة المضافة:</p>
                                    <div className="flex flex-wrap gap-2">
                                        {printerProfiles
                                            .filter(p => !DEFAULT_PRINTER_IDS.has(p.id))
                                            .map(p => (
                                                <div
                                                    key={p.id}
                                                    className="inline-flex items-center gap-2 px-2.5 py-1 rounded-lg bg-gray-800 border border-gray-700 text-xs text-gray-200"
                                                >
                                                    <span>
                                                        {p.name} ({p.defaultPaperSize})
                                                    </span>
                                                    <button
                                                        type="button"
                                                        onClick={() => handleDeleteCustomPrinter(p.id)}
                                                        className="text-red-400 hover:text-red-300"
                                                        title="حذف الطابعة المخصصة"
                                                    >
                                                        <TrashIcon className="w-3.5 h-3.5" />
                                                    </button>
                                                </div>
                                            ))}
                                    </div>
                                </div>
                            )}
                        </div>

                        {/* Default Templates by Domain */}
                        <div className="space-y-3 pt-2 border-t border-gray-700/70">
                            <h4 className="text-sm font-semibold text-white">النماذج الافتراضية للطباعة حسب نوع المستند</h4>
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                                {(
                                    [
                                        { domain: 'invoice', label: 'قالب الفواتير الضريبية والتجارية' },
                                        { domain: 'voucher', label: 'قالب السندات المالية والشيكات' },
                                        { domain: 'statement', label: 'قالب كشوف حساب العملاء والموردين' },
                                        { domain: 'report', label: 'قالب التقارير التحليلية والمحاسبية' },
                                        { domain: 'stocktaking', label: 'قالب محاضر الجرد المخزني' },
                                        { domain: 'stock_tx', label: 'قالب أذون الإضافة والصرف المخزني' },
                                        { domain: 'barcode', label: 'قالب ملصقات الباركود' },
                                    ] as Array<{ domain: PrintDomain; label: string }>
                                ).map(row => (
                                    <div key={row.domain}>
                                        <label className="block text-xs font-medium text-gray-400 mb-1">
                                            {row.label}
                                        </label>
                                        <select
                                            value={
                                                draftPrint.defaultTemplates[row.domain] ||
                                                DEFAULT_PRINT_SETTINGS.defaultTemplates[row.domain]
                                            }
                                            onChange={e =>
                                                updatePrintConfig({
                                                    defaultTemplates: {
                                                        ...draftPrint.defaultTemplates,
                                                        [row.domain]: e.target.value as PrintTemplateId,
                                                    },
                                                })
                                            }
                                            className="w-full bg-gray-900 text-white px-3 py-2 rounded-lg border border-gray-700 text-xs focus:ring-2 focus:ring-indigo-500 focus:outline-none"
                                        >
                                            {getTemplatesForDomain(row.domain).map(tpl => (
                                                <option key={tpl.id} value={tpl.id}>
                                                    {tpl.label}
                                                </option>
                                            ))}
                                        </select>
                                    </div>
                                ))}
                            </div>
                        </div>

                        {/* Behavior Switches */}
                        <div className="space-y-4 pt-3 border-t border-gray-700/70">
                            <div className="flex items-center justify-between gap-4">
                                <div>
                                    <p className="text-sm font-medium text-white">فتح شاشة معاينة الطباعة قبل التنفيذ</p>
                                    <p className="text-xs text-gray-400 mt-0.5">
                                        تتيح مراجعة الصفحات والتكبير وتغيير النموذج وتصدير PDF قبل الإرسال للطابعة.
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    role="switch"
                                    aria-checked={draftPrint.showPreviewBeforePrint}
                                    onClick={() =>
                                        updatePrintConfig({ showPreviewBeforePrint: !draftPrint.showPreviewBeforePrint })
                                    }
                                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                                        draftPrint.showPreviewBeforePrint ? 'bg-indigo-600' : 'bg-gray-700'
                                    }`}
                                >
                                    <span
                                        className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                                            draftPrint.showPreviewBeforePrint ? '-translate-x-6' : '-translate-x-1'
                                        }`}
                                    />
                                </button>
                            </div>

                            <div className="flex items-center justify-between gap-4">
                                <div>
                                    <p className="text-sm font-medium text-white">إظهار ترويسة وبيانات المنشأة في المطبوعات</p>
                                    <p className="text-xs text-gray-400 mt-0.5">
                                        قم بتعطيله فقط عند الطباعة على ورق رسمي (Letterhead) مطبوع مسبقاً باسم المنشأة.
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    role="switch"
                                    aria-checked={draftPrint.showCompanyBanner}
                                    onClick={() =>
                                        updatePrintConfig({ showCompanyBanner: !draftPrint.showCompanyBanner })
                                    }
                                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                                        draftPrint.showCompanyBanner ? 'bg-indigo-600' : 'bg-gray-700'
                                    }`}
                                >
                                    <span
                                        className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                                            draftPrint.showCompanyBanner ? '-translate-x-6' : '-translate-x-1'
                                        }`}
                                    />
                                </button>
                            </div>

                            <div className="flex items-center justify-between gap-4">
                                <div>
                                    <p className="text-sm font-medium text-white">إظهار شارة «إعادة طباعة» على النسخ المعاد طباعتها</p>
                                    <p className="text-xs text-gray-400 mt-0.5">
                                        يتم توثيق كافة عمليات الطباعة وإعادة الطباعة في سجل التدقيق دون المساس بالقيود المالية.
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    role="switch"
                                    aria-checked={draftPrint.showReprintBadge}
                                    onClick={() =>
                                        updatePrintConfig({ showReprintBadge: !draftPrint.showReprintBadge })
                                    }
                                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                                        draftPrint.showReprintBadge ? 'bg-indigo-600' : 'bg-gray-700'
                                    }`}
                                >
                                    <span
                                        className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                                            draftPrint.showReprintBadge ? '-translate-x-6' : '-translate-x-1'
                                        }`}
                                    />
                                </button>
                            </div>
                        </div>
                    </div>
                )}

                {activeTab === 'alerts' && (
                    <div className="bg-gray-800/90 p-6 md:p-8 rounded-xl border border-gray-700/70 space-y-6">
                        <div className="border-b border-gray-700/70 pb-4 flex items-start justify-between gap-4">
                            <div>
                                <h3 className="text-lg font-semibold text-white">تنبيهات المخزون والبريد الإلكتروني التلقائي</h3>
                                <p className="text-xs text-gray-400 mt-1">
                                    إعداد إشعارات انخفاض الأرصدة داخل النظام وإرسال بريد إلكتروني تلقائي للمدير عند وصول أي صنف إلى حد إعادة الطلب.
                                </p>
                            </div>
                            <BellIcon className="w-5 h-5 text-indigo-400 shrink-0 mt-1" />
                        </div>

                        {/* Toggle 1: In-app Reorder Alerts */}
                        <div className="flex items-center justify-between gap-4 pb-5 border-b border-gray-700/70">
                            <div>
                                <p className="text-sm font-medium text-white">تنبيهات انخفاض رصيد المخزون داخل النظام</p>
                                <p className="text-xs text-gray-400 mt-0.5">
                                    تفعيل مؤشرات النواقص في لوحة التحكم، جرس الإشعارات، وتبويب الأصناف.
                                </p>
                            </div>
                            <button
                                type="button"
                                role="switch"
                                aria-checked={draft.lowStockAlertEnabled}
                                onClick={() => setDraft(prev => ({ ...prev, lowStockAlertEnabled: !prev.lowStockAlertEnabled }))}
                                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                                    draft.lowStockAlertEnabled ? 'bg-indigo-600' : 'bg-gray-700'
                                }`}
                            >
                                <span
                                    className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                                        draft.lowStockAlertEnabled ? '-translate-x-6' : '-translate-x-1'
                                    }`}
                                />
                            </button>
                        </div>

                        {/* Toggle 2: Optional Auto Email Alerts to Manager */}
                        <div className="flex items-center justify-between gap-4">
                            <div>
                                <p className="text-sm font-medium text-white">
                                    إرسال تنبيهات بريد إلكتروني تلقائية للمدير (اختياري)
                                </p>
                                <p className="text-xs text-gray-400 mt-0.5">
                                    عند التفعيل، يتم إرسال رسالة تلقائية لبريد المدير فور هبوط رصيد أي صنف إلى مستوى إعادة الطلب أو أقل.
                                </p>
                            </div>
                            <button
                                type="button"
                                role="switch"
                                aria-checked={Boolean(draft.emailReorderAlertEnabled)}
                                onClick={() => {
                                    setFormError('');
                                    setDraft(prev => ({
                                        ...prev,
                                        emailReorderAlertEnabled: !prev.emailReorderAlertEnabled,
                                    }));
                                }}
                                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                                    draft.emailReorderAlertEnabled ? 'bg-indigo-600' : 'bg-gray-700'
                                }`}
                            >
                                <span
                                    className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                                        draft.emailReorderAlertEnabled ? '-translate-x-6' : '-translate-x-1'
                                    }`}
                                />
                            </button>
                        </div>

                        {/* Email Settings Form Grid */}
                        <div
                            className={`space-y-5 pt-4 border-t border-gray-700/70 transition-opacity ${
                                draft.emailReorderAlertEnabled ? 'opacity-100' : 'opacity-65'
                            }`}
                        >
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                                <div>
                                    <label className="block text-xs font-medium text-gray-400 mb-1.5">
                                        البريد الإلكتروني للمدير *
                                    </label>
                                    <input
                                        type="email"
                                        dir="ltr"
                                        value={draft.managerEmail || ''}
                                        onChange={e => {
                                            setFormError('');
                                            setEmailError('');
                                            setDraft({ ...draft, managerEmail: e.target.value });
                                        }}
                                        placeholder="manager@company.com"
                                        className="w-full bg-gray-900 text-white px-3.5 py-2.5 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm font-mono text-left"
                                    />
                                </div>

                                <div>
                                    <label className="block text-xs font-medium text-gray-400 mb-1.5">
                                        اسم المدير / المستلم (اختياري)
                                    </label>
                                    <input
                                        type="text"
                                        value={draft.managerName || ''}
                                        onChange={e => setDraft({ ...draft, managerName: e.target.value })}
                                        placeholder="مثال: أ. خالد سلامة — مدير المخازن"
                                        className="w-full bg-gray-900 text-white px-3.5 py-2.5 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm"
                                    />
                                </div>
                            </div>

                            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                                <div>
                                    <label className="block text-xs font-medium text-gray-400 mb-1.5">شرط إرسال التنبيه</label>
                                    <select
                                        value={draft.emailAlertTriggerLevel || 'reorder'}
                                        onChange={e =>
                                            setDraft({
                                                ...draft,
                                                emailAlertTriggerLevel: e.target.value as EmailAlertTriggerLevel,
                                            })
                                        }
                                        className="w-full bg-gray-900 text-white px-3.5 py-2.5 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm"
                                    >
                                        <option value="reorder">عند الوصول إلى حد إعادة الطلب أو أقل</option>
                                        <option value="out_only">عند نفاد الرصيد بالكامل (٠) فقط</option>
                                    </select>
                                </div>

                                <div>
                                    <label className="block text-xs font-medium text-gray-400 mb-1.5">
                                        الحد الأدنى بين الإشعارات لنفس الصنف
                                    </label>
                                    <select
                                        value={draft.emailAlertCooldownHours ?? 24}
                                        onChange={e =>
                                            setDraft({
                                                ...draft,
                                                emailAlertCooldownHours: Number(e.target.value),
                                            })
                                        }
                                        className="w-full bg-gray-900 text-white px-3.5 py-2.5 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm"
                                    >
                                        <option value={24}>مرة كل ٢٤ ساعة (أو عند هبوط إضافي للرصيد)</option>
                                        <option value={6}>مرة كل ٦ ساعات</option>
                                        <option value={1}>مرة كل ساعة</option>
                                        <option value={0}>فوري عند كل حركة خفض للرصيد</option>
                                    </select>
                                </div>
                            </div>

                            {/* Test & Manual Check Controls */}
                            <div className="p-4 rounded-xl bg-gray-900/60 border border-gray-700/80 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                                <div className="text-xs text-gray-300 space-y-1">
                                    <p className="font-semibold text-white">
                                        اختبار الإرسال الفوري لبريد المدير وإدارة سجل التهدئة
                                    </p>
                                    <p className="text-gray-400 tabular-nums">
                                        الأصناف المطابقة للشرط حالياً: {formatArabicNumber(currentLowStockPayloads.length)} صنف · سجل التهدئة المحفوظ: {formatArabicNumber(cooldownCount)} صنف
                                    </p>
                                </div>

                                <div className="flex flex-wrap items-center gap-2 shrink-0">
                                    {cooldownCount > 0 && (
                                        <button
                                            type="button"
                                            onClick={handleClearCooldownLog}
                                            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-gray-800 hover:bg-gray-700 text-amber-300 border border-amber-500/30 text-xs font-semibold transition-colors whitespace-nowrap"
                                        >
                                            <ArrowPathIcon className="w-3.5 h-3.5" />
                                            تصفير سجل التهدئة
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        disabled={isSendingTest}
                                        onClick={() => handleSendEmailCheck(true)}
                                        className="px-3.5 py-2 rounded-lg bg-gray-800 hover:bg-gray-700 disabled:opacity-50 text-white border border-gray-700 text-xs font-semibold transition-colors whitespace-nowrap"
                                    >
                                        {isSendingTest ? 'جاري الإرسال...' : 'إرسال بريد تجريبي'}
                                    </button>
                                    {currentLowStockPayloads.length > 0 && (
                                        <button
                                            type="button"
                                            disabled={isSendingTest}
                                            onClick={() => handleSendEmailCheck(false)}
                                            className="px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white text-xs font-semibold transition-colors whitespace-nowrap"
                                        >
                                            إرسال تنبيه النواقص الآن ({formatArabicNumber(currentLowStockPayloads.length)})
                                        </button>
                                    )}
                                </div>
                            </div>

                            {emailError && (
                                <div className="p-3 rounded-lg bg-red-950/50 border border-red-500/40 text-red-300 text-xs">
                                    {emailError}
                                </div>
                            )}

                            {emailResult && (
                                <div className="p-4 rounded-xl bg-emerald-950/40 border border-emerald-500/40 text-xs space-y-2">
                                    <div className="flex items-center justify-between gap-3 flex-wrap">
                                        <div className="flex items-center gap-2 text-emerald-300 font-semibold">
                                            <CheckCircleIcon className="w-4 h-4 text-emerald-400 shrink-0" />
                                            {emailResult.deliveryMode === 'smtp' ? (
                                                <span>تم إرسال التنبيه عبر خادم البريد بنجاح إلى {emailResult.recipient}</span>
                                            ) : (
                                                <span>
                                                    تم تجهيز تنبيه البريد إلى {emailResult.recipient} (خادم SMTP غير مضبوط في متغيرات البيئة بالخادم)
                                                </span>
                                            )}
                                        </div>
                                        {emailResult.mailtoUrl && (
                                            <a
                                                href={emailResult.mailtoUrl}
                                                className="px-3 py-1.5 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white font-semibold transition-colors whitespace-nowrap"
                                            >
                                                فتح وإرسال عبر تطبيق البريد
                                            </a>
                                        )}
                                    </div>
                                    {emailResult.textBody && (
                                        <pre className="whitespace-pre-wrap text-[11px] text-gray-300 bg-gray-900/70 p-3 rounded-lg border border-gray-700/80 font-sans leading-relaxed">
                                            {emailResult.textBody}
                                        </pre>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>
                )}

                {activeTab === 'ai' && (() => {
                    const aiToggleUnsaved =
                        Boolean(draft.aiAnalysisEnabled !== false) !== Boolean(settings.aiAnalysisEnabled !== false);
                    const hasUsableKey = Boolean(aiStatus?.encryptedKeyConfigured || aiStatus?.envConfigured);
                    const hasTypedKey = Boolean(aiKeyInput.trim());

                    const badgeInfo = aiStatusLoading
                        ? { label: 'جاري الفحص...', cls: 'bg-gray-700 border-gray-600 text-gray-300' }
                        : aiStatus && !aiStatus.supported
                        ? { label: 'وضع المتصفح المحلي', cls: 'bg-amber-950/60 border-amber-500/40 text-amber-300' }
                        : aiStatus?.decryptionFailed && !aiStatus.envConfigured
                        ? { label: 'تعذر فك تشفير المفتاح', cls: 'bg-amber-950/60 border-amber-500/40 text-amber-300' }
                        : draft.aiAnalysisEnabled === false
                        ? { label: 'معطّل من الإعدادات', cls: 'bg-gray-700 border-gray-600 text-gray-300' }
                        : hasUsableKey
                        ? { label: 'مفعّل وجاهز', cls: 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300' }
                        : { label: 'بانتظار مفتاح API', cls: 'bg-amber-950/60 border-amber-500/40 text-amber-300' };

                    return (
                    <div className="bg-gray-800/90 p-6 md:p-8 rounded-xl border border-gray-700/70 space-y-6">
                        <div className="border-b border-gray-700/70 pb-4 flex flex-wrap items-start justify-between gap-4">
                            <div>
                                <div className="flex flex-wrap items-center gap-2.5">
                                    <h3 className="text-lg font-semibold text-white">
                                        إعدادات الذكاء الاصطناعي والمفتاح المشفر (Gemini AI)
                                    </h3>
                                    <span className={`text-[11px] font-semibold px-2.5 py-0.5 rounded-full border ${badgeInfo.cls}`}>
                                        {badgeInfo.label}
                                    </span>
                                </div>
                                <p className="text-xs text-gray-400 mt-1">
                                    تفعيل التحليل الذكي للتقارير المالية والمخزنية باستخدام النموذج المعتمد وتخزين مفتاح API مشفّراً في الخادم أو تطبيق سطح المكتب دون حفظه في المتصفح أو النسخ النصية.
                                </p>
                            </div>
                            <SparklesIcon className="w-5 h-5 text-indigo-400 shrink-0 mt-1" />
                        </div>

                        {/* AI Integration Status Summary Cards */}
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                            <div className="p-4 rounded-xl bg-gray-900/70 border border-gray-700/80 space-y-1">
                                <span className="text-[11px] text-gray-400">النموذج النشط (Model ID)</span>
                                <p className="text-sm font-bold text-indigo-300 font-mono" dir="ltr">
                                    {aiStatus?.model || draft.aiModel || GEMINI_ACTIVE_MODEL}
                                </p>
                                <p className="text-[11px] text-gray-400">
                                    {draft.aiAnalysisEnabled !== false
                                        ? 'محدّث ومفعّل لتحليل التقارير'
                                        : 'التحليل الذكي موقوف حالياً في المسودة'}
                                </p>
                            </div>

                            <div className="p-4 rounded-xl bg-gray-900/70 border border-gray-700/80 space-y-1">
                                <span className="text-[11px] text-gray-400">مصدر المفتاح وآلية التشفير</span>
                                <p className="text-sm font-bold text-white">
                                    {aiStatusLoading
                                        ? 'جاري الفحص...'
                                        : aiStatus?.decryptionFailed && !aiStatus.envConfigured
                                        ? 'مفتاح محفوظ (تعذر فك التشفير)'
                                        : aiStatus?.keySource === 'encrypted-settings'
                                        ? 'مخزّن مشفّراً في الإعدادات'
                                        : aiStatus?.keySource === 'env'
                                        ? 'متغير البيئة بالخادم (ENV)'
                                        : 'غير مضبوط'}
                                </p>
                                <p className="text-[11px] text-gray-400">
                                    {aiStatus?.decryptionFailed
                                        ? aiStatus.encryptionMethod === 'electron-safe-storage'
                                            ? 'مشفّر بـ SafeStorage (يتطلب تطبيق سطح المكتب الأصلي)'
                                            : 'مشفّر بـ AES-256-GCM بمفتاح رئيسي مختلف'
                                        : aiStatus?.encryptedKeyConfigured
                                        ? aiStatus.encryptionMethod === 'electron-safe-storage'
                                            ? 'تشفير نظام التشغيل (SafeStorage)'
                                            : 'تشفير خادم (AES-256-GCM)'
                                        : aiStatus?.envConfigured
                                        ? 'يُقرأ تلقائياً من GEMINI_API_KEY'
                                        : 'لا يوجد مفتاح مخزن في الإعدادات المشفرة'}
                                </p>
                            </div>

                            <div className="p-4 rounded-xl bg-gray-900/70 border border-gray-700/80 space-y-1">
                                <span className="text-[11px] text-gray-400">حالة المفتاح المحفوظ</span>
                                <p
                                    className={`text-sm font-bold font-mono ${
                                        aiStatus?.decryptionFailed
                                            ? 'text-amber-300'
                                            : aiStatus?.encryptedKeyConfigured
                                            ? 'text-emerald-300'
                                            : aiStatus?.envConfigured
                                            ? 'text-sky-300'
                                            : 'text-gray-400'
                                    }`}
                                    dir="ltr"
                                >
                                    {aiStatus?.encryptedKeyConfigured || aiStatus?.decryptionFailed
                                        ? aiStatus.maskedHint || '••••••••'
                                        : aiStatus?.envConfigured
                                        ? 'ENV••••••••'
                                        : '—'}
                                </p>
                                <p className="text-[11px] text-gray-400 tabular-nums">
                                    {aiStatus?.decryptionFailed
                                        ? 'أعد إدخال المفتاح للاستبدال أو احذفه'
                                        : aiStatus?.updatedAt
                                        ? `آخر تحديث: ${new Date(aiStatus.updatedAt).toLocaleString('ar-EG')}`
                                        : aiStatus?.keySource === 'env'
                                        ? 'مضبوط عبر متغير البيئة بالخادم'
                                        : 'لا يظهر المفتاح الكامل بعد الحفظ أبداً'}
                                </p>
                            </div>
                        </div>

                        {aiStatus?.decryptionFailed && (
                            <div className="p-3.5 rounded-xl bg-amber-950/45 border border-amber-500/40 text-xs text-amber-200 leading-relaxed">
                                {aiStatus.encryptionMethod === 'electron-safe-storage'
                                    ? 'يوجد مفتاح مخزّن بتشفير نظام التشغيل (Electron SafeStorage) ولا يمكن فك تشفيره في الوضع الحالي. أدخل المفتاح مجدداً واضغط «تشفير وحفظ المفتاح» أو احذف السجل القديم.'
                                    : 'يوجد سجل مفتاح مشفّر في قاعدة البيانات ولكن تعذر فك تشفيره في البيئة الحالية (قد يكون بسبب تغيّر مفتاح التشفير الرئيسي أو نقل القاعدة من جهاز آخر). يرجى إعادة إدخال المفتاح أو حذفه.'}
                            </div>
                        )}

                        {aiStatus?.encryptedKeyConfigured && aiStatus?.envConfigured && (
                            <div className="p-3 rounded-xl bg-indigo-950/35 border border-indigo-500/30 text-[11px] text-indigo-200">
                                ملاحظة: يتوفر أيضاً مفتاح في متغير البيئة بالخادم (GEMINI_API_KEY)، ويعطي النظام الأولوية للمفتاح المشفّر المحفوظ في الإعدادات.
                            </div>
                        )}

                        {/* Toggle: Enable AI Analysis in Reports */}
                        <div className="flex flex-wrap items-center justify-between gap-4 pb-5 border-b border-gray-700/70">
                            <div className="space-y-1">
                                <div className="flex flex-wrap items-center gap-2">
                                    <p className="text-sm font-medium text-white">تفعيل التحليل الذكي في مركز التقارير</p>
                                    {aiToggleUnsaved && (
                                        <span className="text-[11px] px-2 py-0.5 rounded bg-amber-950/60 border border-amber-500/40 text-amber-300">
                                            غير محفوظ — اضغط «حفظ الإعدادات»
                                        </span>
                                    )}
                                </div>
                                <p className="text-xs text-gray-400">
                                    يتيح للمستخدمين المصرح لهم قراءة وتحليل مؤشرات التقارير التنفيذية عبر نموذج {GEMINI_ACTIVE_MODEL}.
                                </p>
                            </div>
                            <div className="flex items-center gap-3">
                                {onNavigate && (!canAccessTargetPage || canAccessTargetPage('reports')) && (
                                    <button
                                        type="button"
                                        onClick={() => onNavigate('reports')}
                                        className="px-3 py-1.5 rounded-lg bg-gray-900 hover:bg-gray-700 border border-gray-700 text-xs text-gray-300 transition-colors whitespace-nowrap"
                                    >
                                        فتح مركز التقارير
                                    </button>
                                )}
                                <button
                                    type="button"
                                    role="switch"
                                    aria-checked={draft.aiAnalysisEnabled !== false}
                                    onClick={() =>
                                        setDraft(prev => ({
                                            ...prev,
                                            aiAnalysisEnabled: prev.aiAnalysisEnabled === false,
                                            aiModel: GEMINI_ACTIVE_MODEL,
                                        }))
                                    }
                                    className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                                        draft.aiAnalysisEnabled !== false ? 'bg-indigo-600' : 'bg-gray-700'
                                    }`}
                                >
                                    <span
                                        className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                                            draft.aiAnalysisEnabled !== false ? '-translate-x-6' : '-translate-x-1'
                                        }`}
                                    />
                                </button>
                            </div>
                        </div>

                        {/* Encrypted API Key Management Box */}
                        <div className="space-y-4">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div>
                                    <h4 className="text-sm font-semibold text-white">تخزين وتحديث مفتاح Gemini API المشفر</h4>
                                    <p className="text-xs text-gray-400 mt-0.5">
                                        يُحفظ المفتاح مشفراً داخل جدول البيانات الداخلية المعزول ولا يُدرج في النسخ النصية أو إعدادات المتصفح.
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => void refreshAiStatus()}
                                    disabled={aiStatusLoading}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-gray-900 hover:bg-gray-700 disabled:opacity-50 border border-gray-700 text-xs text-gray-300 transition-colors"
                                >
                                    <ArrowPathIcon className={`w-3.5 h-3.5 ${aiStatusLoading ? 'animate-spin' : ''}`} />
                                    تحديث الحالة
                                </button>
                            </div>

                            {aiStatus && !aiStatus.supported && (
                                <div className="p-3.5 rounded-xl bg-amber-950/40 border border-amber-500/40 text-xs text-amber-200">
                                    أنت تعمل حالياً في وضع المتصفح المحلي فقط. لتفعيل التشفير الآمن لمفتاح API وتشغيل نموذج Gemini، شغّل النظام عبر الخادم المحلي أو تطبيق سطح المكتب (Electron).
                                </div>
                            )}

                            <div className="flex flex-col sm:flex-row gap-3">
                                <div className="relative flex-1">
                                    <input
                                        type={showAiKeyInput ? 'text' : 'password'}
                                        dir="ltr"
                                        autoComplete="new-password"
                                        spellCheck={false}
                                        value={aiKeyInput}
                                        onChange={e => {
                                            setAiError('');
                                            setAiKeyInput(e.target.value);
                                        }}
                                        onKeyDown={e => {
                                            if (e.key === 'Enter') {
                                                e.preventDefault();
                                                if (
                                                    aiKeyInput.trim() &&
                                                    aiActionBusy === null &&
                                                    !aiStatusLoading &&
                                                    (aiStatus === null || aiStatus.supported)
                                                ) {
                                                    void handleSaveEncryptedAiKey();
                                                }
                                            }
                                        }}
                                        placeholder={
                                            aiStatus?.encryptedKeyConfigured
                                                ? `مفتاح مشفر محفوظ (${aiStatus.maskedHint}) — أدخل مفتاحاً جديداً للاستبدال`
                                                : 'AIzaSy...'
                                        }
                                        className="w-full bg-gray-900 text-white pl-10 pr-3.5 py-2.5 rounded-lg border border-gray-700 focus:ring-2 focus:ring-indigo-500 focus:outline-none text-sm font-mono text-left"
                                    />
                                    <button
                                        type="button"
                                        onClick={() => setShowAiKeyInput(v => !v)}
                                        title={showAiKeyInput ? 'إخفاء المفتاح' : 'إظهار المفتاح أثناء الكتابة'}
                                        aria-label={showAiKeyInput ? 'إخفاء المفتاح' : 'إظهار المفتاح أثناء الكتابة'}
                                        className="absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-white p-1"
                                    >
                                        {showAiKeyInput ? (
                                            <EyeSlashIcon className="w-4 h-4" />
                                        ) : (
                                            <EyeIcon className="w-4 h-4" />
                                        )}
                                    </button>
                                </div>

                                <div className="flex flex-wrap items-center gap-2 shrink-0">
                                    <button
                                        type="button"
                                        disabled={
                                            aiActionBusy !== null ||
                                            aiStatusLoading ||
                                            !hasTypedKey ||
                                            (aiStatus !== null && !aiStatus.supported)
                                        }
                                        onClick={() => void handleSaveEncryptedAiKey()}
                                        className="px-4 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 disabled:opacity-45 text-white text-xs font-semibold transition-colors whitespace-nowrap"
                                    >
                                        {aiActionBusy === 'save' ? 'جاري التشفير والحفظ...' : 'تشفير وحفظ المفتاح'}
                                    </button>

                                    <button
                                        type="button"
                                        disabled={
                                            aiActionBusy !== null ||
                                            aiStatusLoading ||
                                            (aiStatus !== null && !aiStatus.supported) ||
                                            (!hasTypedKey && !hasUsableKey)
                                        }
                                        onClick={() => void handleTestAiConnection()}
                                        className="px-3.5 py-2.5 rounded-lg bg-gray-900 hover:bg-gray-700 disabled:opacity-45 text-gray-200 border border-gray-700 text-xs font-semibold transition-colors whitespace-nowrap"
                                    >
                                        {aiActionBusy === 'test'
                                            ? 'جاري الاختبار...'
                                            : hasTypedKey
                                            ? 'اختبار المفتاح المُدخل'
                                            : 'اختبار الاتصال'}
                                    </button>

                                    {(aiStatus?.encryptedKeyConfigured || aiStatus?.decryptionFailed) && (
                                        confirmDeleteAiKey ? (
                                            <div className="inline-flex items-center gap-1.5">
                                                <button
                                                    type="button"
                                                    disabled={aiActionBusy !== null}
                                                    onClick={() => void handleDeleteEncryptedAiKey()}
                                                    className="px-3 py-2.5 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-45 text-white text-xs font-semibold transition-colors whitespace-nowrap"
                                                >
                                                    {aiActionBusy === 'delete' ? 'جاري الحذف...' : 'تأكيد الحذف'}
                                                </button>
                                                <button
                                                    type="button"
                                                    disabled={aiActionBusy !== null}
                                                    onClick={() => setConfirmDeleteAiKey(false)}
                                                    className="px-2.5 py-2.5 rounded-lg bg-gray-700 hover:bg-gray-600 text-gray-200 text-xs transition-colors whitespace-nowrap"
                                                >
                                                    إلغاء
                                                </button>
                                            </div>
                                        ) : (
                                            <button
                                                type="button"
                                                disabled={aiActionBusy !== null}
                                                onClick={() => setConfirmDeleteAiKey(true)}
                                                className="inline-flex items-center gap-1.5 px-3 py-2.5 rounded-lg bg-red-950/50 hover:bg-red-900/60 disabled:opacity-45 text-red-300 border border-red-500/40 text-xs font-semibold transition-colors whitespace-nowrap"
                                            >
                                                <TrashIcon className="w-4 h-4" />
                                                حذف المفتاح
                                            </button>
                                        )
                                    )}
                                </div>
                            </div>

                            {aiNotice && (
                                <div aria-live="polite" className="p-3.5 rounded-xl bg-emerald-950/45 border border-emerald-500/40 text-emerald-300 text-xs flex items-center gap-2">
                                    <CheckCircleIcon className="w-4 h-4 text-emerald-400 shrink-0" />
                                    <span>{aiNotice}</span>
                                </div>
                            )}

                            {aiTestReply && (
                                <div aria-live="polite" className="p-3.5 rounded-xl bg-indigo-950/45 border border-indigo-500/40 text-indigo-200 text-xs flex items-center gap-2">
                                    <SparklesIcon className="w-4 h-4 text-indigo-400 shrink-0" />
                                    <span>{aiTestReply}</span>
                                </div>
                            )}

                            {aiError && (
                                <div role="alert" className="p-3.5 rounded-xl bg-red-950/50 border border-red-500/40 text-red-300 text-xs">
                                    {aiError}
                                </div>
                            )}
                        </div>
                    </div>
                    );
                })()}

                {/* Footer Action Bar */}
                <div className="flex flex-wrap items-center justify-between gap-4 pt-2">
                    <div>
                        {confirmReset ? (
                            <div className="inline-flex items-center gap-2">
                                <span className="text-xs text-amber-300">هل تريد استعادة القيم الافتراضية؟</span>
                                <button
                                    type="button"
                                    onClick={handleResetDefaults}
                                    className="px-3 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-semibold"
                                >
                                    نعم، استعادة
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setConfirmReset(false)}
                                    className="px-3 py-1.5 rounded-lg bg-gray-700 hover:bg-gray-600 text-gray-200 text-xs"
                                >
                                    إلغاء
                                </button>
                            </div>
                        ) : (
                            <button
                                type="button"
                                onClick={() => setConfirmReset(true)}
                                className="px-4 py-2 rounded-lg bg-gray-800 hover:bg-gray-700 text-gray-300 border border-gray-700 text-sm font-medium transition-colors"
                            >
                                استعادة الافتراضي
                            </button>
                        )}
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                        {hasUnsavedChanges && (
                            <button
                                type="button"
                                onClick={handleDiscardDraft}
                                className="px-4 py-2.5 rounded-lg bg-gray-800 hover:bg-gray-700 text-gray-300 border border-gray-700 text-sm font-medium transition-colors"
                            >
                                تجاهل التعديلات
                            </button>
                        )}
                        <button
                            type="submit"
                            className="inline-flex items-center gap-2 bg-indigo-600 hover:bg-indigo-700 text-white font-semibold py-2.5 px-6 rounded-lg transition-colors text-sm whitespace-nowrap shrink-0"
                        >
                            <Cog6ToothIcon className="w-5 h-5" />
                            حفظ الإعدادات
                        </button>
                    </div>
                </div>
            </form>
        </div>
    );
};

export default Settings;
