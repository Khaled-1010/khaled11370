import type {
    Account,
    AppSettings,
    CheckStatus,
    Customer,
    InvoiceStatus,
    Item,
    JournalEntry,
    JournalEntryLine,
    PurchaseInvoice,
    Role,
    SalesInvoice,
    Supplier,
    Transaction,
    User,
    Voucher,
    VoucherType,
    Warehouse,
} from '../types.ts';
import {
    countActiveAdmins,
    DEFAULT_SYSTEM_ROLES,
    mergeWithDefaultRoles,
    normalizeUsers,
} from './rbac.ts';
import { getLineBaseQuantity } from './units.ts';

export function round2(n: number): number {
    return Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;
}

export function getCheckSettled(v: Voucher): number {
    const installments = v.checkInstallments ?? [];
    if (installments.length > 0) {
        const sum = installments.reduce((s, i) => s + (Number(i.amount) || 0), 0);
        return round2(sum);
    }
    return round2(Math.max(0, Number(v.settledAmount ?? 0)));
}

export function getNextJournalId(entries: JournalEntry[]): string {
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

const VOUCHER_PREFIX_MAP: Record<VoucherType, string> = {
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

export function getNextVoucherNumber(type: VoucherType, vouchers: Voucher[]): string {
    const prefix = VOUCHER_PREFIX_MAP[type];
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

export interface CoreAccountIds {
    cashId: string;
    bankId: string;
    customersAccId: string;
    suppliersAccId: string;
    salesRevId: string;
    vatOutputId: string;
    vatInputId: string;
    cogsId: string;
    discountAllowedId: string;
    discountEarnedId: string;
    defaultExpenseId: string;
    payrollExpenseId: string;
}

export function resolveCoreAccountIds(accounts: Account[]): CoreAccountIds {
    const byId = new Set(accounts.map(a => a.id));
    const find = (preferredId: string, code: string, nameHint: string, fallbackId: string): string => {
        if (byId.has(preferredId)) return preferredId;
        const byCode = accounts.find(a => a.code === code);
        if (byCode) return byCode.id;
        const byName = accounts.find(a => a.name.includes(nameHint));
        if (byName) return byName.id;
        if (byId.has(fallbackId)) return fallbackId;
        return accounts[0]?.id || preferredId;
    };

    const cashId = find('acc1', '1101', 'الصندوق', 'acc2');
    const bankId = find('acc2', '1102', 'البنك', cashId);
    const customersAccId = find('acc5', '1104', 'العملاء', cashId);
    const suppliersAccId = find('acc4', '2101', 'الموردون', cashId);
    const salesRevId = find('acc7', '4101', 'إيرادات مبيعات', cashId);
    const vatOutputId = find('acc11', '2102', 'مخرجات', suppliersAccId);
    const defaultExpenseId = find('acc8', '5201', 'مصروفات التشغيل', cashId);
    const vatInputId = find('acc9', '1105', 'مدخلات', defaultExpenseId);
    const cogsId = find('acc16', '5101', 'تكلفة المشتريات', defaultExpenseId);
    const discountAllowedId = find('acc17', '5202', 'خصم مسموح', defaultExpenseId);
    const discountEarnedId = find('acc15', '4102', 'خصم مكتسب', salesRevId);
    const payrollExpenseId = find('acc18', '5203', 'الأجور', defaultExpenseId);

    return {
        cashId,
        bankId,
        customersAccId,
        suppliersAccId,
        salesRevId,
        vatOutputId,
        vatInputId,
        cogsId,
        discountAllowedId,
        discountEarnedId,
        defaultExpenseId,
        payrollExpenseId,
    };
}

/**
 * Computes how much of each invoice's paidAmount has already been recorded via linked Vouchers
 * (so auto-generated invoice Journal Entries NEVER double-count cash/bank collections or payments).
 */
export function computeVoucherAppliedByInvoice(vouchers: Voucher[]): Map<string, number> {
    const applied = new Map<string, number>();
    for (const v of vouchers) {
        if (!v.linkedInvoiceId) continue;
        const isCheck = v.type === 'قبض شيك' || v.type === 'صرف شيك';
        const amountApplied = isCheck ? getCheckSettled(v) : round2(Math.max(0, Number(v.amount) || 0));
        if (amountApplied > 0) {
            applied.set(v.linkedInvoiceId, round2((applied.get(v.linkedInvoiceId) || 0) + amountApplied));
        }
    }
    return applied;
}

export function computeAutoInvoiceJournalEntries(params: {
    salesInvoices: SalesInvoice[];
    purchaseInvoices: PurchaseInvoice[];
    vouchers: Voucher[];
    accounts: Account[];
    customers: Customer[];
    suppliers: Supplier[];
}): JournalEntry[] {
    const { salesInvoices, purchaseInvoices, vouchers, accounts, customers, suppliers } = params;
    if (accounts.length === 0) return [];

    const core = resolveCoreAccountIds(accounts);
    const customerNameMap = new Map(customers.map(c => [c.id, c.name]));
    const supplierNameMap = new Map(suppliers.map(s => [s.id, s.name]));
    const voucherAppliedMap = computeVoucherAppliedByInvoice(vouchers);

    const salesEntries: JournalEntry[] = salesInvoices.map(inv => {
        const itemsNetSum = inv.items.reduce((s, l) => {
            const pct = Math.min(100, Math.max(0, Number(l.discountPercent) || 0));
            return s + l.quantity * l.unitPrice * (1 - pct / 100);
        }, 0);
        const discount = round2(inv.discount ?? 0);
        const rawSubtotal = round2(inv.subtotal ?? itemsNetSum);
        const expensesTotal = round2(
            inv.expensesTotal ??
                (inv.extraExpenses?.reduce((s, e) => s + Math.max(0, Number(e.amount) || 0), 0) ?? 0)
        );
        const total = round2(inv.total);
        const taxAmount = round2(inv.taxAmount ?? Math.max(0, total - (rawSubtotal - discount) - expensesTotal));
        const netTotalPlusDiscountMinusTax = round2(total + discount - taxAmount);
        const coreRevenueAmount = round2(Math.max(0, netTotalPlusDiscountMinusTax - expensesTotal));

        const totalPaidOnInvoice = round2(Math.min(inv.paidAmount ?? (inv.status === 'مدفوعة' ? total : 0), total));
        const voucherApplied = round2(voucherAppliedMap.get(inv.id) || 0);
        // Only the portion paid directly at invoice issuance hits Cash/Bank here;
        // subsequent voucher/check settlements post through their own Voucher Journal Entries.
        const directPaidAtInvoice = round2(Math.max(0, totalPaidOnInvoice - voucherApplied));
        const receivableAtInvoice = round2(Math.max(0, total - directPaidAtInvoice));

        const settlementAccId =
            inv.paymentMethod === 'تحويل بنكي' || inv.paymentMethod === 'بطاقة' ? core.bankId : core.cashId;
        const customerName = customerNameMap.get(inv.customerId) || 'عميل';

        const lines: JournalEntryLine[] = [];
        if (directPaidAtInvoice > 0) {
            lines.push({
                accountId: settlementAccId,
                debit: directPaidAtInvoice,
                credit: 0,
                description: `تحصيل مباشر عند الفاتورة (${inv.paymentMethod || 'نقدي'}) من ${customerName}`,
            });
        }
        if (receivableAtInvoice > 0) {
            lines.push({
                accountId: core.customersAccId,
                debit: receivableAtInvoice,
                credit: 0,
                description: `ذمة فاتورة على العميل: ${customerName}`,
            });
        }
        if (discount > 0) {
            lines.push({
                accountId: core.discountAllowedId,
                debit: discount,
                credit: 0,
                description: 'خصم مسموح به على إجمالي الفاتورة',
            });
        }
        if (coreRevenueAmount > 0) {
            lines.push({
                accountId: core.salesRevId,
                debit: 0,
                credit: coreRevenueAmount,
                description: `قيمة مبيعات الفاتورة ${inv.id}`,
            });
        }
        if (expensesTotal > 0) {
            lines.push({
                accountId: core.salesRevId,
                debit: 0,
                credit: expensesTotal,
                description: `مصاريف شحن وخدمات محمّلة على الفاتورة ${inv.id}`,
            });
        }
        if (taxAmount > 0) {
            lines.push({
                accountId: core.vatOutputId,
                debit: 0,
                credit: taxAmount,
                description: `ضريبة القيمة المضافة مخرجات (${inv.taxRate ?? 14}%)`,
            });
        }

        return {
            id: `AUTO-${inv.id}`,
            date: inv.date,
            reference: inv.id,
            description: `قيد مبيعات آلي - ${customerName}`,
            source: 'sales',
            lines,
        };
    });

    const purchaseEntries: JournalEntry[] = purchaseInvoices.map(inv => {
        const itemsNetSum = inv.items.reduce((s, l) => {
            const pct = Math.min(100, Math.max(0, Number(l.discountPercent) || 0));
            return s + l.quantity * l.unitPrice * (1 - pct / 100);
        }, 0);
        const discount = round2(inv.discount ?? 0);
        const rawSubtotal = round2(inv.subtotal ?? itemsNetSum);
        const expensesTotal = round2(
            inv.expensesTotal ??
                (inv.extraExpenses?.reduce((s, e) => s + Math.max(0, Number(e.amount) || 0), 0) ?? 0)
        );
        const total = round2(inv.total);
        const taxAmount = round2(inv.taxAmount ?? Math.max(0, total - (rawSubtotal - discount) - expensesTotal));
        const netTotalPlusDiscountMinusTax = round2(total + discount - taxAmount);
        const purchaseCostAmount = round2(Math.max(0, netTotalPlusDiscountMinusTax - expensesTotal));

        const totalPaidOnInvoice = round2(Math.min(inv.paidAmount ?? (inv.status === 'مدفوعة' ? total : 0), total));
        const voucherApplied = round2(voucherAppliedMap.get(inv.id) || 0);
        const directPaidAtInvoice = round2(Math.max(0, totalPaidOnInvoice - voucherApplied));
        const payableAtInvoice = round2(Math.max(0, total - directPaidAtInvoice));

        const settlementAccId =
            inv.paymentMethod === 'تحويل بنكي' || inv.paymentMethod === 'بطاقة' ? core.bankId : core.cashId;
        const supplierName = supplierNameMap.get(inv.supplierId) || 'مورد';

        const lines: JournalEntryLine[] = [];
        if (purchaseCostAmount > 0) {
            lines.push({
                accountId: core.cogsId,
                debit: purchaseCostAmount,
                credit: 0,
                description: `تكلفة مشتريات الفاتورة ${inv.id}`,
            });
        }
        if (expensesTotal > 0) {
            lines.push({
                accountId: core.cogsId,
                debit: expensesTotal,
                credit: 0,
                description: `مصاريف شحن وتوريد الفاتورة ${inv.id}`,
            });
        }
        if (taxAmount > 0) {
            lines.push({
                accountId: core.vatInputId,
                debit: taxAmount,
                credit: 0,
                description: `ضريبة القيمة المضافة مدخلات (${inv.taxRate ?? 14}%)`,
            });
        }
        if (directPaidAtInvoice > 0) {
            lines.push({
                accountId: settlementAccId,
                debit: 0,
                credit: directPaidAtInvoice,
                description: `سداد مباشر عند الفاتورة (${inv.paymentMethod || 'نقدي'}) للمورد ${supplierName}`,
            });
        }
        if (payableAtInvoice > 0) {
            lines.push({
                accountId: core.suppliersAccId,
                debit: 0,
                credit: payableAtInvoice,
                description: `ذمة فاتورة للمورد: ${supplierName}`,
            });
        }
        if (discount > 0) {
            lines.push({
                accountId: core.discountEarnedId,
                debit: 0,
                credit: discount,
                description: 'خصم مكتسب من المورد',
            });
        }

        return {
            id: `AUTO-${inv.id}`,
            date: inv.date,
            reference: inv.id,
            description: `قيد مشتريات آلي - ${supplierName}`,
            source: 'purchase',
            lines,
        };
    });

    return [...salesEntries, ...purchaseEntries];
}

export interface PartyLedgerSummary {
    partyId: string;
    invoiceCount: number;
    totalInvoiced: number;
    paidOnInvoices: number;
    invoiceRemaining: number;
    unlinkedVouchersSettled: number;
    netBalance: number; // Positive = customer owes us / we owe supplier; negative = advance credit
    openChecksCount: number;
    openChecksRemaining: number;
    totalVouchersCount: number;
}

export function computeCustomerBalances(
    customers: Customer[],
    salesInvoices: SalesInvoice[],
    vouchers: Voucher[]
): Map<string, PartyLedgerSummary> {
    const map = new Map<string, PartyLedgerSummary>();
    for (const c of customers) {
        map.set(c.id, {
            partyId: c.id,
            invoiceCount: 0,
            totalInvoiced: 0,
            paidOnInvoices: 0,
            invoiceRemaining: 0,
            unlinkedVouchersSettled: 0,
            netBalance: 0,
            openChecksCount: 0,
            openChecksRemaining: 0,
            totalVouchersCount: 0,
        });
    }

    // كمية المسدّد عبر السندات لكل فاتورة حتى لا تُحتسب التحصيلات مرتين:
    // المباشر عند الفاتورة = المدفوع − المسدّد بسند مرتبط، ثم تُخصم كل السندات من إجمالي الفواتير.
    const appliedByInvoice = computeVoucherAppliedByInvoice(vouchers);
    let directPaidOnInvoices = 0;

    for (const inv of salesInvoices) {
        const entry = map.get(inv.customerId);
        if (!entry) continue;
        const total = round2(inv.total);
        const paid = round2(Math.min(inv.paidAmount ?? (inv.status === 'مدفوعة' ? total : 0), total));
        const remaining = round2(Math.max(0, total - paid));
        const appliedViaVouchers = round2(appliedByInvoice.get(inv.id) || 0);
        entry.invoiceCount += 1;
        entry.totalInvoiced = round2(entry.totalInvoiced + total);
        entry.paidOnInvoices = round2(entry.paidOnInvoices + paid);
        entry.invoiceRemaining = round2(entry.invoiceRemaining + remaining);
        directPaidOnInvoices = round2(
            directPaidOnInvoices + Math.max(0, paid - appliedViaVouchers)
        );
    }

    let vouchersSettledTotal = 0;
    for (const v of vouchers) {
        if (!v.customerId) continue;
        const entry = map.get(v.customerId);
        if (!entry) continue;
        entry.totalVouchersCount += 1;

        if (v.type === 'قبض شيك') {
            const settled = getCheckSettled(v);
            const rem = round2(Math.max(0, v.amount - settled));
            if (v.checkStatus !== 'مرتد' && v.checkStatus !== 'محصّل بالكامل' && rem > 0.01) {
                entry.openChecksCount += 1;
                entry.openChecksRemaining = round2(entry.openChecksRemaining + rem);
            }
            vouchersSettledTotal = round2(vouchersSettledTotal + settled);
            if (!v.linkedInvoiceId && settled > 0) {
                entry.unlinkedVouchersSettled = round2(entry.unlinkedVouchersSettled + settled);
            }
        } else if (v.type === 'دفعة عميل' || v.type === 'قبض نقدي') {
            vouchersSettledTotal = round2(vouchersSettledTotal + (Number(v.amount) || 0));
            if (!v.linkedInvoiceId) {
                entry.unlinkedVouchersSettled = round2(entry.unlinkedVouchersSettled + (Number(v.amount) || 0));
            }
        }
    }

    for (const summary of map.values()) {
        // مطابق تماماً لكشف الحساب ولدفتر الأستاذ، ويشمل أي دفعات زائدة كرصيد دائن.
        summary.netBalance = round2(
            summary.totalInvoiced - directPaidOnInvoices - vouchersSettledTotal
        );
    }

    return map;
}

export function computeSupplierBalances(
    suppliers: Supplier[],
    purchaseInvoices: PurchaseInvoice[],
    vouchers: Voucher[]
): Map<string, PartyLedgerSummary> {
    const map = new Map<string, PartyLedgerSummary>();
    for (const s of suppliers) {
        map.set(s.id, {
            partyId: s.id,
            invoiceCount: 0,
            totalInvoiced: 0,
            paidOnInvoices: 0,
            invoiceRemaining: 0,
            unlinkedVouchersSettled: 0,
            netBalance: 0,
            openChecksCount: 0,
            openChecksRemaining: 0,
            totalVouchersCount: 0,
        });
    }

    // كمية المسدّد عبر السندات لكل فاتورة حتى لا تُحتسب المدفوعات مرتين:
    // المباشر عند الفاتورة = المدفوع − المسدّد بسند مرتبط، ثم تُخصم كل السندات من إجمالي الفواتير.
    const appliedByInvoice = computeVoucherAppliedByInvoice(vouchers);
    let directPaidOnInvoices = 0;

    for (const inv of purchaseInvoices) {
        const entry = map.get(inv.supplierId);
        if (!entry) continue;
        const total = round2(inv.total);
        const paid = round2(Math.min(inv.paidAmount ?? (inv.status === 'مدفوعة' ? total : 0), total));
        const remaining = round2(Math.max(0, total - paid));
        const appliedViaVouchers = round2(appliedByInvoice.get(inv.id) || 0);
        entry.invoiceCount += 1;
        entry.totalInvoiced = round2(entry.totalInvoiced + total);
        entry.paidOnInvoices = round2(entry.paidOnInvoices + paid);
        entry.invoiceRemaining = round2(entry.invoiceRemaining + remaining);
        directPaidOnInvoices = round2(
            directPaidOnInvoices + Math.max(0, paid - appliedViaVouchers)
        );
    }

    let vouchersSettledTotal = 0;
    for (const v of vouchers) {
        if (!v.supplierId) continue;
        const entry = map.get(v.supplierId);
        if (!entry) continue;
        entry.totalVouchersCount += 1;

        if (v.type === 'صرف شيك') {
            const settled = getCheckSettled(v);
            const rem = round2(Math.max(0, v.amount - settled));
            if (v.checkStatus !== 'مرتد' && v.checkStatus !== 'مسدد بالكامل' && rem > 0.01) {
                entry.openChecksCount += 1;
                entry.openChecksRemaining = round2(entry.openChecksRemaining + rem);
            }
            vouchersSettledTotal = round2(vouchersSettledTotal + settled);
            if (!v.linkedInvoiceId && settled > 0) {
                entry.unlinkedVouchersSettled = round2(entry.unlinkedVouchersSettled + settled);
            }
        } else if (v.type === 'دفعة مورد' || v.type === 'صرف نقدي') {
            vouchersSettledTotal = round2(vouchersSettledTotal + (Number(v.amount) || 0));
            if (!v.linkedInvoiceId) {
                entry.unlinkedVouchersSettled = round2(entry.unlinkedVouchersSettled + (Number(v.amount) || 0));
            }
        }
    }

    for (const summary of map.values()) {
        // مطابق تماماً لكشف الحساب ولدفتر الأستاذ، ويشمل أي دفعات زائدة كرصيد مدين للمورد.
        summary.netBalance = round2(
            summary.totalInvoiced - directPaidOnInvoices - vouchersSettledTotal
        );
    }

    return map;
}

export interface InvoiceBalancePreview {
    previousBalance: number;
    currentInvoiceTotal: number;
    paid: number;
    remaining: number;
    balanceAfterInvoice: number;
}

/**
 * يحسب الرصيد المحاسبي المعروض أسفل الفاتورة:
 * الرصيد السابق + متبقي الفاتورة الحالية = الرصيد بعد الفاتورة.
 * عند تعديل فاتورة محفوظة يُمرَّر متبقيها القديم في savedInvoiceRemaining لاستبعاده من الرصيد الحالي
 * ومنع ازدواج أثره قبل إضافة متبقي النسخة المعدلة.
 */
export function computeInvoiceBalancePreview(params: {
    partyCurrentBalance: number;
    savedInvoiceRemaining?: number;
    currentInvoiceTotal: number;
    currentInvoicePaid: number;
}): InvoiceBalancePreview {
    const currentInvoiceTotal = round2(Math.max(0, Number(params.currentInvoiceTotal) || 0));
    const paid = round2(
        Math.min(Math.max(0, Number(params.currentInvoicePaid) || 0), currentInvoiceTotal)
    );
    const previousBalance = round2(
        (Number(params.partyCurrentBalance) || 0) - (Number(params.savedInvoiceRemaining) || 0)
    );
    const remaining = round2(Math.max(0, currentInvoiceTotal - paid));
    return {
        previousBalance,
        currentInvoiceTotal,
        paid,
        remaining,
        balanceAfterInvoice: round2(previousBalance + remaining),
    };
}

export interface SettlementResult {
    alreadyPaid: boolean;
    paidDelta: number;
    newPaidTotal: number;
    newStatus: InvoiceStatus;
    newVoucher?: Voucher;
    newJournalEntry?: JournalEntry;
}

/**
 * Builds an atomic linked Voucher + balanced JournalEntry when settling an invoice (full or partial) from any screen
 * (Invoices, Sales, Purchases, Dashboard).
 */
export function buildInvoiceSettlementRecords(params: {
    kind: 'sales' | 'purchase';
    invoice: SalesInvoice | PurchaseInvoice;
    customers: Customer[];
    suppliers: Supplier[];
    vouchers: Voucher[];
    accounts: Account[];
    journalEntries: JournalEntry[];
    amount?: number;
    paymentMethod?: 'نقدي' | 'تحويل بنكي';
    treasuryAccountId?: string;
    date?: string;
    notes?: string;
    performedBy?: string;
}): SettlementResult {
    const {
        kind,
        invoice,
        customers,
        suppliers,
        vouchers,
        accounts,
        journalEntries,
        amount,
        paymentMethod,
        treasuryAccountId,
        date,
        notes,
        performedBy,
    } = params;
    const total = round2(invoice.total);
    const currentPaid = round2(Math.min(invoice.paidAmount ?? (invoice.status === 'مدفوعة' ? total : 0), total));
    const remaining = round2(Math.max(0, total - currentPaid));

    if (remaining <= 0.01) {
        return {
            alreadyPaid: true,
            paidDelta: 0,
            newPaidTotal: currentPaid,
            newStatus: 'مدفوعة',
        };
    }

    const requested = amount !== undefined ? round2(Math.max(0, amount)) : remaining;
    const settleAmount = round2(Math.min(requested, remaining));
    if (settleAmount <= 0.01) {
        return {
            alreadyPaid: false,
            paidDelta: 0,
            newPaidTotal: currentPaid,
            newStatus: invoice.status ?? (currentPaid > 0.01 ? 'جزئية' : 'آجلة'),
        };
    }

    const newPaidTotal = round2(Math.min(total, currentPaid + settleAmount));
    const newStatus: InvoiceStatus =
        newPaidTotal >= total - 0.01 ? 'مدفوعة' : newPaidTotal > 0.01 ? 'جزئية' : 'آجلة';

    const txDate = date || new Date().toISOString().split('T')[0];
    const core = resolveCoreAccountIds(accounts);
    const inferredBank = invoice.paymentMethod === 'تحويل بنكي' || invoice.paymentMethod === 'بطاقة';
    const method: 'نقدي' | 'تحويل بنكي' = paymentMethod ?? (inferredBank ? 'تحويل بنكي' : 'نقدي');
    const treasuryAccId = treasuryAccountId || (method === 'تحويل بنكي' ? core.bankId : core.cashId);
    const voucherType: VoucherType = kind === 'sales' ? 'دفعة عميل' : 'دفعة مورد';
    const voucherNumber = getNextVoucherNumber(voucherType, vouchers);

    let partyName = '';
    let customerId: string | undefined;
    let supplierId: string | undefined;
    if (kind === 'sales') {
        const sInv = invoice as SalesInvoice;
        customerId = sInv.customerId;
        partyName = customers.find(c => c.id === sInv.customerId)?.name || 'عميل';
    } else {
        const pInv = invoice as PurchaseInvoice;
        supplierId = pInv.supplierId;
        partyName = suppliers.find(s => s.id === pInv.supplierId)?.name || 'مورد';
    }

    const fromAccId = kind === 'sales' ? core.customersAccId : treasuryAccId;
    const toAccId = kind === 'sales' ? treasuryAccId : core.suppliersAccId;

    let newJournalEntry: JournalEntry | undefined;
    if (accounts.length > 0 && fromAccId && toAccId && fromAccId !== toAccId) {
        const jeId = getNextJournalId(journalEntries);
        newJournalEntry = {
            id: jeId,
            date: txDate,
            reference: voucherNumber,
            description: `${voucherType} (${voucherNumber}) - سداد فاتورة ${invoice.id} (${partyName})`,
            source: 'voucher',
            lines: [
                {
                    accountId: toAccId,
                    debit: settleAmount,
                    credit: 0,
                    description: kind === 'sales' ? `تحصيل فاتورة ${invoice.id}` : `سداد للمورد ${partyName}`,
                },
                {
                    accountId: fromAccId,
                    debit: 0,
                    credit: settleAmount,
                    description: kind === 'sales' ? `تسوية ذمة ${partyName}` : `سداد فاتورة ${invoice.id}`,
                },
            ],
        };
    }

    const newVoucher: Voucher = {
        id: `vch_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        voucherNumber,
        date: txDate,
        type: voucherType,
        amount: settleAmount,
        paymentMethod: method,
        partyType: kind === 'sales' ? 'عميل' : 'مورد',
        customerId,
        supplierId,
        partyName,
        linkedInvoiceId: invoice.id,
        fromAccountId: fromAccId,
        toAccountId: toAccId,
        journalEntryId: newJournalEntry?.id,
        performedBy,
        notes: notes?.trim() || `تسوية ${newStatus === 'مدفوعة' ? 'كاملة' : 'جزئية'} للفاتورة ${invoice.id}`,
    };

    return {
        alreadyPaid: false,
        paidDelta: settleAmount,
        newPaidTotal,
        newStatus,
        newVoucher,
        newJournalEntry,
    };
}

export interface SystemStateBundle {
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
    settings: AppSettings;
    users?: User[];
    roles?: Role[];
}

export interface IntegrityIssue {
    id: string;
    domain: 'inventory' | 'transactions' | 'invoices' | 'vouchers' | 'accounting' | 'users';
    domainLabel: string;
    severity: 'error' | 'warning';
    title: string;
    details: string;
    autoRepairable: boolean;
}

export interface IntegrityAuditReport {
    score: number; // 0..100
    isHealthy: boolean;
    issues: IntegrityIssue[];
    autoRepairableCount: number;
    reconciliation: {
        trialBalanceDiff: number;
        customerSubLedgerTotal: number;
        customerGlBalance: number;
        supplierSubLedgerTotal: number;
        supplierGlBalance: number;
    };
}

export function auditSystemIntegrity(state: SystemStateBundle): IntegrityAuditReport {
    const issues: IntegrityIssue[] = [];
    const warehouseIds = new Set(state.warehouses.map(w => w.id));
    const itemIds = new Set(state.items.map(i => i.id));
    const customerIds = new Set(state.customers.map(c => c.id));
    const supplierIds = new Set(state.suppliers.map(s => s.id));
    const accountMap = new Map(state.accounts.map(a => [a.id, a]));
    const journalIds = new Set(state.journalEntries.map(j => j.id));
    const salesMap = new Map(state.salesInvoices.map(i => [i.id, i]));
    const purchaseMap = new Map(state.purchaseInvoices.map(i => [i.id, i]));
    const txReferences = new Set(state.transactions.map(t => t.reference).filter(Boolean));

    // 1. Inventory & Warehouses
    let orphanStockKeys = 0;
    let missingWarehouseKeys = 0;
    let negativeStockEntries = 0;
    for (const item of state.items) {
        for (const [whId, qty] of Object.entries(item.stock)) {
            if (!warehouseIds.has(whId)) orphanStockKeys += 1;
            if (Number(qty) < 0) negativeStockEntries += 1;
        }
        for (const wh of state.warehouses) {
            if (!(wh.id in item.stock)) missingWarehouseKeys += 1;
        }
    }
    if (orphanStockKeys > 0 || missingWarehouseKeys > 0) {
        issues.push({
            id: 'inv_stock_keys',
            domain: 'inventory',
            domainLabel: 'المخزون والمستودعات',
            severity: orphanStockKeys > 0 ? 'warning' : 'warning',
            title: 'عدم تطابق مفاتيح المستودعات في سجلات الأصناف',
            details: `${orphanStockKeys} مفتاح مستودع غير موجود و ${missingWarehouseKeys} مفتاح مستودع ناقص في بطاقات الأصناف.`,
            autoRepairable: true,
        });
    }
    if (negativeStockEntries > 0) {
        issues.push({
            id: 'inv_negative_stock',
            domain: 'inventory',
            domainLabel: 'المخزون والمستودعات',
            severity: 'error',
            title: 'أرصدة مخزنية سالبة',
            details: `يوجد ${negativeStockEntries} رصيد سالب في بطاقات الأصناف.`,
            autoRepairable: true,
        });
    }
    const defaultWh = state.warehouses.find(w => w.id === state.settings.defaultWarehouseId);
    if (!defaultWh || defaultWh.isActive === false) {
        issues.push({
            id: 'inv_default_wh',
            domain: 'inventory',
            domainLabel: 'المخزون والمستودعات',
            severity: 'warning',
            title: 'المستودع الافتراضي غير صالح أو معطل',
            details: 'المستودع الافتراضي في الإعدادات غير موجود أو غير نشط.',
            autoRepairable: true,
        });
    }

    // 2. Transactions
    const orphanItemTx = state.transactions.filter(tx => !itemIds.has(tx.itemId)).length;
    const orphanWhTx = state.transactions.filter(tx => !warehouseIds.has(tx.warehouseId)).length;
    if (orphanItemTx > 0 || orphanWhTx > 0) {
        issues.push({
            id: 'tx_orphans',
            domain: 'transactions',
            domainLabel: 'الحركات المخزنية',
            severity: 'warning',
            title: 'حركات مخزنية مرتبطة بأصناف أو مستودعات محذوفة',
            details: `${orphanItemTx} حركة لصنف غير موجود و ${orphanWhTx} حركة لمستودع غير موجود.`,
            autoRepairable: false,
        });
    }

    const invoicesMissingTx = [
        ...state.salesInvoices.filter(inv => inv.items.length > 0 && !txReferences.has(inv.id)),
        ...state.purchaseInvoices.filter(inv => inv.items.length > 0 && !txReferences.has(inv.id)),
    ];
    if (invoicesMissingTx.length > 0) {
        issues.push({
            id: 'tx_missing_invoice_links',
            domain: 'transactions',
            domainLabel: 'الحركات المخزنية',
            severity: 'warning',
            title: 'فواتير بدون قيود حركة مخزنية موثقة',
            details: `توجد ${invoicesMissingTx.length} فاتورة بدون سجل حركة مخزنية مطابق (${invoicesMissingTx.map(i => i.id).slice(0, 4).join('، ')}).`,
            autoRepairable: true,
        });
    }

    // 3. Invoices
    const voucherAppliedMap = computeVoucherAppliedByInvoice(state.vouchers);
    let invoiceStatusMismatch = 0;
    let invoiceOrphanParty = 0;
    let invoiceMissingWarehouse = 0;
    let invoiceOrphanItems = 0;
    let invoiceVoucherPaidMismatch = 0;

    for (const inv of state.salesInvoices) {
        if (!customerIds.has(inv.customerId)) invoiceOrphanParty += 1;
        if (!inv.warehouseId || !warehouseIds.has(inv.warehouseId)) invoiceMissingWarehouse += 1;
        for (const line of inv.items) {
            if (!itemIds.has(line.itemId)) invoiceOrphanItems += 1;
        }
        const paid = round2(inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0));
        const voucherApplied = round2(voucherAppliedMap.get(inv.id) || 0);
        if (voucherApplied > paid + 0.01 && voucherApplied <= inv.total + 0.01) {
            invoiceVoucherPaidMismatch += 1;
        }
        const expectedStatus: InvoiceStatus =
            paid >= inv.total - 0.01 ? 'مدفوعة' : paid > 0.01 ? 'جزئية' : 'آجلة';
        if (paid > inv.total + 0.01 || (inv.status && inv.status !== expectedStatus)) {
            invoiceStatusMismatch += 1;
        }
    }
    for (const inv of state.purchaseInvoices) {
        if (!supplierIds.has(inv.supplierId)) invoiceOrphanParty += 1;
        if (!inv.warehouseId || !warehouseIds.has(inv.warehouseId)) invoiceMissingWarehouse += 1;
        for (const line of inv.items) {
            if (!itemIds.has(line.itemId)) invoiceOrphanItems += 1;
        }
        const paid = round2(inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0));
        const voucherApplied = round2(voucherAppliedMap.get(inv.id) || 0);
        if (voucherApplied > paid + 0.01 && voucherApplied <= inv.total + 0.01) {
            invoiceVoucherPaidMismatch += 1;
        }
        const expectedStatus: InvoiceStatus =
            paid >= inv.total - 0.01 ? 'مدفوعة' : paid > 0.01 ? 'جزئية' : 'آجلة';
        if (paid > inv.total + 0.01 || (inv.status && inv.status !== expectedStatus)) {
            invoiceStatusMismatch += 1;
        }
    }
    if (invoiceStatusMismatch > 0 || invoiceVoucherPaidMismatch > 0) {
        issues.push({
            id: 'inv_status_mismatch',
            domain: 'invoices',
            domainLabel: 'الفواتير',
            severity: 'warning',
            title: 'تعارض بين حالة الفاتورة والمبلغ المدفوع أو السندات المرتبطة',
            details: `توجد ${invoiceStatusMismatch} فاتورة بحالة سداد غير مطابقة و ${invoiceVoucherPaidMismatch} فاتورة بمبلغ مدفوع أقل من قيمة السندات المرتبطة بها.`,
            autoRepairable: true,
        });
    }
    if (invoiceMissingWarehouse > 0) {
        issues.push({
            id: 'inv_missing_warehouse',
            domain: 'invoices',
            domainLabel: 'الفواتير',
            severity: 'warning',
            title: 'فواتير غير مرتبطة بمستودع نشط',
            details: `توجد ${invoiceMissingWarehouse} فاتورة بدون مستودع محدد أو مرتبطة بمستودع محذوف.`,
            autoRepairable: true,
        });
    }
    if (invoiceOrphanParty > 0) {
        issues.push({
            id: 'inv_orphan_party',
            domain: 'invoices',
            domainLabel: 'الفواتير',
            severity: 'warning',
            title: 'فواتير مرتبطة بعملاء أو موردين غير مسجلين',
            details: `توجد ${invoiceOrphanParty} فاتورة تشير إلى طرف غير موجود في قائمة العملاء أو الموردين.`,
            autoRepairable: false,
        });
    }
    if (invoiceOrphanItems > 0) {
        issues.push({
            id: 'inv_orphan_items',
            domain: 'invoices',
            domainLabel: 'الفواتير',
            severity: 'warning',
            title: 'بنود فواتير تشير إلى أصناف محذوفة',
            details: `يوجد ${invoiceOrphanItems} بند فاتورة يشير إلى صنف غير موجود في بطاقة الأصناف.`,
            autoRepairable: false,
        });
    }

    // 4. Vouchers & Checks
    let checkSyncIssues = 0;
    let voucherMissingInvoice = 0;
    let voucherMissingJe = 0;
    for (const v of state.vouchers) {
        const isChk = v.type === 'قبض شيك' || v.type === 'صرف شيك';
        if (v.linkedInvoiceId && !salesMap.has(v.linkedInvoiceId) && !purchaseMap.has(v.linkedInvoiceId)) {
            voucherMissingInvoice += 1;
        }
        if (isChk) {
            const instSum = round2((v.checkInstallments || []).reduce((s, i) => s + (Number(i.amount) || 0), 0));
            const storedSettled = round2(v.settledAmount ?? 0);
            if ((v.checkInstallments?.length ?? 0) > 0 && Math.abs(instSum - storedSettled) > 0.01) {
                checkSyncIssues += 1;
            }
            if (v.checkStatus !== 'مرتد') {
                const expectedChkStatus: CheckStatus =
                    v.type === 'قبض شيك'
                        ? instSum >= v.amount - 0.01
                            ? 'محصّل بالكامل'
                            : instSum > 0.01
                            ? 'محصّل جزئياً'
                            : 'تحت التحصيل'
                        : instSum >= v.amount - 0.01
                        ? 'مسدد بالكامل'
                        : instSum > 0.01
                        ? 'مسدد جزئياً'
                        : 'قيد السداد';
                if ((v.checkInstallments?.length ?? 0) > 0 && v.checkStatus !== expectedChkStatus) {
                    checkSyncIssues += 1;
                }
            }
            for (const inst of v.checkInstallments || []) {
                if (!inst.journalEntryId || !journalIds.has(inst.journalEntryId)) {
                    voucherMissingJe += 1;
                }
            }
        } else {
            if (!v.journalEntryId || !journalIds.has(v.journalEntryId)) {
                voucherMissingJe += 1;
            }
        }
    }
    if (checkSyncIssues > 0) {
        issues.push({
            id: 'vch_check_sync',
            domain: 'vouchers',
            domainLabel: 'السندات والشيكات',
            severity: 'warning',
            title: 'عدم تطابق أقساط الشيكات مع الإجمالي المسدد أو الحالة',
            details: `يوجد ${checkSyncIssues} تعارض في تسوية الشيكات أو حالاتها.`,
            autoRepairable: true,
        });
    }
    if (voucherMissingJe > 0) {
        issues.push({
            id: 'vch_missing_je',
            domain: 'vouchers',
            domainLabel: 'السندات والشيكات',
            severity: 'warning',
            title: 'سندات مالية أو أقساط شيكات غير مرحّلة لدفتر اليومية',
            details: `يوجد ${voucherMissingJe} سند أو دفعة شيك بدون قيد يومية مرتبط في الحسابات العامة.`,
            autoRepairable: true,
        });
    }
    if (voucherMissingInvoice > 0) {
        issues.push({
            id: 'vch_missing_inv',
            domain: 'vouchers',
            domainLabel: 'السندات والشيكات',
            severity: 'warning',
            title: 'سندات تشير إلى فواتير محذوفة',
            details: `يوجد ${voucherMissingInvoice} سند مالي مرتبط بفاتورة لم تعد موجودة.`,
            autoRepairable: false,
        });
    }

    // 5. Accounting & Sub-ledger Reconciliation
    const autoEntries = computeAutoInvoiceJournalEntries({
        salesInvoices: state.salesInvoices,
        purchaseInvoices: state.purchaseInvoices,
        vouchers: state.vouchers,
        accounts: state.accounts,
        customers: state.customers,
        suppliers: state.suppliers,
    });
    const allEntries = [...state.journalEntries, ...autoEntries];

    let unbalancedEntries = 0;
    let missingAccountLines = 0;
    const debitsByAcc = new Map<string, number>();
    const creditsByAcc = new Map<string, number>();

    for (const acc of state.accounts) {
        const normal = acc.normalBalance || (acc.type === 'أصل' || acc.type === 'مصروف' ? 'مدين' : 'دائن');
        const opening = round2(acc.openingBalance ?? 0);
        if (normal === 'مدين') debitsByAcc.set(acc.id, opening);
        else creditsByAcc.set(acc.id, opening);
    }

    for (const entry of allEntries) {
        let d = 0;
        let c = 0;
        for (const line of entry.lines) {
            if (!accountMap.has(line.accountId)) missingAccountLines += 1;
            d += Number(line.debit) || 0;
            c += Number(line.credit) || 0;
            debitsByAcc.set(line.accountId, round2((debitsByAcc.get(line.accountId) || 0) + (Number(line.debit) || 0)));
            creditsByAcc.set(line.accountId, round2((creditsByAcc.get(line.accountId) || 0) + (Number(line.credit) || 0)));
        }
        if (Math.abs(d - c) >= 0.01) unbalancedEntries += 1;
    }

    let totalDebitBal = 0;
    let totalCreditBal = 0;
    for (const acc of state.accounts) {
        const diff = round2((debitsByAcc.get(acc.id) || 0) - (creditsByAcc.get(acc.id) || 0));
        if (diff > 0) totalDebitBal = round2(totalDebitBal + diff);
        else if (diff < 0) totalCreditBal = round2(totalCreditBal + Math.abs(diff));
    }
    const trialBalanceDiff = round2(Math.abs(totalDebitBal - totalCreditBal));

    if (unbalancedEntries > 0) {
        issues.push({
            id: 'acc_unbalanced_je',
            domain: 'accounting',
            domainLabel: 'الحسابات العامة',
            severity: 'error',
            title: 'قيود يومية غير متزنة',
            details: `توجد ${unbalancedEntries} قيود يومية لا يتساوى فيها المدين مع الدائن.`,
            autoRepairable: false,
        });
    }
    if (missingAccountLines > 0) {
        issues.push({
            id: 'acc_missing_acc',
            domain: 'accounting',
            domainLabel: 'الحسابات العامة',
            severity: 'error',
            title: 'أسطر قيود تشير إلى حسابات محذوفة',
            details: `يوجد ${missingAccountLines} سطر قيد يشير إلى حساب غير موجود بدليل الحسابات.`,
            autoRepairable: false,
        });
    }
    if (trialBalanceDiff >= 0.05) {
        issues.push({
            id: 'acc_trial_balance',
            domain: 'accounting',
            domainLabel: 'الحسابات العامة',
            severity: 'error',
            title: 'عدم توازن ميزان المراجعة',
            details: `يوجد فرق بقيمة ${trialBalanceDiff.toFixed(2)} بين إجمالي الأرصدة المدينة والدائنة (تحقق من الأرصدة الافتتاحية).`,
            autoRepairable: false,
        });
    }

    const core = resolveCoreAccountIds(state.accounts);
    const customerGlBalance = round2((debitsByAcc.get(core.customersAccId) || 0) - (creditsByAcc.get(core.customersAccId) || 0));
    const supplierGlBalance = round2((creditsByAcc.get(core.suppliersAccId) || 0) - (debitsByAcc.get(core.suppliersAccId) || 0));

    const custSummaries = computeCustomerBalances(state.customers, state.salesInvoices, state.vouchers);
    const supSummaries = computeSupplierBalances(state.suppliers, state.purchaseInvoices, state.vouchers);
    const customerSubLedgerTotal = round2(Array.from(custSummaries.values()).reduce((s, r) => s + r.netBalance, 0));
    const supplierSubLedgerTotal = round2(Array.from(supSummaries.values()).reduce((s, r) => s + r.netBalance, 0));

    // مطابقة كشوف الحسابات مع دفتر الأستاذ: تكشف أي سند أو قيد يدوي يمس حساب العملاء/الموردين
    // دون أن ينعكس على حركة الطرف، أو أي فاتورة لطرف محذوف.
    const customerReconDiff = round2(customerSubLedgerTotal - customerGlBalance);
    if (
        core.customersAccId !== core.cashId &&
        Math.abs(customerReconDiff) >= 0.05
    ) {
        issues.push({
            id: 'acc_customer_subledger',
            domain: 'accounting',
            domainLabel: 'الحسابات العامة',
            severity: 'error',
            title: 'رصيد العملاء في الأستاذ لا يطابق مجموع كشوف الحسابات',
            details: `إجمالي أرصدة العملاء في كشوف الحسابات ${customerSubLedgerTotal.toFixed(2)} مقابل ${customerGlBalance.toFixed(2)} في حساب العملاء بدفتر الأستاذ (فرق ${customerReconDiff.toFixed(2)}). راجع السندات أو القيود اليدوية غير المرتبطة بطرف.`,
            autoRepairable: false,
        });
    }

    const supplierReconDiff = round2(supplierSubLedgerTotal - supplierGlBalance);
    if (
        core.suppliersAccId !== core.cashId &&
        Math.abs(supplierReconDiff) >= 0.05
    ) {
        issues.push({
            id: 'acc_supplier_subledger',
            domain: 'accounting',
            domainLabel: 'الحسابات العامة',
            severity: 'error',
            title: 'رصيد الموردين في الأستاذ لا يطابق مجموع كشوف الحسابات',
            details: `إجمالي أرصدة الموردين في كشوف الحسابات ${supplierSubLedgerTotal.toFixed(2)} مقابل ${supplierGlBalance.toFixed(2)} في حساب الموردين بدفتر الأستاذ (فرق ${supplierReconDiff.toFixed(2)}). راجع السندات أو القيود اليدوية غير المرتبطة بطرف.`,
            autoRepairable: false,
        });
    }

    // 6. Users, Roles & Access Integrity
    if (Array.isArray(state.users)) {
        const activeRoles = state.roles && state.roles.length > 0 ? state.roles : DEFAULT_SYSTEM_ROLES;
        const validRoleIds = new Set(activeRoles.map(r => r.id));

        const invalidRoleUsers = state.users.filter(u => !validRoleIds.has(u.roleId)).length;
        if (invalidRoleUsers > 0) {
            issues.push({
                id: 'usr_invalid_role',
                domain: 'users',
                domainLabel: 'المستخدمون والصلاحيات',
                severity: 'warning',
                title: 'مستخدمون مرتبطون بأدوار وظيفية غير موجودة',
                details: `يوجد ${invalidRoleUsers} مستخدم يشير إلى دور وظيفي محذوف أو غير معرّف.`,
                autoRepairable: true,
            });
        }

        const seenUsernames = new Set<string>();
        let missingOrDupUsernames = 0;
        let orphanWarehouseScopes = 0;

        for (const u of state.users) {
            const uname = (u.username || '').trim().toLowerCase();
            if (!uname || seenUsernames.has(uname)) {
                missingOrDupUsernames += 1;
            } else {
                seenUsernames.add(uname);
            }
            if (Array.isArray(u.allowedWarehouseIds)) {
                for (const whId of u.allowedWarehouseIds) {
                    if (!warehouseIds.has(whId)) {
                        orphanWarehouseScopes += 1;
                    }
                }
            }
        }

        if (missingOrDupUsernames > 0) {
            issues.push({
                id: 'usr_username_integrity',
                domain: 'users',
                domainLabel: 'المستخدمون والصلاحيات',
                severity: 'warning',
                title: 'أسماء دخول مفقودة أو مكررة في سجل المستخدمين',
                details: `يوجد ${missingOrDupUsernames} حساب مستخدم بدون اسم دخول فريد صالح.`,
                autoRepairable: true,
            });
        }

        if (orphanWarehouseScopes > 0) {
            issues.push({
                id: 'usr_orphan_warehouses',
                domain: 'users',
                domainLabel: 'المستخدمون والصلاحيات',
                severity: 'warning',
                title: 'نطاق مستودعات المستخدمين يشير إلى مستودعات محذوفة',
                details: `يوجد ${orphanWarehouseScopes} ربط مستودع غير موجود ضمن صلاحيات المستخدمين.`,
                autoRepairable: true,
            });
        }

        if (state.users.length > 0 && countActiveAdmins(state.users, activeRoles) === 0) {
            issues.push({
                id: 'usr_no_active_admin',
                domain: 'users',
                domainLabel: 'المستخدمون والصلاحيات',
                severity: 'error',
                title: 'لا يوجد مدير نظام نشط بصلاحية إدارة المستخدمين',
                details: 'كل حسابات الإدارة موقوفة أو تفتقر لصلاحية manage_users مما قد يمنع إدارة الصلاحيات.',
                autoRepairable: true,
            });
        }
    }

    const autoRepairableCount = issues.filter(i => i.autoRepairable).length;
    const errorCount = issues.filter(i => i.severity === 'error').length;
    const warnCount = issues.filter(i => i.severity === 'warning').length;
    const score = Math.max(0, 100 - errorCount * 20 - warnCount * 8);

    return {
        score,
        isHealthy: issues.length === 0,
        issues,
        autoRepairableCount,
        reconciliation: {
            trialBalanceDiff,
            customerSubLedgerTotal,
            customerGlBalance,
            supplierSubLedgerTotal,
            supplierGlBalance,
        },
    };
}

export function repairSystemIntegrity(state: SystemStateBundle): {
    nextState: SystemStateBundle;
    actions: string[];
} {
    const actions: string[] = [];
    const warehouseIds = new Set(state.warehouses.map(w => w.id));
    const activeWh = state.warehouses.find(w => w.isActive !== false) || state.warehouses[0];

    // 1. Settings defaultWarehouseId
    let nextSettings = { ...state.settings };
    const currentDefWh = state.warehouses.find(w => w.id === nextSettings.defaultWarehouseId);
    if ((!currentDefWh || currentDefWh.isActive === false) && activeWh) {
        nextSettings = { ...nextSettings, defaultWarehouseId: activeWh.id };
        actions.push(`تحديث المستودع الافتراضي إلى "${activeWh.name}".`);
    }
    const targetFallbackWhId = nextSettings.defaultWarehouseId || activeWh?.id || '';

    // 2. Items stock keys normalization
    let fixedStockKeysCount = 0;
    const nextItems = state.items.map(item => {
        let changed = false;
        const cleanStock: { [whId: string]: number } = {};
        let recoveredOrphanQty = 0;

        for (const [whId, rawQty] of Object.entries(item.stock)) {
            const safeQty = Math.max(0, Math.floor(Number(rawQty) || 0));
            if (Number(rawQty) < 0) {
                changed = true;
            }
            if (warehouseIds.has(whId)) {
                cleanStock[whId] = safeQty;
            } else {
                changed = true;
                if (safeQty > 0) recoveredOrphanQty += safeQty;
            }
        }

        for (const wh of state.warehouses) {
            if (!(wh.id in cleanStock)) {
                cleanStock[wh.id] = 0;
                changed = true;
            }
        }

        if (recoveredOrphanQty > 0 && targetFallbackWhId) {
            cleanStock[targetFallbackWhId] = (cleanStock[targetFallbackWhId] || 0) + recoveredOrphanQty;
        }

        if (changed) fixedStockKeysCount += 1;
        return changed ? { ...item, stock: cleanStock } : item;
    });
    if (fixedStockKeysCount > 0) {
        actions.push(`تطبيع مفاتيح وأرصدة المستودعات لـ ${fixedStockKeysCount} صنف.`);
    }

    // 3. Invoice statuses, paid amounts (aligned with linked vouchers) & warehouse keys
    const voucherAppliedMap = computeVoucherAppliedByInvoice(state.vouchers);
    let fixedInvoicesCount = 0;
    const nextSalesInvoices = state.salesInvoices.map(inv => {
        const voucherApplied = round2(voucherAppliedMap.get(inv.id) || 0);
        const rawPaid = inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0);
        const clampedPaid = round2(Math.max(0, Math.min(inv.total, Math.max(rawPaid, voucherApplied))));
        const expectedStatus: InvoiceStatus =
            clampedPaid >= inv.total - 0.01 ? 'مدفوعة' : clampedPaid > 0.01 ? 'جزئية' : 'آجلة';
        const hasValidWh = Boolean(inv.warehouseId && warehouseIds.has(inv.warehouseId));
        const resolvedWh = hasValidWh ? inv.warehouseId : targetFallbackWhId || inv.warehouseId;
        if (inv.paidAmount !== clampedPaid || inv.status !== expectedStatus || inv.warehouseId !== resolvedWh) {
            fixedInvoicesCount += 1;
            return { ...inv, warehouseId: resolvedWh, paidAmount: clampedPaid, status: expectedStatus };
        }
        return inv;
    });
    const nextPurchaseInvoices = state.purchaseInvoices.map(inv => {
        const voucherApplied = round2(voucherAppliedMap.get(inv.id) || 0);
        const rawPaid = inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0);
        const clampedPaid = round2(Math.max(0, Math.min(inv.total, Math.max(rawPaid, voucherApplied))));
        const expectedStatus: InvoiceStatus =
            clampedPaid >= inv.total - 0.01 ? 'مدفوعة' : clampedPaid > 0.01 ? 'جزئية' : 'آجلة';
        const hasValidWh = Boolean(inv.warehouseId && warehouseIds.has(inv.warehouseId));
        const resolvedWh = hasValidWh ? inv.warehouseId : targetFallbackWhId || inv.warehouseId;
        if (inv.paidAmount !== clampedPaid || inv.status !== expectedStatus || inv.warehouseId !== resolvedWh) {
            fixedInvoicesCount += 1;
            return { ...inv, warehouseId: resolvedWh, paidAmount: clampedPaid, status: expectedStatus };
        }
        return inv;
    });
    if (fixedInvoicesCount > 0) {
        actions.push(`مزامنة حالة السداد والمستودع والمبالغ المدفوعة لـ ${fixedInvoicesCount} فاتورة.`);
    }

    // 4. Missing stock transactions for existing invoices (audit trail alignment without mutating stock)
    const txReferences = new Set(state.transactions.map(t => t.reference).filter(Boolean));
    const addedTransactions: Transaction[] = [];
    for (const inv of nextSalesInvoices) {
        if (inv.items.length === 0 || txReferences.has(inv.id)) continue;
        const whId = inv.warehouseId && warehouseIds.has(inv.warehouseId) ? inv.warehouseId : targetFallbackWhId;
        if (!whId) continue;
        inv.items.forEach((line, idx) => {
            addedTransactions.push({
                id: `t_sync_${inv.id}_${idx}`,
                date: `${inv.date.slice(0, 10)}T12:00:00Z`,
                type: 'إذن صرف',
                itemId: line.itemId,
                quantity: getLineBaseQuantity(line),
                warehouseId: whId,
                reference: inv.id,
                notes: `مزامنة سجل حركة فاتورة المبيعات ${inv.id}`,
            });
        });
    }
    for (const inv of nextPurchaseInvoices) {
        if (inv.items.length === 0 || txReferences.has(inv.id)) continue;
        const whId = inv.warehouseId && warehouseIds.has(inv.warehouseId) ? inv.warehouseId : targetFallbackWhId;
        if (!whId) continue;
        inv.items.forEach((line, idx) => {
            addedTransactions.push({
                id: `t_sync_${inv.id}_${idx}`,
                date: `${inv.date.slice(0, 10)}T12:00:00Z`,
                type: 'إذن إضافة',
                itemId: line.itemId,
                quantity: getLineBaseQuantity(line),
                warehouseId: whId,
                reference: inv.id,
                notes: `مزامنة سجل حركة فاتورة المشتريات ${inv.id}`,
            });
        });
    }
    const nextTransactions = addedTransactions.length > 0 ? [...state.transactions, ...addedTransactions] : state.transactions;
    if (addedTransactions.length > 0) {
        actions.push(`توثيق ${addedTransactions.length} حركة مخزنية ناقصة مرتبطة بالفواتير.`);
    }

    // 5. Vouchers, checks, and missing journal entries
    const core = resolveCoreAccountIds(state.accounts);
    const customerMap = new Map(state.customers.map(c => [c.id, c.name]));
    const supplierMap = new Map(state.suppliers.map(s => [s.id, s.name]));
    const journalIds = new Set(state.journalEntries.map(j => j.id));
    const nextJournalEntries = [...state.journalEntries];
    let repairedVouchersCount = 0;
    let addedJeCount = 0;

    const nextVouchers = state.vouchers.map(v => {
        let changed = false;
        let updated = { ...v };
        const isChk = v.type === 'قبض شيك' || v.type === 'صرف شيك';
        const partyLabel =
            (v.customerId && customerMap.get(v.customerId)) ||
            (v.supplierId && supplierMap.get(v.supplierId)) ||
            v.partyName ||
            v.expenseCategory ||
            v.type;

        if (isChk) {
            const insts = v.checkInstallments ?? [];
            const nextInsts = insts.map((inst, idx) => {
                if (inst.journalEntryId && journalIds.has(inst.journalEntryId)) return inst;
                const isIncoming = v.type === 'قبض شيك';
                const treasuryAcc = inst.accountId || (inst.method === 'نقدي' ? core.cashId : core.bankId);
                const counterAcc = isIncoming
                    ? v.fromAccountId || core.customersAccId
                    : v.toAccountId || core.suppliersAccId;
                if (state.accounts.length > 0 && treasuryAcc && counterAcc && treasuryAcc !== counterAcc) {
                    const jeId = getNextJournalId(nextJournalEntries);
                    journalIds.add(jeId);
                    nextJournalEntries.push({
                        id: jeId,
                        date: inst.date,
                        reference: inst.reference || `${v.voucherNumber}/${idx + 1}`,
                        description: `${isIncoming ? 'تحصيل دفعة شيك' : 'سداد دفعة شيك'} ${v.checkNumber || v.voucherNumber} - ${partyLabel}`,
                        source: 'voucher',
                        lines: isIncoming
                            ? [
                                  { accountId: treasuryAcc, debit: inst.amount, credit: 0, description: `تحصيل شيك ${v.checkNumber || ''}` },
                                  { accountId: counterAcc, debit: 0, credit: inst.amount, description: partyLabel },
                              ]
                            : [
                                  { accountId: counterAcc, debit: inst.amount, credit: 0, description: partyLabel },
                                  { accountId: treasuryAcc, debit: 0, credit: inst.amount, description: `سداد شيك ${v.checkNumber || ''}` },
                              ],
                    });
                    addedJeCount += 1;
                    changed = true;
                    return { ...inst, journalEntryId: jeId };
                }
                return inst;
            });

            const instSum = round2(nextInsts.reduce((s, i) => s + (Number(i.amount) || 0), 0));
            const effectiveSettled = nextInsts.length > 0 ? instSum : round2(v.settledAmount ?? 0);
            if (v.settledAmount !== effectiveSettled) {
                updated.settledAmount = effectiveSettled;
                changed = true;
            }
            if (v.checkStatus !== 'مرتد') {
                const expectedChkStatus: CheckStatus =
                    v.type === 'قبض شيك'
                        ? effectiveSettled >= v.amount - 0.01
                            ? 'محصّل بالكامل'
                            : effectiveSettled > 0.01
                            ? 'محصّل جزئياً'
                            : 'تحت التحصيل'
                        : effectiveSettled >= v.amount - 0.01
                        ? 'مسدد بالكامل'
                        : effectiveSettled > 0.01
                        ? 'مسدد جزئياً'
                        : 'قيد السداد';
                if (v.checkStatus !== expectedChkStatus) {
                    updated.checkStatus = expectedChkStatus;
                    changed = true;
                }
            }
            if (changed) updated.checkInstallments = nextInsts;
        } else {
            if (!v.journalEntryId || !journalIds.has(v.journalEntryId)) {
                const fromAcc =
                    v.fromAccountId ||
                    (v.type === 'دفعة عميل'
                        ? core.customersAccId
                        : v.type === 'قبض نقدي'
                        ? core.salesRevId
                        : v.paymentMethod === 'تحويل بنكي'
                        ? core.bankId
                        : core.cashId);
                const toAcc =
                    v.toAccountId ||
                    (v.type === 'دفعة مورد'
                        ? core.suppliersAccId
                        : v.type === 'سند مصروفات' || v.type === 'صرف نقدي'
                        ? core.defaultExpenseId
                        : v.paymentMethod === 'تحويل بنكي'
                        ? core.bankId
                        : core.cashId);
                if (state.accounts.length > 0 && fromAcc && toAcc && fromAcc !== toAcc && v.amount > 0) {
                    const jeId = getNextJournalId(nextJournalEntries);
                    journalIds.add(jeId);
                    nextJournalEntries.push({
                        id: jeId,
                        date: v.date,
                        reference: v.voucherNumber,
                        description: `${v.type} (${v.voucherNumber}) - ${partyLabel}`,
                        source: 'voucher',
                        lines: [
                            { accountId: toAcc, debit: v.amount, credit: 0, description: partyLabel },
                            { accountId: fromAcc, debit: 0, credit: v.amount, description: partyLabel },
                        ],
                    });
                    updated.journalEntryId = jeId;
                    addedJeCount += 1;
                    changed = true;
                }
            }
        }

        if (changed) repairedVouchersCount += 1;
        return updated;
    });

    if (repairedVouchersCount > 0 || addedJeCount > 0) {
        actions.push(`مزامنة ${repairedVouchersCount} سند وترحيل ${addedJeCount} قيد يومية مفقود.`);
    }

    // 6. Users, Roles & Access Scope repair
    let nextRoles: Role[] | undefined = state.roles;
    let nextUsers: User[] | undefined = state.users;

    if (Array.isArray(state.users)) {
        const mergedRoles = mergeWithDefaultRoles(state.roles || DEFAULT_SYSTEM_ROLES);
        const normalizedUsers = normalizeUsers(state.users, mergedRoles);

        let cleanedScopeCount = 0;
        let sanitizedUsers = normalizedUsers.map(u => {
            if (!Array.isArray(u.allowedWarehouseIds) || u.allowedWarehouseIds.length === 0) {
                return u;
            }
            const validWh = u.allowedWarehouseIds.filter(whId => warehouseIds.has(whId));
            if (validWh.length !== u.allowedWarehouseIds.length) {
                cleanedScopeCount += 1;
                return {
                    ...u,
                    allowedWarehouseIds: validWh.length > 0 ? validWh : undefined,
                };
            }
            return u;
        });

        let adminRestored = false;
        if (sanitizedUsers.length > 0 && countActiveAdmins(sanitizedUsers, mergedRoles) === 0) {
            const targetIdx = Math.max(
                0,
                sanitizedUsers.findIndex(u => u.roleId === 'admin' || u.username === 'admin')
            );
            sanitizedUsers = sanitizedUsers.map((u, idx) =>
                idx === targetIdx
                    ? {
                          ...u,
                          roleId: 'admin',
                          isActive: true,
                          revokedPermissions: u.revokedPermissions?.filter(p => p !== 'manage_users'),
                      }
                    : u
            );
            adminRestored = true;
        }

        const usersChanged =
            cleanedScopeCount > 0 ||
            adminRestored ||
            JSON.stringify(sanitizedUsers) !== JSON.stringify(state.users);

        if (usersChanged) {
            actions.push('تحديث وتطبيع سجل المستخدمين والأدوار ونطاقات المستودعات.');
        }

        nextRoles = mergedRoles;
        nextUsers = sanitizedUsers;
    }

    return {
        nextState: {
            ...state,
            items: nextItems,
            transactions: nextTransactions,
            salesInvoices: nextSalesInvoices,
            purchaseInvoices: nextPurchaseInvoices,
            journalEntries: nextJournalEntries,
            vouchers: nextVouchers,
            settings: nextSettings,
            users: nextUsers,
            roles: nextRoles,
        },
        actions,
    };
}
