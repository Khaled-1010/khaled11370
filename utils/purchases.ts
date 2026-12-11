import type { PurchaseInvoice, Supplier, Voucher } from '../types.ts';

export function normalizeSupplierName(name: unknown): string {
    return String(name || '').trim().replace(/\s+/g, ' ');
}

export function normalizeEmail(email: unknown): string {
    return String(email || '').trim().toLowerCase();
}

export function normalizePhone(phone: unknown): string {
    return String(phone || '').replace(/[^0-9+]/g, '').trim();
}

export function isValidEmail(email: unknown): boolean {
    const value = normalizeEmail(email);
    return value === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

export function validateSupplierFields(
    suppliers: Supplier[],
    draft: Supplier,
    editingId?: string,
): string | null {
    const name = normalizeSupplierName(draft.name);
    if (!name) return 'يرجى إدخال اسم المورد.';
    if (suppliers.some((supplier) =>
        supplier.id !== editingId &&
        normalizeSupplierName(supplier.name).toLowerCase() === name.toLowerCase()
    )) {
        return `يوجد مورد آخر مسجل باسم "${name}".`;
    }
    if (!isValidEmail(draft.email)) return 'البريد الإلكتروني للمورد غير صالح.';
    const phone = normalizePhone(draft.phone);
    if (phone && !/^\+?[0-9]{7,20}$/.test(phone)) return 'رقم هاتف المورد غير صالح.';
    const taxNumber = String(draft.taxNumber || '').trim();
    if (taxNumber && !/^[-0-9A-Za-z]{3,30}$/.test(taxNumber)) return 'الرقم الضريبي للمورد غير صالح.';
    const terms = Number(draft.paymentTermsDays ?? 0);
    if (!Number.isFinite(terms) || terms < 0 || !Number.isInteger(terms)) return 'مدة سداد المورد يجب أن تكون عدداً صحيحاً غير سالب.';
    const creditLimit = Number(draft.creditLimit ?? 0);
    if (!Number.isFinite(creditLimit) || creditLimit < 0) return 'حد ائتمان المورد يجب أن يكون رقماً غير سالب.';
    return null;
}

export function getSupplierDeleteBlockReason(params: {
    supplier: Supplier;
    suppliers: Supplier[];
    purchaseInvoices: PurchaseInvoice[];
    vouchers: Voucher[];
}): string | null {
    const { supplier, suppliers, purchaseInvoices, vouchers } = params;
    if (!supplier.id || !suppliers.some((candidate) => candidate.id === supplier.id)) {
        return 'المورد المطلوب غير موجود.';
    }
    const invoiceCount = purchaseInvoices.filter((invoice) => invoice.supplierId === supplier.id).length;
    if (invoiceCount > 0) return `لا يمكن حذف المورد "${supplier.name}" لارتباطه بـ ${invoiceCount} فاتورة مشتريات.`;
    const voucherCount = vouchers.filter((voucher) => voucher.supplierId === supplier.id).length;
    if (voucherCount > 0) return `لا يمكن حذف المورد "${supplier.name}" لارتباطه بـ ${voucherCount} سند أو شيك.`;
    return null;
}

export function getInvoicePaidAmount(invoice: PurchaseInvoice): number {
    const total = Math.max(0, Number(invoice.total) || 0);
    if (invoice.paidAmount !== undefined && invoice.paidAmount !== null) {
        return Math.max(0, Math.min(total, Number(invoice.paidAmount) || 0));
    }
    return invoice.status === 'مدفوعة' ? total : 0;
}

export function getPurchaseInvoiceRemaining(invoice: PurchaseInvoice): number {
    const total = Math.max(0, Number(invoice.total) || 0);
    return Math.max(0, total - getInvoicePaidAmount(invoice));
}

export function validatePurchasePayment(params: {
    invoice?: PurchaseInvoice;
    supplier?: Supplier;
    amount: unknown;
    currentSupplierBalance?: number;
    payDate: string;
    treasuryAccountId?: string;
}): { ok: true; amount: number } | { ok: false; error: string } {
    const amount = Math.round((Math.max(0, Number(params.amount) || 0) + Number.EPSILON) * 100) / 100;
    if (!Number.isFinite(amount) || amount <= 0) {
        return { ok: false, error: 'يرجى إدخال مبلغ دفع صحيح أكبر من الصفر.' };
    }
    if (!params.payDate || Number.isNaN(new Date(`${params.payDate}T12:00:00`).getTime())) {
        return { ok: false, error: 'تاريخ السداد غير صالح.' };
    }
    if (params.invoice) {
        const remaining = getPurchaseInvoiceRemaining(params.invoice);
        if (amount > remaining + 0.01) {
            return { ok: false, error: `المبلغ المدخل يتجاوز المتبقي على الفاتورة (${remaining}).` };
        }
    } else if (params.supplier) {
        const balance = Math.max(0, Number(params.currentSupplierBalance) || 0);
        if (balance <= 0.01) {
            return { ok: false, error: 'لا يوجد رصيد مستحق على المورد للسداد العام.' };
        }
        if (amount > balance + 0.01) {
            return { ok: false, error: `المبلغ المدخل يتجاوز رصيد المورد المستحق (${balance}).` };
        }
        const creditLimit = Number(params.supplier.creditLimit ?? 0);
        if (creditLimit > 0 && balance - amount < -creditLimit) {
            return { ok: false, error: 'الدفعة ستتجاوز حد ائتمان المورد المحدد.' };
        }
    }
    if (!params.treasuryAccountId) {
        return { ok: false, error: 'يرجى تحديد حساب الخزينة أو البنك لسداد المورد.' };
    }
    return { ok: true, amount };
}
