import assert from 'node:assert/strict';
import test from 'node:test';
import {
    getCustomerDeleteBlockReason,
    getSalesInvoiceRemaining,
    normalizeCustomerEmail,
    normalizeCustomerPhone,
    validateCustomerFields,
    validateSalesCollection,
} from '../utils/sales.ts';

const customer = (overrides = {}) => ({
    id: 'cus-1',
    name: 'عميل اختبار',
    contact: 'مسؤول الحسابات',
    phone: '01012345678',
    email: 'customer@example.com',
    taxNumber: '123-456-789',
    paymentTermsDays: 30,
    creditLimit: 1000,
    pricingLevelName: 'جملة',
    isActive: true,
    ...overrides,
});

const invoice = (overrides = {}) => ({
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

test('customer normalization and field validation cover duplicates and contact formats', () => {
    assert.equal(normalizeCustomerEmail(' Customer@Example.COM '), 'customer@example.com');
    assert.equal(normalizeCustomerPhone('+20 10-1234-5678'), '+201012345678');

    const existing = [customer()];
    assert.match(validateCustomerFields(existing, customer({ id: 'new', name: ' عميل   اختبار ' })) || '', /مكرر|مسجل/);
    assert.match(validateCustomerFields(existing, customer({ id: 'new', name: 'عميل جديد', email: 'bad-email' })) || '', /البريد/);
    assert.match(validateCustomerFields(existing, customer({ id: 'new', name: 'عميل جديد بالهاتف', phone: '12' })) || '', /هاتف/);
    assert.match(validateCustomerFields(existing, customer({ id: 'new', name: 'عميل جديد بالرقم', taxNumber: '!' })) || '', /الضريبي/);
    assert.equal(validateCustomerFields(existing, customer({ id: 'new', name: 'عميل جديد', email: 'new@example.com', phone: '01012345678', taxNumber: 'NEW123' })), null);
});

test('customer deletion requires no linked sales invoices or vouchers', () => {
    const cus = customer();
    assert.match(getCustomerDeleteBlockReason({
        customer: cus,
        customers: [cus],
        salesInvoices: [invoice()],
        vouchers: [],
    }) || '', /فاتورة/);

    assert.match(getCustomerDeleteBlockReason({
        customer: cus,
        customers: [cus],
        salesInvoices: [],
        vouchers: [{ id: 'v1', voucherNumber: 'V-1', date: '2026-12-10', type: 'دفعة عميل', amount: 10, paymentMethod: 'نقدي', partyType: 'عميل', customerId: 'cus-1', partyName: 'عميل اختبار' }],
    }) || '', /سند|شيك/);

    assert.equal(getCustomerDeleteBlockReason({
        customer: cus,
        customers: [cus],
        salesInvoices: [],
        vouchers: [],
    }), null);
});

test('sales invoice remaining and invoice-linked collection validation are consistent', () => {
    const inv = invoice();
    assert.equal(getSalesInvoiceRemaining(inv), 300);
    assert.equal(getSalesInvoiceRemaining(invoice({ paidAmount: 800 })), 0);

    assert.equal(validateSalesCollection({
        invoice: inv,
        amount: 301,
        collectionDate: '2026-12-10',
        treasuryAccountId: 'acc-cash',
    }).ok, false);

    const result = validateSalesCollection({
        invoice: inv,
        amount: 300,
        collectionDate: '2026-12-10',
        treasuryAccountId: 'acc-cash',
    });
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.amount, 300);
});

test('general customer collections cannot exceed receivable balance and require treasury account', () => {
    const cus = customer();

    assert.equal(validateSalesCollection({
        customer: cus,
        amount: 100,
        currentCustomerBalance: 50,
        collectionDate: '2026-12-10',
        treasuryAccountId: 'acc-cash',
    }).ok, false);

    assert.equal(validateSalesCollection({
        customer: cus,
        amount: 100,
        currentCustomerBalance: 500,
        collectionDate: '2026-12-10',
    }).ok, false);

    assert.equal(validateSalesCollection({
        customer: cus,
        amount: 100,
        currentCustomerBalance: 500,
        collectionDate: '2026-12-10',
        treasuryAccountId: 'acc-cash',
    }).ok, true);
});
