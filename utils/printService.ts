import type {
    AppSettings,
    Permission,
    PrintDomain,
    PrintMarginsPreset,
    PrintOrientation,
    PrintPaperSize,
    PrintSettingsConfig,
    PrintTemplateId,
    PrinterProfile,
    User,
} from '../types.ts';
import { appendAuditLog } from './reportsCatalog.ts';
import {
    ACTIVE_REPORT_USER_STORAGE_KEY,
    CURRENT_USER_STORAGE_KEY,
    loadRoles,
    loadStoredUsers,
    userHasAnyPermission,
    userHasPermissions,
} from './rbac.ts';
import { toArabicDigits } from './arabicNumbers.ts';
import { getStoredJson, getStoredString, removeStoredValue, setStoredValue } from './storageBridge.ts';

export interface PrintTemplateOption {
    id: PrintTemplateId;
    domain: PrintDomain;
    label: string;
    description: string;
    recommendedPaper: PrintPaperSize;
    recommendedOrientation: PrintOrientation;
}

export const DEFAULT_PRINTER_PROFILES: PrinterProfile[] = [
    {
        id: 'win_default',
        name: 'الطابعة الافتراضية للنظام (Windows)',
        kind: 'windows_default',
        description: 'الطباعة عبر نافذة طابعات Windows للوصول لجميع الطابعات المحلية والشبكية المثبتة.',
        defaultPaperSize: 'A4',
        defaultOrientation: 'portrait',
        defaultMargins: 'normal',
        isDefault: true,
    },
    {
        id: 'win_pdf',
        name: 'طابعة PDF (Microsoft Print to PDF / حفظ PDF)',
        kind: 'pdf_virtual',
        description: 'إخراج مستندات متجهية عالية الدقة بصيغة PDF عبر طابعة النظام أو التصدير المباشر.',
        defaultPaperSize: 'A4',
        defaultOrientation: 'portrait',
        defaultMargins: 'normal',
    },
    {
        id: 'office_laser',
        name: 'طابعة المكتب الرئيسية (A4 ليزر)',
        kind: 'office_laser',
        description: 'مخصصة للفواتير الضريبية الرسمية، كشوف الحساب، والتقارير المالية A4.',
        defaultPaperSize: 'A4',
        defaultOrientation: 'portrait',
        defaultMargins: 'normal',
    },
    {
        id: 'pos_thermal_80',
        name: 'طابعة الكاشير الحرارية (٨٠ مم)',
        kind: 'thermal_pos',
        description: 'بكرة إيصالات نقطية / حرارية بعرض ٨٠ مم لفواتير البيع السريعة وإيصالات السداد.',
        defaultPaperSize: '80mm',
        defaultOrientation: 'portrait',
        defaultMargins: 'narrow',
    },
    {
        id: 'barcode_zebra',
        name: 'طابعة ملصقات الباركود والترقيم',
        kind: 'barcode_label',
        description: 'مخصصة لملصقات الأصناف المفردة أو أوراق الملصقات الشبكية A4.',
        defaultPaperSize: 'A4',
        defaultOrientation: 'portrait',
        defaultMargins: 'narrow',
    },
];

