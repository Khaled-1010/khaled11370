import type { Customer, SalesInvoice, Voucher } from '../types.ts';

export function normalizeCustomerName(name: unknown): string {
    return String(name || '').trim().replace(/\s+/g, ' ');
}

export function normalizeCustomerEmail(email: unknown): string {
    return String(email || '').trim().toLowerCase();
}

export function normalizeCustomerPhone(phone: unknown): string {
    return String(phone || '').replace(/[^0-9+]/g, '').trim();
}

export function isValidCustomerEmail(email: unknown): boolean {
    const value = normalizeCustomerEmail(email);
    return value === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

export function validateCustomerFields(
    customers: Customer[],
    draft: Customer,
    editingId?: string,
): string | null {
    const name = normalizeCustomerName(draft.name);
    if (!name) return 'يرجى إدخال اسم العميل.';
    if (customers.some((customer) =>
        customer.id !== editingId &&
        normalizeCustomerName(customer.name).toLowerCase() === name.toLowerCase()
    )) {
        return `يوجد عميل آخر مسجل باسم "${name}".`;
    }
    if (!isValidCustomerEmail(draft.email)) return 'البريد الإلكتروني للعميل غير صالح.';
    const phone = normalizeCustomerPhone(draft.phone);
    if (phone && !/^\+?[0-9]{7,20}$/.test(phone)) return 'رقم هاتف العميل غير صالح.';
    const taxNumber = String(draft.taxNumber || '').trim();
    if (taxNumber && !/^[-0-9A-Za-z]{3,30}$/.test(taxNumber)) return 'الرقم الضريبي للعميل غير صالح.';
    const terms = Number(draft.paymentTermsDays ?? 0);
    if (!Number.isFinite(terms) || terms < 0 || !Number.isInteger(terms)) {
        return 'مدة سداد العميل يجب أن تكون عدداً صحيحاً غير سالب.';
    }
    const creditLimit = Number(draft.creditLimit ?? 0);
    if (!Number.isFinite(creditLimit) || creditLimit < 0) {
        return 'حد ائتمان العميل يجب أن يكون رقماً غير سالب.';
    }
    return null;
}

export function getCustomerDeleteBlockReason(params: {
    customer: Customer;
    customers: Customer[];
    salesInvoices: SalesInvoice[];
    vouchers: Voucher[];
}): string | null {
    const { customer, customers, salesInvoices, vouchers } = params;
    if (!customer.id || !customers.some((candidate) => candidate.id === customer.id)) {
        return 'العميل المطلوب غير موجود.';
    }
    const invoiceCount = salesInvoices.filter((invoice) => invoice.customerId === customer.id).length;
    if (invoiceCount > 0) return `لا يمكن حذف العميل "${customer.name}" لارتباطه بـ ${invoiceCount} فاتورة مبيعات.`;
    const voucherCount = vouchers.filter((voucher) => voucher.customerId === customer.id).length;
    if (voucherCount > 0) return `لا يمكن حذف العميل "${customer.name}" لارتباطه بـ ${voucherCount} سند أو شيك.`;
    return null;
}

export function getSalesInvoicePaidAmount(invoice: SalesInvoice): number {
    const total = Math.max(0, Number(invoice.total) || 0);
    if (invoice.paidAmount !== undefined && invoice.paidAmount !== null) {
        return Math.max(0, Math.min(total, Number(invoice.paidAmount) || 0));
    }
    return invoice.status === 'مدفوعة' ? total : 0;
}

export function getSalesInvoiceRemaining(invoice: SalesInvoice): number {
    const total = Math.max(0, Number(invoice.total) || 0);
    return Math.max(0, total - getSalesInvoicePaidAmount(invoice));
}

export function validateSalesCollection(params: {
    invoice?: SalesInvoice;
    customer?: Customer;
    amount: unknown;
    currentCustomerBalance?: number;
    collectionDate: string;
    treasuryAccountId?: string;
}): { ok: true; amount: number } | { ok: false; error: string } {
    const amount = Math.round((Math.max(0, Number(params.amount) || 0) + Number.EPSILON) * 100) / 100;
    if (!Number.isFinite(amount) || amount <= 0) {
        return { ok: false, error: 'يرجى إدخال مبلغ تحصيل صحيح أكبر من الصفر.' };
    }
    if (!params.collectionDate || Number.isNaN(new Date(`${params.collectionDate}T12:00:00`).getTime())) {
        return { ok: false, error: 'تاريخ التحصيل غير صالح.' };
    }
    if (params.invoice) {
        const remaining = getSalesInvoiceRemaining(params.invoice);
        if (amount > remaining + 0.01) {
            return { ok: false, error: `المبلغ المدخل يتجاوز المتبقي على الفاتورة (${remaining}).` };
        }
    } else if (params.customer) {
        const balance = Math.max(0, Number(params.currentCustomerBalance) || 0);
        if (balance <= 0.01) {
            return { ok: false, error: 'لا يوجد رصيد مستحق على العميل للتحصيل العام.' };
        }
        if (amount > balance + 0.01) {
            return { ok: false, error: `المبلغ المدخل يتجاوز رصيد العميل المستحق (${balance}).` };
        }
    }
    if (!params.treasuryAccountId) {
        return { ok: false, error: 'يرجى تحديد حساب الخزينة أو البنك للتحصيل.' };
    }
    return { ok: true, amount };
}
