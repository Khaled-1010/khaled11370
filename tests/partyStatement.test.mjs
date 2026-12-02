import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCustomerStatement, buildSupplierStatement } from '../utils/partyStatement.ts';
import { computeCustomerBalances, computeSupplierBalances } from '../utils/erpIntegrity.ts';

const items = [
    {
        id: 'item-1',
        name: 'صنف اختبار',
        description: '',
        sku: 'SKU-1',
        category: 'عام',
        stock: {},
        reorderPoint: 0,
        purchasePrice: 10,
        salePrice: 20,
    },
];

const customer = {
    id: 'cus-1',
    name: 'عميل اختبار',
    phone: '01000000000',
    contact: '',
    taxNumber: '',
};

const supplier = {
    id: 'sup-1',
    name: 'مورد اختبار',
    phone: '01100000000',
    contact: '',
    taxNumber: '',
};

const salesInvoices = [
    {
        id: 'S-1',
        date: '2026-01-10',
        customerId: 'cus-1',
        items: [{ itemId: 'item-1', quantity: 2, unitPrice: 500, discount: 0 }],
        total: 1000,
        paidAmount: 400,
        status: 'مدفوعة جزئياً',
        paymentMethod: 'نقدي',
    },
];

const purchaseInvoices = [
    {
        id: 'P-1',
        date: '2026-02-10',
        supplierId: 'sup-1',
        items: [{ itemId: 'item-1', quantity: 2, unitPrice: 400, discount: 0 }],
        total: 800,
        paidAmount: 200,
        status: 'مدفوعة جزئياً',
        paymentMethod: 'نقدي',
    },
];

const baseVoucher = {
    voucherNumber: 'V-1',
    date: '2026-01-15',
    amount: 0,
    paymentMethod: 'نقدي',
};

const vouchers = [
    {
        ...baseVoucher,
        id: 'v-linked',
        voucherNumber: 'CUS-PAY-1001',
        type: 'دفعة عميل',
        amount: 300,
        customerId: 'cus-1',
        linkedInvoiceId: 'S-1',
    },
    {
        ...baseVoucher,
        id: 'v-unlinked',
        voucherNumber: 'CUS-PAY-1002',
        type: 'دفعة عميل',
        amount: 100,
        customerId: 'cus-1',
    },
    {
        ...baseVoucher,
        id: 'v-check',
        voucherNumber: 'CHQ-IN-1001',
        type: 'قبض شيك',
        amount: 200,
        settledAmount: 50,
        customerId: 'cus-1',
        checkNumber: '123',
    },
    {
        ...baseVoucher,
        id: 'sup-linked',
        voucherNumber: 'SUP-PAY-1001',
        type: 'دفعة مورد',
        amount: 100,
        supplierId: 'sup-1',
        linkedInvoiceId: 'P-1',
    },
    {
        ...baseVoucher,
        id: 'sup-unlinked',
        voucherNumber: 'SUP-PAY-1002',
        type: 'دفعة مورد',
        amount: 50,
        supplierId: 'sup-1',
    },
    {
        ...baseVoucher,
        id: 'sup-check',
        voucherNumber: 'CHQ-OUT-1001',
        type: 'صرف شيك',
        amount: 100,
        settledAmount: 30,
        supplierId: 'sup-1',
        checkNumber: '456',
    },
];

test('customer statement closing balance reconciles with computed customer balance', () => {
    const statement = buildCustomerStatement({
        partyId: customer.id,
        salesInvoices,
        items,
        vouchers,
    });
    const summary = computeCustomerBalances([customer], salesInvoices, vouchers).get(customer.id);

    assert.equal(summary.netBalance, 450);
    assert.equal(statement.closingBalance, 450);
    assert.equal(statement.periodDebits, 1000);
    assert.equal(statement.periodCredits, 550);
});

test('supplier statement keeps payable positive and reconciles with computed supplier balance', () => {
    const statement = buildSupplierStatement({
        partyId: supplier.id,
        purchaseInvoices,
        items,
        vouchers,
    });
    const summary = computeSupplierBalances([supplier], purchaseInvoices, vouchers).get(supplier.id);

    assert.equal(summary.netBalance, 520);
    assert.equal(statement.closingBalance, 520);
    assert.equal(statement.periodDebits, 280);
    assert.equal(statement.periodCredits, 800);
});

test('date filter carries prior movements into the opening balance', () => {
    const statement = buildCustomerStatement({
        partyId: customer.id,
        salesInvoices,
        items,
        vouchers,
        dateFrom: '2026-01-15',
    });

    // Movements before the filter: invoice (1000) - direct collection (100).
    assert.equal(statement.openingBeforeFilter, 900);
    assert.equal(statement.closingBalance, 450);
    assert.equal(statement.rows.length, 3);
    assert.deepEqual(
        statement.rows.map(row => row.id),
        ['vch_v-linked', 'vch_v-unlinked', 'chk_set_v-check']
    );
});