export const PRINT_TEMPLATES_BY_DOMAIN: Record<PrintDomain, PrintTemplateOption[]> = {
    invoice: [
        {
            id: 'inv_classic_a4',
            domain: 'invoice',
            label: 'نموذج فاتورة ضريبية قياسي (A4)',
            description: 'التصميم الرسمي المعتمد للشركات مع الترويسة الضريبية وجدول الأصناف الكامل والإجماليات.',
            recommendedPaper: 'A4',
            recommendedOrientation: 'portrait',
        },
        {
            id: 'inv_detailed_a4',
            domain: 'invoice',
            label: 'نموذج تفصيلي بالخصومات والمصاريف (A4)',
            description: 'يُبرز خصومات كل صنف والمصاريف الإضافية والشحن والربط المخزني وتوقيعات الاستلام.',
            recommendedPaper: 'A4',
            recommendedOrientation: 'portrait',
        },
        {
            id: 'inv_compact_a5',
            domain: 'invoice',
            label: 'نموذج فاتورة مختصر (A5)',
            description: 'تخطيط مضغوط مناسب لورق A5 مع الحفاظ الكامل على كافة القيم المالية والضرائب.',
            recommendedPaper: 'A5',
            recommendedOrientation: 'portrait',
        },
        {
            id: 'inv_thermal_80',
            domain: 'invoice',
            label: 'إيصال كاشير حراري (٨٠ مم)',
            description: 'إيصال مدمج للطابعات الحرارية ٨٠ مم مع كافة بنود الفاتورة وصافي الضريبة والإجمالي.',
            recommendedPaper: '80mm',
            recommendedOrientation: 'portrait',
        },
    ],
    voucher: [
        {
            id: 'vch_official_a4',
            domain: 'voucher',
            label: 'سند مالي رسمي مع التفقيط والتوقيعات (A4)',
            description: 'يعرض القيمة بالأرقام والأحرف، الحساب الدائن والمدين، أقساط الشيكات وصورة الشيك.',
            recommendedPaper: 'A4',
            recommendedOrientation: 'portrait',
        },
        {
            id: 'vch_dual_a4',
            domain: 'voucher',
            label: 'نموذج مزدوج — نسختان في صفحة (A4)',
            description: 'نسخة للجهة المستفيدة + نسخة للملف المحاسبي في صفحة واحدة لتوفير الورق.',
            recommendedPaper: 'A4',
            recommendedOrientation: 'portrait',
        },
        {
            id: 'vch_thermal_80',
            domain: 'voucher',
            label: 'إيصال استلام/صرف حراري (٨٠ مم)',
            description: 'إيصال مختصر سريع لطابعات الكاشير يعرض رقم السند والمبلغ والتفقيط والطرف.',
            recommendedPaper: '80mm',
            recommendedOrientation: 'portrait',
        },
    ],
    statement: [
        {
            id: 'tbl_standard_a4',
            domain: 'statement',
            label: 'كشف حساب قياسي عمودي (A4)',
            description: 'ترويسة الشركة، بطاقات الملخص، وجدول الحركات المتسلسل بالأرصدة المتحركة.',
            recommendedPaper: 'A4',
            recommendedOrientation: 'portrait',
        },
        {
            id: 'tbl_wide_landscape',
            domain: 'statement',
            label: 'كشف عريض أفقي للجداول الممتدة (Landscape)',
            description: 'عرض أفقي مريح للأعمدة المتعددة ومنع التفاف الأرقام والبيانات الطويلة.',
            recommendedPaper: 'A4',
            recommendedOrientation: 'landscape',
        },
        {
            id: 'tbl_compact_summary',
            domain: 'statement',
            label: 'نموذج كشف مضغوط متعدد الصفوف',
            description: 'خط وهوامش مضغوطة لاستيعاب أكبر عدد من السطور في كل صفحة مع بقاء الإجماليات واضحة.',
            recommendedPaper: 'A4',
            recommendedOrientation: 'portrait',
        },
    ],
    report: [
        {
            id: 'tbl_wide_landscape',
            domain: 'report',
            label: 'تقرير إداري عريض (A4 Landscape)',
            description: 'مناسب لتقارير الجداول ذات الأعمدة العديدة وميزان المراجعة وتحليل المبيعات.',
            recommendedPaper: 'A4',
            recommendedOrientation: 'landscape',
        },
        {
            id: 'tbl_standard_a4',
            domain: 'report',
            label: 'تقرير رسمي عمودي (A4 Portrait)',
            description: 'تقرير مالي عمودي قياسي بترويسة المنشأة ومؤشرات الأداء والإجماليات الختامية.',
            recommendedPaper: 'A4',
            recommendedOrientation: 'portrait',
        },
        {
            id: 'tbl_compact_summary',
            domain: 'report',
            label: 'تقرير مضغوط عالي الكثافة (A4)',
            description: 'يعرض صفوفاً أكثر في كل صفحة للتقارير الطويلة دون المساس بأي بيانات أو مجاميع.',
            recommendedPaper: 'A4',
            recommendedOrientation: 'landscape',
        },
    ],
    stocktaking: [
        {
            id: 'tbl_standard_a4',
            domain: 'stocktaking',
            label: 'محضر جرد قياسي عمودي (A4)',
            description: 'استمارة جرد وفروقات رسمية بأعمدة واضحة وتوقيعات لجنة الجرد والإدارة.',
            recommendedPaper: 'A4',
            recommendedOrientation: 'portrait',
        },
        {
            id: 'tbl_wide_landscape',
            domain: 'stocktaking',
            label: 'محضر جرد عريض بالتفاصيل المالية (Landscape)',
            description: 'عرض أفقي واسع يوضح الأرصدة الدفترية والفعلية والفروق والأثر المالي بوضوح.',
            recommendedPaper: 'A4',
            recommendedOrientation: 'landscape',
        },
        {
            id: 'tbl_compact_summary',
            domain: 'stocktaking',
            label: 'استمارة جرد ميدانية مكثفة (A4)',
            description: 'تستوعب أكبر عدد من الأصناف لكل ورقة أثناء الجرد الفعلي في المستودع.',
            recommendedPaper: 'A4',
            recommendedOrientation: 'portrait',
        },
    ],
    stock_tx: [
        {
            id: 'tbl_standard_a4',
            domain: 'stock_tx',
            label: 'سند إذن إضافة / صرف رسمي (A4)',
            description: 'سند حركة مخزنية رسمي مع تكلفة الوحدة والإجمالي التقديري وتوقيعات المستودع.',
            recommendedPaper: 'A4',
            recommendedOrientation: 'portrait',
        },
        {
            id: 'tbl_compact_summary',
            domain: 'stock_tx',
            label: 'إذن مخزني مضغوط',
            description: 'تنسيق مدمج لطباعة أذون المخازن متعددة الأصناف.',
            recommendedPaper: 'A5',
            recommendedOrientation: 'portrait',
        },
    ],
    barcode: [
        {
            id: 'brc_single_sticker',
            domain: 'barcode',
            label: 'ملصق باركود مفرد لكل نسخة',
            description: 'ملصق واضح يظهر اسم الصنف والتصنيف ورمز Code 128 الحقيقي والسعر.',
            recommendedPaper: 'A4',
            recommendedOrientation: 'portrait',
        },
        {
            id: 'brc_grid_a4',
            domain: 'barcode',
            label: 'شبكة ملصقات متعددة في الصفحة (A4 - ٢١ ملصقاً)',
            description: 'يوزع عدد النسخ المطلوب تلقائياً على شبكة ملصقات منظمة ٣ × ٧ في ورق A4.',
            recommendedPaper: 'A4',
            recommendedOrientation: 'portrait',
        },
    ],
};

