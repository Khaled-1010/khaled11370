'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
    computePartyBalances,
    validateBusinessState,
    validateInvoiceFields,
    validatePartyCredit,
    validateStockNonNegative,
} = require('../utils/businessRules.cjs');

function item(id, stock) {
    return { id, name: id, stock };
}

function emptyState() {
    return {
        erp_warehouses: [],
        erp_items: [],
        erp_transactions: [],
        erp_customers: [],
        erp_suppliers: [],
        erp_sales_invoices: [],
        erp_purchase_invoices: [],
        erp_vouchers: [],
        erp_accounts: [],
        erp_journal_entries: [],
        erp_roles: [],
        erp_users: [],
        erp_stocktaking_drafts: [],
    };
}

test('stock validation only blocks new or deeper negative quantities', () => {
    const previous = [item('a', { w1: 5 })];
    assert.equal(validateStockNonNegative(previous, [item('a', { w1: 2 })]).ok, true);
    assert.equal(validateStockNonNegative(previous, [item('a', { w1: -1 })]).code, 'NEGATIVE_STOCK');

    const legacy = [item('b', { w1: -2 })];
    assert.equal(validateStockNonNegative(legacy, [item('b', { w1: -2 })]).ok, true);
    assert.equal(validateStockNonNegative(legacy, [item('b', { w1: -3 })]).code, 'NEGATIVE_STOCK');
});

test('invoice validation rejects negative totals and overpayment but allows empty line items', () => {
    assert.equal(validateInvoiceFields({ id: 'S-1', total: 10, customerId: 'c1', items: [] }, 'sales').ok, true);
    assert.equal(
        validateInvoiceFields({ id: 'S-2', total: -1, customerId: 'c1' }, 'sales').code,
        'INVALID_INVOICE_TOTAL'
    );
    assert.equal(
        validateInvoiceFields({ id: 'S-3', total: 100, paidAmount: 120, customerId: 'c1' }, 'sales').code,
        'INVOICE_OVERPAID'
    );
    assert.equal(
        validateInvoiceFields({ id: 'P-1', total: 10, items: [] }, 'purchase').code,
        'INVALID_INVOICE_PARTY'
    );
});

test('new relationship violations are rejected while unchanged legacy references are tolerated', () => {
    const previous = emptyState();
    const invoice = {
        id: 'S-1',
        customerId: 'missing-customer',
        warehouseId: 'missing-warehouse',
        total: 10,
        items: [{ itemId: 'missing-item', quantity: 1, unitPrice: 10 }],
    };
    const created = { ...previous, erp_sales_invoices: [invoice] };
    assert.equal(
        validateBusinessState(previous, created, ['erp_sales_invoices']).code,
        'MISSING_CUSTOMER_REFERENCE'
    );

    const legacy = { ...created, erp_warehouses: [{ id: 'new-warehouse' }] };
    assert.equal(validateBusinessState(created, legacy, ['erp_warehouses']).ok, true);
});

test('deleting a customer referenced by an invoice is rejected', () => {
    const previous = {
        ...emptyState(),
        erp_customers: [{ id: 'c1', name: 'C1' }],
        erp_sales_invoices: [{ id: 'S-1', customerId: 'c1', total: 10, items: [] }],
    };
    const next = { ...previous, erp_customers: [] };
    assert.equal(
        validateBusinessState(previous, next, ['erp_customers']).code,
        'MISSING_CUSTOMER_REFERENCE'
    );
});

test('party balances isolate each customer and subtract linked vouchers', () => {
    const customers = [{ id: 'c1' }, { id: 'c2' }];
    const invoices = [
        { id: 'S1', customerId: 'c1', total: 100, paidAmount: 0 },
        { id: 'S2', customerId: 'c2', total: 50, paidAmount: 50, status: 'مدفوعة' },
    ];
    const vouchers = [{ id: 'V1', customerId: 'c1', type: 'دفعة عميل', amount: 30 }];
    const balances = computePartyBalances(customers, invoices, vouchers, 'customerId');
    assert.equal(balances.get('c1'), 70);
    assert.equal(balances.get('c2'), 0);
});

