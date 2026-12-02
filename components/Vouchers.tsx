import React, { useMemo, useState } from 'react';
import type {
    Account,
    AppSettings,
    CheckInstallment,
    CheckStatus,
    Customer,
    JournalEntry,
    PurchaseInvoice,
    SalesInvoice,
    Supplier,
    Voucher,
    VoucherType,
} from '../types.ts';
import Modal, { ConfirmModal } from './ui/Modal.tsx';
import ArabicNumberInput from './ui/ArabicNumberInput.tsx';
import PrintPreviewModal from './ui/PrintPreviewModal.tsx';
import type { VoucherPrintPayload } from './print/PrintableDocuments.tsx';
import { resolvePrintSettings } from '../utils/printService.ts';
import { computeAutoInvoiceJournalEntries } from '../utils/erpIntegrity.ts';
import { exportTableToXlsx } from '../utils/excelExport.ts';
import {
    formatArabicAmount,
    formatArabicNumber,
    formatArabicPercent,
    toArabicDigits,
} from '../utils/arabicNumbers.ts';
import { requestOpenReport } from '../utils/reportsCatalog.ts';
import {
    ArrowDownTrayIcon,
    ArrowPathIcon,
    ArrowsRightLeftIcon,
    ArrowUpTrayIcon,
    BanknotesIcon,
    ChartBarIcon,
    CheckCircleIcon,
    EyeIcon,
    MagnifyingGlassIcon,
    PencilIcon,
    PlusIcon,
    PrinterIcon,
    TrashIcon,
} from './icons/Icons.tsx';

interface VouchersProps {
    vouchers: Voucher[];
    setVouchers: React.Dispatch<React.SetStateAction<Voucher[]>>;
    customers: Customer[];
    suppliers: Supplier[];
    salesInvoices: SalesInvoice[];
    setSalesInvoices: React.Dispatch<React.SetStateAction<SalesInvoice[]>>;
    purchaseInvoices: PurchaseInvoice[];
    setPurchaseInvoices: React.Dispatch<React.SetStateAction<PurchaseInvoice[]>>;
    accounts: Account[];
    journalEntries: JournalEntry[];
    setJournalEntries: React.Dispatch<React.SetStateAction<JournalEntry[]>>;
    currencySymbol?: string;
    companyName?: string;
    taxNumber?: string;
    settings?: AppSettings;
    currentUserName?: string;
}

type VouchersTab = 'vouchers' | 'checks' | 'treasury';
type CheckSubFilter = 'all' | 'due_attention' | 'incoming' | 'outgoing' | 'open' | 'completed' | 'bounced';

const VOUCHER_TYPES: VoucherType[] = [
    'دفعة عميل',
    'دفعة مورد',
    'قبض نقدي',
    'صرف نقدي',
    'قبض شيك',
    'صرف شيك',
    'سند تحويل',
    'تحويل نقدي',
    'سند مصروفات',
];

const VOUCHER_TYPE_GROUPS: { label: string; types: VoucherType[] }[] = [
    { label: 'المقبوضات والعملاء', types: ['دفعة عميل', 'قبض نقدي'] },
    { label: 'المدفوعات والمصروفات', types: ['دفعة مورد', 'صرف نقدي', 'سند مصروفات'] },
    { label: 'حافظة الشيكات', types: ['قبض شيك', 'صرف شيك'] },
    { label: 'التحويلات المالية', types: ['تحويل نقدي', 'سند تحويل'] },
];

const EXPENSE_CATEGORIES = [
    'إيجار ومرافق (كهرباء / مياه / إنترنت)',
    'أجور ورواتب ومكافآت',
    'نقل وشحن وتوصيل',
    'صيانة وتشغيل ومستلزمات',
    'دعاية وتسويق وإعلان',
    'مصروفات إدارية وضيافة',
    'رسوم وضرائب وتأمينات',
    'مصروفات تشغيلية أخرى',
];

const VOUCHER_PREFIX: Record<VoucherType, string> = {
    'دفعة عميل': 'CUS-PAY',
    'دفعة مورد': 'SUP-PAY',
    'قبض نقدي': 'CRV',
    'صرف نقدي': 'CPV',
    'قبض شيك': 'CHQ-IN',
    'صرف شيك': 'CHQ-OUT',
    'سند تحويل': 'TRF',
    'تحويل نقدي': 'CSH-TRF',
    'سند مصروفات': 'EXP',
};

function round2(n: number): number {
    return Math.round((n + Number.EPSILON) * 100) / 100;
}

function formatAmount(n: number): string {
    return formatArabicAmount(n);
}

function formatNum(n: number): string {
    return formatArabicNumber(n);
}

function addDaysToTodayIso(days: number): string {
    const d = new Date();
    d.setDate(d.getDate() + days);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
}

function diffDaysFromToday(targetIsoDate: string): number {
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const target = new Date(`${targetIsoDate.slice(0, 10)}T00:00:00`).getTime();
    if (Number.isNaN(target)) return 0;
    return Math.round((target - todayStart) / (1000 * 60 * 60 * 24));
}

function getNextVoucherNumber(type: VoucherType, vouchers: Voucher[]): string {
    const prefix = VOUCHER_PREFIX[type];
    const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`^${escaped}-(\\d+)$`);
    let maxNum = 1000;
    for (const v of vouchers) {
        const match = v.voucherNumber.trim().match(regex);
        if (match) {
            const parsed = parseInt(match[1], 10);
            if (!Number.isNaN(parsed) && parsed > maxNum) {
                maxNum = parsed;
            }
        }
    }
    return `${prefix}-${maxNum + 1}`;
}

function getNextJournalId(entries: JournalEntry[]): string {
    let maxNum = 0;
    for (const entry of entries) {
        const match = entry.id.match(/^JE-(\d+)$/);
        if (match) {
            const num = parseInt(match[1], 10);
            if (!Number.isNaN(num) && num > maxNum) maxNum = num;
        }
    }
    return `JE-${String(maxNum + 1).padStart(4, '0')}`;
}

function isReceiptSide(type: VoucherType): boolean {
    return type === 'دفعة عميل' || type === 'قبض نقدي' || type === 'قبض شيك';
}

function isDisbursementSide(type: VoucherType): boolean {
    return type === 'دفعة مورد' || type === 'صرف نقدي' || type === 'صرف شيك' || type === 'سند مصروفات';
}

function isTransferSide(type: VoucherType): boolean {
    return type === 'سند تحويل' || type === 'تحويل نقدي';
}

function isCheckType(type: VoucherType): boolean {
    return type === 'قبض شيك' || type === 'صرف شيك';
}

function getCheckSettled(v: Voucher): number {
    const installmentsSum = (v.checkInstallments ?? []).reduce((s, i) => s + (Number(i.amount) || 0), 0);
    return round2(v.settledAmount ?? installmentsSum);
}

function typeToneClass(type: VoucherType): string {
    if (isReceiptSide(type)) return 'text-emerald-400';
    if (isTransferSide(type)) return 'text-indigo-300';
    if (type === 'سند مصروفات') return 'text-amber-400';
    return 'text-rose-400';
}

function checkStatusTone(status?: CheckStatus): string {
    switch (status) {
        case 'محصّل بالكامل':
        case 'مسدد بالكامل':
            return 'text-emerald-400';
        case 'محصّل جزئياً':
        case 'مسدد جزئياً':
            return 'text-amber-400';
        case 'مرتد':
            return 'text-red-400';
        default:
            return 'text-indigo-300';
    }
}

function isSafeImageSrc(src: string | undefined): boolean {
    if (!src) return false;
    const trimmed = src.trim();
    return (
        trimmed.startsWith('data:image/') ||
        trimmed.startsWith('https://') ||
        trimmed.startsWith('http://') ||
        trimmed.startsWith('/')
    );
}

async function compressCheckImageFile(file: File): Promise<string> {
    if (!file.type.startsWith('image/')) {
        throw new Error('يرجى اختيار ملف صورة صالح (JPG, PNG, WEBP).');
    }
    if (file.size > 15 * 1024 * 1024) {
        throw new Error('حجم الصورة كبير جداً؛ الحد الأقصى للملف قبل الضغط هو ١٥ ميجابايت.');
    }

    const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('تعذر قراءة ملف الصورة.'));
        reader.readAsDataURL(file);
    });

    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('تعذر معالجة ملف الصورة المحدد.'));
        el.src = dataUrl;
    });

    const maxW = 1400;
    const maxH = 950;
    let width = img.naturalWidth || img.width;
    let height = img.naturalHeight || img.height;

    if (width > maxW || height > maxH) {
        const ratio = Math.min(maxW / width, maxH / height);
        width = Math.max(1, Math.round(width * ratio));
        height = Math.max(1, Math.round(height * ratio));
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return dataUrl;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    return canvas.toDataURL('image/jpeg', 0.78);
}

// Convert numeric amount to formal Arabic currency wording (التفقيط)
function integerUnder1000ToArabic(n: number): string {
    const ones = ['', 'واحد', 'اثنان', 'ثلاثة', 'أربعة', 'خمسة', 'ستة', 'سبعة', 'ثمانية', 'تسعة'];
    const teens = [
        'عشرة',
        'أحد عشر',
        'اثنا عشر',
        'ثلاثة عشر',
        'أربعة عشر',
        'خمسة عشر',
        'ستة عشر',
        'سبعة عشر',
        'ثمانية عشر',
        'تسعة عشر',
    ];
    const tens = ['', '', 'عشرون', 'ثلاثون', 'أربعون', 'خمسون', 'ستون', 'سبعون', 'ثمانون', 'تسعون'];
    const hundreds = [
        '',
        'مائة',
        'مائتان',
        'ثلاثمائة',
        'أربعمائة',
        'خمسمائة',
        'ستمائة',
        'سبعمائة',
        'ثمانمائة',
        'تسعمائة',
    ];

    const parts: string[] = [];
    const h = Math.floor(n / 100);
    const rem = n % 100;
    if (h > 0) parts.push(hundreds[h]);

    if (rem > 0) {
        if (rem < 10) {
            parts.push(ones[rem]);
        } else if (rem < 20) {
            parts.push(teens[rem - 10]);
        } else {
            const u = rem % 10;
            const t = Math.floor(rem / 10);
            if (u > 0) parts.push(`${ones[u]} و${tens[t]}`);
            else parts.push(tens[t]);
        }
    }
    return parts.join(' و');
}

function integerToArabicWords(num: number): string {
    if (num === 0) return 'صفر';
    const billions = Math.floor(num / 1_000_000_000);
    const millions = Math.floor((num % 1_000_000_000) / 1_000_000);
    const thousands = Math.floor((num % 1_000_000) / 1_000);
    const rest = num % 1_000;

    const parts: string[] = [];

    if (billions > 0) {
        if (billions === 1) parts.push('مليار');
        else if (billions === 2) parts.push('ملياران');
        else if (billions <= 10) parts.push(`${integerUnder1000ToArabic(billions)} مليارات`);
        else parts.push(`${integerUnder1000ToArabic(billions)} مليار`);
    }

    if (millions > 0) {
        if (millions === 1) parts.push('مليون');
        else if (millions === 2) parts.push('مليونان');
        else if (millions <= 10) parts.push(`${integerUnder1000ToArabic(millions)} ملايين`);
        else parts.push(`${integerUnder1000ToArabic(millions)} مليون`);
    }

    if (thousands > 0) {
        if (thousands === 1) parts.push('ألف');
        else if (thousands === 2) parts.push('ألفان');
        else if (thousands <= 10) parts.push(`${integerUnder1000ToArabic(thousands)} آلاف`);
        else parts.push(`${integerUnder1000ToArabic(thousands)} ألف`);
    }

    if (rest > 0) {
        parts.push(integerUnder1000ToArabic(rest));
    }

    return parts.join(' و');
}

function amountToArabicWords(amount: number, currencySymbol: string): string {
    const clean = round2(Math.max(0, amount));
    const whole = Math.floor(clean);
    const fraction = Math.round((clean - whole) * 100);

    let mainUnit = currencySymbol;
    let subUnit = 'قرش';
    if (currencySymbol === 'ج.م') {
        mainUnit = whole >= 3 && whole <= 10 ? 'جنيهات مصرية' : 'جنيه مصري';
        subUnit = fraction >= 3 && fraction <= 10 ? 'قروش' : 'قرش';
    } else if (currencySymbol === 'ر.س') {
        mainUnit = whole >= 3 && whole <= 10 ? 'ريالات سعودية' : 'ريال سعودي';
        subUnit = fraction >= 3 && fraction <= 10 ? 'هللات' : 'هللة';
    } else if (currencySymbol === 'د.إ') {
        mainUnit = whole >= 3 && whole <= 10 ? 'دراهم إماراتية' : 'درهم إماراتي';
        subUnit = 'فلس';
    } else if (currencySymbol === '$') {
        mainUnit = 'دولار أمريكي';
        subUnit = 'سنت';
    } else if (currencySymbol === '€') {
        mainUnit = 'يورو';
        subUnit = 'سنت';
    }

    const wholeWords = `${integerToArabicWords(whole)} ${mainUnit}`;
    if (fraction > 0) {
        return `فقط ${wholeWords} و${integerToArabicWords(fraction)} ${subUnit} لا غير`;
    }
    return `فقط ${wholeWords} لا غير`;
}