export const DEFAULT_PRINT_SETTINGS: PrintSettingsConfig = {
    defaultPrinterProfileId: 'win_default',
    defaultPaperSize: 'A4',
    defaultOrientation: 'portrait',
    defaultMargins: 'normal',
    defaultCopies: 1,
    showPreviewBeforePrint: true,
    defaultTemplates: {
        invoice: 'inv_classic_a4',
        voucher: 'vch_official_a4',
        statement: 'tbl_standard_a4',
        report: 'tbl_wide_landscape',
        stocktaking: 'tbl_standard_a4',
        stock_tx: 'tbl_standard_a4',
        barcode: 'brc_grid_a4',
    },
    showCompanyBanner: true,
    showReprintBadge: true,
};

export function resolvePrintSettings(settings?: AppSettings): PrintSettingsConfig {
    const raw = settings?.printSettings;
    if (!raw) return DEFAULT_PRINT_SETTINGS;
    return {
        ...DEFAULT_PRINT_SETTINGS,
        ...raw,
        defaultCopies: Math.max(1, Math.min(50, Math.round(Number(raw.defaultCopies) || 1))),
        defaultTemplates: {
            ...DEFAULT_PRINT_SETTINGS.defaultTemplates,
            ...(raw.defaultTemplates || {}),
        },
    };
}

export function getTemplatesForDomain(domain: PrintDomain): PrintTemplateOption[] {
    return PRINT_TEMPLATES_BY_DOMAIN[domain] || PRINT_TEMPLATES_BY_DOMAIN.report;
}

const PRINTER_PROFILES_KEY = 'erp_printer_profiles';
const PRINT_HISTORY_KEY = 'erp_printed_documents';

export function loadPrinterProfiles(): PrinterProfile[] {
    try {
        const parsed = getStoredJson<PrinterProfile[] | null>(PRINTER_PROFILES_KEY, null);
        if (!Array.isArray(parsed) || parsed.length === 0) return DEFAULT_PRINTER_PROFILES;
        return parsed;
    } catch {
        return DEFAULT_PRINTER_PROFILES;
    }
}

