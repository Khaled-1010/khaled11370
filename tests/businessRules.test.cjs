'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { initSqliteDatabase } = require('../db/sqliteEngine.cjs');
const {
    computePartyBalances,
    validateInvoiceFields,
    validateStockNonNegative,
} = require('../utils/businessRules.cjs');

function makeEngine() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-business-rules-'));
    const engine = initSqliteDatabase(path.join(dir, 'erp.sqlite'));
    return { dir, engine };
}

function item(id, stock) {
    return { id, name: id, stock };
}

test('pure stock rule only blocks new or deeper negative quantities', () => {
    const previous = [item('a', { w1: 5 })];
    assert.equal(validateStockNonNegative(previous, [item('a', { w1: 2 })]).ok, true);
    assert.equal(validateStockNonNegative(previous, [item('a', { w1: -1 })]).code, 'NEGATIVE_STOCK');

    // A legacy negative value may stay as-is but may not decrease further.
    const legacy = [item('b', { w1: -2 })];
    assert.equal(validateStockNonNegative(legacy, [item('b', { w1: -2 })]).ok, true);
    assert.equal(validateStockNonNegative(legacy, [item('b', { w1: -3 })]).code, 'NEGATIVE_STOCK');
});

test('pure invoice rule rejects negative totals and overpayment but allows empty line items', () => {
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

test('party balances isolate each customer and subtract linked vouchers', () => {
    const customers = [{ id: 'c1' }, { id: 'c2' }];
    const invoices = [
        { id: 'S1', customerId: 'c1', total: 100, paidAmount: 0 },
        { id: 'S2', customerId: 'c2', total: 50, paidAmount: 50, status: 'مدفوعة' },
    ];
    const vouchers = [
        { id: 'V1', customerId: 'c1', type: 'دفعة عميل', amount: 30 },
    ];
    const balances = computePartyBalances(customers, invoices, vouchers, 'customerId');
    assert.equal(balances.get('c1'), 70);
    assert.equal(balances.get('c2'), 0);
});

test('SQLite rejects negative stock writes and keeps the previous value', () => {
    const { dir, engine } = makeEngine();
    try {
        engine.setItem('erp_items', [item('a', { w1: 5 })]);
        assert.throws(
            () => engine.setItem('erp_items', [item('a', { w1: -1 })]),
            (error) => error.code === 'NEGATIVE_STOCK'
        );
        assert.deepEqual(engine.getItem('erp_items').value, [item('a', { w1: 5 })]);
        engine.setItem('erp_items', [item('a', { w1: 0 })]);
        assert.deepEqual(engine.getItem('erp_items').value, [item('a', { w1: 0 })]);
    } finally {
        engine.checkpointAndClose();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('SQLite enforces a customer credit limit on writes but allows settlement', () => {
    const { dir, engine } = makeEngine();
    try {
        engine.setItem('erp_customers', [{ id: 'c1', name: 'C1', creditLimit: 100 }]);
        engine.setItem('erp_sales_invoices', []);
        const invoice = {
            id: 'SINV-1',
            customerId: 'c1',
            total: 150,
            items: [],
        };
        assert.throws(
            () => engine.setItem('erp_sales_invoices', [invoice]),
            (error) => error.code === 'CREDIT_LIMIT_EXCEEDED'
        );
        assert.deepEqual(engine.getItem('erp_sales_invoices').value, []);

        engine.setItem('erp_sales_invoices', [{ ...invoice, total: 90 }]);
        // Adding a payment voucher lowers the balance and must be accepted.
        engine.setItem('erp_vouchers', [
            { id: 'V1', customerId: 'c1', type: 'دفعة عميل', amount: 20 },
        ]);
        assert.equal(engine.getItem('erp_vouchers').value.length, 1);
    } finally {
        engine.checkpointAndClose();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('SQLite rejects an overpaid invoice inside a batch atomically', () => {
    const { dir, engine } = makeEngine();
    try {
        engine.setItem('erp_customers', [{ id: 'c1', name: 'C1' }]);
        engine.setItem('erp_sales_invoices', []);
        const before = engine.getItem('erp_sales_invoices').revision;
        assert.throws(
            () => engine.setBatch(
                {
                    erp_sales_invoices: [
                        { id: 'SINV-2', customerId: 'c1', total: 10, paidAmount: 11, items: [] },
                    ],
                },
                { erp_sales_invoices: before }
            ),
            (error) => error.code === 'INVOICE_OVERPAID'
        );
        assert.deepEqual(engine.getItem('erp_sales_invoices').value, []);
    } finally {
        engine.checkpointAndClose();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
