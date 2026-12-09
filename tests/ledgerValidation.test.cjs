'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const cjsValidation = require('../utils/ledgerValidation.cjs');
const esmValidation = require('../utils/ledgerValidation.ts');

const implementations = [
    ['utils/ledgerValidation.cjs', cjsValidation],
    ['utils/ledgerValidation.ts', esmValidation],
];

const accounts = ['cash', 'sales'];
const balancedEntry = {
    id: 'JE-0001',
    lines: [
        { accountId: 'cash', debit: 100.25, credit: 0 },
        { accountId: 'sales', debit: 0, credit: 100.25 },
    ],
};

for (const [label, { validateJournalEntries }] of implementations) {
    test(`${label}: accepts balanced entries with valid accounts and cent precision`, () => {
        assert.deepEqual(validateJournalEntries([balancedEntry], accounts), { ok: true });
    });

    test(`${label}: rejects unbalanced entries`, () => {
        const result = validateJournalEntries([
            { ...balancedEntry, lines: [...balancedEntry.lines, { accountId: 'cash', debit: 0, credit: 0.01 }] },
        ], accounts);
        assert.equal(result.code, 'UNBALANCED');
    });

    test(`${label}: rejects negative, non-finite, over-precision, and two-sided line amounts`, () => {
        const invalidLines = [
            [{ accountId: 'cash', debit: -1, credit: 0 }, { accountId: 'sales', debit: 0, credit: -1 }],
            [{ accountId: 'cash', debit: Number.NaN, credit: 0 }, { accountId: 'sales', debit: 0, credit: 0 }],
            [{ accountId: 'cash', debit: 1.001, credit: 0 }, { accountId: 'sales', debit: 0, credit: 1.001 }],
            [{ accountId: 'cash', debit: 1, credit: 1 }, { accountId: 'sales', debit: 0, credit: 2 }],
        ];

        for (const lines of invalidLines) {
            assert.notEqual(validateJournalEntries([{ id: 'JE-0001', lines }], accounts).ok, true);
        }
    });

    test(`${label}: rejects missing accounts and duplicate journal IDs`, () => {
        const missingAccount = {
            ...balancedEntry,
            lines: [{ accountId: 'missing', debit: 100, credit: 0 }, { accountId: 'sales', debit: 0, credit: 100 }],
        };
        assert.equal(validateJournalEntries([missingAccount], accounts).code, 'INVALID_ACCOUNT');
        assert.equal(validateJournalEntries([balancedEntry, balancedEntry], accounts).code, 'INVALID_ENTRY');
    });
}
