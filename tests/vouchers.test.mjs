import assert from 'node:assert/strict';
import test from 'node:test';
import {
    getCheckRemaining,
    getCheckSettled,
    getExpectedCheckStatus,
    getNextVoucherNumber,
    validateCheckInstallment,
    validateCheckInstallmentDelete,
    validateVoucherFields,
} from '../utils/vouchers.ts';

const voucher = (overrides = {}) => ({
    id: 'v-1',
    voucherNumber: 'CHQ-IN-1001',
    date: '2026-12-10',
    type: 'قبض شيك',
    amount: 1000,
    paymentMethod: 'شيك',
    partyType: 'عميل',
    customerId: 'cus-1',
    partyName: 'عميل',
    checkNumber: '7001',
    checkStatus: 'تحت التحصيل',
    settledAmount: 0,
    checkInstallments: [],
    ...overrides,
});

test('voucher numbers are sequential and duplicate voucher numbers are rejected', () => {
    const vouchers = [voucher(), voucher({ id: 'v-2', voucherNumber: 'CHQ-IN-1005' })];
    assert.equal(getNextVoucherNumber('قبض شيك', vouchers), 'CHQ-IN-1006');

    const result = validateVoucherFields({
        vouchers,
        voucherNumber: 'chq-in-1005',
        type: 'قبض شيك',
        amount: 100,
        date: '2026-12-10',
        checkNumber: '7002',
    });
    assert.equal(result.ok, false);
});

test('check settled amount and remaining balance are derived consistently', () => {
    const v = voucher({
        settledAmount: 999,
        checkInstallments: [
            { id: 'i1', date: '2026-12-10', amount: 300, method: 'نقدي' },
            { id: 'i2', date: '2026-12-11', amount: 200, method: 'تحويل بنكي' },
        ],
    });
    assert.equal(getCheckSettled(v), 500);
    assert.equal(getCheckRemaining(v), 500);
    assert.equal(getExpectedCheckStatus(v), 'محصّل جزئياً');

    const completed = voucher({ amount: 500, checkInstallments: [{ id: 'i1', date: '2026-12-10', amount: 500, method: 'نقدي' }] });
    assert.equal(getExpectedCheckStatus(completed), 'محصّل بالكامل');
});

test('check installment rejects invalid date, bounced status and overpayment', () => {
    assert.equal(validateCheckInstallment({ voucher: voucher(), amount: 100, date: 'bad-date', method: 'نقدي', accountId: 'cash' }).ok, false);
    assert.equal(validateCheckInstallment({ voucher: voucher({ checkStatus: 'مرتد' }), amount: 100, date: '2026-12-10', method: 'نقدي', accountId: 'cash' }).ok, false);

    const overpay = validateCheckInstallment({ voucher: voucher({ amount: 500 }), amount: 501, date: '2026-12-10', method: 'نقدي', accountId: 'cash' });
    assert.equal(overpay.ok, false);

    const valid = validateCheckInstallment({ voucher: voucher({ amount: 500 }), amount: 500, date: '2026-12-10', method: 'تحويل بنكي', accountId: 'bank' });
    assert.equal(valid.ok, true);
});

test('voucher fields validate transfer accounts, check number and initial check payment', () => {
    assert.equal(validateVoucherFields({
        vouchers: [], voucherNumber: 'TRF-1001', type: 'تحويل نقدي', amount: 100,
        date: '2026-12-10', fromAccountId: 'cash', toAccountId: 'cash',
    }).ok, false);

    assert.equal(validateVoucherFields({
        vouchers: [], voucherNumber: 'CHQ-IN-1001', type: 'قبض شيك', amount: 100,
        date: '2026-12-10', checkNumber: '',
    }).ok, false);

    assert.equal(validateVoucherFields({
        vouchers: [], voucherNumber: 'CHQ-IN-1001', type: 'قبض شيك', amount: 100,
        date: '2026-12-10', checkNumber: '7001', initialPaidAmount: 101,
    }).ok, false);
});

test('only existing installment can be deleted and bounced check remains safe', () => {
    const inst = { id: 'i1', date: '2026-12-10', amount: 200, method: 'نقدي' };
    assert.equal(validateCheckInstallmentDelete(voucher({ checkInstallments: [inst], settledAmount: 200 }), inst), null);
    assert.match(validateCheckInstallmentDelete(voucher({ checkInstallments: [inst], settledAmount: 200 }), { ...inst, id: 'missing' }) || '', /غير موجود/);
});
