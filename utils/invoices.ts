import type { PurchaseInvoice, SalesInvoice, Voucher } from '../types.ts';

export type UnifiedInvoiceKind = 'sales' | 'purchase';
export type UnifiedInvoice = SalesInvoice | PurchaseInvoice;

export function getInvoicePaidAmount(invoice: UnifiedInvoice): number {
    const total = Math.max(0, Number(invoice.total) || 0);
    if (invoice.paidAmount !== undefined && invoice.paidAmount !== null) {
        return Math.max(0, Math.min(total, Number(invoice.paidAmount) || 0));
    }
    return invoice.status === 'مدفوعة' ? total : 0;
}

export function getInvoiceRemaining(invoice: UnifiedInvoice): number {
    const total = Math.max(0, Number(invoice.total) || 0);
    return Math.max(0, total - getInvoicePaidAmount(invoice));
}

export function validateUnifiedInvoicePayment(params: {
    kind: UnifiedInvoiceKind;
    invoice: UnifiedInvoice;
    amount: unknown;
    paymentDate: string;
    treasuryAccountId?: string;
}): { ok: true; amount: number } | { ok: false; error: string } {
    const amount = Math.round((Math.max(0, Number(params.amount) || 0) + Number.EPSILON) * 100) / 100;
    if (!Number.isFinite(amount) || amount <= 0) {
        return { ok: false, error: 'يرجى إدخال مبلغ صحيح أكبر من الصفر.' };
    }
    if (!params.paymentDate || Number.isNaN(new Date(`${params.paymentDate}T12:00:00`).getTime())) {
        return { ok: false, error: 'تاريخ السداد أو التحصيل غير صالح.' };
    }
    if (!params.treasuryAccountId) {
        return {
            ok: false,
            error: params.kind === 'sales'
                ? 'يرجى تحديد حساب الخزينة أو البنك للتحصيل.'
                : 'يرجى تحديد حساب الخزينة أو البنك للسداد.',
        };
    }
    const remaining = getInvoiceRemaining(params.invoice);
    if (remaining <= 0.01) {
        return { ok: false, error: 'الفاتورة مسددة بالكامل بالفعل.' };
    }
    if (amount > remaining + 0.01) {
        return { ok: false, error: `المبلغ المدخل يتجاوز المتبقي على الفاتورة (${remaining}).` };
    }
    return { ok: true, amount };
}

export function getInvoiceDeleteBlockReason(params: {
    kind: UnifiedInvoiceKind;
    invoiceId: string;
    salesInvoices: SalesInvoice[];
    purchaseInvoices: PurchaseInvoice[];
    vouchers: Voucher[];
}): string | null {
    const { kind, invoiceId, salesInvoices, purchaseInvoices, vouchers } = params;
    const invoiceExists = kind === 'sales'
        ? salesInvoices.some((invoice) => invoice.id === invoiceId)
        : purchaseInvoices.some((invoice) => invoice.id === invoiceId);
    if (!invoiceExists) return 'الفاتورة غير موجودة أو تم حذفها مسبقاً.';

    const linkedVouchers = vouchers.filter((voucher) => voucher.linkedInvoiceId === invoiceId);
    if (linkedVouchers.length > 0) {
        const numbers = linkedVouchers.map((voucher) => voucher.voucherNumber).filter(Boolean).join('، ') || '—';
        return `لا يمكن حذف الفاتورة لوجود ${linkedVouchers.length} سند/شيك مرتبط بها (${numbers}). يرجى حذف السندات المرتبطة أولاً.`;
    }
    return null;
}

export function getInvoiceWarehouseId(
    invoice: UnifiedInvoice,
    defaultWarehouseId?: string,
    firstWarehouseId?: string,
): string {
    return String(invoice.warehouseId || defaultWarehouseId || firstWarehouseId || '').trim();
}