const Vouchers: React.FC<VouchersProps> = ({
    vouchers,
    setVouchers,
    customers,
    suppliers,
    salesInvoices,
    setSalesInvoices,
    purchaseInvoices,
    setPurchaseInvoices,
    accounts,
    journalEntries,
    setJournalEntries,
    currencySymbol = 'ج.م',
    companyName = 'شركة النظم المتقدمة لإدارة المخازن',
    taxNumber = '',
    settings,
    currentUserName,
}) => {
    const [activeTab, setActiveTab] = useState<VouchersTab>('vouchers');
    const [statusBanner, setStatusBanner] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);
    const [printStudioState, setPrintStudioState] = useState<{ open: boolean; autoPrint: boolean }>({
        open: false,
        autoPrint: false,
    });

    // Tab 1 Filters
    const [searchTerm, setSearchTerm] = useState('');
    const [typeFilter, setTypeFilter] = useState<'all' | VoucherType>('all');
    const [methodFilter, setMethodFilter] = useState<'all' | 'نقدي' | 'شيك' | 'تحويل بنكي'>('all');
    const [dateFrom, setDateFrom] = useState('');
    const [dateTo, setDateTo] = useState('');

    // Tab 2 Checks Filter & Expand
    const [checkFilter, setCheckFilter] = useState<CheckSubFilter>('all');
    const [checkSearch, setCheckSearch] = useState('');
    const [expandedCheckId, setExpandedCheckId] = useState<string | null>(null);

    // Issue / Edit Voucher Modal State
    const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
    const [editingVoucher, setEditingVoucher] = useState<Voucher | null>(null);
    const [formType, setFormType] = useState<VoucherType>('قبض نقدي');
    const [formNumber, setFormNumber] = useState('');
    const [formDate, setFormDate] = useState(() => new Date().toISOString().split('T')[0]);
    const [formAmount, setFormAmount] = useState('');
    const [formMethod, setFormMethod] = useState<'نقدي' | 'شيك' | 'تحويل بنكي'>('نقدي');
    const [formCustomerId, setFormCustomerId] = useState('');
    const [formSupplierId, setFormSupplierId] = useState('');
    const [formPartyName, setFormPartyName] = useState('');
    const [formLinkedInvoiceId, setFormLinkedInvoiceId] = useState('');
    const [formExpenseCategory, setFormExpenseCategory] = useState(EXPENSE_CATEGORIES[0]);
    const [formFromAccountId, setFormFromAccountId] = useState('');
    const [formToAccountId, setFormToAccountId] = useState('');
    const [formCheckNumber, setFormCheckNumber] = useState('');
    const [formBankName, setFormBankName] = useState('');
    const [formDueDate, setFormDueDate] = useState(() => new Date().toISOString().split('T')[0]);
    const [formInitialPaidOnCheck, setFormInitialPaidOnCheck] = useState('0');
    const [formCheckImageUrl, setFormCheckImageUrl] = useState('');
    const [formCheckImageName, setFormCheckImageName] = useState('');
    const [formCheckImageBroken, setFormCheckImageBroken] = useState(false);
    const [isCreateDropActive, setIsCreateDropActive] = useState(false);
    const [isCompressingImage, setIsCompressingImage] = useState(false);
    const [formPerformedBy, setFormPerformedBy] = useState('');
    const [formNotes, setFormNotes] = useState('');
    const [formPostJournal, setFormPostJournal] = useState(true);
    const [formError, setFormError] = useState('');

    // Check Installment Collection / Settlement Modal State
    const [installmentTarget, setInstallmentTarget] = useState<Voucher | null>(null);
    const [instDate, setInstDate] = useState(() => new Date().toISOString().split('T')[0]);
    const [instAmount, setInstAmount] = useState('');
    const [instMethod, setInstMethod] = useState<'نقدي' | 'تحويل بنكي' | 'شيك بديل'>('تحويل بنكي');
    const [instAccountId, setInstAccountId] = useState('');
    const [instReference, setInstReference] = useState('');
    const [instNotes, setInstNotes] = useState('');
    const [instError, setInstError] = useState('');
    const [instImgBroken, setInstImgBroken] = useState(false);

    // Preview, Check Image Audit, Bounce Confirm, Reopen Confirm, Delete Voucher, Delete Installment Confirm
    const [viewingVoucher, setViewingVoucher] = useState<Voucher | null>(null);
    const [viewingImageBroken, setViewingImageBroken] = useState(false);
    const [reviewingCheckVoucher, setReviewingCheckVoucher] = useState<Voucher | null>(null);
    const [reviewUrlDraft, setReviewUrlDraft] = useState('');
    const [reviewImageBroken, setReviewImageBroken] = useState(false);
    const [reviewImageError, setReviewImageError] = useState('');
    const [reviewZoomed, setReviewZoomed] = useState(false);
    const [isReviewDropActive, setIsReviewDropActive] = useState(false);
    const [bouncingCheck, setBouncingCheck] = useState<Voucher | null>(null);
    const [deletingVoucher, setDeletingVoucher] = useState<Voucher | null>(null);
    const [deletingInstallment, setDeletingInstallment] = useState<{ voucher: Voucher; inst: CheckInstallment } | null>(
        null
    );

    const showBanner = (type: 'success' | 'error' | 'info', text: string) => {
        setStatusBanner({ type, text });
        setTimeout(() => {
            setStatusBanner(prev => (prev?.text === text ? null : prev));
        }, 5000);
    };

    // Account lookups
    const accountMap = useMemo(() => new Map(accounts.map(a => [a.id, a])), [accounts]);
    const customerMap = useMemo(() => new Map(customers.map(c => [c.id, c])), [customers]);
    const supplierMap = useMemo(() => new Map(suppliers.map(s => [s.id, s])), [suppliers]);

    const cashAccountId = useMemo(
        () => accounts.find(a => a.code === '1101' || a.name.includes('الصندوق'))?.id || accounts[0]?.id || '',
        [accounts]
    );
    const bankAccountId = useMemo(
        () => accounts.find(a => a.code === '1102' || a.name.includes('البنك'))?.id || cashAccountId,
        [accounts, cashAccountId]
    );
    const customersAccountId = useMemo(
        () => accounts.find(a => a.code === '1104' || a.name.includes('العملاء'))?.id || accounts[0]?.id || '',
        [accounts]
    );
    const suppliersAccountId = useMemo(
        () => accounts.find(a => a.code === '2101' || a.name.includes('الموردون'))?.id || accounts[0]?.id || '',
        [accounts]
    );
    const defaultExpenseAccountId = useMemo(
        () => accounts.find(a => a.code === '5201' || a.type === 'مصروف')?.id || accounts[0]?.id || '',
        [accounts]
    );
    const payrollExpenseAccountId = useMemo(
        () => accounts.find(a => a.code === '5203' || a.name.includes('الأجور'))?.id || defaultExpenseAccountId,
        [accounts, defaultExpenseAccountId]
    );

    const treasuryAccounts = useMemo(
        () =>
            accounts.filter(
                a =>
                    a.type === 'أصل' &&
                    (a.code === '1101' ||
                        a.code === '1102' ||
                        a.name.includes('صندوق') ||
                        a.name.includes('خزينة') ||
                        a.name.includes('بنك'))
            ),
        [accounts]
    );

    // Unpaid Sales & Purchase Invoices (include currently edited voucher's linked invoice even if already paid)
    const openSalesInvoices = useMemo(
        () =>
            salesInvoices
                .map(inv => {
                    const paid = inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0);
                    return { inv, remaining: round2(Math.max(0, inv.total - paid)) };
                })
                .filter(
                    x =>
                        x.remaining > 0.01 ||
                        (editingVoucher?.linkedInvoiceId && x.inv.id === editingVoucher.linkedInvoiceId)
                ),
        [salesInvoices, editingVoucher]
    );

    const openPurchaseInvoices = useMemo(
        () =>
            purchaseInvoices
                .map(inv => {
                    const paid = inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0);
                    return { inv, remaining: round2(Math.max(0, inv.total - paid)) };
                })
                .filter(
                    x =>
                        x.remaining > 0.01 ||
                        (editingVoucher?.linkedInvoiceId && x.inv.id === editingVoucher.linkedInvoiceId)
                ),
        [purchaseInvoices, editingVoucher]
    );

    // Resolve default accounts & payment method whenever voucher type changes
    const applyDefaultsForType = (nextType: VoucherType, methodOverride?: 'نقدي' | 'شيك' | 'تحويل بنكي') => {
        const nextMethod: 'نقدي' | 'شيك' | 'تحويل بنكي' =
            methodOverride ||
            (nextType === 'قبض شيك' || nextType === 'صرف شيك'
                ? 'شيك'
                : nextType === 'سند تحويل'
                ? 'تحويل بنكي'
                : 'نقدي');

        setFormType(nextType);
        if (!editingVoucher) {
            setFormNumber(getNextVoucherNumber(nextType, vouchers));
        }
        setFormMethod(nextMethod);
        setFormLinkedInvoiceId('');
        setFormCustomerId('');
        setFormSupplierId('');
        setFormPartyName('');
        setFormError('');
        setFormInitialPaidOnCheck('0');

        const treasury = nextMethod === 'نقدي' ? cashAccountId : bankAccountId;

        switch (nextType) {
            case 'دفعة عميل':
            case 'قبض نقدي':
                setFormFromAccountId(customersAccountId);
                setFormToAccountId(treasury);
                break;
            case 'قبض شيك':
                setFormFromAccountId(customersAccountId);
                setFormToAccountId(bankAccountId);
                break;
            case 'دفعة مورد':
            case 'صرف نقدي':
                setFormFromAccountId(treasury);
                setFormToAccountId(suppliersAccountId);
                break;
            case 'صرف شيك':
                setFormFromAccountId(bankAccountId);
                setFormToAccountId(suppliersAccountId);
                break;
            case 'سند مصروفات':
                setFormFromAccountId(treasury);
                setFormToAccountId(defaultExpenseAccountId);
                break;
            case 'تحويل نقدي':
                setFormFromAccountId(cashAccountId);
                setFormToAccountId(bankAccountId !== cashAccountId ? bankAccountId : accounts[1]?.id || cashAccountId);
                break;
            case 'سند تحويل':
                setFormFromAccountId(bankAccountId);
                setFormToAccountId(cashAccountId !== bankAccountId ? cashAccountId : accounts[0]?.id || bankAccountId);
                break;
        }
    };

    const openCreateModal = (presetType: VoucherType = 'قبض نقدي') => {
        setEditingVoucher(null);
        setFormDate(new Date().toISOString().split('T')[0]);
        setFormDueDate(new Date().toISOString().split('T')[0]);
        setFormAmount('');
        setFormCheckNumber('');
        setFormBankName('');
        setFormCheckImageUrl('');
        setFormCheckImageName('');
        setFormCheckImageBroken(false);
        setIsCreateDropActive(false);
        setFormPerformedBy(currentUserName || '');
        setFormNotes('');
        setFormExpenseCategory(EXPENSE_CATEGORIES[0]);
        setFormPostJournal(true);
        applyDefaultsForType(presetType);
        setIsCreateModalOpen(true);
    };

    const openEditModal = (v: Voucher) => {
        setEditingVoucher(v);
        setFormType(v.type);
        setFormNumber(v.voucherNumber);
        setFormDate(v.date);
        setFormAmount(String(v.amount));
        setFormMethod(v.paymentMethod);
        setFormCustomerId(v.customerId || '');
        setFormSupplierId(v.supplierId || '');
        setFormPartyName(v.partyName || '');
        setFormLinkedInvoiceId(v.linkedInvoiceId || '');
        setFormExpenseCategory(v.expenseCategory || EXPENSE_CATEGORIES[0]);
        setFormFromAccountId(v.fromAccountId || '');
        setFormToAccountId(v.toAccountId || '');
        setFormCheckNumber(v.checkNumber || '');
        setFormBankName(v.bankName || '');
        setFormDueDate(v.dueDate || v.date);
        setFormInitialPaidOnCheck(String(getCheckSettled(v)));
        setFormCheckImageUrl(v.checkImageUrl || '');
        setFormCheckImageName(v.checkImageName || '');
        setFormCheckImageBroken(false);
        setIsCreateDropActive(false);
        setFormPerformedBy(v.performedBy || '');
        setFormNotes(v.notes || '');
        setFormPostJournal(Boolean(v.journalEntryId) || !isCheckType(v.type));
        setFormError('');
        setIsCreateModalOpen(true);
    };

    const processCreateCheckImageFile = async (file: File) => {
        setFormError('');
        setIsCompressingImage(true);
        try {
            const compressed = await compressCheckImageFile(file);
            setFormCheckImageUrl(compressed);
            setFormCheckImageName(file.name);
            setFormCheckImageBroken(false);
        } catch (err: unknown) {
            setFormError((err as Error)?.message || 'تعذر رفع صورة الشيك.');
        } finally {
            setIsCompressingImage(false);
        }
    };

    const handleCreateCheckFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        await processCreateCheckImageFile(file);
    };

    const handleCreateCheckDrop = async (e: React.DragEvent<HTMLDivElement>) => {
        e.preventDefault();
        setIsCreateDropActive(false);
        const file = e.dataTransfer.files?.[0];
        if (file) await processCreateCheckImageFile(file);
    };

    const openCheckImageReview = (v: Voucher) => {
        setReviewingCheckVoucher(v);
        setReviewUrlDraft(v.checkImageUrl && !v.checkImageUrl.startsWith('data:') ? v.checkImageUrl : '');
        setReviewImageBroken(false);
        setReviewImageError('');
        setReviewZoomed(false);
        setIsReviewDropActive(false);
    };

    const updateCheckVoucherImage = (voucherId: string, nextUrl: string | undefined, nextName?: string) => {
        setVouchers(prev =>
            prev.map(v =>
                v.id === voucherId
                    ? { ...v, checkImageUrl: nextUrl, checkImageName: nextUrl ? nextName : undefined }
                    : v
            )
        );
        setReviewingCheckVoucher(prev =>
            prev && prev.id === voucherId
                ? { ...prev, checkImageUrl: nextUrl, checkImageName: nextUrl ? nextName : undefined }
                : prev
        );
        setViewingVoucher(prev =>
            prev && prev.id === voucherId
                ? { ...prev, checkImageUrl: nextUrl, checkImageName: nextUrl ? nextName : undefined }
                : prev
        );
    };

    const processReviewCheckImageFile = async (file: File) => {
        if (!reviewingCheckVoucher) return;
        setReviewImageError('');
        setIsCompressingImage(true);
        try {
            const compressed = await compressCheckImageFile(file);
            updateCheckVoucherImage(reviewingCheckVoucher.id, compressed, file.name);
            setReviewUrlDraft('');
            setReviewImageBroken(false);
            showBanner('success', `تم إرفاق صورة الشيك #${reviewingCheckVoucher.checkNumber || reviewingCheckVoucher.voucherNumber} بنجاح.`);
        } catch (err: unknown) {
            setReviewImageError((err as Error)?.message || 'تعذر معالجة صورة الشيك.');
        } finally {
            setIsCompressingImage(false);
        }
    };

    const handleReviewCheckFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        await processReviewCheckImageFile(file);
    };

    const handleReviewCheckDrop = async (e: React.DragEvent<HTMLDivElement>) => {
        e.preventDefault();
        setIsReviewDropActive(false);
        const file = e.dataTransfer.files?.[0];
        if (file) await processReviewCheckImageFile(file);
    };

    const handleApplyReviewUrl = (e: React.FormEvent) => {
        e.preventDefault();
        if (!reviewingCheckVoucher) return;
        const trimmed = reviewUrlDraft.trim();
        if (!trimmed) {
            setReviewImageError('يرجى إدخال رابط صورة صالح.');
            return;
        }
        if (!isSafeImageSrc(trimmed)) {
            setReviewImageError('يجب أن يبدأ الرابط بـ https:// أو http://.');
            return;
        }
        setReviewImageError('');
        updateCheckVoucherImage(reviewingCheckVoucher.id, trimmed, 'رابط خارجي');
        setReviewImageBroken(false);
        showBanner('success', `تم ربط رابط صورة الشيك #${reviewingCheckVoucher.checkNumber || reviewingCheckVoucher.voucherNumber}.`);
    };

    const handleFormMethodChange = (nextMethod: 'نقدي' | 'شيك' | 'تحويل بنكي') => {
        setFormMethod(nextMethod);
        const treasury = nextMethod === 'نقدي' ? cashAccountId : bankAccountId;
        if (formType === 'دفعة عميل' || formType === 'قبض نقدي' || formType === 'قبض شيك') {
            setFormToAccountId(treasury);
        } else if (formType === 'دفعة مورد' || formType === 'صرف نقدي' || formType === 'صرف شيك' || formType === 'سند مصروفات') {
            setFormFromAccountId(treasury);
        }
    };

    const handleFormCustomerChange = (nextCustomerId: string) => {
        setFormCustomerId(nextCustomerId);
        if (formLinkedInvoiceId) {
            const linked = salesInvoices.find(inv => inv.id === formLinkedInvoiceId);
            if (linked && nextCustomerId && linked.customerId !== nextCustomerId) {
                setFormLinkedInvoiceId('');
            }
        }
    };

    const handleFormSupplierChange = (nextSupplierId: string) => {
        setFormSupplierId(nextSupplierId);
        if (formLinkedInvoiceId) {
            const linked = purchaseInvoices.find(inv => inv.id === formLinkedInvoiceId);
            if (linked && nextSupplierId && linked.supplierId !== nextSupplierId) {
                setFormLinkedInvoiceId('');
            }
        }
    };

    const handleSelectCustomerInvoice = (invoiceId: string) => {
        setFormLinkedInvoiceId(invoiceId);
        const found = openSalesInvoices.find(x => x.inv.id === invoiceId);
        if (found) {
            setFormCustomerId(found.inv.customerId);
            if ((!formAmount || Number(formAmount) <= 0) && found.remaining > 0) {
                setFormAmount(String(found.remaining));
            }
        }
    };

    const handleSelectSupplierInvoice = (invoiceId: string) => {
        setFormLinkedInvoiceId(invoiceId);
        const found = openPurchaseInvoices.find(x => x.inv.id === invoiceId);
        if (found) {
            setFormSupplierId(found.inv.supplierId);
            if ((!formAmount || Number(formAmount) <= 0) && found.remaining > 0) {
                setFormAmount(String(found.remaining));
            }
        }
    };

    const selectedLinkedInvoiceInfo = useMemo(() => {
        if (!formLinkedInvoiceId) return null;
        if (formType === 'دفعة عميل' || formType === 'قبض شيك') {
            return openSalesInvoices.find(x => x.inv.id === formLinkedInvoiceId) || null;
        }
        if (formType === 'دفعة مورد' || formType === 'صرف شيك') {
            return openPurchaseInvoices.find(x => x.inv.id === formLinkedInvoiceId) || null;
        }
        return null;
    }, [formLinkedInvoiceId, formType, openSalesInvoices, openPurchaseInvoices]);

    // Global KPI Metrics
    const kpis = useMemo(() => {
        let receiptsTotal = 0;
        let paymentsTotal = 0;
        let expensesTotal = 0;
        let transfersTotal = 0;
        let openReceivableChecks = 0;
        let openPayableChecks = 0;
        let openChecksCount = 0;
        let overdueOrBouncedCount = 0;

        for (const v of vouchers) {
            if (isReceiptSide(v.type)) receiptsTotal += v.amount;
            if (isDisbursementSide(v.type)) paymentsTotal += v.amount;
            if (v.type === 'سند مصروفات') expensesTotal += v.amount;
            if (isTransferSide(v.type)) transfersTotal += v.amount;

            if (isCheckType(v.type)) {
                const settled = getCheckSettled(v);
                const rem = round2(Math.max(0, v.amount - settled));
                const isCompleted = v.checkStatus === 'محصّل بالكامل' || v.checkStatus === 'مسدد بالكامل' || rem <= 0.01;
                const due = (v.dueDate || v.date).slice(0, 10);
                if (v.checkStatus === 'مرتد') {
                    overdueOrBouncedCount += 1;
                } else if (!isCompleted) {
                    openChecksCount += 1;
                    if (v.type === 'قبض شيك') openReceivableChecks += rem;
                    else openPayableChecks += rem;
                    if (diffDaysFromToday(due) < 0) {
                        overdueOrBouncedCount += 1;
                    }
                }
            }
        }

        return {
            receiptsTotal: round2(receiptsTotal),
            paymentsTotal: round2(paymentsTotal),
            expensesTotal: round2(expensesTotal),
            transfersTotal: round2(transfersTotal),
            openReceivableChecks: round2(openReceivableChecks),
            openPayableChecks: round2(openPayableChecks),
            openChecksCount,
            overdueOrBouncedCount,
        };
    }, [vouchers]);

    // Filtered Vouchers for Tab 1
    const hasActiveVoucherFilters = Boolean(
        searchTerm.trim() || typeFilter !== 'all' || methodFilter !== 'all' || dateFrom || dateTo
    );

    const filteredVouchers = useMemo(() => {
        const q = searchTerm.trim().toLowerCase();
        return [...vouchers]
            .filter(v => {
                if (typeFilter !== 'all' && v.type !== typeFilter) return false;
                if (methodFilter !== 'all' && v.paymentMethod !== methodFilter) return false;
                if (dateFrom && v.date < dateFrom) return false;
                if (dateTo && v.date > dateTo) return false;
                if (q) {
                    const cust = v.customerId ? customerMap.get(v.customerId)?.name : '';
                    const sup = v.supplierId ? supplierMap.get(v.supplierId)?.name : '';
                    const hay = `${v.voucherNumber} ${v.type} ${v.partyName || ''} ${cust || ''} ${sup || ''} ${v.checkNumber || ''} ${v.bankName || ''} ${v.expenseCategory || ''} ${v.notes || ''} ${v.linkedInvoiceId || ''}`.toLowerCase();
                    if (!hay.includes(q)) return false;
                }
                return true;
            })
            .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime() || b.id.localeCompare(a.id));
    }, [vouchers, typeFilter, methodFilter, dateFrom, dateTo, searchTerm, customerMap, supplierMap]);

    const filteredTotals = useMemo(() => {
        let receipts = 0;
        let disbursements = 0;
        let transfers = 0;
        for (const v of filteredVouchers) {
            if (isReceiptSide(v.type)) receipts += v.amount;
            else if (isDisbursementSide(v.type)) disbursements += v.amount;
            else if (isTransferSide(v.type)) transfers += v.amount;
        }
        return {
            receipts: round2(receipts),
            disbursements: round2(disbursements),
            transfers: round2(transfers),
            net: round2(receipts - disbursements),
        };
    }, [filteredVouchers]);

    // Checks Portfolio counts & list for Tab 2
    const allCheckVouchers = useMemo(() => vouchers.filter(v => isCheckType(v.type)), [vouchers]);

    const checkTabCounts = useMemo(() => {
        let incoming = 0;
        let outgoing = 0;
        let open = 0;
        let dueAttention = 0;
        let completed = 0;
        let bounced = 0;

        for (const v of allCheckVouchers) {
            if (v.type === 'قبض شيك') incoming += 1;
            else outgoing += 1;

            const rem = round2(Math.max(0, v.amount - getCheckSettled(v)));
            const isComp = v.checkStatus === 'محصّل بالكامل' || v.checkStatus === 'مسدد بالكامل' || rem <= 0.01;
            const isBnc = v.checkStatus === 'مرتد';
            const daysRem = diffDaysFromToday((v.dueDate || v.date).slice(0, 10));

            if (isBnc) bounced += 1;
            else if (isComp) completed += 1;
            else {
                open += 1;
                if (daysRem <= 14) dueAttention += 1;
            }
        }

        return {
            all: allCheckVouchers.length,
            due_attention: dueAttention,
            incoming,
            outgoing,
            open,
            completed,
            bounced,
        };
    }, [allCheckVouchers]);

    const checkVouchers = useMemo(() => {
        const q = checkSearch.trim().toLowerCase();
        return allCheckVouchers
            .filter(v => {
                const settled = getCheckSettled(v);
                const rem = round2(Math.max(0, v.amount - settled));
                const isCompleted = v.checkStatus === 'محصّل بالكامل' || v.checkStatus === 'مسدد بالكامل' || rem <= 0.01;
                const isBounced = v.checkStatus === 'مرتد';
                const daysRem = diffDaysFromToday((v.dueDate || v.date).slice(0, 10));

                if (checkFilter === 'incoming' && v.type !== 'قبض شيك') return false;
                if (checkFilter === 'outgoing' && v.type !== 'صرف شيك') return false;
                if (checkFilter === 'open' && (isCompleted || isBounced)) return false;
                if (checkFilter === 'due_attention' && (isCompleted || isBounced || daysRem > 14)) return false;
                if (checkFilter === 'completed' && !isCompleted) return false;
                if (checkFilter === 'bounced' && !isBounced) return false;

                if (q) {
                    const cust = v.customerId ? customerMap.get(v.customerId)?.name : '';
                    const sup = v.supplierId ? supplierMap.get(v.supplierId)?.name : '';
                    const hay = `${v.voucherNumber} ${v.checkNumber || ''} ${v.bankName || ''} ${v.partyName || ''} ${cust || ''} ${sup || ''} ${v.notes || ''}`.toLowerCase();
                    if (!hay.includes(q)) return false;
                }
                return true;
            })
            .sort((a, b) => (a.dueDate || a.date).localeCompare(b.dueDate || b.date));
    }, [allCheckVouchers, checkFilter, checkSearch, customerMap, supplierMap]);

    // Treasury & Expense Analytics for Tab 3 (synced with General Ledger auto invoice entries)
    const treasuryBalances = useMemo(() => {
        const autoInvoiceEntries = computeAutoInvoiceJournalEntries({
            salesInvoices,
            purchaseInvoices,
            vouchers,
            accounts,
            customers,
            suppliers,
        });
        const combinedEntries = [...journalEntries, ...autoInvoiceEntries];
        const targetAccounts = treasuryAccounts.length > 0 ? treasuryAccounts : accounts.slice(0, 3);
        return targetAccounts.map(acc => {
            let debitSum = Math.max(0, acc.openingBalance ?? 0);
            let creditSum = 0;
            for (const entry of combinedEntries) {
                for (const line of entry.lines) {
                    if (line.accountId === acc.id) {
                        debitSum += Number(line.debit) || 0;
                        creditSum += Number(line.credit) || 0;
                    }
                }
            }
            return {
                account: acc,
                debitSum: round2(debitSum),
                creditSum: round2(creditSum),
                balance: round2(debitSum - creditSum),
            };
        });
    }, [treasuryAccounts, accounts, journalEntries, salesInvoices, purchaseInvoices, vouchers, customers, suppliers]);

    const expensesByCategory = useMemo(() => {
        const map = new Map<string, { count: number; total: number }>();
        let grandTotal = 0;
        for (const v of vouchers) {
            if (v.type !== 'سند مصروفات') continue;
            const cat = v.expenseCategory || 'مصروفات تشغيلية أخرى';
            const prev = map.get(cat) || { count: 0, total: 0 };
            map.set(cat, { count: prev.count + 1, total: round2(prev.total + v.amount) });
            grandTotal += v.amount;
        }
        return {
            grandTotal: round2(grandTotal),
            rows: Array.from(map.entries()).sort((a, b) => b[1].total - a[1].total),
        };
    }, [vouchers]);

    const recentTransfers = useMemo(
        () =>
            vouchers
                .filter(v => isTransferSide(v.type))
                .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
                .slice(0, 8),
        [vouchers]
    );

    // Resolve party label cleanly
    const resolvePartyDisplay = (v: Voucher): string => {
        if (v.customerId) return customerMap.get(v.customerId)?.name || v.partyName || 'عميل';
        if (v.supplierId) return supplierMap.get(v.supplierId)?.name || v.partyName || 'مورد';
        if (v.partyName) return v.partyName;
        if (isTransferSide(v.type)) {
            const fromName = v.fromAccountId ? accountMap.get(v.fromAccountId)?.name : '';
            const toName = v.toAccountId ? accountMap.get(v.toAccountId)?.name : '';
            if (fromName && toName) return `${fromName} ← ${toName}`;
        }
        if (v.type === 'سند مصروفات' && v.expenseCategory) return v.expenseCategory;
        return 'عام';
    };

    // Helper: Adjust invoice paidAmount safely by delta
    const applyInvoiceDelta = (
        kind: 'sales' | 'purchase',
        invoiceId: string,
        delta: number
    ) => {
        if (Math.abs(delta) < 0.005) return;
        const updater = <T extends { id: string; total: number; paidAmount?: number; status?: 'مدفوعة' | 'آجلة' | 'جزئية' }>(
            prev: T[]
        ): T[] =>
            prev.map(inv => {
                if (inv.id !== invoiceId) return inv;
                const cur = inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0);
                const nxt = round2(Math.max(0, Math.min(inv.total, cur + delta)));
                const nextStatus = nxt >= inv.total - 0.01 ? 'مدفوعة' : nxt > 0.01 ? 'جزئية' : 'آجلة';
                return { ...inv, paidAmount: nxt, status: nextStatus };
            });

        if (kind === 'sales') setSalesInvoices(updater);
        else setPurchaseInvoices(updater);
    };

    // Create OR Edit Voucher Handler
    const handleSaveVoucher = (e: React.FormEvent) => {
        e.preventDefault();
        setFormError('');

        const amountVal = round2(Number(formAmount));
        if (!amountVal || Number.isNaN(amountVal) || amountVal <= 0) {
            setFormError('يرجى إدخال مبلغ صحيح أكبر من صفر.');
            return;
        }

        const numTrimmed = formNumber.trim() || getNextVoucherNumber(formType, vouchers);
        if (
            vouchers.some(
                v =>
                    v.id !== editingVoucher?.id &&
                    v.voucherNumber.trim().toLowerCase() === numTrimmed.toLowerCase()
            )
        ) {
            setFormError(`رقم السند "${numTrimmed}" مستخدم بالفعل.`);
            return;
        }

        if (isTransferSide(formType) && formFromAccountId && formToAccountId && formFromAccountId === formToAccountId) {
            setFormError('لا يمكن التحويل من نفس الحساب وإليه؛ يرجى اختيار حسابين مختلفين.');
            return;
        }

        const isChk = isCheckType(formType) || formMethod === 'شيك';
        if (isChk && !formCheckNumber.trim()) {
            setFormError('يرجى إدخال رقم الشيك.');
            return;
        }

        if (editingVoucher && isCheckType(editingVoucher.type)) {
            const existingSettled = getCheckSettled(editingVoucher);
            if (amountVal < existingSettled - 0.01) {
                setFormError(
                    `لا يمكن تقليل قيمة الشيك عن المبلغ المحصل/المسدد بالفعل (${formatAmount(existingSettled)} ${currencySymbol}).`
                );
                return;
            }
        }

        const initialPaidChk =
            !editingVoucher && isCheckType(formType)
                ? round2(Math.max(0, Number(formInitialPaidOnCheck) || 0))
                : 0;
        if (!editingVoucher && isCheckType(formType) && initialPaidChk > amountVal) {
            setFormError('الدفعة الأولى للشيك لا يمكن أن تتجاوز إجمالي قيمة الشيك.');
            return;
        }

        const trimmedCheckImg = formCheckImageUrl.trim();
        if (isChk && trimmedCheckImg && !isSafeImageSrc(trimmedCheckImg)) {
            setFormError('رابط صورة الشيك غير صالح؛ يرجى إدخال رابط يبدأ بـ https:// أو رفع صورة من الجهاز.');
            return;
        }

        // Prevent overpaying a linked invoice beyond its unpaid remaining balance
        if (formLinkedInvoiceId) {
            const isSalesLink = formType === 'دفعة عميل' || formType === 'قبض شيك';
            const linkedInv = isSalesLink
                ? salesInvoices.find(i => i.id === formLinkedInvoiceId)
                : purchaseInvoices.find(i => i.id === formLinkedInvoiceId);
            if (linkedInv) {
                const paidNow = linkedInv.paidAmount ?? (linkedInv.status === 'مدفوعة' ? linkedInv.total : 0);
                const prevAppliedOnSame =
                    editingVoucher && editingVoucher.linkedInvoiceId === formLinkedInvoiceId
                        ? isCheckType(editingVoucher.type)
                            ? getCheckSettled(editingVoucher)
                            : editingVoucher.amount
                        : 0;
                const availableInvRemaining = round2(Math.max(0, linkedInv.total - Math.max(0, paidNow - prevAppliedOnSame)));
                const targetApplied = isCheckType(formType)
                    ? editingVoucher
                        ? getCheckSettled(editingVoucher)
                        : initialPaidChk
                    : amountVal;
                if (targetApplied > availableInvRemaining + 0.01) {
                    setFormError(
                        `المبلغ المطبق على الفاتورة (${formatAmount(targetApplied)} ${currencySymbol}) يتجاوز المتبقي عليها (${formatAmount(availableInvRemaining)} ${currencySymbol}). للدفعات الزائدة، أزل ربط الفاتورة.`
                    );
                    return;
                }
            }
        }

        const customerName = formCustomerId ? customerMap.get(formCustomerId)?.name : '';
        const supplierName = formSupplierId ? supplierMap.get(formSupplierId)?.name : '';
        const resolvedPartyName =
            formPartyName.trim() ||
            customerName ||
            supplierName ||
            (formType === 'سند مصروفات' ? formExpenseCategory : '');

        let partyType: Voucher['partyType'] = 'أخرى';
        if (formCustomerId || formType === 'دفعة عميل') partyType = 'عميل';
        else if (formSupplierId || formType === 'دفعة مورد') partyType = 'مورد';
        else if (formType === 'سند مصروفات') partyType = 'مصروف';
        else if (isTransferSide(formType)) partyType = 'خزينة';

        // EDIT EXISTING VOUCHER BRANCH
        if (editingVoucher) {
            // 1. Reverse old linked invoice amount & apply new linked invoice amount if non-check or check-settled
            const oldApplied = isCheckType(editingVoucher.type)
                ? getCheckSettled(editingVoucher)
                : editingVoucher.amount;

            if (editingVoucher.linkedInvoiceId && oldApplied > 0) {
                if (editingVoucher.type === 'دفعة عميل' || editingVoucher.type === 'قبض شيك') {
                    applyInvoiceDelta('sales', editingVoucher.linkedInvoiceId, -oldApplied);
                } else if (editingVoucher.type === 'دفعة مورد' || editingVoucher.type === 'صرف شيك') {
                    applyInvoiceDelta('purchase', editingVoucher.linkedInvoiceId, -oldApplied);
                }
            }

            const newApplied = isCheckType(formType) ? getCheckSettled(editingVoucher) : amountVal;
            if (formLinkedInvoiceId && newApplied > 0) {
                if (formType === 'دفعة عميل' || formType === 'قبض شيك') {
                    applyInvoiceDelta('sales', formLinkedInvoiceId, newApplied);
                } else if (formType === 'دفعة مورد' || formType === 'صرف شيك') {
                    applyInvoiceDelta('purchase', formLinkedInvoiceId, newApplied);
                }
            }

            // 2. Sync Journal Entry for non-check-portfolio vouchers
            let nextJournalId = editingVoucher.journalEntryId;
            if (!isCheckType(formType)) {
                const canPostJe =
                    formPostJournal && formFromAccountId && formToAccountId && formFromAccountId !== formToAccountId;
                const desc = `${formType} (${numTrimmed})${resolvedPartyName ? ` - ${resolvedPartyName}` : ''}${formNotes.trim() ? ` | ${formNotes.trim()}` : ''}`;

                if (canPostJe) {
                    const updatedLines = [
                        {
                            accountId: formToAccountId,
                            debit: amountVal,
                            credit: 0,
                            description: resolvedPartyName || formType,
                        },
                        {
                            accountId: formFromAccountId,
                            debit: 0,
                            credit: amountVal,
                            description: resolvedPartyName || formType,
                        },
                    ];

                    if (nextJournalId && journalEntries.some(j => j.id === nextJournalId)) {
                        setJournalEntries(prev =>
                            prev.map(j =>
                                j.id === nextJournalId
                                    ? { ...j, date: formDate, reference: numTrimmed, description: desc, lines: updatedLines }
                                    : j
                            )
                        );
                    } else {
                        nextJournalId = getNextJournalId(journalEntries);
                        setJournalEntries(prev => [
                            ...prev,
                            {
                                id: nextJournalId!,
                                date: formDate,
                                reference: numTrimmed,
                                description: desc,
                                source: 'voucher',
                                lines: updatedLines,
                            },
                        ]);
                    }
                } else if (nextJournalId) {
                    setJournalEntries(prev => prev.filter(j => j.id !== nextJournalId));
                    nextJournalId = undefined;
                }
            }

            // 3. Recalculate checkStatus if check type
            let nextCheckStatus = editingVoucher.checkStatus;
            const settledNow = isCheckType(formType) ? getCheckSettled(editingVoucher) : undefined;
            if (isCheckType(formType)) {
                if (editingVoucher.checkStatus === 'مرتد') {
                    nextCheckStatus = 'مرتد';
                } else if (formType === 'قبض شيك') {
                    nextCheckStatus =
                        (settledNow ?? 0) >= amountVal - 0.01
                            ? 'محصّل بالكامل'
                            : (settledNow ?? 0) > 0.01
                            ? 'محصّل جزئياً'
                            : 'تحت التحصيل';
                } else {
                    nextCheckStatus =
                        (settledNow ?? 0) >= amountVal - 0.01
                            ? 'مسدد بالكامل'
                            : (settledNow ?? 0) > 0.01
                            ? 'مسدد جزئياً'
                            : 'قيد السداد';
                }
            }

            const updatedVoucher: Voucher = {
                ...editingVoucher,
                voucherNumber: numTrimmed,
                date: formDate,
                type: formType,
                amount: amountVal,
                paymentMethod: isCheckType(formType) ? 'شيك' : formMethod,
                partyType,
                customerId: formCustomerId || undefined,
                supplierId: formSupplierId || undefined,
                partyName: resolvedPartyName || undefined,
                linkedInvoiceId: formLinkedInvoiceId || undefined,
                fromAccountId: formFromAccountId || undefined,
                toAccountId: formToAccountId || undefined,
                expenseCategory: formType === 'سند مصروفات' ? formExpenseCategory : undefined,
                checkNumber: isChk ? formCheckNumber.trim() : undefined,
                bankName: isChk ? formBankName.trim() || undefined : undefined,
                dueDate: isChk ? formDueDate || formDate : undefined,
                checkImageUrl: isChk && trimmedCheckImg ? trimmedCheckImg : undefined,
                checkImageName: isChk && trimmedCheckImg ? formCheckImageName || 'صورة شيك مرفقة' : undefined,
                checkStatus: nextCheckStatus,
                settledAmount: settledNow,
                journalEntryId: nextJournalId,
                performedBy: formPerformedBy.trim() || undefined,
                notes: formNotes.trim() || undefined,
            };

            setVouchers(prev => prev.map(v => (v.id === editingVoucher.id ? updatedVoucher : v)));
            setIsCreateModalOpen(false);
            setEditingVoucher(null);
            showBanner('success', `تم تحديث بيانات ${formType} رقم ${numTrimmed} بنجاح.`);
            return;
        }

        // CREATE NEW VOUCHER BRANCH
        const initialInstallments: CheckInstallment[] = [];
        let createdJournalId: string | undefined;
        const newJournalEntries: JournalEntry[] = [];
        let nextJeCounter = journalEntries.length + 1;

        const makeJeId = () => {
            let candidate = getNextJournalId([...journalEntries, ...newJournalEntries]);
            if (newJournalEntries.some(j => j.id === candidate)) {
                candidate = `JE-${String(nextJeCounter++).padStart(4, '0')}`;
            }
            return candidate;
        };

        if (formPostJournal && formFromAccountId && formToAccountId && formFromAccountId !== formToAccountId) {
            if (!isCheckType(formType)) {
                const jeId = makeJeId();
                createdJournalId = jeId;
                const desc = `${formType} (${numTrimmed})${resolvedPartyName ? ` - ${resolvedPartyName}` : ''}${formNotes.trim() ? ` | ${formNotes.trim()}` : ''}`;
                newJournalEntries.push({
                    id: jeId,
                    date: formDate,
                    reference: numTrimmed,
                    description: desc,
                    source: 'voucher',
                    lines: [
                        {
                            accountId: formToAccountId,
                            debit: amountVal,
                            credit: 0,
                            description: resolvedPartyName || formType,
                        },
                        {
                            accountId: formFromAccountId,
                            debit: 0,
                            credit: amountVal,
                            description: resolvedPartyName || formType,
                        },
                    ],
                });
            }
        }

        if (isCheckType(formType) && initialPaidChk > 0) {
            const instId = `inst_${Date.now()}`;
            let instJeId: string | undefined;
            if (formPostJournal && formToAccountId && formFromAccountId && formToAccountId !== formFromAccountId) {
                instJeId = makeJeId();
                const isIncoming = formType === 'قبض شيك';
                newJournalEntries.push({
                    id: instJeId,
                    date: formDate,
                    reference: `${numTrimmed}/1`,
                    description: `${isIncoming ? 'تحصيل دفعة أولى من شيك' : 'تسديد دفعة أولى من شيك'} رقم ${formCheckNumber.trim()} (${numTrimmed})`,
                    source: 'voucher',
                    lines: isIncoming
                        ? [
                              { accountId: formToAccountId, debit: initialPaidChk, credit: 0, description: `تحصيل شيك ${formCheckNumber.trim()}` },
                              { accountId: formFromAccountId, debit: 0, credit: initialPaidChk, description: resolvedPartyName || 'تحصيل شيك' },
                          ]
                        : [
                              { accountId: formToAccountId, debit: initialPaidChk, credit: 0, description: resolvedPartyName || 'سداد شيك' },
                              { accountId: formFromAccountId, debit: 0, credit: initialPaidChk, description: `سداد شيك ${formCheckNumber.trim()}` },
                          ],
                });
            }

            initialInstallments.push({
                id: instId,
                date: formDate,
                amount: initialPaidChk,
                method: 'نقدي',
                accountId: formType === 'قبض شيك' ? formToAccountId : formFromAccountId,
                reference: `${numTrimmed}/1`,
                notes: 'دفعة مقدمة عند قيد الشيك',
                journalEntryId: instJeId,
            });
        }

        let resolvedCheckStatus: CheckStatus | undefined;
        if (isCheckType(formType)) {
            if (formType === 'قبض شيك') {
                resolvedCheckStatus =
                    initialPaidChk >= amountVal - 0.01
                        ? 'محصّل بالكامل'
                        : initialPaidChk > 0
                        ? 'محصّل جزئياً'
                        : 'تحت التحصيل';
            } else {
                resolvedCheckStatus =
                    initialPaidChk >= amountVal - 0.01
                        ? 'مسدد بالكامل'
                        : initialPaidChk > 0
                        ? 'مسدد جزئياً'
                        : 'قيد السداد';
            }
        }

        const newVoucher: Voucher = {
            id: `vch_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
            voucherNumber: numTrimmed,
            date: formDate,
            type: formType,
            amount: amountVal,
            paymentMethod: isCheckType(formType) ? 'شيك' : formMethod,
            partyType,
            customerId: formCustomerId || undefined,
            supplierId: formSupplierId || undefined,
            partyName: resolvedPartyName || undefined,
            linkedInvoiceId: formLinkedInvoiceId || undefined,
            fromAccountId: formFromAccountId || undefined,
            toAccountId: formToAccountId || undefined,
            expenseCategory: formType === 'سند مصروفات' ? formExpenseCategory : undefined,
            checkNumber: isChk ? formCheckNumber.trim() : undefined,
            bankName: isChk ? formBankName.trim() || undefined : undefined,
            dueDate: isChk ? formDueDate || formDate : undefined,
            checkImageUrl: isChk && trimmedCheckImg ? trimmedCheckImg : undefined,
            checkImageName: isChk && trimmedCheckImg ? formCheckImageName || 'صورة شيك مرفقة' : undefined,
            checkStatus: resolvedCheckStatus,
            settledAmount: isCheckType(formType) ? initialPaidChk : undefined,
            checkInstallments: isCheckType(formType) ? initialInstallments : undefined,
            journalEntryId: createdJournalId,
            performedBy: formPerformedBy.trim() || undefined,
            notes: formNotes.trim() || undefined,
        };

        if (formLinkedInvoiceId && (formType === 'دفعة عميل' || formType === 'قبض شيك')) {
            const invoiceApplied = isCheckType(formType) ? initialPaidChk : amountVal;
            if (invoiceApplied > 0) applyInvoiceDelta('sales', formLinkedInvoiceId, invoiceApplied);
        }

        if (formLinkedInvoiceId && (formType === 'دفعة مورد' || formType === 'صرف شيك')) {
            const invoiceApplied = isCheckType(formType) ? initialPaidChk : amountVal;
            if (invoiceApplied > 0) applyInvoiceDelta('purchase', formLinkedInvoiceId, invoiceApplied);
        }

        if (newJournalEntries.length > 0) {
            setJournalEntries(prev => [...prev, ...newJournalEntries]);
        }

        setVouchers(prev => [newVoucher, ...prev]);
        setIsCreateModalOpen(false);
        showBanner('success', `تم إصدار ${formType} رقم ${numTrimmed} بمبلغ ${formatAmount(amountVal)} ${currencySymbol}.`);
    };

    // Open Installment Collection / Settlement Modal for a Check Voucher
    const openInstallmentModal = (checkVoucher: Voucher) => {
        const settled = getCheckSettled(checkVoucher);
        const remaining = round2(Math.max(0, checkVoucher.amount - settled));
        if (remaining <= 0.01) {
            showBanner('info', `الشيك رقم ${toArabicDigits(checkVoucher.checkNumber || checkVoucher.voucherNumber)} مسوى بالكامل بالفعل.`);
            return;
        }
        setInstallmentTarget(checkVoucher);
        setInstDate(new Date().toISOString().split('T')[0]);
        setInstAmount(String(remaining));
        setInstMethod('تحويل بنكي');
        setInstAccountId(bankAccountId || cashAccountId);
        const nextSeq = (checkVoucher.checkInstallments?.length || 0) + 1;
        setInstReference(`${checkVoucher.voucherNumber}/${nextSeq}`);
        setInstNotes('');
        setInstError('');
        setInstImgBroken(false);
    };

    const handleConfirmInstallment = (e: React.FormEvent) => {
        e.preventDefault();
        if (!installmentTarget) return;
        setInstError('');

        const settledBefore = getCheckSettled(installmentTarget);
        const remaining = round2(Math.max(0, installmentTarget.amount - settledBefore));
        const payVal = round2(Number(instAmount));

        if (!payVal || Number.isNaN(payVal) || payVal <= 0) {
            setInstError('يرجى إدخال مبلغ دفعة صحيح أكبر من صفر.');
            return;
        }
        if (payVal > remaining + 0.01) {
            setInstError(`مبلغ الدفعة يتجاوز المتبقي من الشيك (${formatAmount(remaining)} ${currencySymbol}).`);
            return;
        }

        const isIncoming = installmentTarget.type === 'قبض شيك';
        const nextSettled = round2(Math.min(installmentTarget.amount, settledBefore + payVal));
        const isFullySettled = nextSettled >= installmentTarget.amount - 0.01;
        const nextStatus: CheckStatus = isIncoming
            ? isFullySettled
                ? 'محصّل بالكامل'
                : 'محصّل جزئياً'
            : isFullySettled
            ? 'مسدد بالكامل'
            : 'مسدد جزئياً';

        const counterAccId = isIncoming
            ? installmentTarget.fromAccountId || customersAccountId
            : installmentTarget.toAccountId || suppliersAccountId;
        const treasuryAccId = instAccountId || (instMethod === 'نقدي' ? cashAccountId : bankAccountId);

        let jeId: string | undefined;
        if (treasuryAccId && counterAccId && treasuryAccId !== counterAccId) {
            jeId = getNextJournalId(journalEntries);
            const partyLabel = resolvePartyDisplay(installmentTarget);
            const newJe: JournalEntry = {
                id: jeId,
                date: instDate,
                reference: instReference.trim() || installmentTarget.voucherNumber,
                description: `${isIncoming ? 'تحصيل دفعة من شيك وارد' : 'تسديد دفعة من شيك صادر'} رقم ${installmentTarget.checkNumber || installmentTarget.voucherNumber} - ${partyLabel}`,
                source: 'voucher',
                lines: isIncoming
                    ? [
                          { accountId: treasuryAccId, debit: payVal, credit: 0, description: `تحصيل شيك ${installmentTarget.checkNumber || ''}` },
                          { accountId: counterAccId, debit: 0, credit: payVal, description: partyLabel },
                      ]
                    : [
                          { accountId: counterAccId, debit: payVal, credit: 0, description: partyLabel },
                          { accountId: treasuryAccId, debit: 0, credit: payVal, description: `سداد شيك ${installmentTarget.checkNumber || ''}` },
                      ],
            };
            setJournalEntries(prev => [...prev, newJe]);
        }

        const newInstallment: CheckInstallment = {
            id: `inst_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
            date: instDate,
            amount: payVal,
            method: instMethod,
            accountId: treasuryAccId,
            reference: instReference.trim() || undefined,
            notes: instNotes.trim() || undefined,
            journalEntryId: jeId,
        };

        if (installmentTarget.linkedInvoiceId) {
            applyInvoiceDelta(isIncoming ? 'sales' : 'purchase', installmentTarget.linkedInvoiceId, payVal);
        }

        setVouchers(prev =>
            prev.map(v =>
                v.id === installmentTarget.id
                    ? {
                          ...v,
                          settledAmount: nextSettled,
                          checkStatus: nextStatus,
                          checkInstallments: [...(v.checkInstallments || []), newInstallment],
                      }
                    : v
            )
        );

        const targetCheckNo = installmentTarget.checkNumber || installmentTarget.voucherNumber;
        setInstallmentTarget(null);
        showBanner(
            'success',
            `تم تسجيل ${isIncoming ? 'تحصيل' : 'تسديد'} دفعة بمبلغ ${formatAmount(payVal)} ${currencySymbol} للشيك رقم ${toArabicDigits(targetCheckNo)} (${nextStatus}).`
        );
    };

    // Delete & Reverse Individual Check Installment
    const handleConfirmDeleteInstallment = () => {
        if (!deletingInstallment) return;
        const { voucher, inst } = deletingInstallment;
        const isIncoming = voucher.type === 'قبض شيك';

        if (inst.journalEntryId) {
            setJournalEntries(prev => prev.filter(je => je.id !== inst.journalEntryId));
        }

        if (voucher.linkedInvoiceId && inst.amount > 0) {
            applyInvoiceDelta(isIncoming ? 'sales' : 'purchase', voucher.linkedInvoiceId, -inst.amount);
        }

        const nextInstallments = (voucher.checkInstallments || []).filter(i => i.id !== inst.id);
        const nextSettled = round2(Math.max(0, getCheckSettled(voucher) - inst.amount));
        const nextStatus: CheckStatus =
            voucher.checkStatus === 'مرتد'
                ? 'مرتد'
                : isIncoming
                ? nextSettled >= voucher.amount - 0.01
                    ? 'محصّل بالكامل'
                    : nextSettled > 0.01
                    ? 'محصّل جزئياً'
                    : 'تحت التحصيل'
                : nextSettled >= voucher.amount - 0.01
                ? 'مسدد بالكامل'
                : nextSettled > 0.01
                ? 'مسدد جزئياً'
                : 'قيد السداد';

        setVouchers(prev =>
            prev.map(v =>
                v.id === voucher.id
                    ? {
                          ...v,
                          settledAmount: nextSettled,
                          checkStatus: nextStatus,
                          checkInstallments: nextInstallments,
                      }
                    : v
            )
        );

        setDeletingInstallment(null);
        showBanner(
            'success',
            `تم حذف وعكس الدفعة (${formatAmount(inst.amount)} ${currencySymbol}) من الشيك #${toArabicDigits(voucher.checkNumber || voucher.voucherNumber)}.`
        );
    };

    const handleMarkCheckBounced = () => {
        if (!bouncingCheck) return;
        setVouchers(prev =>
            prev.map(v => (v.id === bouncingCheck.id ? { ...v, checkStatus: 'مرتد' } : v))
        );
        const chkNum = bouncingCheck.checkNumber || bouncingCheck.voucherNumber;
        setBouncingCheck(null);
        showBanner('info', `تم تحديث حالة الشيك رقم ${toArabicDigits(chkNum)} إلى "مرتد".`);
    };

    const handleReopenBouncedCheck = (v: Voucher) => {
        const settled = getCheckSettled(v);
        const isIncoming = v.type === 'قبض شيك';
        const nextStatus: CheckStatus = isIncoming
            ? settled >= v.amount - 0.01
                ? 'محصّل بالكامل'
                : settled > 0.01
                ? 'محصّل جزئياً'
                : 'تحت التحصيل'
            : settled >= v.amount - 0.01
            ? 'مسدد بالكامل'
            : settled > 0.01
            ? 'مسدد جزئياً'
            : 'قيد السداد';

        setVouchers(prev => prev.map(item => (item.id === v.id ? { ...item, checkStatus: nextStatus } : item)));
        showBanner('success', `تمت إعادة تنشيط الشيك #${toArabicDigits(v.checkNumber || v.voucherNumber)} (${nextStatus}).`);
    };

    // Safe Reverse & Delete Voucher
    const handleConfirmDeleteVoucher = () => {
        if (!deletingVoucher) return;

        const linkedJeIds = new Set<string>();
        if (deletingVoucher.journalEntryId) linkedJeIds.add(deletingVoucher.journalEntryId);
        for (const inst of deletingVoucher.checkInstallments || []) {
            if (inst.journalEntryId) linkedJeIds.add(inst.journalEntryId);
        }

        if (linkedJeIds.size > 0) {
            setJournalEntries(prev => prev.filter(je => !linkedJeIds.has(je.id)));
        }

        if (deletingVoucher.linkedInvoiceId) {
            const appliedAmount = isCheckType(deletingVoucher.type)
                ? getCheckSettled(deletingVoucher)
                : deletingVoucher.amount;

            if (appliedAmount > 0) {
                if (deletingVoucher.type === 'دفعة عميل' || deletingVoucher.type === 'قبض شيك') {
                    applyInvoiceDelta('sales', deletingVoucher.linkedInvoiceId, -appliedAmount);
                } else if (deletingVoucher.type === 'دفعة مورد' || deletingVoucher.type === 'صرف شيك') {
                    applyInvoiceDelta('purchase', deletingVoucher.linkedInvoiceId, -appliedAmount);
                }
            }
        }

        setVouchers(prev => prev.filter(v => v.id !== deletingVoucher.id));
        const deletedNum = deletingVoucher.voucherNumber;
        setDeletingVoucher(null);
        showBanner('success', `تم حذف السند رقم ${toArabicDigits(deletedNum)} وعكس أثاره المرتبطة بنجاح.`);
    };

    // Export CSV (respects active tab)
    const handleExportCsv = () => {
        const sourceList = activeTab === 'checks' ? checkVouchers : filteredVouchers;
        if (sourceList.length === 0) return;

        const headers = [
            'رقم السند',
            'التاريخ',
            'نوع السند',
            'الجهة / البيان',
            'طريقة الدفع',
            `المبلغ (${currencySymbol})`,
            'رقم الشيك',
            'البنك',
            'تاريخ الاستحقاق',
            'حالة الشيك',
            `المسدد (${currencySymbol})`,
            `المتبقي (${currencySymbol})`,
            'ملاحظات',
        ];

        const esc = (val: string | number) => `"${String(val).replace(/"/g, '""')}"`;

        const rows = sourceList.map(v => {
            const isChk = isCheckType(v.type);
            const settled = isChk ? getCheckSettled(v) : v.amount;
            const rem = isChk ? round2(Math.max(0, v.amount - settled)) : 0;
            return [
                v.voucherNumber,
                v.date,
                v.type,
                resolvePartyDisplay(v),
                v.paymentMethod,
                v.amount.toFixed(2),
                v.checkNumber || '',
                v.bankName || '',
                v.dueDate || '',
                v.checkStatus || '',
                isChk ? settled.toFixed(2) : '',
                isChk ? rem.toFixed(2) : '',
                v.notes || '',
            ]
                .map(esc)
                .join(',');
        });

        const csvContent = '\uFEFF' + [headers.map(esc).join(','), ...rows].join('\n');
        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `${activeTab === 'checks' ? 'checks-portfolio' : 'vouchers'}-${new Date().toISOString().split('T')[0]}.csv`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
        showBanner(
            'success',
            activeTab === 'checks' ? 'تم تصدير حافظة الشيكات بصيغة CSV بنجاح.' : 'تم تصدير سجل السندات بصيغة CSV بنجاح.'
        );
    };

    const handleExportExcel = () => {
        const sourceList = activeTab === 'checks' ? checkVouchers : filteredVouchers;
        if (sourceList.length === 0) return;

        const todayStr = new Date().toISOString().split('T')[0];
        let sumAmount = 0;
        let sumSettled = 0;
        let sumRemaining = 0;

        const rows = sourceList.map(v => {
            const isChk = isCheckType(v.type);
            const settled = isChk ? getCheckSettled(v) : v.amount;
            const rem = isChk ? round2(Math.max(0, v.amount - settled)) : 0;
            sumAmount = round2(sumAmount + v.amount);
            if (isChk) {
                sumSettled = round2(sumSettled + settled);
                sumRemaining = round2(sumRemaining + rem);
            }
            return [
                toArabicDigits(v.voucherNumber),
                v.date,
                v.type,
                resolvePartyDisplay(v),
                v.paymentMethod,
                round2(v.amount),
                v.checkNumber || '',
                v.bankName || '',
                v.dueDate || '',
                v.checkStatus || '',
                isChk ? round2(settled) : '',
                isChk ? rem : '',
                v.notes || '',
            ];
        });

        exportTableToXlsx({
            fileName: `${activeTab === 'checks' ? 'checks-portfolio' : 'vouchers'}-${todayStr}`,
            sheetName: activeTab === 'checks' ? 'حافظة الشيكات' : 'سجل السندات',
            title: activeTab === 'checks' ? 'حافظة الشيكات الواردة والصادرة' : 'سجل السندات المالية',
            subtitle: `تاريخ التصدير: ${todayStr} · عدد السندات: ${sourceList.length}`,
            headers: [
                'رقم السند',
                'التاريخ',
                'نوع السند',
                'الجهة / البيان',
                'طريقة الدفع',
                `المبلغ (${currencySymbol})`,
                'رقم الشيك',
                'البنك',
                'تاريخ الاستحقاق',
                'حالة الشيك',
                `المسدد (${currencySymbol})`,
                `المتبقي (${currencySymbol})`,
                'ملاحظات',
            ],
            rows,
            totalsRow: ['الإجمالي', '', '', '', '', sumAmount, '', '', '', '', sumSettled, sumRemaining, ''],
        });

        showBanner(
            'success',
            activeTab === 'checks' ? 'تم تصدير حافظة الشيكات بصيغة Excel (.xlsx) بنجاح.' : 'تم تصدير سجل السندات بصيغة Excel (.xlsx) بنجاح.'
        );
    };

    return (
        <div className="space-y-6">
            {/* Page Header */}
            <div className="flex flex-col xl:flex-row justify-between items-start xl:items-center gap-4 no-print">
                <div>
                    <h2 className="text-3xl font-bold text-white">إدارة السندات المالية والشيكات</h2>
                    <p className="text-gray-400 text-sm mt-1">
                        إصدار وتعديل سندات القبض والصرف النقدي، دفعات العملاء والموردين، المصروفات، التحويلات، وحافظة تحصيل وتسديد الشيكات.
                    </p>
                </div>

                <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                    <button
                        type="button"
                        onClick={() => requestOpenReport(activeTab === 'checks' ? 'trs_checks' : 'trs_vouchers')}
                        className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-lg bg-gray-800 hover:bg-gray-700 text-sky-300 border border-gray-700 text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                    >
                        <ChartBarIcon className="w-4 h-4" />
                        {activeTab === 'checks' ? 'تقرير الشيكات بالمركز' : 'سجل السندات بالتقارير'}
                    </button>
                    <button
                        type="button"
                        onClick={handleExportCsv}
                        disabled={(activeTab === 'checks' ? checkVouchers.length : filteredVouchers.length) === 0}
                        className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-lg bg-gray-800 hover:bg-gray-700 disabled:opacity-40 text-gray-200 border border-gray-700 text-sm font-medium transition-colors whitespace-nowrap shrink-0"
                    >
                        <ArrowDownTrayIcon className="w-4 h-4" />
                        {activeTab === 'checks' ? 'تصدير الشيكات CSV' : 'تصدير السجل CSV'}
                    </button>
                    <button
                        type="button"
                        onClick={handleExportExcel}
                        disabled={(activeTab === 'checks' ? checkVouchers.length : filteredVouchers.length) === 0}
                        className="inline-flex items-center gap-2 px-3.5 py-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0"
                    >
                        <ArrowDownTrayIcon className="w-4 h-4" />
                        {activeTab === 'checks' ? 'تصدير الشيكات Excel' : 'تصدير Excel'}
                    </button>
                    <button
                        type="button"
                        onClick={() => openCreateModal('قبض نقدي')}
                        className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold shadow-sm transition-colors whitespace-nowrap shrink-0"
                    >
                        <PlusIcon className="w-4 h-4" />
                        إصدار سند جديد
                    </button>
                </div>
            </div>

            {/* Status Feedback Banner */}
            {statusBanner && (
                <div
                    className={`p-3.5 rounded-xl border text-sm flex items-center gap-2.5 no-print ${
                        statusBanner.type === 'success'
                            ? 'bg-emerald-950/50 border-emerald-500/40 text-emerald-300'
                            : statusBanner.type === 'error'
                            ? 'bg-red-950/50 border-red-500/40 text-red-300'
                            : 'bg-indigo-950/50 border-indigo-500/40 text-indigo-200'
                    }`}
                >
                    <CheckCircleIcon className="w-5 h-5 shrink-0" />
                    <span>{statusBanner.text}</span>
                </div>
            )}

            {/* Quick Issue Bar */}
            <div className="bg-gray-800/90 p-3.5 rounded-xl border border-gray-700/70 flex flex-wrap items-center gap-2 no-print">
                <span className="text-xs font-medium text-gray-400 ml-1">إصدار سريع:</span>
                {VOUCHER_TYPES.map(vType => (
                    <button
                        key={vType}
                        type="button"
                        onClick={() => openCreateModal(vType)}
                        className="px-3 py-1.5 rounded-lg bg-gray-900/70 hover:bg-indigo-600/25 border border-gray-700 hover:border-indigo-500/50 text-xs font-medium text-gray-200 hover:text-white transition-colors whitespace-nowrap shrink-0"
                    >
                        + {vType}
                    </button>
                ))}
            </div>

            {/* 4-Column KPI Summary Strip */}
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 no-print">
                <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70">
                    <p className="text-xs text-gray-400">إجمالي المقبوضات والعملاء</p>
                    <p className="text-2xl font-bold font-mono tabular-nums text-emerald-400 mt-1.5">
                        {formatAmount(kpis.receiptsTotal)}{' '}
                        <span className="text-sm font-sans font-normal text-gray-400">{currencySymbol}</span>
                    </p>
                    <p className="text-xs text-gray-400 mt-1">دفعات عملاء · قبض نقدي · قبض شيكات</p>
                </div>

                <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70">
                    <p className="text-xs text-gray-400">المدفوعات والموردون والمصروفات</p>
                    <p className="text-2xl font-bold font-mono tabular-nums text-rose-400 mt-1.5">
                        {formatAmount(kpis.paymentsTotal)}{' '}
                        <span className="text-sm font-sans font-normal text-gray-400">{currencySymbol}</span>
                    </p>
                    <p className="text-xs text-gray-400 mt-1 font-mono tabular-nums">
                        منها مصروفات: {formatAmount(kpis.expensesTotal)} {currencySymbol}
                    </p>
                </div>

                <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70">
                    <p className="text-xs text-gray-400">التحويلات النقدية والمالية</p>
                    <p className="text-2xl font-bold font-mono tabular-nums text-indigo-300 mt-1.5">
                        {formatAmount(kpis.transfersTotal)}{' '}
                        <span className="text-sm font-sans font-normal text-gray-400">{currencySymbol}</span>
                    </p>
                    <p className="text-xs text-gray-400 mt-1">تحويلات نقدية · سندات تحويل</p>
                </div>

                <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70">
                    <div className="flex items-center justify-between gap-2">
                        <p className="text-xs text-gray-400">رصيد الشيكات المفتوحة ({formatNum(kpis.openChecksCount)})</p>
                        {kpis.overdueOrBouncedCount > 0 && (
                            <span className="text-xs font-mono tabular-nums font-semibold text-red-400">
                                {formatNum(kpis.overdueOrBouncedCount)} متأخر/مرتد
                            </span>
                        )}
                    </div>
                    <div className="flex items-baseline gap-2 mt-1.5 font-mono tabular-nums">
                        <span className="text-lg font-bold text-emerald-400">
                            +{formatAmount(kpis.openReceivableChecks)}
                        </span>
                        <span className="text-gray-500">/</span>
                        <span className="text-lg font-bold text-rose-400">
                            -{formatAmount(kpis.openPayableChecks)}
                        </span>
                    </div>
                    <p className="text-xs text-gray-400 mt-1">للتحصيل (+) مقابل للسداد (-)</p>
                </div>
            </div>

            {/* Main Navigation Tabs */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-700/80 pb-3 no-print">
                <div className="flex flex-wrap items-center gap-1 p-1 bg-gray-800/90 rounded-lg border border-gray-700/70">
                    <button
                        type="button"
                        onClick={() => setActiveTab('vouchers')}
                        className={`px-4 py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                            activeTab === 'vouchers'
                                ? 'bg-indigo-600 text-white'
                                : 'text-gray-400 hover:text-white'
                        }`}
                    >
                        سجل السندات والدفعات ({formatNum(vouchers.length)})
                    </button>
                    <button
                        type="button"
                        onClick={() => setActiveTab('checks')}
                        className={`px-4 py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                            activeTab === 'checks'
                                ? 'bg-indigo-600 text-white'
                                : 'text-gray-400 hover:text-white'
                        }`}
                    >
                        حافظة الشيكات والدفعات ({formatNum(checkTabCounts.all)})
                    </button>
                    <button
                        type="button"
                        onClick={() => setActiveTab('treasury')}
                        className={`px-4 py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                            activeTab === 'treasury'
                                ? 'bg-indigo-600 text-white'
                                : 'text-gray-400 hover:text-white'
                        }`}
                    >
                        الخزينة والمصروفات والتحويلات
                    </button>
                </div>
            </div>

            {/* TAB 1: All Vouchers Table */}
            {activeTab === 'vouchers' && (
                <div className="space-y-4">
                    {/* Search & Filters */}
                    <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70 space-y-3 no-print">
                        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-12 gap-3 items-end">
                            <div className="xl:col-span-4">
                                <label className="block text-xs text-gray-400 mb-1">بحث في السندات</label>
                                <div className="relative">
                                    <MagnifyingGlassIcon className="w-4 h-4 text-gray-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                                    <input
                                        type="text"
                                        value={searchTerm}
                                        onChange={e => setSearchTerm(e.target.value)}
                                        placeholder="رقم السند، الشيك، اسم العميل/المورد، البيان..."
                                        className="w-full bg-gray-900/70 text-white pr-9 pl-3 py-2 rounded-lg border border-gray-700 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                    />
                                </div>
                            </div>

                            <div className="xl:col-span-3">
                                <label className="block text-xs text-gray-400 mb-1">نوع السند</label>
                                <select
                                    value={typeFilter}
                                    onChange={e => setTypeFilter(e.target.value as 'all' | VoucherType)}
                                    className="w-full bg-gray-900/70 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                >
                                    <option value="all">جميع أنواع السندات</option>
                                    {VOUCHER_TYPES.map(t => (
                                        <option key={t} value={t}>
                                            {t}
                                        </option>
                                    ))}
                                </select>
                            </div>

                            <div className="xl:col-span-2">
                                <label className="block text-xs text-gray-400 mb-1">طريقة الدفع</label>
                                <select
                                    value={methodFilter}
                                    onChange={e => setMethodFilter(e.target.value as typeof methodFilter)}
                                    className="w-full bg-gray-900/70 text-white px-3 py-2 rounded-lg border border-gray-700 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                >
                                    <option value="all">الكل</option>
                                    <option value="نقدي">نقدي</option>
                                    <option value="شيك">شيك</option>
                                    <option value="تحويل بنكي">تحويل بنكي</option>
                                </select>
                            </div>

                            <div className="xl:col-span-3 grid grid-cols-2 gap-2">
                                <div>
                                    <label className="block text-xs text-gray-400 mb-1">من تاريخ</label>
                                    <input
                                        type="date"
                                        value={dateFrom}
                                        onChange={e => setDateFrom(e.target.value)}
                                        className="w-full bg-gray-900/70 text-white px-2.5 py-2 rounded-lg border border-gray-700 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs text-gray-400 mb-1">إلى تاريخ</label>
                                    <input
                                        type="date"
                                        value={dateTo}
                                        onChange={e => setDateTo(e.target.value)}
                                        className="w-full bg-gray-900/70 text-white px-2.5 py-2 rounded-lg border border-gray-700 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                    />
                                </div>
                            </div>
                        </div>

                        {/* Live Filtered Totals & Reset */}
                        <div className="pt-2.5 border-t border-gray-700/60 flex flex-wrap items-center justify-between gap-2 text-xs">
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-gray-400">
                                <span>
                                    السجلات المعروضة:{' '}
                                    <strong className="text-white font-mono tabular-nums">{formatNum(filteredVouchers.length)}</strong>
                                </span>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono tabular-nums text-emerald-400">
                                    مقبوضات: {formatAmount(filteredTotals.receipts)} {currencySymbol}
                                </span>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono tabular-nums text-rose-400">
                                    مدفوعات: {formatAmount(filteredTotals.disbursements)} {currencySymbol}
                                </span>
                                <span aria-hidden="true">·</span>
                                <span
                                    className={`font-mono tabular-nums font-semibold ${
                                        filteredTotals.net >= 0 ? 'text-emerald-300' : 'text-rose-300'
                                    }`}
                                >
                                    الصافي: {filteredTotals.net >= 0 ? '+' : ''}
                                    {formatAmount(filteredTotals.net)} {currencySymbol}
                                </span>
                            </div>

                            {hasActiveVoucherFilters && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        setSearchTerm('');
                                        setTypeFilter('all');
                                        setMethodFilter('all');
                                        setDateFrom('');
                                        setDateTo('');
                                    }}
                                    className="text-indigo-300 hover:text-white font-medium whitespace-nowrap shrink-0"
                                >
                                    إعادة تعيين الفلاتر
                                </button>
                            )}
                        </div>
                    </div>

                    {filteredVouchers.length === 0 ? (
                        <div className="bg-gray-800/90 rounded-xl border border-gray-700/70 p-12 text-center space-y-3">
                            <p className="text-gray-300 font-semibold">لا توجد سندات مطابقة لمعايير البحث الحالية.</p>
                            <div className="flex items-center justify-center gap-2">
                                {hasActiveVoucherFilters && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setSearchTerm('');
                                            setTypeFilter('all');
                                            setMethodFilter('all');
                                            setDateFrom('');
                                            setDateTo('');
                                        }}
                                        className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-sm font-medium"
                                    >
                                        إعادة تعيين الفلاتر
                                    </button>
                                )}
                                <button
                                    type="button"
                                    onClick={() => openCreateModal('قبض نقدي')}
                                    className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold"
                                >
                                    إصدار سند جديد
                                </button>
                            </div>
                        </div>
                    ) : (
                        <div className="bg-gray-800/90 rounded-xl border border-gray-700/70 overflow-hidden no-print">
                            <div className="overflow-x-auto">
                                <table className="w-full text-right text-sm">
                                    <thead className="border-b border-gray-700 text-gray-400 text-xs bg-gray-900/60">
                                        <tr>
                                            <th className="py-3.5 px-4 font-medium">رقم السند والتاريخ</th>
                                            <th className="py-3.5 px-4 font-medium">نوع السند</th>
                                            <th className="py-3.5 px-4 font-medium">الجهة / الحسابات</th>
                                            <th className="py-3.5 px-4 font-medium">الوسيلة والتفاصيل</th>
                                            <th className="py-3.5 px-4 font-medium text-left">المبلغ</th>
                                            <th className="py-3.5 px-4 font-medium text-center">إجراءات</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-700/70">
                                        {filteredVouchers.map(v => {
                                            const isCheck = isCheckType(v.type);
                                            const settled = getCheckSettled(v);
                                            const remCheck = round2(Math.max(0, v.amount - settled));
                                            const canAddInstallment =
                                                isCheck && remCheck > 0.01 && v.checkStatus !== 'مرتد';
                                            const dueDays = v.dueDate ? diffDaysFromToday(v.dueDate) : null;

                                            return (
                                                <tr key={v.id} className="hover:bg-gray-700/30 transition-colors">
                                                    <td className="py-3 px-4 whitespace-nowrap">
                                                        <div className="font-mono font-bold text-indigo-300">
                                                            {toArabicDigits(v.voucherNumber)}
                                                        </div>
                                                        <div className="text-xs font-mono tabular-nums text-gray-400 mt-0.5">
                                                            {toArabicDigits(v.date)}
                                                        </div>
                                                    </td>
                                                    <td className="py-3 px-4 whitespace-nowrap">
                                                        <span className={`font-semibold text-xs ${typeToneClass(v.type)}`}>
                                                            {v.type}
                                                        </span>
                                                        {v.linkedInvoiceId && (
                                                            <div className="text-xs font-mono text-gray-400 mt-0.5">
                                                                فاتورة: {toArabicDigits(v.linkedInvoiceId)}
                                                            </div>
                                                        )}
                                                    </td>
                                                    <td className="py-3 px-4">
                                                        <div className="font-medium text-white">
                                                            {resolvePartyDisplay(v)}
                                                        </div>
                                                        {v.notes && (
                                                            <div className="text-xs text-gray-400 mt-0.5 truncate max-w-xs">
                                                                {v.notes}
                                                            </div>
                                                        )}
                                                    </td>
                                                    <td className="py-3 px-4 text-xs">
                                                        <div className="text-gray-200">{v.paymentMethod}</div>
                                                        {v.checkNumber && (
                                                            <div className="text-gray-400 font-mono mt-0.5 flex flex-wrap items-center gap-1.5">
                                                                <span>شيك #{toArabicDigits(v.checkNumber)}</span>
                                                                <span aria-hidden="true">·</span>
                                                                <span className={checkStatusTone(v.checkStatus)}>
                                                                    {v.checkStatus || 'شيك'}
                                                                </span>
                                                                {v.dueDate && (
                                                                    <>
                                                                        <span aria-hidden="true">·</span>
                                                                        <span
                                                                            className={
                                                                                isCheck && remCheck > 0.01 && dueDays !== null && dueDays < 0
                                                                                    ? 'text-red-400'
                                                                                    : 'text-gray-400'
                                                                            }
                                                                        >
                                                                            استحقاق {toArabicDigits(v.dueDate)}
                                                                        </span>
                                                                    </>
                                                                )}
                                                            </div>
                                                        )}
                                                        {v.journalEntryId && (
                                                            <div className="text-gray-500 font-mono mt-0.5">
                                                                قيد: {v.journalEntryId}
                                                            </div>
                                                        )}
                                                    </td>
                                                    <td className="py-3 px-4 text-left whitespace-nowrap">
                                                        <div
                                                            className={`font-mono tabular-nums font-bold ${typeToneClass(v.type)}`}
                                                        >
                                                            {formatAmount(v.amount)} {currencySymbol}
                                                        </div>
                                                        {isCheck && (
                                                            <div className="text-xs font-mono tabular-nums text-gray-400 mt-0.5">
                                                                متبقي: {formatAmount(remCheck)}
                                                            </div>
                                                        )}
                                                    </td>
                                                    <td className="py-3 px-4">
                                                        <div className="flex items-center justify-center gap-1.5">
                                                            {canAddInstallment && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => openInstallmentModal(v)}
                                                                    className="px-2.5 py-1.5 rounded-lg bg-emerald-600/80 hover:bg-emerald-600 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                                                                >
                                                                    {v.type === 'قبض شيك' ? 'تحصيل دفعة' : 'تسديد دفعة'}
                                                                </button>
                                                            )}
                                                            {(isCheck || v.paymentMethod === 'شيك') && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => openCheckImageReview(v)}
                                                                    className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                                                                        v.checkImageUrl
                                                                            ? 'bg-emerald-900/50 hover:bg-emerald-700 text-emerald-200 hover:text-white border border-emerald-700/50'
                                                                            : 'bg-gray-700/80 hover:bg-indigo-600 text-gray-200 hover:text-white'
                                                                    }`}
                                                                    title="مراجعة أو إرفاق صورة الشيك"
                                                                >
                                                                    {v.checkImageUrl ? 'صورة الشيك' : 'إرفاق صورة'}
                                                                </button>
                                                            )}
                                                            <button
                                                                type="button"
                                                                onClick={() => openEditModal(v)}
                                                                className="p-1.5 rounded-lg bg-gray-700/80 hover:bg-amber-600 text-gray-200 hover:text-white transition-colors"
                                                                title="تعديل السند"
                                                            >
                                                                <PencilIcon className="w-4 h-4" />
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => {
                                                                    setViewingImageBroken(false);
                                                                    setViewingVoucher(v);
                                                                }}
                                                                className="p-1.5 rounded-lg bg-gray-700/80 hover:bg-indigo-600 text-gray-200 hover:text-white transition-colors"
                                                                title="معاينة وطباعة السند"
                                                            >
                                                                <EyeIcon className="w-4 h-4" />
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => setDeletingVoucher(v)}
                                                                className="p-1.5 rounded-lg bg-gray-700/80 hover:bg-red-600 text-gray-200 hover:text-white transition-colors"
                                                                title="حذف وعكس السند"
                                                            >
                                                                <TrashIcon className="w-4 h-4" />
                                                            </button>
                                                        </div>
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    )}
                </div>
            )}

            {/* TAB 2: Checks Installment Collection & Settlement Portfolio */}
            {activeTab === 'checks' && (
                <div className="space-y-4">
                    <div className="bg-gray-800/90 p-4 rounded-xl border border-gray-700/70 flex flex-col lg:flex-row justify-between items-stretch lg:items-center gap-3 no-print">
                        <div className="flex flex-wrap items-center gap-1 p-1 bg-gray-900/70 rounded-lg border border-gray-700/70">
                            {(
                                [
                                    { id: 'all', label: `الكل (${formatNum(checkTabCounts.all)})` },
                                    { id: 'due_attention', label: `متأخرة وقريبة (${formatNum(checkTabCounts.due_attention)})` },
                                    { id: 'incoming', label: `واردة (${formatNum(checkTabCounts.incoming)})` },
                                    { id: 'outgoing', label: `صادرة (${formatNum(checkTabCounts.outgoing)})` },
                                    { id: 'open', label: `مفتوحة (${formatNum(checkTabCounts.open)})` },
                                    { id: 'completed', label: `مكتملة (${formatNum(checkTabCounts.completed)})` },
                                    { id: 'bounced', label: `مرتدة (${formatNum(checkTabCounts.bounced)})` },
                                ] as { id: CheckSubFilter; label: string }[]
                            ).map(tab => (
                                <button
                                    key={tab.id}
                                    type="button"
                                    onClick={() => setCheckFilter(tab.id)}
                                    className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                                        checkFilter === tab.id
                                            ? tab.id === 'due_attention'
                                                ? 'bg-amber-600 text-white'
                                                : tab.id === 'bounced'
                                                ? 'bg-red-600 text-white'
                                                : 'bg-indigo-600 text-white'
                                            : 'text-gray-400 hover:text-white'
                                    }`}
                                >
                                    {tab.label}
                                </button>
                            ))}
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                            <div className="relative flex-1 lg:w-64">
                                <MagnifyingGlassIcon className="w-4 h-4 text-gray-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                                <input
                                    type="text"
                                    value={checkSearch}
                                    onChange={e => setCheckSearch(e.target.value)}
                                    placeholder="بحث برقم الشيك، البنك، الجهة..."
                                    className="w-full bg-gray-900/70 text-white pr-9 pl-3 py-2 rounded-lg border border-gray-700 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                />
                            </div>
                            <button
                                type="button"
                                onClick={() => openCreateModal('قبض شيك')}
                                className="px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold whitespace-nowrap shrink-0"
                            >
                                + قبض شيك
                            </button>
                            <button
                                type="button"
                                onClick={() => openCreateModal('صرف شيك')}
                                className="px-3.5 py-2 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold whitespace-nowrap shrink-0"
                            >
                                + صرف شيك
                            </button>
                        </div>
                    </div>

                    {checkVouchers.length === 0 ? (
                        <div className="bg-gray-800/90 rounded-xl border border-gray-700/70 p-12 text-center space-y-3 no-print">
                            <p className="text-gray-300 font-semibold">لا توجد شيكات مسجلة ضمن هذا التصنيف.</p>
                            <div className="flex justify-center gap-2">
                                {checkFilter !== 'all' && (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setCheckFilter('all');
                                            setCheckSearch('');
                                        }}
                                        className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-sm font-medium"
                                    >
                                        عرض كل الشيكات
                                    </button>
                                )}
                                <button
                                    type="button"
                                    onClick={() => openCreateModal('قبض شيك')}
                                    className="px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold"
                                >
                                    تسجيل شيك قبض جديد
                                </button>
                            </div>
                        </div>
                    ) : (
                        <div className="bg-gray-800/90 rounded-xl border border-gray-700/70 overflow-hidden no-print">
                            <div className="overflow-x-auto">
                                <table className="w-full text-right text-sm">
                                    <thead className="border-b border-gray-700 text-gray-400 text-xs bg-gray-900/60">
                                        <tr>
                                            <th className="py-3.5 px-4 font-medium">بيانات الشيك</th>
                                            <th className="py-3.5 px-4 font-medium">النوع والجهة</th>
                                            <th className="py-3.5 px-4 font-medium">تاريخ الاستحقاق</th>
                                            <th className="py-3.5 px-4 font-medium text-left">إجمالي الشيك</th>
                                            <th className="py-3.5 px-4 font-medium text-left">المحصل / المسدد</th>
                                            <th className="py-3.5 px-4 font-medium text-left">المتبقي</th>
                                            <th className="py-3.5 px-4 font-medium text-center">إجراءات الدفعات</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-700/70">
                                        {checkVouchers.map(v => {
                                            const isIncoming = v.type === 'قبض شيك';
                                            const settled = getCheckSettled(v);
                                            const remaining = round2(Math.max(0, v.amount - settled));
                                            const pct = v.amount > 0 ? Math.min(100, Math.round((settled / v.amount) * 100)) : 0;
                                            const isExpanded = expandedCheckId === v.id;
                                            const installments = v.checkInstallments || [];
                                            const isBounced = v.checkStatus === 'مرتد';
                                            const isCompleted =
                                                v.checkStatus === 'محصّل بالكامل' ||
                                                v.checkStatus === 'مسدد بالكامل' ||
                                                remaining <= 0.01;
                                            const dueIso = (v.dueDate || v.date).slice(0, 10);
                                            const daysRem = diffDaysFromToday(dueIso);

                                            const maturityText = isCompleted
                                                ? 'مكتمل التسوية'
                                                : isBounced
                                                ? 'مرتد — متوقف'
                                                : daysRem < 0
                                                ? `متأخر منذ ${formatNum(Math.abs(daysRem))} يوم`
                                                : daysRem === 0
                                                ? 'يستحق اليوم'
                                                : daysRem <= 14
                                                ? `خلال ${formatNum(daysRem)} يوم`
                                                : `متبقي ${formatNum(daysRem)} يوم`;

                                            const maturityClass = isCompleted
                                                ? 'text-emerald-400'
                                                : isBounced || daysRem < 0
                                                ? 'text-red-400'
                                                : daysRem <= 14
                                                ? 'text-amber-400'
                                                : 'text-gray-400';

                                            return (
                                                <React.Fragment key={v.id}>
                                                    <tr className="hover:bg-gray-700/30 transition-colors">
                                                        <td className="py-3 px-4 whitespace-nowrap">
                                                            <div className="font-mono font-bold text-white">
                                                                #{toArabicDigits(v.checkNumber || v.voucherNumber)}
                                                            </div>
                                                            <div className="text-xs text-gray-400 mt-0.5">
                                                                {v.bankName || 'بنك غير محدد'} · <span className="font-mono">{toArabicDigits(v.voucherNumber)}</span>
                                                            </div>
                                                        </td>
                                                        <td className="py-3 px-4">
                                                            <div className="flex items-center gap-2 text-xs">
                                                                <span className={`font-semibold ${isIncoming ? 'text-emerald-400' : 'text-rose-400'}`}>
                                                                    {isIncoming ? 'قبض شيك (تحصيل)' : 'صرف شيك (سداد)'}
                                                                </span>
                                                                <span className="text-gray-600" aria-hidden="true">·</span>
                                                                <span className={`font-semibold ${checkStatusTone(v.checkStatus)}`}>
                                                                    {v.checkStatus}
                                                                </span>
                                                            </div>
                                                            <div className="font-medium text-white mt-0.5">
                                                                {resolvePartyDisplay(v)}
                                                            </div>
                                                        </td>
                                                        <td className="py-3 px-4 whitespace-nowrap">
                                                            <div className="font-mono tabular-nums text-xs font-semibold text-gray-200">
                                                                {toArabicDigits(dueIso)}
                                                            </div>
                                                            <div className={`text-[11px] font-mono tabular-nums font-medium mt-0.5 ${maturityClass}`}>
                                                                {maturityText}
                                                            </div>
                                                        </td>
                                                        <td className="py-3 px-4 text-left font-mono tabular-nums font-bold text-white whitespace-nowrap">
                                                            {formatAmount(v.amount)} {currencySymbol}
                                                        </td>
                                                        <td className="py-3 px-4 text-left whitespace-nowrap">
                                                            <div className="font-mono tabular-nums font-semibold text-emerald-400">
                                                                {formatAmount(settled)} {currencySymbol}
                                                            </div>
                                                            <div className="mt-1 h-1.5 w-24 mr-auto rounded-full bg-gray-900 overflow-hidden">
                                                                <div
                                                                    className={`h-full ${isBounced ? 'bg-red-500' : 'bg-emerald-500'}`}
                                                                    style={{ width: `${pct}%` }}
                                                                />
                                                            </div>
                                                        </td>
                                                        <td className="py-3 px-4 text-left font-mono tabular-nums font-bold whitespace-nowrap">
                                                            <span className={remaining > 0.01 ? 'text-amber-400' : 'text-gray-400'}>
                                                                {formatAmount(remaining)} {currencySymbol}
                                                            </span>
                                                        </td>
                                                        <td className="py-3 px-4">
                                                            <div className="flex items-center justify-center gap-1.5">
                                                                {remaining > 0.01 && !isBounced && (
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => openInstallmentModal(v)}
                                                                        className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                                                                    >
                                                                        {isIncoming ? 'تحصيل دفعة' : 'تسديد دفعة'}
                                                                    </button>
                                                                )}
                                                                {isBounced && (
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => handleReopenBouncedCheck(v)}
                                                                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-600/80 hover:bg-amber-600 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                                                                        title="إعادة تنشيط الشيك المرتد للتحصيل أو السداد"
                                                                    >
                                                                        <ArrowPathIcon className="w-3.5 h-3.5" />
                                                                        إعادة إيداع
                                                                    </button>
                                                                )}
                                                                <button
                                                                    type="button"
                                                                    onClick={() => openCheckImageReview(v)}
                                                                    className={`px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                                                                        v.checkImageUrl
                                                                            ? 'bg-emerald-900/60 hover:bg-emerald-700 text-emerald-200 hover:text-white border border-emerald-700/60'
                                                                            : 'bg-gray-700/80 hover:bg-gray-600 text-gray-200'
                                                                    }`}
                                                                >
                                                                    {v.checkImageUrl ? 'مراجعة الصورة' : 'إرفاق صورة'}
                                                                </button>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => setExpandedCheckId(isExpanded ? null : v.id)}
                                                                    className="px-2.5 py-1.5 rounded-lg bg-gray-700/80 hover:bg-gray-600 text-gray-200 text-xs font-medium transition-colors whitespace-nowrap shrink-0"
                                                                >
                                                                    الدفعات ({formatNum(installments.length)})
                                                                </button>
                                                                {remaining > 0.01 && !isBounced && (
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => setBouncingCheck(v)}
                                                                        className="px-2.5 py-1.5 rounded-lg bg-gray-700/80 hover:bg-red-700 text-gray-300 hover:text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0"
                                                                    >
                                                                        مرتد
                                                                    </button>
                                                                )}
                                                                <button
                                                                    type="button"
                                                                    onClick={() => openEditModal(v)}
                                                                    className="p-1.5 rounded-lg bg-gray-700/80 hover:bg-amber-600 text-gray-200 hover:text-white transition-colors"
                                                                    title="تعديل بيانات الشيك"
                                                                >
                                                                    <PencilIcon className="w-4 h-4" />
                                                                </button>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => {
                                                                        setViewingImageBroken(false);
                                                                        setViewingVoucher(v);
                                                                    }}
                                                                    className="p-1.5 rounded-lg bg-gray-700/80 hover:bg-indigo-600 text-gray-200 hover:text-white transition-colors"
                                                                    title="معاينة وطباعة"
                                                                >
                                                                    <PrinterIcon className="w-4 h-4" />
                                                                </button>
                                                            </div>
                                                        </td>
                                                    </tr>

                                                    {isExpanded && (
                                                        <tr className="bg-gray-900/50">
                                                            <td colSpan={7} className="px-6 py-4">
                                                                <div className="space-y-2.5">
                                                                    <div className="flex items-center justify-between text-xs text-gray-400">
                                                                        <span>
                                                                            سجل الدفعات على الشيك #{toArabicDigits(v.checkNumber || v.voucherNumber)} ({formatNum(installments.length)} دفعة)
                                                                        </span>
                                                                        {remaining > 0.01 && !isBounced && (
                                                                            <button
                                                                                type="button"
                                                                                onClick={() => openInstallmentModal(v)}
                                                                                className="text-indigo-300 hover:text-white font-semibold"
                                                                            >
                                                                                + إضافة دفعة جديدة
                                                                            </button>
                                                                        )}
                                                                    </div>
                                                                    {installments.length === 0 ? (
                                                                        <p className="text-xs text-gray-500">
                                                                            لم يتم تسجيل أي دفعات على هذا الشيك بعد.
                                                                        </p>
                                                                    ) : (
                                                                        <table className="w-full text-right text-xs border border-gray-700/70 rounded-lg overflow-hidden">
                                                                            <thead className="bg-gray-800 text-gray-400">
                                                                                <tr>
                                                                                    <th className="py-2 px-3">التاريخ</th>
                                                                                    <th className="py-2 px-3">المرجع</th>
                                                                                    <th className="py-2 px-3">الوسيلة والحساب</th>
                                                                                    <th className="py-2 px-3 text-left">مبلغ الدفعة</th>
                                                                                    <th className="py-2 px-3">ملاحظات</th>
                                                                                    <th className="py-2 px-3 text-center">إجراء</th>
                                                                                </tr>
                                                                            </thead>
                                                                            <tbody className="divide-y divide-gray-700/60">
                                                                                {installments.map(inst => (
                                                                                    <tr key={inst.id}>
                                                                                        <td className="py-2 px-3 font-mono tabular-nums text-gray-300">{toArabicDigits(inst.date)}</td>
                                                                                        <td className="py-2 px-3 font-mono text-indigo-300">{inst.reference || '—'}</td>
                                                                                        <td className="py-2 px-3 text-gray-300">
                                                                                            {inst.method}
                                                                                            {inst.accountId && accountMap.get(inst.accountId)
                                                                                                ? ` · ${accountMap.get(inst.accountId)?.name}`
                                                                                                : ''}
                                                                                        </td>
                                                                                        <td className="py-2 px-3 text-left font-mono tabular-nums font-bold text-emerald-400">
                                                                                            {formatAmount(inst.amount)} {currencySymbol}
                                                                                        </td>
                                                                                        <td className="py-2 px-3 text-gray-400">{inst.notes || '—'}</td>
                                                                                        <td className="py-2 px-3 text-center">
                                                                                            <button
                                                                                                type="button"
                                                                                                onClick={() => setDeletingInstallment({ voucher: v, inst })}
                                                                                                className="p-1 rounded bg-gray-800 hover:bg-red-700 text-gray-400 hover:text-white transition-colors"
                                                                                                title="حذف وعكس الدفعة"
                                                                                            >
                                                                                                <TrashIcon className="w-3.5 h-3.5" />
                                                                                            </button>
                                                                                        </td>
                                                                                    </tr>
                                                                                ))}
                                                                            </tbody>
                                                                        </table>
                                                                    )}
                                                                </div>
                                                            </td>
                                                        </tr>
                                                    )}
                                                </React.Fragment>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    )}
                </div>
            )}

            {/* TAB 3: Treasury Balances, Expenses & Cash Transfers Summary */}
            {activeTab === 'treasury' && (
                <div className="space-y-6 no-print">
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                        {/* Treasury Accounts Balances */}
                        <div className="lg:col-span-6 bg-gray-800/90 rounded-xl border border-gray-700/70 p-5 space-y-4">
                            <div className="flex items-center justify-between gap-2">
                                <div>
                                    <h3 className="text-lg font-bold text-white">أرصدة الخزائن والبنوك</h3>
                                    <p className="text-xs text-gray-400 mt-0.5">محسوبة مباشرة من دفتر الأستاذ وحركات السندات المرحلة</p>
                                </div>
                                <div className="flex items-center gap-2">
                                    <button
                                        type="button"
                                        onClick={() => openCreateModal('تحويل نقدي')}
                                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold whitespace-nowrap shrink-0"
                                    >
                                        <ArrowsRightLeftIcon className="w-4 h-4" />
                                        تحويل نقدي
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => openCreateModal('سند تحويل')}
                                        className="px-3 py-1.5 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-xs font-semibold whitespace-nowrap shrink-0"
                                    >
                                        سند تحويل
                                    </button>
                                </div>
                            </div>

                            <div className="divide-y divide-gray-700/70">
                                {treasuryBalances.map(tb => (
                                    <div key={tb.account.id} className="py-3 flex items-center justify-between gap-4">
                                        <div>
                                            <div className="font-semibold text-white text-sm">{tb.account.name}</div>
                                            <div className="text-xs text-gray-400 font-mono mt-0.5">
                                                {toArabicDigits(tb.account.code || tb.account.id)} · وارد: {formatAmount(tb.debitSum)} / صادر: {formatAmount(tb.creditSum)}
                                            </div>
                                        </div>
                                        <div
                                            className={`text-left font-mono tabular-nums font-bold text-lg whitespace-nowrap ${
                                                tb.balance >= 0 ? 'text-emerald-400' : 'text-red-400'
                                            }`}
                                        >
                                            {formatAmount(tb.balance)} {currencySymbol}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>

                        {/* Expenses Analysis */}
                        <div className="lg:col-span-6 bg-gray-800/90 rounded-xl border border-gray-700/70 p-5 space-y-4">
                            <div className="flex items-center justify-between gap-2">
                                <div>
                                    <h3 className="text-lg font-bold text-white">تحليل سندات المصروفات</h3>
                                    <p className="text-xs text-gray-400 mt-0.5 font-mono tabular-nums">
                                        الإجمالي المعتمد: {formatAmount(expensesByCategory.grandTotal)} {currencySymbol}
                                    </p>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => openCreateModal('سند مصروفات')}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-semibold whitespace-nowrap shrink-0"
                                >
                                    <BanknotesIcon className="w-4 h-4" />
                                    + سند مصروفات
                                </button>
                            </div>

                            {expensesByCategory.rows.length === 0 ? (
                                <p className="text-sm text-gray-400 py-8 text-center">لم يتم تسجيل سندات مصروفات بعد.</p>
                            ) : (
                                <div className="divide-y divide-gray-700/70">
                                    {expensesByCategory.rows.map(([cat, stat]) => {
                                        const pct =
                                            expensesByCategory.grandTotal > 0
                                                ? Math.round((stat.total / expensesByCategory.grandTotal) * 100)
                                                : 0;
                                        return (
                                            <div key={cat} className="py-3 space-y-1.5">
                                                <div className="flex items-center justify-between gap-4">
                                                    <div>
                                                        <div className="font-medium text-white text-sm">{cat}</div>
                                                        <div className="text-xs text-gray-400 font-mono tabular-nums mt-0.5">
                                                            عدد السندات: {formatNum(stat.count)} · {formatArabicPercent(pct, 0)}
                                                        </div>
                                                    </div>
                                                    <div className="font-mono tabular-nums font-bold text-amber-400 whitespace-nowrap">
                                                        {formatAmount(stat.total)} {currencySymbol}
                                                    </div>
                                                </div>
                                                <div className="h-1.5 w-full bg-gray-900 rounded-full overflow-hidden">
                                                    <div
                                                        className="h-full bg-amber-500 rounded-full"
                                                        style={{ width: `${pct}%` }}
                                                    />
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Recent Transfers Ledger */}
                    <div className="bg-gray-800/90 rounded-xl border border-gray-700/70 overflow-hidden">
                        <div className="p-5 border-b border-gray-700/80 flex items-center justify-between gap-3">
                            <div>
                                <h3 className="text-lg font-bold text-white">سجل التحويلات النقدية وسندات التحويل</h3>
                                <p className="text-xs text-gray-400 mt-0.5">حركات التغذية والتحويل بين الصناديق والحسابات البنكية</p>
                            </div>
                        </div>
                        {recentTransfers.length === 0 ? (
                            <div className="p-8 text-center text-sm text-gray-400">
                                لا توجد سندات تحويل أو تحويلات نقدية مسجلة بعد.
                            </div>
                        ) : (
                            <div className="overflow-x-auto">
                                <table className="w-full text-right text-xs">
                                    <thead className="border-b border-gray-700 text-gray-400 bg-gray-900/60">
                                        <tr>
                                            <th className="py-3 px-4 font-medium">رقم السند والتاريخ</th>
                                            <th className="py-3 px-4 font-medium">النوع</th>
                                            <th className="py-3 px-4 font-medium">مسار التحويل</th>
                                            <th className="py-3 px-4 font-medium">البيان</th>
                                            <th className="py-3 px-4 font-medium text-left">المبلغ</th>
                                            <th className="py-3 px-4 font-medium text-center">إجراء</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-700/70">
                                        {recentTransfers.map(trf => (
                                            <tr key={trf.id} className="hover:bg-gray-700/30 transition-colors">
                                                <td className="py-3 px-4 font-mono whitespace-nowrap">
                                                    <div className="font-bold text-indigo-300">{toArabicDigits(trf.voucherNumber)}</div>
                                                    <div className="text-gray-400 tabular-nums mt-0.5">{toArabicDigits(trf.date)}</div>
                                                </td>
                                                <td className="py-3 px-4 font-semibold text-indigo-300 whitespace-nowrap">
                                                    {trf.type}
                                                </td>
                                                <td className="py-3 px-4 text-white font-medium">
                                                    {resolvePartyDisplay(trf)}
                                                </td>
                                                <td className="py-3 px-4 text-gray-400">{trf.notes || '—'}</td>
                                                <td className="py-3 px-4 text-left font-mono tabular-nums font-bold text-indigo-300 whitespace-nowrap">
                                                    {formatAmount(trf.amount)} {currencySymbol}
                                                </td>
                                                <td className="py-3 px-4 text-center whitespace-nowrap">
                                                    <button
                                                        type="button"
                                                        onClick={() => {
                                                            setViewingImageBroken(false);
                                                            setViewingVoucher(trf);
                                                        }}
                                                        className="px-2.5 py-1 rounded bg-gray-700 hover:bg-indigo-600 text-gray-200 hover:text-white text-xs font-medium transition-colors"
                                                    >
                                                        معاينة
                                                    </button>
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* Modal 1: Issue OR Edit Voucher */}
            <Modal
                isOpen={isCreateModalOpen}
                onClose={() => {
                    setIsCreateModalOpen(false);
                    setEditingVoucher(null);
                }}
                title={editingVoucher ? `تعديل ${editingVoucher.type} — ${toArabicDigits(editingVoucher.voucherNumber)}` : `إصدار ${formType}`}
                subtitle={
                    editingVoucher
                        ? 'تحديث بيانات السند مع مزامنة القيد المحاسبي والفاتورة المرتبطة تلقائياً'
                        : 'تسجيل السند المالي مع ربط اختياري بالفواتير وترحيل قيد محاسبي متوازن لدفتر الأستاذ'
                }
                size="lg"
            >
                <form onSubmit={handleSaveVoucher} className="space-y-4">
                    {formError && (
                        <div className="p-3 rounded-lg bg-red-950/50 border border-red-500/40 text-red-300 text-sm">
                            {formError}
                        </div>
                    )}

                    {/* Categorized Voucher Type Selector (locked to same category check/non-check when editing check with installments) */}
                    <div>
                        <label className="block text-xs text-gray-400 mb-2">نوع السند المالي</label>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                            {VOUCHER_TYPE_GROUPS.map(group => (
                                <div
                                    key={group.label}
                                    className="p-2.5 rounded-lg bg-gray-900/50 border border-gray-700/70 space-y-1.5"
                                >
                                    <div className="text-[11px] font-medium text-gray-400">{group.label}</div>
                                    <div className="flex flex-wrap gap-1.5">
                                        {group.types.map(vType => {
                                            const lockedOnEdit = Boolean(
                                                editingVoucher &&
                                                    isCheckType(editingVoucher.type) &&
                                                    vType !== editingVoucher.type
                                            );
                                            return (
                                                <button
                                                    key={vType}
                                                    type="button"
                                                    disabled={lockedOnEdit}
                                                    onClick={() => applyDefaultsForType(vType)}
                                                    className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-40 disabled:cursor-not-allowed ${
                                                        formType === vType
                                                            ? 'bg-indigo-600 text-white'
                                                            : 'bg-gray-800 text-gray-300 hover:bg-gray-700 hover:text-white'
                                                    }`}
                                                >
                                                    {vType}
                                                </button>
                                            );
                                        })}
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>

                    {/* Core Row: Number, Date, Amount, Payment Method */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                        <div>
                            <label className="block text-xs text-gray-400 mb-1">رقم السند</label>
                            <input
                                type="text"
                                required
                                value={formNumber}
                                onChange={e => setFormNumber(e.target.value)}
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            />
                        </div>
                        <div>
                            <label className="block text-xs text-gray-400 mb-1">التاريخ</label>
                            <input
                                type="date"
                                required
                                value={formDate}
                                onChange={e => setFormDate(e.target.value)}
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            />
                        </div>
                        <div>
                            <div className="flex items-center justify-between mb-1">
                                <label className="text-xs text-gray-400">المبلغ ({currencySymbol})</label>
                                {selectedLinkedInvoiceInfo && selectedLinkedInvoiceInfo.remaining > 0 && (
                                    <button
                                        type="button"
                                        onClick={() => setFormAmount(String(selectedLinkedInvoiceInfo.remaining))}
                                        className="text-[11px] text-indigo-300 hover:text-white font-medium"
                                    >
                                        متبقي الفاتورة ({formatAmount(selectedLinkedInvoiceInfo.remaining)})
                                    </button>
                                )}
                            </div>
                            <ArabicNumberInput
                                step={0.01}
                                min={0.01}
                                allowEmpty={true}
                                required
                                value={formAmount}
                                onTextChange={val => setFormAmount(val)}
                                placeholder="٠٫٠٠"
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            />
                        </div>
                        <div>
                            <label className="block text-xs text-gray-400 mb-1">طريقة الدفع</label>
                            <select
                                value={formMethod}
                                disabled={
                                    isCheckType(formType) ||
                                    formType === 'قبض نقدي' ||
                                    formType === 'صرف نقدي' ||
                                    formType === 'تحويل نقدي'
                                }
                                onChange={e => handleFormMethodChange(e.target.value as 'نقدي' | 'شيك' | 'تحويل بنكي')}
                                className="w-full bg-gray-700 disabled:opacity-70 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            >
                                <option value="نقدي">نقدي</option>
                                <option value="تحويل بنكي">تحويل بنكي</option>
                                <option value="شيك">شيك</option>
                            </select>
                        </div>
                    </div>

                    {/* Dynamic Party / Invoice / Expense Fields */}
                    {(formType === 'دفعة عميل' || formType === 'قبض شيك') && (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            <div>
                                <label className="block text-xs text-gray-400 mb-1">العميل</label>
                                <select
                                    value={formCustomerId}
                                    onChange={e => handleFormCustomerChange(e.target.value)}
                                    className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                >
                                    <option value="">-- اختر عميل (أو اكتب جهة مخصصة أدناه) --</option>
                                    {customers.map(c => (
                                        <option key={c.id} value={c.id}>
                                            {c.name}
                                        </option>
                                    ))}
                                </select>
                            </div>
                            <div>
                                <label className="block text-xs text-gray-400 mb-1">ربط بفاتورة مبيعات آجلة / جزئية (اختياري)</label>
                                <select
                                    value={formLinkedInvoiceId}
                                    onChange={e => handleSelectCustomerInvoice(e.target.value)}
                                    className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                >
                                    <option value="">بدون ربط بفاتورة محددة</option>
                                    {openSalesInvoices
                                        .filter(x => !formCustomerId || x.inv.customerId === formCustomerId)
                                        .map(x => (
                                            <option key={x.inv.id} value={x.inv.id}>
                                                {toArabicDigits(x.inv.id)} — المتبقي: {formatAmount(x.remaining)} {currencySymbol}
                                            </option>
                                        ))}
                                </select>
                            </div>
                        </div>
                    )}

                    {(formType === 'دفعة مورد' || formType === 'صرف شيك') && (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            <div>
                                <label className="block text-xs text-gray-400 mb-1">المورد</label>
                                <select
                                    value={formSupplierId}
                                    onChange={e => handleFormSupplierChange(e.target.value)}
                                    className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                >
                                    <option value="">-- اختر مورد (أو اكتب جهة مخصصة أدناه) --</option>
                                    {suppliers.map(s => (
                                        <option key={s.id} value={s.id}>
                                            {s.name}
                                        </option>
                                    ))}
                                </select>
                            </div>
                            <div>
                                <label className="block text-xs text-gray-400 mb-1">ربط بفاتورة مشتريات آجلة / جزئية (اختياري)</label>
                                <select
                                    value={formLinkedInvoiceId}
                                    onChange={e => handleSelectSupplierInvoice(e.target.value)}
                                    className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                >
                                    <option value="">بدون ربط بفاتورة محددة</option>
                                    {openPurchaseInvoices
                                        .filter(x => !formSupplierId || x.inv.supplierId === formSupplierId)
                                        .map(x => (
                                            <option key={x.inv.id} value={x.inv.id}>
                                                {toArabicDigits(x.inv.id)} — المتبقي: {formatAmount(x.remaining)} {currencySymbol}
                                            </option>
                                        ))}
                                </select>
                            </div>
                        </div>
                    )}

                    {formType === 'سند مصروفات' && (
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            <div>
                                <label className="block text-xs text-gray-400 mb-1">بند المصروف</label>
                                <select
                                    value={formExpenseCategory}
                                    onChange={e => {
                                        const cat = e.target.value;
                                        setFormExpenseCategory(cat);
                                        if (cat.includes('رواتب')) setFormToAccountId(payrollExpenseAccountId);
                                        else setFormToAccountId(defaultExpenseAccountId);
                                    }}
                                    className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                >
                                    {EXPENSE_CATEGORIES.map(c => (
                                        <option key={c} value={c}>
                                            {c}
                                        </option>
                                    ))}
                                </select>
                            </div>
                            <div>
                                <label className="block text-xs text-gray-400 mb-1">المستفيد / الجهة المنصرف لها</label>
                                <input
                                    type="text"
                                    value={formPartyName}
                                    onChange={e => setFormPartyName(e.target.value)}
                                    placeholder="مثال: شركة الكهرباء، شركة الشحن..."
                                    className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                />
                            </div>
                        </div>
                    )}

                    {!isTransferSide(formType) && formType !== 'سند مصروفات' && !formCustomerId && !formSupplierId && (
                        <div>
                            <label className="block text-xs text-gray-400 mb-1">اسم المستفيد / الجهة</label>
                            <input
                                type="text"
                                value={formPartyName}
                                onChange={e => setFormPartyName(e.target.value)}
                                placeholder="اكتب اسم الجهة أو المستفيد..."
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            />
                        </div>
                    )}

                    {/* Check Details */}
                    {(isCheckType(formType) || formMethod === 'شيك') && (
                        <div className="p-3.5 rounded-lg bg-gray-900/60 border border-gray-700/80 space-y-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <p className="text-xs font-semibold text-indigo-300">بيانات الشيك وجدولة الاستحقاق</p>
                                <div className="flex flex-wrap items-center gap-1">
                                    {[
                                        { label: 'اليوم', days: 0 },
                                        { label: '+٧ أيام', days: 7 },
                                        { label: '+١٥ يوم', days: 15 },
                                        { label: '+٣٠ يوم', days: 30 },
                                        { label: '+٦٠ يوم', days: 60 },
                                    ].map(preset => (
                                        <button
                                            key={preset.label}
                                            type="button"
                                            onClick={() => setFormDueDate(addDaysToTodayIso(preset.days))}
                                            className="px-2 py-0.5 rounded bg-gray-800 hover:bg-gray-700 text-[11px] text-gray-300 hover:text-white border border-gray-700 transition-colors whitespace-nowrap shrink-0"
                                        >
                                            {preset.label}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                                <div>
                                    <label className="block text-xs text-gray-400 mb-1">رقم الشيك</label>
                                    <input
                                        type="text"
                                        required
                                        value={formCheckNumber}
                                        onChange={e => setFormCheckNumber(e.target.value)}
                                        placeholder="CHQ-٩٩٤٠١٢"
                                        className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs text-gray-400 mb-1">البنك المسحوب عليه</label>
                                    <input
                                        type="text"
                                        value={formBankName}
                                        onChange={e => setFormBankName(e.target.value)}
                                        placeholder="البنك الأهلي المصري / CIB"
                                        className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs text-gray-400 mb-1">تاريخ الاستحقاق</label>
                                    <input
                                        type="date"
                                        value={formDueDate}
                                        onChange={e => setFormDueDate(e.target.value)}
                                        className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                    />
                                </div>
                                {isCheckType(formType) && !editingVoucher && (
                                    <div>
                                        <label className="block text-xs text-gray-400 mb-1">دفعة فورية (اختياري)</label>
                                        <ArabicNumberInput
                                            step={0.01}
                                            min={0}
                                            allowEmpty={true}
                                            value={formInitialPaidOnCheck}
                                            onTextChange={val => setFormInitialPaidOnCheck(val)}
                                            className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                        />
                                    </div>
                                )}
                            </div>

                            {/* Scanned Check Image Drag & Drop / Upload / URL Attachment */}
                            <div
                                onDragOver={e => {
                                    e.preventDefault();
                                    setIsCreateDropActive(true);
                                }}
                                onDragLeave={() => setIsCreateDropActive(false)}
                                onDrop={handleCreateCheckDrop}
                                className={`p-3 rounded-lg border transition-colors space-y-2.5 ${
                                    isCreateDropActive
                                        ? 'border-indigo-400 bg-indigo-950/30'
                                        : 'border-gray-700/70 bg-gray-900/40'
                                }`}
                            >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <label className="text-xs font-medium text-gray-300">
                                        صورة الشيك الممسوح ضوئياً (اسحب وأفلت هنا أو ارفع ملفاً / الصق رابطاً)
                                    </label>
                                    <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600/80 hover:bg-indigo-600 text-white text-xs font-semibold cursor-pointer transition-colors whitespace-nowrap shrink-0">
                                        <ArrowUpTrayIcon className="w-3.5 h-3.5" />
                                        {isCompressingImage ? 'جاري المعالجة...' : 'رفع صورة من الجهاز'}
                                        <input
                                            type="file"
                                            accept="image/*"
                                            onChange={handleCreateCheckFileChange}
                                            className="hidden"
                                        />
                                    </label>
                                </div>

                                <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-center">
                                    <input
                                        type="url"
                                        value={formCheckImageUrl.startsWith('data:') ? '' : formCheckImageUrl}
                                        onChange={e => {
                                            setFormCheckImageUrl(e.target.value);
                                            setFormCheckImageName(e.target.value ? 'رابط صورة خارجي' : '');
                                            setFormCheckImageBroken(false);
                                        }}
                                        placeholder="أو الصق رابط صورة الشيك هنا (https://...)..."
                                        className="flex-1 bg-gray-800 text-white px-3 py-1.5 rounded-lg border border-gray-700 text-xs font-mono placeholder:font-sans focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                    />
                                    {formCheckImageUrl && (
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setFormCheckImageUrl('');
                                                setFormCheckImageName('');
                                                setFormCheckImageBroken(false);
                                            }}
                                            className="px-3 py-1.5 rounded-lg bg-red-900/50 hover:bg-red-800 text-red-200 text-xs font-medium whitespace-nowrap shrink-0"
                                        >
                                            إزالة الصورة
                                        </button>
                                    )}
                                </div>

                                {formCheckImageUrl && isSafeImageSrc(formCheckImageUrl) && (
                                    <div className="flex items-center gap-3 p-2.5 rounded-lg bg-gray-800/80 border border-gray-700">
                                        {!formCheckImageBroken ? (
                                            <img
                                                src={formCheckImageUrl}
                                                alt={`معاينة صورة الشيك ${formCheckNumber || ''}`}
                                                referrerPolicy="no-referrer"
                                                onError={() => setFormCheckImageBroken(true)}
                                                className="w-28 h-16 object-cover rounded border border-gray-600 bg-white shrink-0"
                                            />
                                        ) : (
                                            <div className="w-28 h-16 rounded border border-amber-700/60 bg-gray-900 flex items-center justify-center text-[11px] text-amber-300 text-center px-2 shrink-0">
                                                تعذر تحميل المعاينة
                                            </div>
                                        )}
                                        <div className="min-w-0 flex-1 text-xs">
                                            <p className="text-emerald-400 font-semibold">تم إرفاق صورة الشيك</p>
                                            <p className="text-gray-400 truncate mt-0.5">{formCheckImageName || 'صورة مرفقة'}</p>
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>
                    )}

                    {/* Accounting Mapping */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div>
                            <label className="block text-xs text-gray-400 mb-1">
                                {isTransferSide(formType)
                                    ? 'من حساب / خزينة (الدائن)'
                                    : isReceiptSide(formType)
                                    ? 'من حساب (الطرف الدائن)'
                                    : 'من حساب الصرف / الخزينة (الدائن)'}
                            </label>
                            <select
                                value={formFromAccountId}
                                onChange={e => setFormFromAccountId(e.target.value)}
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            >
                                {accounts.map(a => (
                                    <option key={a.id} value={a.id}>
                                        {a.code ? `${toArabicDigits(a.code)} — ` : ''}{a.name}
                                    </option>
                                ))}
                            </select>
                        </div>
                        <div>
                            <label className="block text-xs text-gray-400 mb-1">
                                {isTransferSide(formType)
                                    ? 'إلى حساب / خزينة (المدين)'
                                    : isReceiptSide(formType)
                                    ? 'إلى حساب الإيداع / الخزينة (المدين)'
                                    : 'لحساب المستفيد / المصروف (المدين)'}
                            </label>
                            <select
                                value={formToAccountId}
                                onChange={e => setFormToAccountId(e.target.value)}
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            >
                                {accounts.map(a => (
                                    <option key={a.id} value={a.id}>
                                        {a.code ? `${toArabicDigits(a.code)} — ` : ''}{a.name}
                                    </option>
                                ))}
                            </select>
                        </div>
                    </div>

                    {/* Live Accounting Preview */}
                    {formPostJournal && formFromAccountId && formToAccountId && Number(formAmount) > 0 && (
                        <div className="px-3.5 py-2.5 rounded-lg bg-gray-900/50 border border-gray-700/70 text-xs flex flex-wrap items-center justify-between gap-2 text-gray-300">
                            <span>
                                <strong className="text-emerald-400">مدين (+):</strong>{' '}
                                {accountMap.get(formToAccountId)?.name || '—'}
                            </span>
                            <span className="text-gray-500">←</span>
                            <span>
                                <strong className="text-rose-400">دائن (-):</strong>{' '}
                                {accountMap.get(formFromAccountId)?.name || '—'}
                            </span>
                            <span className="font-mono tabular-nums font-bold text-indigo-300">
                                {formatAmount(Number(formAmount) || 0)} {currencySymbol}
                            </span>
                        </div>
                    )}

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div>
                            <label className="block text-xs text-gray-400 mb-1">القائم بالعملية / أمين الخزينة</label>
                            <input
                                type="text"
                                value={formPerformedBy}
                                onChange={e => setFormPerformedBy(e.target.value)}
                                placeholder="اسم المحاسب أو المحصل..."
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            />
                        </div>
                        <div>
                            <label className="block text-xs text-gray-400 mb-1">البيان / ملاحظات السند</label>
                            <input
                                type="text"
                                value={formNotes}
                                onChange={e => setFormNotes(e.target.value)}
                                placeholder="تفاصيل إضافية للسند والقيد..."
                                className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                            />
                        </div>
                    </div>

                    <label className="flex items-center gap-2.5 text-sm text-gray-200 cursor-pointer pt-1">
                        <input
                            type="checkbox"
                            checked={formPostJournal}
                            onChange={e => setFormPostJournal(e.target.checked)}
                            className="w-4 h-4 rounded bg-gray-700 border-gray-600 text-indigo-600 focus:ring-indigo-500"
                        />
                        <span>ترحيل قيد محاسبي تلقائي متوازن في دفتر اليومية والأستاذ</span>
                    </label>

                    <div className="flex justify-end gap-3 pt-4 border-t border-gray-700/80">
                        <button
                            type="button"
                            onClick={() => {
                                setIsCreateModalOpen(false);
                                setEditingVoucher(null);
                            }}
                            className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-sm font-medium transition-colors"
                        >
                            إلغاء
                        </button>
                        <button
                            type="submit"
                            className="px-5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold transition-colors"
                        >
                            {editingVoucher ? 'حفظ التعديلات والمزامنة' : 'اعتماد وإصدار السند'}
                        </button>
                    </div>
                </form>
            </Modal>

            {/* Modal 2: Check Installment Collection / Settlement */}
            <Modal
                isOpen={!!installmentTarget}
                onClose={() => setInstallmentTarget(null)}
                title={
                    installmentTarget?.type === 'قبض شيك'
                        ? `تحصيل دفعة من شيك رقم #${toArabicDigits(installmentTarget.checkNumber || installmentTarget.voucherNumber)}`
                        : `تسديد دفعة من شيك رقم #${toArabicDigits(installmentTarget?.checkNumber || installmentTarget?.voucherNumber || '')}`
                }
                subtitle={
                    installmentTarget
                        ? `${resolvePartyDisplay(installmentTarget)} · الإجمالي: ${formatAmount(
                              installmentTarget.amount
                          )} ${currencySymbol}`
                        : ''
                }
                size="md"
            >
                {installmentTarget && (() => {
                    const settled = getCheckSettled(installmentTarget);
                    const remaining = round2(Math.max(0, installmentTarget.amount - settled));
                    const isIncoming = installmentTarget.type === 'قبض شيك';
                    const prevInstCount = installmentTarget.checkInstallments?.length || 0;

                    return (
                        <form onSubmit={handleConfirmInstallment} className="space-y-4">
                            {instError && (
                                <div className="p-3 rounded-lg bg-red-950/50 border border-red-500/40 text-red-300 text-sm">
                                    {instError}
                                </div>
                            )}

                            <div className="grid grid-cols-3 gap-3 p-3.5 rounded-lg bg-gray-900/60 border border-gray-700/80 text-xs">
                                <div>
                                    <span className="text-gray-400 block">قيمة الشيك</span>
                                    <span className="font-mono tabular-nums font-bold text-white text-sm mt-0.5 block">
                                        {formatAmount(installmentTarget.amount)} {currencySymbol}
                                    </span>
                                </div>
                                <div>
                                    <span className="text-gray-400 block">
                                        {isIncoming ? 'المحصل سابقاً' : 'المسدد سابقاً'} ({formatNum(prevInstCount)})
                                    </span>
                                    <span className="font-mono tabular-nums font-bold text-emerald-400 text-sm mt-0.5 block">
                                        {formatAmount(settled)} {currencySymbol}
                                    </span>
                                </div>
                                <div>
                                    <span className="text-gray-400 block">المتبقي</span>
                                    <span className="font-mono tabular-nums font-bold text-amber-400 text-sm mt-0.5 block">
                                        {formatAmount(remaining)} {currencySymbol}
                                    </span>
                                </div>
                            </div>

                            {installmentTarget.checkImageUrl && isSafeImageSrc(installmentTarget.checkImageUrl) && (
                                <div className="rounded-lg border border-gray-700/80 bg-gray-900/50 p-2.5 flex items-center gap-3">
                                    {!instImgBroken ? (
                                        <img
                                            src={installmentTarget.checkImageUrl}
                                            alt={`صورة الشيك #${installmentTarget.checkNumber || installmentTarget.voucherNumber}`}
                                            referrerPolicy="no-referrer"
                                            onError={() => setInstImgBroken(true)}
                                            className="w-24 h-14 object-cover rounded border border-gray-600 bg-white shrink-0"
                                        />
                                    ) : (
                                        <div className="w-24 h-14 rounded border border-gray-700 bg-gray-900 flex items-center justify-center text-[10px] text-amber-300 text-center px-1 shrink-0">
                                            معاينة غير متاحة
                                        </div>
                                    )}
                                    <div className="min-w-0 flex-1 text-xs">
                                        <p className="text-gray-200 font-semibold">صورة الشيك المرفقة للمطابقة</p>
                                        <p className="text-gray-400 truncate mt-0.5">
                                            {installmentTarget.bankName || 'بنك غير محدد'} · استحقاق {toArabicDigits(installmentTarget.dueDate || installmentTarget.date)}
                                        </p>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => openCheckImageReview(installmentTarget)}
                                        className="text-xs text-indigo-300 hover:text-white font-medium whitespace-nowrap shrink-0"
                                    >
                                        تكبير الصورة
                                    </button>
                                </div>
                            )}

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <div>
                                    <div className="flex items-center justify-between gap-2 mb-1">
                                        <label className="text-xs text-gray-400">مبلغ الدفعة ({currencySymbol})</label>
                                        <div className="flex items-center gap-1.5 text-[11px]">
                                            <button
                                                type="button"
                                                onClick={() => setInstAmount(String(round2(remaining * 0.25)))}
                                                className="px-1.5 py-0.5 rounded bg-gray-800 hover:bg-gray-700 text-gray-300 font-mono"
                                            >
                                                {formatArabicPercent(25, 0)}
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => setInstAmount(String(round2(remaining * 0.5)))}
                                                className="px-1.5 py-0.5 rounded bg-gray-800 hover:bg-gray-700 text-gray-300 font-mono"
                                            >
                                                {formatArabicPercent(50, 0)}
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => setInstAmount(String(remaining))}
                                                className="text-indigo-300 hover:text-white font-medium"
                                            >
                                                كامل المتبقي
                                            </button>
                                        </div>
                                    </div>
                                    <ArabicNumberInput
                                        step={0.01}
                                        min={0.01}
                                        max={remaining}
                                        allowEmpty={true}
                                        required
                                        value={instAmount}
                                        onTextChange={val => setInstAmount(val)}
                                        className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs text-gray-400 mb-1">تاريخ الدفعة</label>
                                    <input
                                        type="date"
                                        required
                                        value={instDate}
                                        onChange={e => setInstDate(e.target.value)}
                                        className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                    />
                                </div>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <div>
                                    <label className="block text-xs text-gray-400 mb-1">وسيلة السداد</label>
                                    <select
                                        value={instMethod}
                                        onChange={e => {
                                            const m = e.target.value as 'نقدي' | 'تحويل بنكي' | 'شيك بديل';
                                            setInstMethod(m);
                                            setInstAccountId(m === 'نقدي' ? cashAccountId : bankAccountId);
                                        }}
                                        className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                    >
                                        <option value="تحويل بنكي">تحويل بنكي</option>
                                        <option value="نقدي">نقدي</option>
                                        <option value="شيك بديل">شيك بديل</option>
                                    </select>
                                </div>
                                <div>
                                    <label className="block text-xs text-gray-400 mb-1">
                                        {isIncoming ? 'حساب الإيداع (الخزينة / البنك)' : 'حساب الصرف (الخزينة / البنك)'}
                                    </label>
                                    <select
                                        value={instAccountId}
                                        onChange={e => setInstAccountId(e.target.value)}
                                        className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                    >
                                        {accounts.map(a => (
                                            <option key={a.id} value={a.id}>
                                                {a.code ? `${toArabicDigits(a.code)} — ` : ''}{a.name}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <div>
                                    <label className="block text-xs text-gray-400 mb-1">مرجع الدفعة</label>
                                    <input
                                        type="text"
                                        value={instReference}
                                        onChange={e => setInstReference(e.target.value)}
                                        className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                    />
                                </div>
                                <div>
                                    <label className="block text-xs text-gray-400 mb-1">ملاحظات</label>
                                    <input
                                        type="text"
                                        value={instNotes}
                                        onChange={e => setInstNotes(e.target.value)}
                                        placeholder="إيصال إيداع / تسوية جزئية..."
                                        className="w-full bg-gray-700 text-white px-3 py-2 rounded-lg border border-gray-600 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                    />
                                </div>
                            </div>

                            <div className="flex justify-end gap-3 pt-4 border-t border-gray-700/80">
                                <button
                                    type="button"
                                    onClick={() => setInstallmentTarget(null)}
                                    className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-sm font-medium"
                                >
                                    إلغاء
                                </button>
                                <button
                                    type="submit"
                                    className="px-5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold"
                                >
                                    {isIncoming ? 'تأكيد تحصيل الدفعة' : 'تأكيد تسديد الدفعة'}
                                </button>
                            </div>
                        </form>
                    );
                })()}
            </Modal>

            {/* Modal 3: Printable Official Voucher Preview (.invoice-print-sheet enables full-page white printout) */}
            <Modal
                isOpen={!!viewingVoucher}
                onClose={() => setViewingVoucher(null)}
                title={viewingVoucher ? `${viewingVoucher.type} — ${toArabicDigits(viewingVoucher.voucherNumber)}` : ''}
                size="md"
            >
                {viewingVoucher && (() => {
                    const fromAcc = viewingVoucher.fromAccountId ? accountMap.get(viewingVoucher.fromAccountId) : null;
                    const toAcc = viewingVoucher.toAccountId ? accountMap.get(viewingVoucher.toAccountId) : null;
                    const installments = viewingVoucher.checkInstallments || [];
                    const isChk = isCheckType(viewingVoucher.type);
                    const settled = isChk ? getCheckSettled(viewingVoucher) : viewingVoucher.amount;
                    const remaining = isChk ? round2(Math.max(0, viewingVoucher.amount - settled)) : 0;

                    return (
                        <div className="space-y-5">
                            <div className="invoice-print-sheet bg-gray-900/50 print:bg-white p-6 rounded-xl border border-gray-700 print:border-gray-300 space-y-5">
                                <div className="flex justify-between items-start border-b border-gray-700 print:border-gray-300 pb-4">
                                    <div>
                                        <p className="text-xs font-semibold text-gray-300 print:text-gray-700">{companyName}</p>
                                        {taxNumber && (
                                            <p className="text-xs text-gray-500 print:text-gray-600 font-mono mt-0.5">
                                                الرقم الضريبي: {toArabicDigits(taxNumber)}
                                            </p>
                                        )}
                                        <h3 className="text-2xl font-bold text-white print:text-gray-900 mt-1.5">
                                            {viewingVoucher.type}
                                        </h3>
                                    </div>
                                    <div className="text-left text-xs text-gray-300 print:text-gray-800 space-y-1">
                                        <div className="font-mono font-bold text-base text-indigo-300 print:text-gray-900">
                                            {toArabicDigits(viewingVoucher.voucherNumber)}
                                        </div>
                                        <div className="font-mono tabular-nums">التاريخ: {toArabicDigits(viewingVoucher.date)}</div>
                                        <div>الوسيلة: {viewingVoucher.paymentMethod}</div>
                                        {viewingVoucher.journalEntryId && (
                                            <div className="font-mono text-gray-400 print:text-gray-600">
                                                رقم القيد: {toArabicDigits(viewingVoucher.journalEntryId)}
                                            </div>
                                        )}
                                    </div>
                                </div>

                                {/* Amount & Arabic Tafqeet Box */}
                                <div className="p-4 rounded-lg bg-gray-800/70 print:bg-gray-100 border border-gray-700 print:border-gray-300 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                    <div>
                                        <span className="text-xs text-gray-400 print:text-gray-600 block">مبلغ وقدره بالأحرف</span>
                                        <span className="text-sm font-semibold text-white print:text-gray-900 mt-0.5 block">
                                            {amountToArabicWords(viewingVoucher.amount, currencySymbol)}
                                        </span>
                                    </div>
                                    <div className="sm:text-left shrink-0">
                                        <span className="text-xs text-gray-400 print:text-gray-600 block">القيمة</span>
                                        <span className="text-2xl font-bold font-mono tabular-nums text-emerald-400 print:text-gray-900">
                                            {formatAmount(viewingVoucher.amount)} {currencySymbol}
                                        </span>
                                    </div>
                                </div>

                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                                    <div>
                                        <span className="text-xs text-gray-400 print:text-gray-600 block">الجهة / المستفيد</span>
                                        <span className="font-semibold text-white print:text-gray-900 mt-0.5 block">
                                            {resolvePartyDisplay(viewingVoucher)}
                                        </span>
                                    </div>
                                    {viewingVoucher.performedBy && (
                                        <div>
                                            <span className="text-xs text-gray-400 print:text-gray-600 block">القائم بالعملية</span>
                                            <span className="text-gray-200 print:text-gray-800 mt-0.5 block">
                                                {viewingVoucher.performedBy}
                                            </span>
                                        </div>
                                    )}
                                    {fromAcc && (
                                        <div>
                                            <span className="text-xs text-gray-400 print:text-gray-600 block">من حساب (دائن)</span>
                                            <span className="text-gray-200 print:text-gray-800 mt-0.5 block">
                                                {fromAcc.code ? `${toArabicDigits(fromAcc.code)} - ` : ''}{fromAcc.name}
                                            </span>
                                        </div>
                                    )}
                                    {toAcc && (
                                        <div>
                                            <span className="text-xs text-gray-400 print:text-gray-600 block">إلى حساب (مدين)</span>
                                            <span className="text-gray-200 print:text-gray-800 mt-0.5 block">
                                                {toAcc.code ? `${toArabicDigits(toAcc.code)} - ` : ''}{toAcc.name}
                                            </span>
                                        </div>
                                    )}
                                    {viewingVoucher.checkNumber && (
                                        <div className="sm:col-span-2">
                                            <span className="text-xs text-gray-400 print:text-gray-600 block">بيانات الشيك</span>
                                            <span className="font-mono text-gray-200 print:text-gray-800 mt-0.5 block">
                                                شيك رقم #{toArabicDigits(viewingVoucher.checkNumber)} · {viewingVoucher.bankName || 'بنك غير محدد'} · استحقاق {viewingVoucher.dueDate ? toArabicDigits(viewingVoucher.dueDate) : '—'} · الحالة: {viewingVoucher.checkStatus || 'شيك'}
                                                {isChk ? ` · المسدد: ${formatAmount(settled)} / المتبقي: ${formatAmount(remaining)}` : ''}
                                            </span>
                                        </div>
                                    )}
                                    {viewingVoucher.linkedInvoiceId && (
                                        <div>
                                            <span className="text-xs text-gray-400 print:text-gray-600 block">الفاتورة المرتبطة</span>
                                            <span className="font-mono text-indigo-300 print:text-gray-900 mt-0.5 block">
                                                {toArabicDigits(viewingVoucher.linkedInvoiceId)}
                                            </span>
                                        </div>
                                    )}
                                </div>

                                {installments.length > 0 && (
                                    <div className="pt-2">
                                        <p className="text-xs font-semibold text-gray-300 print:text-gray-800 mb-2">
                                            سجل دفعات الشيك ({formatNum(installments.length)})
                                        </p>
                                        <table className="w-full text-right text-xs border border-gray-700 print:border-gray-300">
                                            <thead className="bg-gray-800 print:bg-gray-100 text-gray-400 print:text-gray-700">
                                                <tr>
                                                    <th className="py-2 px-3">التاريخ</th>
                                                    <th className="py-2 px-3">المرجع</th>
                                                    <th className="py-2 px-3">الوسيلة</th>
                                                    <th className="py-2 px-3 text-left">المبلغ</th>
                                                </tr>
                                            </thead>
                                            <tbody className="divide-y divide-gray-700 print:divide-gray-300">
                                                {installments.map(inst => (
                                                    <tr key={inst.id}>
                                                        <td className="py-1.5 px-3 font-mono">{toArabicDigits(inst.date)}</td>
                                                        <td className="py-1.5 px-3 font-mono">{inst.reference ? toArabicDigits(inst.reference) : '—'}</td>
                                                        <td className="py-1.5 px-3">{inst.method}</td>
                                                        <td className="py-1.5 px-3 text-left font-mono tabular-nums font-semibold">
                                                            {formatAmount(inst.amount)} {currencySymbol}
                                                        </td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                )}

                                {viewingVoucher.checkImageUrl && isSafeImageSrc(viewingVoucher.checkImageUrl) && (
                                    <div className="pt-2 space-y-2">
                                        <div className="flex items-center justify-between gap-2">
                                            <p className="text-xs font-semibold text-gray-300 print:text-gray-800">
                                                صورة الشيك المرفقة للمطابقة البنكية
                                            </p>
                                            <button
                                                type="button"
                                                onClick={() => openCheckImageReview(viewingVoucher)}
                                                className="text-xs text-indigo-300 hover:text-white font-medium no-print"
                                            >
                                                تكبير / تعديل الصورة
                                            </button>
                                        </div>
                                        {!viewingImageBroken ? (
                                            <img
                                                src={viewingVoucher.checkImageUrl}
                                                alt={`صورة الشيك #${viewingVoucher.checkNumber || viewingVoucher.voucherNumber}`}
                                                referrerPolicy="no-referrer"
                                                onError={() => setViewingImageBroken(true)}
                                                className="w-full max-h-64 object-contain rounded-lg border border-gray-700 print:border-gray-300 bg-white"
                                            />
                                        ) : (
                                            <div className="p-4 rounded-lg border border-amber-700/60 bg-gray-800/70 text-xs text-amber-300 text-center">
                                                تعذر عرض صورة الشيك من الرابط المرفق؛ يمكنك استبدالها عبر «مراجعة الصورة».
                                            </div>
                                        )}
                                    </div>
                                )}

                                {viewingVoucher.notes && (
                                    <div className="text-xs text-gray-300 print:text-gray-700 pt-1">
                                        <span className="font-semibold">البيان: </span>
                                        {viewingVoucher.notes}
                                    </div>
                                )}

                                <div className="grid grid-cols-3 gap-6 pt-10 text-xs text-gray-400 print:text-gray-800">
                                    <div className="border-t border-gray-600 print:border-gray-400 pt-2 text-center">إعداد المحاسب</div>
                                    <div className="border-t border-gray-600 print:border-gray-400 pt-2 text-center">توقيع المستلم / المسدد</div>
                                    <div className="border-t border-gray-600 print:border-gray-400 pt-2 text-center">اعتماد الإدارة</div>
                                </div>
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-3 no-print">
                                <button
                                    type="button"
                                    onClick={() => {
                                        const target = viewingVoucher;
                                        setViewingVoucher(null);
                                        openEditModal(target);
                                    }}
                                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-gray-700/80 hover:bg-amber-600 text-gray-200 hover:text-white text-sm font-medium transition-colors"
                                >
                                    <PencilIcon className="w-4 h-4" />
                                    تعديل السند
                                </button>
                                <div className="flex items-center gap-2.5">
                                    <button
                                        type="button"
                                        onClick={() => setViewingVoucher(null)}
                                        className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-sm font-medium"
                                    >
                                        إغلاق
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() =>
                                            setPrintStudioState({
                                                open: true,
                                                autoPrint: !resolvePrintSettings(settings).showPreviewBeforePrint,
                                            })
                                        }
                                        className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold"
                                    >
                                        <PrinterIcon className="w-4 h-4" />
                                        معاينة وطباعة / PDF
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => setPrintStudioState({ open: true, autoPrint: true })}
                                        className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg bg-gray-800 hover:bg-gray-700 border border-indigo-500/40 text-indigo-300 text-sm font-semibold"
                                    >
                                        <PrinterIcon className="w-4 h-4" />
                                        طباعة مباشرة
                                    </button>
                                </div>
                            </div>
                        </div>
                    );
                })()}
            </Modal>

            <PrintPreviewModal
                isOpen={printStudioState.open && !!viewingVoucher}
                onClose={() => setPrintStudioState({ open: false, autoPrint: false })}
                payload={
                    viewingVoucher
                        ? ({
                              kind: 'voucher',
                              docKey: `voucher:${viewingVoucher.voucherNumber}`,
                              title: `${viewingVoucher.type} — ${toArabicDigits(viewingVoucher.voucherNumber)}`,
                              voucher: viewingVoucher,
                              partyDisplay: resolvePartyDisplay(viewingVoucher),
                              fromAccountLabel: viewingVoucher.fromAccountId
                                  ? (() => {
                                        const acc = accountMap.get(viewingVoucher.fromAccountId!);
                                        return acc ? `${acc.code ? `${acc.code} - ` : ''}${acc.name}` : undefined;
                                    })()
                                  : undefined,
                              toAccountLabel: viewingVoucher.toAccountId
                                  ? (() => {
                                        const acc = accountMap.get(viewingVoucher.toAccountId!);
                                        return acc ? `${acc.code ? `${acc.code} - ` : ''}${acc.name}` : undefined;
                                    })()
                                  : undefined,
                              currencySymbol,
                              companyName: settings?.companyName || companyName,
                              taxNumber: settings?.taxNumber || taxNumber,
                              companyPhone: settings?.companyPhone,
                              companyAddress: settings?.companyAddress,
                          } as VoucherPrintPayload)
                        : null
                }
                settings={settings}
                autoExecutePrintOnOpen={printStudioState.autoPrint}
            />

            {/* Modal 6: Scanned Check Image Review & Bank Reconciliation */}
            <Modal
                isOpen={!!reviewingCheckVoucher}
                onClose={() => setReviewingCheckVoucher(null)}
                title={
                    reviewingCheckVoucher
                        ? `مراجعة ومطابقة صورة الشيك #${toArabicDigits(reviewingCheckVoucher.checkNumber || reviewingCheckVoucher.voucherNumber)}`
                        : ''
                }
                subtitle={
                    reviewingCheckVoucher
                        ? `${reviewingCheckVoucher.type} · ${resolvePartyDisplay(reviewingCheckVoucher)} · ${formatAmount(
                              reviewingCheckVoucher.amount
                          )} ${currencySymbol}`
                        : ''
                }
                size="lg"
            >
                {reviewingCheckVoucher && (() => {
                    const rem = round2(Math.max(0, reviewingCheckVoucher.amount - getCheckSettled(reviewingCheckVoucher)));
                    const canCollectNow =
                        isCheckType(reviewingCheckVoucher.type) &&
                        rem > 0.01 &&
                        reviewingCheckVoucher.checkStatus !== 'مرتد';

                    return (
                        <div className="space-y-4">
                            {reviewImageError && (
                                <div className="p-3 rounded-lg bg-red-950/50 border border-red-500/40 text-red-300 text-sm">
                                    {reviewImageError}
                                </div>
                            )}

                            {/* Banking metadata strip for side-by-side verification */}
                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-3.5 rounded-lg bg-gray-900/60 border border-gray-700/80 text-xs">
                                <div>
                                    <span className="text-gray-400 block">رقم الشيك</span>
                                    <span className="font-mono font-bold text-white mt-0.5 block">
                                        #{reviewingCheckVoucher.checkNumber ? toArabicDigits(reviewingCheckVoucher.checkNumber) : '—'}
                                    </span>
                                </div>
                                <div>
                                    <span className="text-gray-400 block">البنك</span>
                                    <span className="font-medium text-white mt-0.5 block">
                                        {reviewingCheckVoucher.bankName || 'غير محدد'}
                                    </span>
                                </div>
                                <div>
                                    <span className="text-gray-400 block">تاريخ الاستحقاق</span>
                                    <span className="font-mono tabular-nums text-white mt-0.5 block">
                                        {toArabicDigits(reviewingCheckVoucher.dueDate || reviewingCheckVoucher.date)}
                                    </span>
                                </div>
                                <div>
                                    <span className="text-gray-400 block">الحالة والمتبقي</span>
                                    <span className="font-mono tabular-nums font-bold text-emerald-400 mt-0.5 block">
                                        {formatAmount(rem)} {currencySymbol} · {reviewingCheckVoucher.checkStatus || 'شيك'}
                                    </span>
                                </div>
                            </div>

                            {/* High-resolution Scanned Check Display */}
                            {reviewingCheckVoucher.checkImageUrl && isSafeImageSrc(reviewingCheckVoucher.checkImageUrl) ? (
                                <div className="space-y-2">
                                    {!reviewImageBroken ? (
                                        <div className="rounded-xl border border-gray-700 bg-white p-2 flex items-center justify-center overflow-auto max-h-[520px]">
                                            <img
                                                src={reviewingCheckVoucher.checkImageUrl}
                                                alt={`الشيك البنكي #${reviewingCheckVoucher.checkNumber || reviewingCheckVoucher.voucherNumber}`}
                                                referrerPolicy="no-referrer"
                                                onError={() => setReviewImageBroken(true)}
                                                className={`rounded transition-transform ${
                                                    reviewZoomed ? 'max-h-none w-full cursor-zoom-out' : 'max-h-[380px] w-auto object-contain cursor-zoom-in'
                                                }`}
                                                onClick={() => setReviewZoomed(prev => !prev)}
                                            />
                                        </div>
                                    ) : (
                                        <div className="p-8 rounded-xl border border-amber-700/60 bg-gray-900/70 text-center space-y-2">
                                            <p className="text-sm font-semibold text-amber-300">تعذر عرض الصورة من المصدر المرفق</p>
                                            <p className="text-xs text-gray-400">
                                                تأكد من صلاحية الرابط أو قم برفع صورة الشيك الممسوحة ضوئياً مباشرة من جهازك أدناه.
                                            </p>
                                        </div>
                                    )}
                                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-400">
                                        <span>المرفق: {reviewingCheckVoucher.checkImageName || 'صورة الشيك'}</span>
                                        <div className="flex items-center gap-2">
                                            {!reviewImageBroken && (
                                                <button
                                                    type="button"
                                                    onClick={() => setReviewZoomed(prev => !prev)}
                                                    className="px-3 py-1 rounded-lg bg-gray-700 hover:bg-gray-600 text-white font-medium transition-colors"
                                                >
                                                    {reviewZoomed ? 'ملاءمة للنافذة' : 'تكبير للفحص'}
                                                </button>
                                            )}
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    updateCheckVoucherImage(reviewingCheckVoucher.id, undefined);
                                                    setReviewUrlDraft('');
                                                    showBanner('info', 'تمت إزالة صورة الشيك المرفقة.');
                                                }}
                                                className="px-3 py-1 rounded-lg bg-red-900/50 hover:bg-red-800 text-red-200 font-medium transition-colors"
                                            >
                                                حذف الصورة المرفقة
                                            </button>
                                        </div>
                                    </div>
                                </div>
                            ) : (
                                <div className="p-8 rounded-xl border border-dashed border-gray-600 bg-gray-900/40 text-center space-y-2">
                                    <p className="text-sm font-semibold text-gray-200">لا توجد صورة مرفقة لهذا الشيك بعد</p>
                                    <p className="text-xs text-gray-400">
                                        اسحب وأفلت صورة الشيك الممسوحة ضوئياً أو الصق رابط الصورة أدناه لحفظها مع بيانات السند.
                                    </p>
                                </div>
                            )}

                            {/* Upload Replacement File (with Drag & Drop) or Attach URL */}
                            <div
                                onDragOver={e => {
                                    e.preventDefault();
                                    setIsReviewDropActive(true);
                                }}
                                onDragLeave={() => setIsReviewDropActive(false)}
                                onDrop={handleReviewCheckDrop}
                                className={`p-3.5 rounded-xl border transition-colors space-y-3 ${
                                    isReviewDropActive
                                        ? 'border-indigo-400 bg-indigo-950/30'
                                        : 'bg-gray-900/60 border-gray-700/80'
                                }`}
                            >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span className="text-xs font-semibold text-gray-300">
                                        {reviewingCheckVoucher.checkImageUrl
                                            ? 'تحديث صورة الشيك (اسحب وأفلت أو ارفع من الجهاز):'
                                            : 'إرفاق صورة الشيك (اسحب وأفلت أو ارفع من الجهاز):'}
                                    </span>
                                    <label className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold cursor-pointer transition-colors whitespace-nowrap shrink-0">
                                        <ArrowUpTrayIcon className="w-4 h-4" />
                                        {isCompressingImage ? 'جاري الضغط والرفع...' : 'رفع صورة من الجهاز'}
                                        <input
                                            type="file"
                                            accept="image/*"
                                            onChange={handleReviewCheckFileChange}
                                            className="hidden"
                                        />
                                    </label>
                                </div>

                                <form onSubmit={handleApplyReviewUrl} className="flex flex-col sm:flex-row gap-2">
                                    <input
                                        type="url"
                                        value={reviewUrlDraft}
                                        onChange={e => setReviewUrlDraft(e.target.value)}
                                        placeholder="أو أدخل رابط الصورة المباشر (https://...)..."
                                        className="flex-1 bg-gray-800 text-white px-3 py-2 rounded-lg border border-gray-700 text-xs font-mono placeholder:font-sans focus:outline-none focus:ring-2 focus:ring-indigo-500"
                                    />
                                    <button
                                        type="submit"
                                        className="px-4 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-xs font-semibold whitespace-nowrap shrink-0"
                                    >
                                        حفظ الرابط
                                    </button>
                                </form>
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-gray-700/80">
                                {canCollectNow ? (
                                    <button
                                        type="button"
                                        onClick={() => {
                                            const target = reviewingCheckVoucher;
                                            setReviewingCheckVoucher(null);
                                            openInstallmentModal(target);
                                        }}
                                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
                                    >
                                        <BanknotesIcon className="w-4 h-4" />
                                        {reviewingCheckVoucher.type === 'قبض شيك' ? 'تحصيل دفعة الآن' : 'تسديد دفعة الآن'}
                                    </button>
                                ) : (
                                    <span />
                                )}
                                <button
                                    type="button"
                                    onClick={() => setReviewingCheckVoucher(null)}
                                    className="px-5 py-2 rounded-lg bg-gray-700 hover:bg-gray-600 text-white text-sm font-medium"
                                >
                                    إغلاق
                                </button>
                            </div>
                        </div>
                    );
                })()}
            </Modal>

            {/* Modal 4: Bounce Check Confirm */}
            <ConfirmModal
                isOpen={!!bouncingCheck}
                onClose={() => setBouncingCheck(null)}
                onConfirm={handleMarkCheckBounced}
                title="تسجيل شيك مرتد / مرفوض"
                message={
                    bouncingCheck
                        ? `هل تريد تغيير حالة الشيك رقم #${toArabicDigits(bouncingCheck.checkNumber || bouncingCheck.voucherNumber)} إلى "مرتد"؟`
                        : ''
                }
                details="سيتم إيقاف تحصيل أو تسديد أي دفعات إضافية على هذا الشيك مع إمكانية إعادة تنشيطه لاحقاً عند إعادة الإيداع."
                confirmLabel="تأكيد تسجيل المرتد"
                variant="danger"
            />

            {/* Modal 5: Safe Reverse & Delete Voucher Confirm */}
            <ConfirmModal
                isOpen={!!deletingVoucher}
                onClose={() => setDeletingVoucher(null)}
                onConfirm={handleConfirmDeleteVoucher}
                title="تأكيد حذف وعكس السند المالي"
                message={
                    deletingVoucher
                        ? `هل أنت متأكد من حذف ${deletingVoucher.type} رقم ${toArabicDigits(deletingVoucher.voucherNumber)}؟`
                        : ''
                }
                details={
                    deletingVoucher
                        ? 'سيتم حذف السند وعكس أي قيود محاسبية مرتبطة في دفتر اليومية وكذلك عكس المبالغ المسددة على الفاتورة المرتبطة (إن وجدت).'
                        : undefined
                }
                confirmLabel="حذف وعكس الأثر"
                variant="danger"
            />

            {/* Modal 7: Safe Reverse & Delete Single Check Installment Confirm */}
            <ConfirmModal
                isOpen={!!deletingInstallment}
                onClose={() => setDeletingInstallment(null)}
                onConfirm={handleConfirmDeleteInstallment}
                title="حذف وعكس دفعة شيك"
                message={
                    deletingInstallment
                        ? `هل تريد حذف الدفعة بمبلغ ${formatAmount(deletingInstallment.inst.amount)} ${currencySymbol} من الشيك #${
                              deletingInstallment.voucher.checkNumber || deletingInstallment.voucher.voucherNumber
                          }؟`
                        : ''
                }
                details="سيتم إعادة حساب المبلغ المتبقي وحالة الشيك، وعكس القيد المحاسبي وتحديث الفاتورة المرتبطة تلقائياً."
                confirmLabel="حذف وعكس الدفعة"
                variant="danger"
            />
        </div>
    );
};

export default Vouchers;
