export interface LedgerValidationResult {
    ok: boolean;
    code?: string;
    error?: string;
}

export function validateJournalEntry(
    entry: unknown,
    accountIds?: Iterable<string>
): LedgerValidationResult;

export function validateJournalEntries(
    entries: unknown,
    accountIds?: Iterable<string>
): LedgerValidationResult;