test('credit limit validation permits settlement but rejects increasing an excessive balance', () => {
    const previousState = {
        erp_customers: [{ id: 'c1', creditLimit: 100 }],
        erp_sales_invoices: [{ id: 'S-1', customerId: 'c1', total: 120, items: [] }],
        erp_vouchers: [],
    };
    const settledState = {
        ...previousState,
        erp_vouchers: [{ id: 'V-1', customerId: 'c1', type: 'دفعة عميل', amount: 30 }],
    };
    assert.equal(validatePartyCredit(previousState, settledState, {
        partiesKey: 'erp_customers',
        invoicesKey: 'erp_sales_invoices',
        invoicePartyKey: 'customerId',
        partyLabel: 'العميل',
    }).ok, true);

    const increasedState = {
        ...settledState,
        erp_sales_invoices: [
            ...settledState.erp_sales_invoices,
            { id: 'S-2', customerId: 'c1', total: 20, items: [] },
        ],
    };
    assert.equal(validatePartyCredit(settledState, increasedState, {
        partiesKey: 'erp_customers',
        invoicesKey: 'erp_sales_invoices',
        invoicePartyKey: 'customerId',
        partyLabel: 'العميل',
    }).code, 'CREDIT_LIMIT_EXCEEDED');
});

test('invoice total must match its line items, discount, tax, and expenses', () => {
    const previous = emptyState();
    const next = {
        ...previous,
        erp_customers: [{ id: 'c1' }],
        erp_items: [{ id: 'i1', name: 'i1', stock: {} }],
        erp_sales_invoices: [
            {
                id: 'S-1',
                customerId: 'c1',
                items: [{ itemId: 'i1', quantity: 100, unitPrice: 40 }],
                subtotal: 4000,
                discount: 50,
                taxRate: 14,
                taxAmount: 553,
                extraExpenses: [{ amount: 10 }],
                total: 4513,
            },
        ],
    };
    // Existing valid invoice (matches the legacy backup shape) is accepted.
    assert.equal(validateBusinessState(previous, next, ['erp_sales_invoices']).ok, true);

    const tampered = {
        ...next,
        erp_sales_invoices: [{ ...next.erp_sales_invoices[0], total: 4000 }],
    };
    assert.equal(
        validateBusinessState(next, tampered, ['erp_sales_invoices']).code,
        'INVOICE_TOTAL_MISMATCH'
    );
});

test('a newly introduced duplicate identifier is rejected', () => {
    const previous = {
        ...emptyState(),
        erp_customers: [{ id: 'c1' }],
        erp_sales_invoices: [{ id: 'S-1', customerId: 'c1', items: [], total: 10 }],
    };
    const next = {
        ...previous,
        erp_sales_invoices: [
            { id: 'S-1', customerId: 'c1', items: [], total: 10 },
            { id: 'S-1', customerId: 'c1', items: [], total: 20 },
        ],
    };
    assert.equal(
        validateBusinessState(previous, next, ['erp_sales_invoices']).code,
        'DUPLICATE_ID'
    );
});

test('vouchers and journal entries cannot reference missing accounts', () => {
    const previous = emptyState();

    const withVoucher = {
        ...previous,
        erp_vouchers: [{ id: 'V-1', fromAccountId: 'missing-account' }],
    };
    assert.equal(
        validateBusinessState(previous, withVoucher, ['erp_vouchers']).code,
        'MISSING_ACCOUNT_REFERENCE'
    );

    const withJournal = {
        ...previous,
        erp_journal_entries: [{ id: 'J-1', lines: [{ accountId: 'missing-account', debit: 10 }] }],
    };
    assert.equal(
        validateBusinessState(previous, withJournal, ['erp_journal_entries']).code,
        'MISSING_ACCOUNT_REFERENCE'
    );
});

test('stocktaking drafts cannot reference missing warehouses or items', () => {
    const previous = emptyState();
    const withMissingWarehouse = {
        ...previous,
        erp_stocktaking_drafts: [{ id: 'D-1', warehouseId: 'missing-warehouse', lines: [] }],
    };
    assert.equal(
        validateBusinessState(previous, withMissingWarehouse, ['erp_stocktaking_drafts']).code,
        'MISSING_WAREHOUSE_REFERENCE'
    );

    const withMissingItem = {
        ...previous,
        erp_stocktaking_drafts: [{ id: 'D-1', lines: [{ itemId: 'missing-item' }] }],
    };
    assert.equal(
        validateBusinessState(previous, withMissingItem, ['erp_stocktaking_drafts']).code,
        'MISSING_ITEM_REFERENCE'
    );
});

test('users cannot adopt an unknown role, but built-in roles always resolve', () => {
    const previous = emptyState();
    const withUnknownRole = {
        ...previous,
        erp_users: [{ id: 'u1', username: 'u1', roleId: 'ghost-role' }],
    };
    assert.equal(
        validateBusinessState(previous, withUnknownRole, ['erp_users']).code,
        'MISSING_ROLE_REFERENCE'
    );

    const withBuiltInRole = {
        ...previous,
        erp_users: [{ id: 'u1', username: 'u1', roleId: 'admin' }],
    };
    assert.equal(validateBusinessState(previous, withBuiltInRole, ['erp_users']).ok, true);
});

