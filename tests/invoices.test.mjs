import assert from 'node:assert/strict';
import test from 'node:test';
import {
    getInvoiceDeleteBlockReason,
    getInvoicePaidAmount,
    getInvoiceRemaining,
    getInvoiceWarehouseId,
    validateUnifiedInvoicePayment,
} from '../utils/invoices.ts';

const salesInvoice = (overrides = {}) => ({
    id: 'SINV-1',
    date: '2026-12-10',
    customerId: 'cus-1',
    warehouseId: 'wh-1',
    items: [],
    total: 500,
    paidAmount: 200,
    status: 'جزئية',
    ...overrides,
});

const purchaseInvoice = (overrides = {}) => ({
    id: 'PINV-1',
    date: '2026-12-10',
    supplierId: 'sup-1',
    warehouseId: 'wh-2',
    items: [],
    total: 800,
    paidAmount: 300,
    status: 'جزئية',
    ...overrides,
});

test('unified invoice paid and remaining amounts support paidAmount and legacy status', () => {
    assert.equal(getInvoicePaidAmount(salesInvoice()), 200);
    assert.equal(getInvoiceRemaining(salesInvoice()), 300);
    assert.equal(getInvoicePaidAmount(salesInvoice({ paidAmount: undefined, status: 'مدفوعة' })), 500);
    assert.equal(getInvoiceRemaining(salesInvoice({ paidAmount: 800 })), 0);
    assert.equal(getInvoiceRemaining(purchaseInvoice()), 500);
});

test('unified invoice payment rejects invalid amounts, dates, treasury and overpayment', () => {
    assert.equal(validateUnifiedInvoicePayment({
        kind: 'sales', invoice: salesInvoice(), amount: 0, paymentDate: '2026-12-10', treasuryAccountId: 'cash',
    }).ok, false);

    assert.equal(validateUnifiedInvoicePayment({
        kind: 'sales', invoice: salesInvoice(), amount: 100, paymentDate: 'not-a-date', treasuryAccountId: 'cash',
    }).ok, false);

    assert.equal(validateUnifiedInvoicePayment({
        kind: 'sales', invoice: salesInvoice(), amount: 100, paymentDate: '2026-12-10',
    }).ok, false);

    assert.equal(validateUnifiedInvoicePayment({
        kind: 'purchase', invoice: purchaseInvoice(), amount: 501, paymentDate: '2026-12-10', treasuryAccountId: 'bank',
    }).ok, false);

    const valid = validateUnifiedInvoicePayment({
        kind: 'purchase', invoice: purchaseInvoice(), amount: 500, paymentDate: '2026-12-10', treasuryAccountId: 'bank',
    });
    assert.equal(valid.ok, true);
    if (valid.ok) assert.equal(valid.amount, 500);
});

test('unified invoice deletion is blocked for linked vouchers and missing invoices', () => {
    assert.match(getInvoiceDeleteBlockReason({
        kind: 'sales', invoiceId: 'SINV-1', salesInvoices: [salesInvoice()], purchaseInvoices: [],
        vouchers: [{ id: 'v1', voucherNumber: 'V-1', date: '2026-12-10', type: 'دفعة عميل', amount: 50, paymentMethod: 'نقدي', partyType: 'عميل', customerId: 'cus-1', partyName: 'عميل', linkedInvoiceId: 'SINV-1' }],
    }) || '', /مرتبط/);

    assert.equal(getInvoiceDeleteBlockReason({
        kind: 'sales', invoiceId: 'SINV-1', salesInvoices: [salesInvoice()], purchaseInvoices: [], vouchers: [],
    }), null);

    assert.match(getInvoiceDeleteBlockReason({
        kind: 'purchase', invoiceId: 'missing', salesInvoices: [], purchaseInvoices: [purchaseInvoice()], vouchers: [],
    }) || '', /غير موجود/);
});

test('invoice warehouse resolution uses explicit warehouse then system fallback', () => {
    assert.equal(getInvoiceWarehouseId(salesInvoice(), 'wh-default', 'wh-first'), 'wh-1');
    assert.equal(getInvoiceWarehouseId(salesInvoice({ warehouseId: undefined }), 'wh-default', 'wh-first'), 'wh-default');
    assert.equal(getInvoiceWarehouseId(purchaseInvoice({ warehouseId: undefined }), undefined, 'wh-first'), 'wh-first');
});
