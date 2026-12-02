import type {
    AppSettings,
    CurrencyCode,
    PrintSettingsConfig,
    PurchaseInvoice,
    SalesInvoice,
    Warehouse,
} from '../types.ts';
import { DEFAULT_PRINT_SETTINGS } from './printService.ts';
import { toWesternDigits } from './arabicNumbers.ts';

export const CURRENCY_OPTIONS: { code: CurrencyCode; label: string; symbol: string }[] = [
    { code: 'EGP', label: 'الجنيه المصري (EGP)', symbol: 'ج.م' },
    { code: 'SAR', label: 'الريال السعودي (SAR)', symbol: 'ر.س' },
    { code: 'AED', label: 'الدرهم الإماراتي (AED)', symbol: 'د.إ' },
    { code: 'USD', label: 'الدولار الأمريكي (USD)', symbol: '$' },
    { code: 'EUR', label: 'اليورو (EUR)', symbol: '€' },
];

export function sanitizeInvoicePrefix(raw: string | undefined, fallback: string): string {
    const western = toWesternDigits(String(raw ?? ''))
        .trim()
        .replace(/[-_\s]+$/g, '')
        .replace(/\s+/g, '');
    return western || fallback;
}

export function normalizeAppSettings(
    raw: Partial<AppSettings> | null | undefined,
    fallback: AppSettings,
    warehouses: Warehouse[] = []
): AppSettings {
    const src = raw && typeof raw === 'object' ? raw : {};

    const validCurrencyCodes = new Set<CurrencyCode>(['EGP', 'SAR', 'AED', 'USD', 'EUR']);
    const currencyCode: CurrencyCode = validCurrencyCodes.has(src.currencyCode as CurrencyCode)
        ? (src.currencyCode as CurrencyCode)
        : fallback.currencyCode;

    const matchedCurrency = CURRENCY_OPTIONS.find(c => c.code === currencyCode);
    const currencySymbol =
        typeof src.currencySymbol === 'string' && src.currencySymbol.trim()
            ? src.currencySymbol.trim()
            : matchedCurrency?.symbol || fallback.currencySymbol || 'ج.م';

    const parsedTax = Number(src.taxRate ?? fallback.taxRate);
    const taxRate = Number.isFinite(parsedTax)
        ? Math.round(Math.max(0, Math.min(100, parsedTax)) * 100) / 100
        : fallback.taxRate;

    const invoicePrefixSales = sanitizeInvoicePrefix(src.invoicePrefixSales, fallback.invoicePrefixSales || 'SINV');
    let invoicePrefixPurchase = sanitizeInvoicePrefix(
        src.invoicePrefixPurchase,
        fallback.invoicePrefixPurchase || 'PINV'
    );
    if (invoicePrefixPurchase.toLowerCase() === invoicePrefixSales.toLowerCase()) {
        invoicePrefixPurchase = invoicePrefixSales.toUpperCase() === 'PINV' ? 'PINV-2' : 'PINV';
    }

    const activeWarehouses = warehouses.filter(w => w.isActive !== false);
    const requestedWhId = typeof src.defaultWarehouseId === 'string' ? src.defaultWarehouseId : fallback.defaultWarehouseId;
    const requestedWh = warehouses.find(w => w.id === requestedWhId);
    const defaultWarehouseId =
        warehouses.length === 0
            ? requestedWhId || ''
            : requestedWh && requestedWh.isActive !== false
            ? requestedWh.id
            : activeWarehouses[0]?.id || warehouses[0]?.id || '';

    const rawPrint: Partial<PrintSettingsConfig> =
        src.printSettings && typeof src.printSettings === 'object' ? src.printSettings : {};
    const fallbackPrint = fallback.printSettings || DEFAULT_PRINT_SETTINGS;

    const printSettings: PrintSettingsConfig = {
        ...DEFAULT_PRINT_SETTINGS,
        ...fallbackPrint,
        ...rawPrint,
        defaultCopies: Math.max(
            1,
            Math.min(50, Math.round(Number(rawPrint.defaultCopies ?? fallbackPrint.defaultCopies) || 1))
        ),
        showPreviewBeforePrint:
            rawPrint.showPreviewBeforePrint ?? fallbackPrint.showPreviewBeforePrint ?? true,
        showCompanyBanner: rawPrint.showCompanyBanner ?? fallbackPrint.showCompanyBanner ?? true,
        showReprintBadge: rawPrint.showReprintBadge ?? fallbackPrint.showReprintBadge ?? true,
        defaultTemplates: {
            ...DEFAULT_PRINT_SETTINGS.defaultTemplates,
            ...(fallbackPrint.defaultTemplates || {}),
            ...(rawPrint.defaultTemplates || {}),
        },
    };

    const parsedCooldown = Number(src.emailAlertCooldownHours ?? fallback.emailAlertCooldownHours ?? 24);
    const emailAlertCooldownHours = Number.isFinite(parsedCooldown)
        ? Math.max(0, Math.round(parsedCooldown))
        : 24;

    return {
        companyName:
            typeof src.companyName === 'string' && src.companyName.trim()
                ? src.companyName.trim()
                : fallback.companyName,
        companyPhone: typeof src.companyPhone === 'string' ? src.companyPhone.trim() : fallback.companyPhone,
        companyAddress: typeof src.companyAddress === 'string' ? src.companyAddress.trim() : fallback.companyAddress,
        taxNumber: typeof src.taxNumber === 'string' ? src.taxNumber.trim() : fallback.taxNumber,
        currencyCode,
        currencySymbol,
        taxRate,
        invoicePrefixSales,
        invoicePrefixPurchase,
        invoiceFooterNote:
            typeof src.invoiceFooterNote === 'string' ? src.invoiceFooterNote : fallback.invoiceFooterNote,
        lowStockAlertEnabled:
            src.lowStockAlertEnabled !== undefined ? Boolean(src.lowStockAlertEnabled) : fallback.lowStockAlertEnabled,
        defaultWarehouseId,
        emailReorderAlertEnabled:
            src.emailReorderAlertEnabled !== undefined
                ? Boolean(src.emailReorderAlertEnabled)
                : Boolean(fallback.emailReorderAlertEnabled),
        managerEmail: typeof src.managerEmail === 'string' ? src.managerEmail.trim() : fallback.managerEmail || '',
        managerName: typeof src.managerName === 'string' ? src.managerName.trim() : fallback.managerName || '',
        emailAlertTriggerLevel:
            src.emailAlertTriggerLevel === 'out_only' ? 'out_only' : fallback.emailAlertTriggerLevel || 'reorder',
        emailAlertCooldownHours,
        printSettings,
        aiAnalysisEnabled:
            src.aiAnalysisEnabled !== undefined
                ? Boolean(src.aiAnalysisEnabled)
                : fallback.aiAnalysisEnabled !== undefined
                ? Boolean(fallback.aiAnalysisEnabled)
                : true,
        aiModel: 'gemini-4-hydrogen',
    };
}

