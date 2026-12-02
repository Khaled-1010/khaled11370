import type {
    Account,
    AppSettings,
    AuditLogEntry,
    Customer,
    Item,
    JournalEntry,
    PurchaseInvoice,
    ReportFilterPreset,
    SalesInvoice,
    Supplier,
    Transaction,
    User,
    Voucher,
    Warehouse,
} from '../types.ts';
import type { Page } from '../App.tsx';
import {
    formatArabicAmount,
    formatArabicNumber,
    formatArabicPercent,
    parseArabicNumber,
    toArabicDigits,
} from './arabicNumbers.ts';

export type ReportTone = 'default' | 'positive' | 'negative' | 'warning' | 'info' | 'muted';

export interface ReportDrilldown {
    kind: 'sales_invoice' | 'purchase_invoice' | 'page';
    invoiceId?: string;
    page?: Page;
    label?: string;
}

export interface ReportCell {
    display: string;
    sortValue: number | string;
    csvValue: string;
    align?: 'right' | 'left' | 'center';
    mono?: boolean;
    tone?: ReportTone;
    drilldown?: ReportDrilldown;
}

export interface ReportColumn {
    key: string;
    label: string;
    align?: 'right' | 'left' | 'center';
}

export interface ReportKpi {
    label: string;
    value: string;
    subtext?: string;
    tone?: ReportTone;
}

export interface ReportRow {
    id: string;
    cells: Record<string, ReportCell>;
}

export interface GeneratedReportResult {
    reportId: string;
    generatedAtIso: string;
    columns: ReportColumn[];
    rows: ReportRow[];
    totalsRow?: Record<string, ReportCell>;
    kpis: ReportKpi[];
    notices?: string[];
    emptyReason?: string;
}

export interface ReportDataContext {
    items: Item[];
    warehouses: Warehouse[];
    transactions: Transaction[];
    salesInvoices: SalesInvoice[];
    purchaseInvoices: PurchaseInvoice[];
    customers: Customer[];
    suppliers: Supplier[];
    vouchers: Voucher[];
    accounts: Account[];
    journalEntries: JournalEntry[];
    users: User[];
    settings: AppSettings;
    auditLogs: AuditLogEntry[];
}

export function cellText(
    val: string,
    opts?: {
        tone?: ReportTone;
        mono?: boolean;
        align?: 'right' | 'left' | 'center';
        drilldown?: ReportDrilldown;
        arabicDigits?: boolean;
    }
): ReportCell {
    const clean = val || '—';
    const display = opts?.arabicDigits ? toArabicDigits(clean) : clean;
    return {
        display,
        sortValue: clean,
        csvValue: clean,
        align: opts?.align ?? 'right',
        mono: opts?.mono ?? false,
        tone: opts?.tone ?? 'default',
        drilldown: opts?.drilldown,
    };
}

export function cellCode(
    val: string | undefined | null,
    opts?: { tone?: ReportTone; drilldown?: ReportDrilldown }
): ReportCell {
    const clean = val ? String(val) : '—';
    return {
        display: val ? toArabicDigits(clean) : '—',
        sortValue: clean,
        csvValue: clean,
        align: 'right',
        mono: true,
        tone: opts?.tone ?? 'info',
        drilldown: opts?.drilldown,
    };
}

export function cellDate(iso: string | undefined | null): ReportCell {
    const clean = iso ? iso.slice(0, 10) : '';
    return {
        display: clean ? toArabicDigits(clean) : '—',
        sortValue: clean,
        csvValue: clean,
        align: 'right',
        mono: true,
        tone: 'muted',
    };
}

export function cellAmount(
    num: number,
    currencySymbol?: string,
    opts?: { tone?: ReportTone; zeroAsDash?: boolean }
): ReportCell {
    const safe = Number.isFinite(num) ? Math.round((num + Number.EPSILON) * 100) / 100 : 0;
    const isZero = Math.abs(safe) < 0.005;
    if (isZero && opts?.zeroAsDash) {
        return {
            display: '—',
            sortValue: 0,
            csvValue: '0.00',
            align: 'left',
            mono: true,
            tone: 'muted',
        };
    }
    const formatted = formatArabicAmount(safe);
    return {
        display: currencySymbol ? `${formatted} ${currencySymbol}` : formatted,
        sortValue: safe,
        csvValue: safe.toFixed(2),
        align: 'left',
        mono: true,
        tone: opts?.tone ?? 'default',
    };
}

export function cellNumber(
    num: number,
    decimals = 0,
    opts?: { tone?: ReportTone; suffix?: string; zeroAsDash?: boolean }
): ReportCell {
    const safe = Number.isFinite(num) ? num : 0;
    if (Math.abs(safe) < 1e-9 && opts?.zeroAsDash) {
        return {
            display: '—',
            sortValue: 0,
            csvValue: '0',
            align: 'center',
            mono: true,
            tone: 'muted',
        };
    }
    const formatted = formatArabicNumber(safe, decimals);
    return {
        display: opts?.suffix ? `${formatted} ${opts.suffix}` : formatted,
        sortValue: safe,
        csvValue: decimals > 0 ? safe.toFixed(decimals) : String(Math.round(safe)),
        align: 'center',
        mono: true,
        tone: opts?.tone ?? 'default',
    };
}

export function cellPercent(num: number, decimals = 1, opts?: { tone?: ReportTone }): ReportCell {
    const safe = Number.isFinite(num) ? num : 0;
    return {
        display: formatArabicPercent(safe, decimals),
        sortValue: safe,
        csvValue: `${safe.toFixed(decimals)}%`,
        align: 'center',
        mono: true,
        tone: opts?.tone ?? 'default',
    };
}

export function inDateRange(isoDate: string | undefined, from: string, to: string): boolean {
    if (!from && !to) return true;
    const d = (isoDate || '').slice(0, 10);
    if (!d) return false;
    if (from && d < from) return false;
    if (to && d > to) return false;
    return true;
}

export function inAmountRange(amount: number, filters: ReportFilterPreset): boolean {
    if (filters.minAmount !== '') {
        const min = parseArabicNumber(filters.minAmount, NaN);
        if (Number.isFinite(min) && amount < min) return false;
    }
    if (filters.maxAmount !== '') {
        const max = parseArabicNumber(filters.maxAmount, NaN);
        if (Number.isFinite(max) && amount > max) return false;
    }
    return true;
}

export function matchesSearch(searchQuery: string, fields: Array<string | number | undefined | null>): boolean {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return true;
    const hay = fields
        .filter(Boolean)
        .map(v => String(v).toLowerCase())
        .join(' ');
    return hay.includes(q) || toArabicDigits(hay).includes(q);
}

export function daysBetweenIso(fromIso: string, toIso: string): number {
    const a = new Date(fromIso.slice(0, 10));
    const b = new Date(toIso.slice(0, 10));
    if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return 0;
    return Math.floor((b.getTime() - a.getTime()) / (1000 * 60 * 60 * 24));
}

export function getPeriodBucket(isoDate: string, mode: 'daily' | 'monthly' | 'yearly'): string {
    const d = (isoDate || '').slice(0, 10);
    if (!d) return 'غير محدد';
    if (mode === 'daily') return d;
    if (mode === 'yearly') return d.slice(0, 4);
    return d.slice(0, 7);
}