export function savePrinterProfiles(profiles: PrinterProfile[]): void {
    setStoredValue(PRINTER_PROFILES_KEY, profiles);
}

export const PAPER_DIMENSIONS_MM: Record<PrintPaperSize, { width: number; height: number; label: string }> = {
    A4: { width: 210, height: 297, label: 'A4 (٢١٠ × ٢٩٧ مم)' },
    A5: { width: 148, height: 210, label: 'A5 (١٤٨ × ٢١٠ مم)' },
    Letter: { width: 215.9, height: 279.4, label: 'Letter (٢١٦ × ٢٧٩ مم)' },
    '80mm': { width: 80, height: 240, label: 'رول حراري ٨٠ مم' },
};

export const MARGIN_PRESETS_MM: Record<PrintMarginsPreset, { mm: number; label: string }> = {
    narrow: { mm: 6, label: 'هوامش ضيقة (٦ مم)' },
    normal: { mm: 12, label: 'هوامش قياسية (١٢ مم)' },
    wide: { mm: 20, label: 'هوامش واسعة (٢٠ مم)' },
};

export function getEffectivePageDimensionsMm(
    paperSize: PrintPaperSize,
    orientation: PrintOrientation
): { widthMm: number; heightMm: number } {
    const base = PAPER_SIZES_SAFE(paperSize);
    if (paperSize === '80mm') {
        return { widthMm: base.width, heightMm: base.height };
    }
    if (orientation === 'landscape') {
        return { widthMm: base.height, heightMm: base.width };
    }
    return { widthMm: base.width, heightMm: base.height };
}

function PAPER_SIZES_SAFE(paperSize: PrintPaperSize) {
    return PAPER_DIMENSIONS_MM[paperSize] || PAPER_DIMENSIONS_MM.A4;
}

export function getEffectiveMarginMm(paperSize: PrintPaperSize, preset: PrintMarginsPreset): number {
    if (paperSize === '80mm') {
        return preset === 'wide' ? 5 : preset === 'normal' ? 4 : 3;
    }
    return MARGIN_PRESETS_MM[preset]?.mm ?? 12;
}

// Convert mm to CSS px at 96dpi
export function mmToPx(mm: number): number {
    return (mm * 96) / 25.4;
}

export interface PrintedDocRecord {
    docKey: string;
    printCount: number;
    lastPrintedAt: string;
    lastPrintedBy: string;
    lastAction: 'print' | 'pdf';
}

export function loadPrintHistoryMap(): Record<string, PrintedDocRecord> {
    try {
        const parsed = getStoredJson<Record<string, PrintedDocRecord> | null>(PRINT_HISTORY_KEY, null);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
        return {};
    }
}

export function savePrintHistoryMap(map: Record<string, PrintedDocRecord>): void {
    setStoredValue(PRINT_HISTORY_KEY, map);
}

export function clearPrintHistory(): void {
    removeStoredValue(PRINT_HISTORY_KEY);
}

export function getDocumentPrintHistory(docKey: string): PrintedDocRecord | null {
    if (!docKey) return null;
    const map = loadPrintHistoryMap();
    return map[docKey] || null;
}

export function hasDocumentBeenPrinted(docKey: string): boolean {
    const rec = getDocumentPrintHistory(docKey);
    return !!rec && rec.printCount > 0;
}

export function resolveActivePrintUser(): User {
    try {
        const users = loadStoredUsers();
        const currentUserId = getStoredString(CURRENT_USER_STORAGE_KEY);
        const savedReportUserId = getStoredString(ACTIVE_REPORT_USER_STORAGE_KEY);
        const targetId = currentUserId || savedReportUserId;
        if (users.length > 0) {
            const match = targetId ? users.find(u => u.id === targetId) : undefined;
            if (match) return match;
            const firstActive = users.find(u => u.isActive !== false);
            return firstActive || users[0];
        }
    } catch {
        // Fallback below
    }
    return { id: 'user_1', name: 'المستخدم الحالي', roleId: 'admin', isActive: true };
}

const DOMAIN_REQUIRED_PERMISSIONS: Record<PrintDomain, Permission[]> = {
    invoice: ['manage_sales'], // checked alongside manage_purchases for purchase invoices
    voucher: ['manage_vouchers'],
    statement: ['view_reports'],
    report: ['view_reports'],
    stocktaking: ['perform_stocktaking'],
    stock_tx: ['manage_transactions'],
    barcode: ['manage_barcode'],
};

