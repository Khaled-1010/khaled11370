import assert from 'node:assert/strict';
import test from 'node:test';
import {
    getPurchaseInvoiceRemaining,
    getSupplierDeleteBlockReason,
    normalizeEmail,
    normalizePhone,
    validatePurchasePayment,
    validateSupplierFields,
} from '../utils/purchases.ts';

const supplier = (overrides = {}) => ({
    id: 'sup-1',
    name: 'مورد اختبار',
    contact: 'مسؤول المشتريات',
    phone: '01012345678',
    email: 'supplier@example.com',
    taxNumber: '123-456-789',
    paymentTermsDays: 30,
    creditLimit: 1000,
    isActive: true,
    ...overrides,
});

const invoice = (overrides = {}) => ({
    id: 'PINV-1',
    date: '2026-12-10',
    supplierId: 'sup-1',
    warehouseId: 'wh-1',
    items: [],
    total: 500,
    paidAmount: 200,
    status: 'جزئية',
    ...overrides,
});

test('supplier normalization and field validation cover duplicates and contact formats', () => {
    assert.equal(normalizeEmail(' Supplier@Example.COM '), 'supplier@example.com');
    assert.equal(normalizePhone('+20 10-1234-5678'), '+201012345678');

    const existing = [supplier()];
    assert.match(validateSupplierFields(existing, supplier({ id: 'new', name: ' مورد   اختبار ' })) || '', /مكرر|مسجل/);
    assert.match(validateSupplierFields(existing, supplier({ id: 'new', name: 'مورد آخر', email: 'bad-email' })) || '', /البريد/);
    assert.match(validateSupplierFields(existing, supplier({ id: 'new', name: 'مورد آخر بالهاتف', phone: '12' })) || '', /هاتف/);
    assert.match(validateSupplierFields(existing, supplier({ id: 'new', name: 'مورد آخر بالرقم', taxNumber: '!' })) || '', /الضريبي/);
    assert.equal(validateSupplierFields(existing, supplier({ id: 'new', name: 'مورد جديد', email: 'new@example.com', phone: '01012345678', taxNumber: 'NEW123' })), null);
});

test('supplier deletion requires no linked purchase invoices or vouchers', () => {
    const sup = supplier();
    assert.match(getSupplierDeleteBlockReason({
        supplier: sup,
        suppliers: [sup],
        purchaseInvoices: [invoice()],
        vouchers: [],
    }) || '', /فاتورة/);

    assert.match(getSupplierDeleteBlockReason({
        supplier: sup,
        suppliers: [sup],
        purchaseInvoices: [],
        vouchers: [{ id: 'v1', voucherNumber: 'V-1', date: '2026-12-10', type: 'دفعة مورد', amount: 10, paymentMethod: 'نقدي', partyType: 'مورد', supplierId: 'sup-1', partyName: 'مورد اختبار' }],
    }) || '', /سند|شيك/);

    assert.equal(getSupplierDeleteBlockReason({
        supplier: sup,
        suppliers: [sup],
        purchaseInvoices: [],
        vouchers: [],
    }), null);
});

test('purchase invoice remaining and invoice-linked payment validation are consistent', () => {
    const inv = invoice();
    assert.equal(getPurchaseInvoiceRemaining(inv), 300);
    assert.equal(getPurchaseInvoiceRemaining(invoice({ paidAmount: 800 })), 0);

    assert.equal(validatePurchasePayment({
        invoice: inv,
        amount: 301,
        payDate: '2026-12-10',
        treasuryAccountId: 'acc-cash',
    }).ok, false);

    const result = validatePurchasePayment({
        invoice: inv,
        amount: 300,
        payDate: '2026-12-10',
        treasuryAccountId: 'acc-cash',
    });
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.amount, 300);
});

test('general supplier payments cannot exceed payable balance and require treasury account', () => {
    const sup = supplier();

    assert.equal(validatePurchasePayment({
        supplier: sup,
        amount: 100,
        currentSupplierBalance: 50,
        payDate: '2026-12-10',
        treasuryAccountId: 'acc-cash',
    }).ok, false);

    assert.equal(validatePurchasePayment({
        supplier: sup,
        amount: 100,
        currentSupplierBalance: 500,
        payDate: '2026-12-10',
    }).ok, false);

    assert.equal(validatePurchasePayment({
        supplier: sup,
        amount: 100,
        currentSupplierBalance: 500,
        payDate: '2026-12-10',
        treasuryAccountId: 'acc-cash',
    }).ok, true);
});