export function getNextSequentialInvoicePreview(
    prefix: string,
    invoices: Array<SalesInvoice | PurchaseInvoice>
): string {
    const cleanPrefix = sanitizeInvoicePrefix(prefix, 'INV');
    let maxNum = 0;
    const escaped = cleanPrefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`^${escaped}-(\\d+)$`, 'i');
    for (const inv of invoices) {
        const match = inv.id.match(regex);
        if (match) {
            const num = parseInt(match[1], 10);
            if (!Number.isNaN(num) && num > maxNum) maxNum = num;
        }
    }
    return `${cleanPrefix}-${String(maxNum + 1).padStart(4, '0')}`;
}

export interface SettingsReadinessSummary {
    taxProfileComplete: boolean;
    missingTaxFields: string[];
    defaultWarehouseValid: boolean;
    defaultWarehouseName: string;
    prefixesDistinct: boolean;
    emailConfigured: boolean;
    scorePercent: number;
}

export function evaluateSettingsReadiness(
    settings: AppSettings,
    warehouses: Warehouse[]
): SettingsReadinessSummary {
    const missingTaxFields: string[] = [];
    if (!settings.companyName?.trim()) missingTaxFields.push('اسم المنشأة');
    if (!settings.taxNumber?.trim()) missingTaxFields.push('الرقم الضريبي');
    if (!settings.companyAddress?.trim()) missingTaxFields.push('العنوان');
    if (!settings.companyPhone?.trim()) missingTaxFields.push('الهاتف');

    const taxProfileComplete = missingTaxFields.length === 0;

    const wh = warehouses.find(w => w.id === settings.defaultWarehouseId);
    const defaultWarehouseValid = Boolean(wh && wh.isActive !== false);
    const defaultWarehouseName = wh?.name || 'غير محدد';

    const salesP = sanitizeInvoicePrefix(settings.invoicePrefixSales, 'SINV').toLowerCase();
    const purchP = sanitizeInvoicePrefix(settings.invoicePrefixPurchase, 'PINV').toLowerCase();
    const prefixesDistinct = salesP !== purchP;

    const emailConfigured = Boolean(
        settings.emailReorderAlertEnabled &&
            settings.managerEmail &&
            /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(settings.managerEmail.trim())
    );

    let checksPassed = 0;
    const totalChecks = 4;
    if (taxProfileComplete) checksPassed++;
    if (defaultWarehouseValid) checksPassed++;
    if (prefixesDistinct) checksPassed++;
    if (settings.currencySymbol?.trim() && settings.invoiceFooterNote?.trim()) checksPassed++;

    return {
        taxProfileComplete,
        missingTaxFields,
        defaultWarehouseValid,
        defaultWarehouseName,
        prefixesDistinct,
        emailConfigured,
        scorePercent: Math.round((checksPassed / totalChecks) * 100),
    };
}