test('legacy broken references stay tolerated while unrelated stores change', () => {
    const legacy = {
        ...emptyState(),
        erp_vouchers: [{ id: 'V-1', fromAccountId: 'missing-account' }],
    };
    const next = { ...legacy, erp_items: [{ id: 'i1', name: 'i1', stock: {} }] };
    assert.equal(validateBusinessState(legacy, next, ['erp_items']).ok, true);
});

function unitState(overrides = {}) {
    const previous = emptyState();
    const item = {
        id: 'i1',
        name: 'كرتونة تجريبية',
        stock: { w1: 1000 },
        baseUnitName: 'قطعة',
        salePrice: 10,
        purchasePrice: 8,
        minSalePrice: 9,
        maxSalePrice: 12,
        units: [
            {
                id: 'u12',
                name: 'كرتونة',
                factor: 12,
                salePrice: 120,
                minSalePrice: 108,
                maxSalePrice: 144,
            },
        ],
        ...(overrides.item || {}),
    };
    return {
        previous,
        next: {
            ...previous,
            erp_warehouses: [{ id: 'w1' }],
            erp_customers: [{ id: 'c1' }],
            erp_items: [item],
            erp_sales_invoices: [
                {
                    id: 'S-1',
                    customerId: 'c1',
                    warehouseId: 'w1',
                    items: [
                        {
                            itemId: 'i1',
                            quantity: 2,
                            unitPrice: 120,
                            unitId: 'u12',
                            unitName: 'كرتونة',
                            unitFactor: 12,
                            baseQuantity: 24,
                            baseUnitPrice: 10,
                            ...(overrides.line || {}),
                        },
                    ],
                    subtotal: 240,
                    total: 240,
                    ...(overrides.invoice || {}),
                },
            ],
        },
    };
}

test('unit conversion and base quantity on invoice lines must be internally consistent', () => {
    const { previous, next } = unitState();
    assert.equal(validateBusinessState(previous, next, ['erp_sales_invoices']).ok, true);

    const mismatched = unitState({ line: { baseQuantity: 12 } });
    assert.equal(
        validateBusinessState(mismatched.previous, mismatched.next, ['erp_sales_invoices']).code,
        'INVALID_INVOICE_UNIT'
    );

    const badFactor = unitState({ line: { unitFactor: 0 } });
    assert.equal(
        validateBusinessState(badFactor.previous, badFactor.next, ['erp_sales_invoices']).code,
        'INVALID_INVOICE_UNIT'
    );
});

test('sales invoice prices are checked against per-unit and base sale price limits', () => {
    const belowMin = unitState({ line: { unitPrice: 100, baseUnitPrice: 100 / 12 } });
    assert.equal(
        validateBusinessState(belowMin.previous, belowMin.next, ['erp_sales_invoices']).code,
        'BELOW_MIN_SALE_PRICE'
    );

    const aboveMax = unitState({ line: { unitPrice: 200, baseUnitPrice: 200 / 12 } });
    assert.equal(
        validateBusinessState(aboveMax.previous, aboveMax.next, ['erp_sales_invoices']).code,
        'ABOVE_MAX_SALE_PRICE'
    );

    const withinLimits = unitState({ line: { unitPrice: 132, baseUnitPrice: 11 } });
    assert.equal(validateBusinessState(withinLimits.previous, withinLimits.next, ['erp_sales_invoices']).ok, true);
});

test('purchase invoices accept unit conversions without applying sale price limits', () => {
    const previous = emptyState();
    const next = {
        ...previous,
        erp_warehouses: [{ id: 'w1' }],
        erp_suppliers: [{ id: 's1' }],
        erp_items: [
            {
                id: 'i1',
                name: 'صنف',
                stock: { w1: 100 },
                baseUnitName: 'قطعة',
                minSalePrice: 100,
                maxSalePrice: 200,
                units: [{ id: 'u12', name: 'كرتونة', factor: 12 }],
            },
        ],
        erp_purchase_invoices: [
            {
                id: 'P-1',
                supplierId: 's1',
                warehouseId: 'w1',
                items: [
                    {
                        itemId: 'i1',
                        quantity: 3,
                        unitPrice: 60,
                        unitId: 'u12',
                        unitFactor: 12,
                        baseQuantity: 36,
                        baseUnitPrice: 5,
                    },
                ],
                subtotal: 180,
                total: 180,
            },
        ],
    };
    assert.equal(validateBusinessState(previous, next, ['erp_purchase_invoices']).ok, true);
});
