import type { CheckInstallment, CheckStatus, Voucher, VoucherType } from '../types.ts';

export const VOUCHER_PREFIX: Record<VoucherType, string> = {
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

export function roundVoucherAmount(value: unknown): number {
    return Math.round((Math.max(0, Number(value) || 0) + Number.EPSILON) * 100) / 100;
}

export function getNextVoucherNumber(type: VoucherType, vouchers: Voucher[]): string {
    const prefix = VOUCHER_PREFIX[type];
    const escaped = prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`^${escaped}-(\\d+)$`);
    let maxNum = 1000;
    for (const voucher of vouchers) {
        const match = String(voucher.voucherNumber || '').trim().match(regex);
        if (match) {
            const parsed = Number.parseInt(match[1], 10);
            if (Number.isFinite(parsed) && parsed > maxNum) maxNum = parsed;
        }
    }
    return `${prefix}-${maxNum + 1}`;
}

export function isCheckVoucher(voucher: Pick<Voucher, 'type'> | VoucherType): boolean {
    const type = typeof voucher === 'string' ? voucher : voucher.type;
    return type === 'قبض شيك' || type === 'صرف شيك';
}

export function getCheckSettled(voucher: Voucher): number {
    if (Array.isArray(voucher.checkInstallments) && voucher.checkInstallments.length > 0) {
        const sum = voucher.checkInstallments.reduce(
            (total, installment) => total + (Number(installment.amount) || 0),
            0,
        );
        return roundVoucherAmount(sum);
    }
    return roundVoucherAmount(voucher.settledAmount ?? 0);
}

export function getCheckRemaining(voucher: Voucher): number {
    const amount = roundVoucherAmount(voucher.amount);
    return roundVoucherAmount(Math.max(0, amount - getCheckSettled(voucher)));
}

export function getExpectedCheckStatus(voucher: Voucher): CheckStatus {
    if (voucher.checkStatus === 'مرتد') return 'مرتد';
    const settled = getCheckSettled(voucher);
    const incoming = voucher.type === 'قبض شيك';
    if (settled >= roundVoucherAmount(voucher.amount) - 0.01) {
        return incoming ? 'محصّل بالكامل' : 'مسدد بالكامل';
    }
    if (settled > 0.01) {
        return incoming ? 'محصّل جزئياً' : 'مسدد جزئياً';
    }
    return incoming ? 'تحت التحصيل' : 'قيد السداد';
}

export function validateCheckInstallment(params: {
    voucher: Voucher;
    amount: unknown;
    date: string;
    method: 'نقدي' | 'تحويل بنكي' | 'شيك بديل';
    accountId?: string;
}): { ok: true; amount: number } | { ok: false; error: string } {
    const amount = roundVoucherAmount(params.amount);
    if (!isCheckVoucher(params.voucher)) {
        return { ok: false, error: 'نوع السند لا يمثل شيكاً.' };
    }
    if (!Number.isFinite(amount) || amount <= 0) {
        return { ok: false, error: 'يرجى إدخال مبلغ دفعة صحيح أكبر من صفر.' };
    }
    if (!params.date || Number.isNaN(new Date(`${params.date}T12:00:00`).getTime())) {
        return { ok: false, error: 'تاريخ الدفعة غير صالح.' };
    }
    if (params.voucher.checkStatus === 'مرتد') {
        return { ok: false, error: 'الشيك المرتد لا يقبل دفعات أو تسوية قبل إعادة تنشيطه.' };
    }
    const remaining = getCheckRemaining(params.voucher);
    if (amount > remaining + 0.01) {
        return { ok: false, error: `مبلغ الدفعة يتجاوز المتبقي من الشيك (${remaining}).` };
    }
    if (params.method !== 'شيك بديل' && !params.accountId) {
        return { ok: false, error: 'يرجى تحديد حساب الخزينة أو البنك للدفعة.' };
    }
    return { ok: true, amount };
}

export function validateVoucherFields(params: {
    vouchers: Voucher[];
    editingVoucher?: Voucher | null;
    voucherNumber: string;
    type: VoucherType;
    amount: unknown;
    date: string;
    partyLinkedId?: string;
    linkedInvoiceId?: string;
    fromAccountId?: string;
    toAccountId?: string;
    checkNumber?: string;
    checkImageUrl?: string;
    initialPaidAmount?: unknown;
}): { ok: true } | { ok: false; error: string } {
    const number = String(params.voucherNumber || '').trim();
    if (!number) return { ok: false, error: 'رقم السند مطلوب.' };
    if (params.vouchers.some((voucher) =>
        voucher.id !== params.editingVoucher?.id &&
        String(voucher.voucherNumber || '').trim().toLowerCase() === number.toLowerCase()
    )) {
        return { ok: false, error: `رقم السند "${number}" مستخدم بالفعل.` };
    }

    const amount = roundVoucherAmount(params.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
        return { ok: false, error: 'يرجى إدخال مبلغ صحيح أكبر من صفر.' };
    }
    if (!params.date || Number.isNaN(new Date(`${params.date}T12:00:00`).getTime())) {
        return { ok: false, error: 'تاريخ السند غير صالح.' };
    }

    if (params.type === 'سند تحويل' || params.type === 'تحويل نقدي') {
        if (params.fromAccountId && params.toAccountId && params.fromAccountId === params.toAccountId) {
            return { ok: false, error: 'لا يمكن التحويل من نفس الحساب وإليه؛ يرجى اختيار حسابين مختلفين.' };
        }
        if (!params.fromAccountId || !params.toAccountId) {
            return { ok: false, error: 'يرجى تحديد حسابي المصدر والوجهة للتحويل.' };
        }
    }

    if (isCheckVoucher(params.type) && !String(params.checkNumber || '').trim()) {
        return { ok: false, error: 'يرجى إدخال رقم الشيك.' };
    }

    const initialPaid = roundVoucherAmount(params.initialPaidAmount ?? 0);
    if (isCheckVoucher(params.type) && initialPaid > amount) {
        return { ok: false, error: 'الدفعة الأولى للشيك لا يمكن أن تتجاوز إجمالي قيمة الشيك.' };
    }

    return { ok: true };
}

export function validateCheckInstallmentDelete(voucher: Voucher, installment: CheckInstallment): string | null {
    if (voucher.checkStatus === 'مرتد') return null;
    if (getCheckSettled(voucher) <= 0.01) return 'لا توجد دفعات مسجلة للشيك.';
    if (!voucher.checkInstallments?.some((candidate) => candidate.id === installment.id)) {
        return 'الدفعة المراد حذفها غير موجودة.';
    }
    return null;
}