export interface PrintPermissionResult {
    allowed: boolean;
    user: User;
    reason?: string;
}

export function checkPrintPermission(
    domain: PrintDomain,
    docKey?: string
): PrintPermissionResult {
    const user = resolveActivePrintUser();
    const roles = loadRoles();

    if (user.isActive === false) {
        appendAuditLog({
            userId: user.id,
            userName: user.name,
            roleId: user.roleId,
            action: 'محاولة طباعة مرفوضة',
            domain: 'الطباعة',
            documentRef: docKey,
            status: 'مرفوض_صلاحيات',
            details: 'الحساب موقوف ولا يُسمح له بطباعة المستندات.',
        });
        return {
            allowed: false,
            user,
            reason: 'هذا الحساب موقوف حالياً ولا يملك صلاحية الطباعة.',
        };
    }

    if (domain === 'invoice') {
        const canInvoice = userHasAnyPermission(user, ['manage_sales', 'manage_purchases'], roles);
        if (!canInvoice) {
            appendAuditLog({
                userId: user.id,
                userName: user.name,
                roleId: user.roleId,
                action: 'محاولة طباعة مرفوضة',
                domain: 'الطباعة',
                documentRef: docKey,
                status: 'مرفوض_صلاحيات',
                details: 'المستخدم لا يملك صلاحية طباعة أو إعادة طباعة الفواتير.',
            });
            return {
                allowed: false,
                user,
                reason: 'غير مصرح للدور الوظيفي الحالي بطباعة الفواتير.',
            };
        }
        return { allowed: true, user };
    }

    const req = DOMAIN_REQUIRED_PERMISSIONS[domain] || ['view_reports'];
    // Allow statement printing if user has sales/purchases/reports/accounts
    const allowed =
        domain === 'statement'
            ? userHasAnyPermission(user, ['view_reports', 'manage_sales', 'manage_purchases', 'manage_accounts'], roles)
            : userHasPermissions(user, req, roles);

    if (!allowed) {
        appendAuditLog({
            userId: user.id,
            userName: user.name,
            roleId: user.roleId,
            action: 'محاولة طباعة مرفوضة',
            domain: 'الطباعة',
            documentRef: docKey,
            status: 'مرفوض_صلاحيات',
            details: `تم رفض طباعة مستند (${domain}) لعدم توفر الصلاحية المطلوبة.`,
        });
        return {
            allowed: false,
            user,
            reason: 'صلاحيات الدور الوظيفي الحالي لا تسمح بطباعة هذا النوع من المستندات.',
        };
    }

    return { allowed: true, user };
}

/**
 * Pure read-only print audit logger.
 * Updates only print history metadata and audit logs — NEVER modifies invoices, vouchers, stock, or journal entries.
 */
export function recordPrintExecution(params: {
    docKey: string;
    docTitle: string;
    domain: PrintDomain;
    actionType: 'print' | 'pdf';
    templateId: PrintTemplateId;
    printerName: string;
    copies: number;
    user: User;
}): PrintedDocRecord {
    const map = loadPrintHistoryMap();
    const prev = map[params.docKey];
    const isReprint = !!prev && prev.printCount > 0;
    const nextRecord: PrintedDocRecord = {
        docKey: params.docKey,
        printCount: (prev?.printCount || 0) + 1,
        lastPrintedAt: new Date().toISOString(),
        lastPrintedBy: params.user.name,
        lastAction: params.actionType,
    };
    map[params.docKey] = nextRecord;
    setStoredValue(PRINT_HISTORY_KEY, map);

    appendAuditLog({
        userId: params.user.id,
        userName: params.user.name,
        roleId: params.user.roleId,
        action:
            params.actionType === 'pdf'
                ? 'تصدير مستند PDF'
                : isReprint
                ? 'إعادة طباعة مستند'
                : 'طباعة مستند',
        domain: 'منظومة الطباعة',
        documentRef: params.docKey,
        status: 'نجاح',
        details: `${params.docTitle} · القالب: ${params.templateId} · الطابعة: ${params.printerName} · النسخ: ${toArabicDigits(params.copies)}`,
    });

    return nextRecord;
}

export interface ExecutePrintParams {
    sourceContainer: HTMLElement | null;
    paperSize: PrintPaperSize;
    orientation: PrintOrientation;
    copies: number;
    documentTitle?: string;
}

