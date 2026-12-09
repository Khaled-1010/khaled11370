'use strict';

/**
 * CommonJS mirror of utils/ledgerValidation.ts for Node-side processing.
 * Keep both files in sync; the browser bundle uses the
 * TypeScript ESM version because Vite cannot import CommonJS source files.
 */

const VALIDATION_MESSAGES = Object.freeze({
    invalidCollection: 'بيانات القيود اليومية غير صالحة.',
    invalidEntry: 'يوجد قيد يومية غير مكتمل أو مكرر.',
    tooFewLines: 'يجب أن يتضمن كل قيد سطرين ماليين على الأقل.',
    invalidAccount: 'يوجد سطر قيد مرتبط بحساب غير موجود في دليل الحسابات.',
    invalidAmount: 'يجب أن تكون مبالغ القيد أرقاماً موجبة أو صفراً وبحد أقصى منزلتين عشريتين.',
    invalidLine: 'يجب أن يحتوي كل سطر على مدين أو دائن فقط.',
    unbalanced: 'إجمالي المدين لا يساوي إجمالي الدائن في أحد القيود.',
});

function toCents(value) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
    const cents = Math.round(value * 100);
    if (!Number.isSafeInteger(cents) || Math.abs(value * 100 - cents) > 1e-7) return null;
    return cents;
}

function validateJournalEntry(entry, accountIds) {
    if (
        !entry ||
        typeof entry !== 'object' ||
        Array.isArray(entry) ||
        typeof entry.id !== 'string' ||
        !entry.id.trim()
    ) {
        return { ok: false, code: 'INVALID_ENTRY', error: VALIDATION_MESSAGES.invalidEntry };
    }

    if (!Array.isArray(entry.lines) || entry.lines.length < 2) {
        return { ok: false, code: 'TOO_FEW_LINES', error: VALIDATION_MESSAGES.tooFewLines };
    }

    const allowedAccounts = accountIds === undefined ? null : new Set(accountIds);
    let debitCents = 0;
    let creditCents = 0;

    for (const line of entry.lines) {
        if (
            !line ||
            typeof line !== 'object' ||
            Array.isArray(line) ||
            typeof line.accountId !== 'string' ||
            !line.accountId.trim()
        ) {
            return { ok: false, code: 'INVALID_ACCOUNT', error: VALIDATION_MESSAGES.invalidAccount };
        }
        if (allowedAccounts && !allowedAccounts.has(line.accountId)) {
            return { ok: false, code: 'INVALID_ACCOUNT', error: VALIDATION_MESSAGES.invalidAccount };
        }

        const debit = toCents(line.debit);
        const credit = toCents(line.credit);
        if (debit === null || credit === null) {
            return { ok: false, code: 'INVALID_AMOUNT', error: VALIDATION_MESSAGES.invalidAmount };
        }
        if ((debit > 0) === (credit > 0)) {
            return { ok: false, code: 'INVALID_LINE', error: VALIDATION_MESSAGES.invalidLine };
        }
        debitCents += debit;
        creditCents += credit;
    }

    if (debitCents === 0 || debitCents !== creditCents) {
        return { ok: false, code: 'UNBALANCED', error: VALIDATION_MESSAGES.unbalanced };
    }

    return { ok: true };
}

function validateJournalEntries(entries, accountIds) {
    if (!Array.isArray(entries)) {
        return { ok: false, code: 'INVALID_COLLECTION', error: VALIDATION_MESSAGES.invalidCollection };
    }

    const seenIds = new Set();
    for (const entry of entries) {
        const result = validateJournalEntry(entry, accountIds);
        if (!result.ok) return result;
        if (seenIds.has(entry.id)) {
            return { ok: false, code: 'INVALID_ENTRY', error: VALIDATION_MESSAGES.invalidEntry };
        }
        seenIds.add(entry.id);
    }

    return { ok: true };
}

module.exports = { validateJournalEntry, validateJournalEntries };
