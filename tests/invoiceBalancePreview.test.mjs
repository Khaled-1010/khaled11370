import assert from 'node:assert/strict';
import test from 'node:test';
import { computeInvoiceBalancePreview } from '../utils/erpIntegrity.ts';

test('invoice balance preview adds the current invoice remaining to the previous balance', () => {
    const preview = computeInvoiceBalancePreview({
        partyCurrentBalance: 10000,
        currentInvoiceTotal: 3000,
        currentInvoicePaid: 1000,
    });

    assert.equal(preview.previousBalance, 10000);
    assert.equal(preview.currentInvoiceTotal, 3000);
    assert.equal(preview.paid, 1000);
    assert.equal(preview.remaining, 2000);
    assert.equal(preview.balanceAfterInvoice, 12000);
});

test('editing an invoice replaces its saved remaining balance instead of double counting it', () => {
    const preview = computeInvoiceBalancePreview({
        partyCurrentBalance: 12000,
        savedInvoiceRemaining: 2000,
        currentInvoiceTotal: 3500,
        currentInvoicePaid: 1500,
    });

    assert.equal(preview.previousBalance, 10000);
    assert.equal(preview.remaining, 2000);
    assert.equal(preview.balanceAfterInvoice, 12000);
});

test('paid amount is clamped and a credit balance keeps its sign', () => {
    const preview = computeInvoiceBalancePreview({
        partyCurrentBalance: -500,
        currentInvoiceTotal: 1000,
        currentInvoicePaid: 1500,
    });

    assert.equal(preview.paid, 1000);
    assert.equal(preview.remaining, 0);
    assert.equal(preview.balanceAfterInvoice, -500);
});