export interface ExecutePrintResult {
    ok: boolean;
    error?: string;
}

async function waitForImagesReady(container: HTMLElement, timeoutMs = 1500): Promise<void> {
    const imgs = Array.from(container.querySelectorAll('img')) as HTMLImageElement[];
    if (imgs.length === 0) return;

    const loadPromises = imgs.map(
        img =>
            new Promise<void>(resolve => {
                if (img.complete && img.naturalWidth > 0) {
                    if (typeof img.decode === 'function') {
                        img.decode().then(() => resolve()).catch(() => resolve());
                    } else {
                        resolve();
                    }
                    return;
                }
                const done = () => resolve();
                img.addEventListener('load', done, { once: true });
                img.addEventListener('error', done, { once: true });
            })
    );

    await Promise.race([
        Promise.all(loadPromises).then(() => undefined),
        new Promise<void>(resolve => setTimeout(resolve, timeoutMs)),
    ]);
}

/**
 * Reliable DOM-portal isolated print executor:
 * - Zero window.open() popups
 * - Injects dynamic @page geometry so Windows Printer & Microsoft Print to PDF match Preview
 * - Repeats pages cleanly for N copies without adding trailing blank pages
 */
export async function executeIsolatedPrint(params: ExecutePrintParams): Promise<ExecutePrintResult> {
    const { sourceContainer, paperSize, orientation, copies, documentTitle } = params;
    if (!sourceContainer) {
        return {
            ok: false,
            error: 'لا توجد محتويات جاهزة للطباعة حالياً.',
        };
    }

    const pageNodes = Array.from(sourceContainer.querySelectorAll('[data-print-page="true"]')) as HTMLElement[];
    if (pageNodes.length === 0) {
        return {
            ok: false,
            error: 'تعذر تجهيز صفحات الطباعة — يرجى التحقق من بيانات المستند.',
        };
    }

    let portal = document.getElementById('erp-print-portal');
    if (!portal) {
        portal = document.createElement('div');
        portal.id = 'erp-print-portal';
        portal.className = 'hidden';
        portal.setAttribute('dir', 'rtl');
        document.body.appendChild(portal);
    }

    const safeCopies = Math.max(1, Math.min(50, Math.round(copies || 1)));
    portal.innerHTML = '';

    for (let copyIdx = 0; copyIdx < safeCopies; copyIdx++) {
        for (const pageEl of pageNodes) {
            const clone = pageEl.cloneNode(true) as HTMLElement;
            // Remove screen transform scaling inside printed portal
            clone.style.transform = 'none';
            clone.style.margin = '0';
            clone.style.boxShadow = 'none';
            clone.classList.add('erp-print-page');
            portal.appendChild(clone);
        }
    }

    // Dynamic @page stylesheet matching paper geometry exactly
    let pageStyleEl = document.getElementById('erp-dynamic-page-style') as HTMLStyleElement | null;
    if (!pageStyleEl) {
        pageStyleEl = document.createElement('style');
        pageStyleEl.id = 'erp-dynamic-page-style';
        document.head.appendChild(pageStyleEl);
    }

    const { widthMm, heightMm } = getEffectivePageDimensionsMm(paperSize, orientation);
    const cssPageSize =
        paperSize === '80mm'
            ? `${widthMm}mm auto`
            : `${paperSize} ${orientation}`;

    pageStyleEl.textContent = `
        @page {
            size: ${cssPageSize};
            margin: 0;
        }
        @media print {
            .erp-print-page {
                width: ${widthMm}mm !important;
                min-height: ${paperSize === '80mm' ? 'auto' : `${Math.max(50, heightMm - 0.6)}mm`} !important;
            }
        }
    `;

    const prevTitle = document.title;
    if (documentTitle) {
        document.title = documentTitle;
    }

    document.body.classList.add('erp-printing-active');

    const cleanup = () => {
        document.body.classList.remove('erp-printing-active');
        if (portal) portal.innerHTML = '';
        if (documentTitle) document.title = prevTitle;
        window.removeEventListener('afterprint', cleanup);
    };

    window.addEventListener('afterprint', cleanup);

    try {
        await waitForImagesReady(portal);
        // Wait 2 animation frames so cloned DOM, SVGs, and @page rules commit cleanly before print dialog
        await new Promise<void>(resolve =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        );

        if (typeof window.print !== 'function') {
            cleanup();
            return {
                ok: false,
                error: 'المتصفح أو بيئة التشغيل الحالية لا تدعم أمر الطباعة المباشر. يمكنك استخدام زر «تصدير PDF».',
            };
        }

        window.print();

        // Safety cleanup in case afterprint does not fire in sandboxed environments
        setTimeout(() => {
            if (document.body.classList.contains('erp-printing-active')) {
                cleanup();
            }
        }, 2500);

        return { ok: true };
    } catch (err) {
        cleanup();
        const msg = err instanceof Error ? err.message : '';
        return {
            ok: false,
            error: `تعذر فتح نافذة الطباعة (${msg || 'خطأ في الاتصال بخدمة الطباعة'}). جرب تصدير المستند بصيغة PDF أو التحقق من إعدادات الطابعة على Windows.`,
        };
    }
}

export interface ExportPdfParams {
    sourceContainer: HTMLElement | null;
    paperSize: PrintPaperSize;
    orientation: PrintOrientation;
    filename: string;
}

export interface ExportPdfResult {
    ok: boolean;
    error?: string;
}

/**
 * Generates an actual downloadable multi-page PDF matching the WYSIWYG Print Preview pixel-for-pixel.
 */
export async function exportPagesToPdf(params: ExportPdfParams): Promise<ExportPdfResult> {
    const { sourceContainer, paperSize, orientation, filename } = params;
    if (!sourceContainer) {
        return { ok: false, error: 'لا توجد صفحات جاهزة للتصدير.' };
    }

    const pageNodes = Array.from(sourceContainer.querySelectorAll('[data-print-page="true"]')) as HTMLElement[];
    if (pageNodes.length === 0) {
        return { ok: false, error: 'لا توجد صفحات متاحة داخل المعاينة.' };
    }

    try {
        const [{ default: html2canvas }, { jsPDF }] = await Promise.all([
            import('html2canvas'),
            import('jspdf'),
        ]);
        await waitForImagesReady(sourceContainer);
        const { widthMm, heightMm } = getEffectivePageDimensionsMm(paperSize, orientation);
        const firstNode = pageNodes[0];
        const firstRollHeightMm =
            paperSize === '80mm'
                ? Math.max(90, Math.round((firstNode.scrollHeight / Math.max(1, firstNode.scrollWidth)) * widthMm))
                : heightMm;

        const pdf = new jsPDF({
            orientation: paperSize === '80mm' ? 'portrait' : orientation,
            unit: 'mm',
            format: paperSize === '80mm' ? [widthMm, firstRollHeightMm] : [widthMm, heightMm],
            compress: true,
        });

        for (let idx = 0; idx < pageNodes.length; idx++) {
            const pageEl = pageNodes[idx];
            const canvas = await html2canvas(pageEl, {
                scale: 2,
                useCORS: true,
                allowTaint: false,
                backgroundColor: '#ffffff',
                logging: false,
                windowWidth: pageEl.scrollWidth,
                windowHeight: pageEl.scrollHeight,
            });

            const imgData = canvas.toDataURL('image/png');
            const targetW = widthMm;
            const targetH =
                paperSize === '80mm'
                    ? Math.max(80, Math.round((canvas.height / Math.max(1, canvas.width)) * widthMm))
                    : heightMm;

            if (idx > 0) {
                pdf.addPage([targetW, targetH], paperSize === '80mm' ? 'portrait' : orientation);
            }

            // Fit height proportionally to avoid stretching
            const ratioH = (canvas.height * targetW) / Math.max(1, canvas.width);
            const drawH = paperSize === '80mm' ? targetH : Math.min(targetH, ratioH);
            pdf.addImage(imgData, 'PNG', 0, 0, targetW, drawH, undefined, 'FAST');
        }

        const safeName = (filename || 'document')
            .replace(/[\\/:*?"<>|]/g, '_')
            .trim();
        pdf.save(`${safeName}.pdf`);
        return { ok: true };
    } catch (err) {
        const detail = err instanceof Error ? err.message : '';
        return {
            ok: false,
            error: `تعذر توليد ملف PDF مباشرة (${detail || 'قد يحتوي المستند على صورة خارجية محمية'}). يمكنك استخدام «طباعة» ثم اختيار Microsoft Print to PDF.`,
        };
    }
}
