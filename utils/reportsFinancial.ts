import type { Account, JournalEntry, ReportFilterPreset } from '../types.ts';
import {
    auditSystemIntegrity,
    computeAutoInvoiceJournalEntries,
    computeCustomerBalances,
    computeSupplierBalances,
    computeVoucherAppliedByInvoice,
    getCheckSettled,
    resolveCoreAccountIds,
    round2,
} from './erpIntegrity.ts';
import { formatArabicAmount, formatArabicNumber, formatArabicPercent, toArabicDigits } from './arabicNumbers.ts';
import { getLineBaseQuantity, getLineBaseUnitPrice } from './units.ts';
import {
    cellAmount,
    cellCode,
    cellDate,
    cellNumber,
    cellPercent,
    cellText,
    daysBetweenIso,
    getPeriodBucket,
    inAmountRange,
    inDateRange,
    matchesSearch,
    type GeneratedReportResult,
    type ReportDataContext,
    type ReportRow,
} from './reportTypes.ts';

function inferNormal(acc: Account): 'مدين' | 'دائن' {
    if (acc.normalBalance) return acc.normalBalance;
    return acc.type === 'أصل' || acc.type === 'مصروف' ? 'مدين' : 'دائن';
}

const JOURNAL_SOURCE_AR: Record<string, string> = {
    opening: 'قيد افتتاحي',
    manual: 'قيد يدوي',
    sales: 'مبيعات آلية',
    purchase: 'مشتريات آلية',
    voucher: 'سند مالي',
};

function getAllEntries(ctx: ReportDataContext): JournalEntry[] {
    const autoEntries = computeAutoInvoiceJournalEntries({
        salesInvoices: ctx.salesInvoices,
        purchaseInvoices: ctx.purchaseInvoices,
        vouchers: ctx.vouchers,
        accounts: ctx.accounts,
        customers: ctx.customers,
        suppliers: ctx.suppliers,
    });
    return [...ctx.journalEntries, ...autoEntries].sort((a, b) => a.date.localeCompare(b.date));
}

export function generateFinancialReport(
    reportId: string,
    ctx: ReportDataContext,
    filters: ReportFilterPreset,
    canViewCosts: boolean
): GeneratedReportResult | null {
    const currency = ctx.settings.currencySymbol || 'ج.م';
    const generatedAtIso = new Date().toISOString();
    const todayIso = generatedAtIso.slice(0, 10);
    const warehouseMap = new Map(ctx.warehouses.map(w => [w.id, w]));
    const itemMap = new Map(ctx.items.map(i => [i.id, i]));
    const customerMap = new Map(ctx.customers.map(c => [c.id, c]));
    const supplierMap = new Map(ctx.suppliers.map(s => [s.id, s]));
    const accountMap = new Map(ctx.accounts.map(a => [a.id, a]));

    // =========================================================================
    // 1. ACCOUNTING REPORTS
    // =========================================================================
    if (reportId === 'acc_trial_balance') {
        const allEntries = getAllEntries(ctx);
        const rows: ReportRow[] = [];
        let sumOpenD = 0, sumOpenC = 0, sumMoveD = 0, sumMoveC = 0, sumEndD = 0, sumEndC = 0;

        for (const acc of [...ctx.accounts].sort((a, b) => (a.code || a.id).localeCompare(b.code || b.id, 'en', { numeric: true }))) {
            if (filters.accountId !== 'all' && acc.id !== filters.accountId) continue;
            if (!matchesSearch(filters.searchQuery, [acc.code, acc.name, acc.type])) continue;

            const normal = inferNormal(acc);
            const baseOpen = round2(acc.openingBalance ?? 0);
            let priorNet = normal === 'مدين' ? baseOpen : -baseOpen;
            let moveD = 0;
            let moveC = 0;

            for (const je of allEntries) {
                if (filters.journalSource !== 'all' && (je.source || 'manual') !== filters.journalSource) continue;
                const d = je.date.slice(0, 10);
                for (const line of je.lines) {
                    if (line.accountId !== acc.id) continue;
                    const ld = round2(line.debit);
                    const lc = round2(line.credit);
                    if (filters.dateFrom && d < filters.dateFrom) {
                        priorNet = round2(priorNet + ld - lc);
                    } else if (!filters.dateTo || d <= filters.dateTo) {
                        moveD = round2(moveD + ld);
                        moveC = round2(moveC + lc);
                    }
                }
            }

            const openD = priorNet > 0 ? priorNet : 0;
            const openC = priorNet < 0 ? Math.abs(priorNet) : 0;
            const endNet = round2(priorNet + moveD - moveC);
            const endD = endNet > 0 ? endNet : 0;
            const endC = endNet < 0 ? Math.abs(endNet) : 0;

            if (filters.viewMode === 'summary' && openD === 0 && openC === 0 && moveD === 0 && moveC === 0) {
                continue;
            }

            sumOpenD = round2(sumOpenD + openD);
            sumOpenC = round2(sumOpenC + openC);
            sumMoveD = round2(sumMoveD + moveD);
            sumMoveC = round2(sumMoveC + moveC);
            sumEndD = round2(sumEndD + endD);
            sumEndC = round2(sumEndC + endC);

            rows.push({
                id: acc.id,
                cells: {
                    code: cellCode(acc.code || acc.id, { drilldown: { kind: 'page', page: 'accounts', label: 'الأستاذ' } }),
                    name: cellText(acc.name),
                    type: cellText(acc.type, { tone: 'muted' }),
                    openDebit: cellAmount(openD, undefined, { zeroAsDash: true }),
                    openCredit: cellAmount(openC, undefined, { zeroAsDash: true }),
                    moveDebit: cellAmount(moveD, undefined, { zeroAsDash: true, tone: 'positive' }),
                    moveCredit: cellAmount(moveC, undefined, { zeroAsDash: true, tone: 'negative' }),
                    endDebit: cellAmount(endD, undefined, { zeroAsDash: true, tone: 'positive' }),
                    endCredit: cellAmount(endC, undefined, { zeroAsDash: true, tone: 'negative' }),
                },
            });
        }

        const diff = round2(Math.abs(sumEndD - sumEndC));
        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'code', label: 'الكود' },
                { key: 'name', label: 'الحساب المحاسبي' },
                { key: 'type', label: 'التصنيف' },
                { key: 'openDebit', label: 'أول مدين', align: 'left' },
                { key: 'openCredit', label: 'أول دائن', align: 'left' },
                { key: 'moveDebit', label: 'حركة مدين', align: 'left' },
                { key: 'moveCredit', label: 'حركة دائن', align: 'left' },
                { key: 'endDebit', label: 'ختامي مدين', align: 'left' },
                { key: 'endCredit', label: 'ختامي دائن', align: 'left' },
            ],
            rows,
            totalsRow: {
                code: cellText('الإجمالي'),
                name: cellText(`${formatArabicNumber(rows.length)} حساب`),
                type: cellText(''),
                openDebit: cellAmount(sumOpenD, currency),
                openCredit: cellAmount(sumOpenC, currency),
                moveDebit: cellAmount(sumMoveD, currency),
                moveCredit: cellAmount(sumMoveC, currency),
                endDebit: cellAmount(sumEndD, currency),
                endCredit: cellAmount(sumEndC, currency),
            },
            kpis: [
                { label: 'إجمالي حركات المدين', value: `${formatArabicAmount(sumMoveD)} ${currency}`, tone: 'positive' },
                { label: 'إجمالي حركات الدائن', value: `${formatArabicAmount(sumMoveC)} ${currency}`, tone: 'negative' },
                { label: 'إجمالي الأرصدة المدينة', value: `${formatArabicAmount(sumEndD)} ${currency}`, tone: 'info' },
                {
                    label: 'حالة توازن الميزان',
                    value: diff < 0.05 ? 'متوازن' : `فرق ${formatArabicAmount(diff)} ${currency}`,
                    tone: diff < 0.05 ? 'positive' : 'negative',
                },
            ],
            notices: ['الوضع المختصر (ملخص) يخفي الحسابات الصفرية التي لم تشهد أرصدة أو حركات.'],
        };
    }

    if (reportId === 'acc_general_ledger') {
        const allEntries = getAllEntries(ctx);
        const rows: ReportRow[] = [];
        let totalD = 0;
        let totalC = 0;

        // Track running balance per account
        const runningByAcc = new Map<string, number>();
        for (const acc of ctx.accounts) {
            const normal = inferNormal(acc);
            const open = round2(acc.openingBalance ?? 0);
            runningByAcc.set(acc.id, normal === 'مدين' ? open : -open);
        }

        for (const je of allEntries) {
            const d = je.date.slice(0, 10);
            const src = je.source || 'manual';
            for (let idx = 0; idx < je.lines.length; idx++) {
                const line = je.lines[idx];
                const acc = accountMap.get(line.accountId);
                if (!acc) continue;

                const delta = round2((Number(line.debit) || 0) - (Number(line.credit) || 0));
                const nextBal = round2((runningByAcc.get(acc.id) || 0) + delta);
                runningByAcc.set(acc.id, nextBal);

                if (filters.accountId !== 'all' && acc.id !== filters.accountId) continue;
                if (filters.journalSource !== 'all' && src !== filters.journalSource) continue;
                if (!inDateRange(d, filters.dateFrom, filters.dateTo)) continue;
                const amt = Math.max(line.debit, line.credit);
                if (!inAmountRange(amt, filters)) continue;
                if (!matchesSearch(filters.searchQuery, [je.id, je.reference, je.description, line.description, acc.code, acc.name])) continue;

                totalD = round2(totalD + line.debit);
                totalC = round2(totalC + line.credit);

                const invDrill =
                    src === 'sales' && je.reference
                        ? { kind: 'sales_invoice' as const, invoiceId: je.reference }
                        : src === 'purchase' && je.reference
                        ? { kind: 'purchase_invoice' as const, invoiceId: je.reference }
                        : { kind: 'page' as const, page: 'accounts' as const };

                const normal = inferNormal(acc);
                const normalizedDisplayBal = normal === 'مدين' ? nextBal : -nextBal;

                rows.push({
                    id: `${je.id}_${idx}`,
                    cells: {
                        date: cellDate(d),
                        ref: cellCode(je.reference || je.id, { drilldown: invDrill }),
                        account: cellText(`[${toArabicDigits(acc.code || acc.id)}] ${acc.name}`),
                        source: cellText(JOURNAL_SOURCE_AR[src] || src, { tone: 'muted' }),
                        description: cellText(toArabicDigits(line.description || je.description)),
                        debit: cellAmount(line.debit, undefined, { zeroAsDash: true, tone: 'positive' }),
                        credit: cellAmount(line.credit, undefined, { zeroAsDash: true, tone: 'negative' }),
                        running: cellAmount(normalizedDisplayBal, currency, {
                            tone: normalizedDisplayBal >= 0 ? 'info' : 'warning',
                        }),
                    },
                });
            }
        }

        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'date', label: 'التاريخ' },
                { key: 'ref', label: 'المرجع' },
                { key: 'account', label: 'الحساب' },
                { key: 'source', label: 'المصدر' },
                { key: 'description', label: 'البيان' },
                { key: 'debit', label: 'مدين', align: 'left' },
                { key: 'credit', label: 'دائن', align: 'left' },
                { key: 'running', label: 'الرصيد المتحرك', align: 'left' },
            ],
            rows,
            totalsRow: {
                date: cellText('الإجمالي'),
                ref: cellText(`${formatArabicNumber(rows.length)} حركة`),
                account: cellText(''),
                source: cellText(''),
                description: cellText(''),
                debit: cellAmount(totalD, currency),
                credit: cellAmount(totalC, currency),
                running: cellAmount(round2(totalD - totalC), currency),
            },
            kpis: [
                { label: 'عدد الحركات المسجلة', value: formatArabicNumber(rows.length) },
                { label: 'إجمالي مدين الحركات', value: `${formatArabicAmount(totalD)} ${currency}`, tone: 'positive' },
                { label: 'إجمالي دائن الحركات', value: `${formatArabicAmount(totalC)} ${currency}`, tone: 'negative' },
                { label: 'صافي الحركة بالفترة', value: `${formatArabicAmount(round2(totalD - totalC))} ${currency}`, tone: 'info' },
            ],
        };
    }

    if (reportId === 'acc_journal_book') {
        const allEntries = getAllEntries(ctx);
        const rows: ReportRow[] = [];
        let sumDebit = 0;
        let sumCredit = 0;
        let unbalancedCount = 0;

        for (const je of allEntries) {
            const src = je.source || 'manual';
            if (filters.journalSource !== 'all' && src !== filters.journalSource) continue;
            if (!inDateRange(je.date, filters.dateFrom, filters.dateTo)) continue;
            if (filters.accountId !== 'all' && !je.lines.some(l => l.accountId === filters.accountId)) continue;

            const dTotal = round2(je.lines.reduce((s, l) => s + (Number(l.debit) || 0), 0));
            const cTotal = round2(je.lines.reduce((s, l) => s + (Number(l.credit) || 0), 0));
            if (!inAmountRange(Math.max(dTotal, cTotal), filters)) continue;

            const accountNames = je.lines.map(l => accountMap.get(l.accountId)?.name || l.accountId).join(' / ');
            if (!matchesSearch(filters.searchQuery, [je.id, je.reference, je.description, accountNames])) continue;

            const isBalanced = Math.abs(dTotal - cTotal) < 0.01;
            if (!isBalanced) unbalancedCount += 1;
            sumDebit = round2(sumDebit + dTotal);
            sumCredit = round2(sumCredit + cTotal);

            const invDrill =
                src === 'sales' && je.reference
                    ? { kind: 'sales_invoice' as const, invoiceId: je.reference }
                    : src === 'purchase' && je.reference
                    ? { kind: 'purchase_invoice' as const, invoiceId: je.reference }
                    : { kind: 'page' as const, page: 'accounts' as const };

            rows.push({
                id: je.id,
                cells: {
                    date: cellDate(je.date),
                    ref: cellCode(je.reference || je.id, { drilldown: invDrill }),
                    source: cellText(JOURNAL_SOURCE_AR[src] || src, { tone: 'muted' }),
                    description: cellText(toArabicDigits(je.description)),
                    accounts: cellText(accountNames),
                    linesCount: cellNumber(je.lines.length),
                    debit: cellAmount(dTotal, currency, { tone: 'positive' }),
                    credit: cellAmount(cTotal, currency, { tone: 'negative' }),
                    balanceState: cellText(isBalanced ? 'متزن' : 'غير متزن', {
                        tone: isBalanced ? 'positive' : 'negative',
                    }),
                },
            });
        }

        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'date', label: 'التاريخ' },
                { key: 'ref', label: 'رقم القيد / المرجع' },
                { key: 'source', label: 'المصدر' },
                { key: 'description', label: 'البيان' },
                { key: 'accounts', label: 'الحسابات المتأثرة' },
                { key: 'linesCount', label: 'الأسطر', align: 'center' },
                { key: 'debit', label: 'مدين', align: 'left' },
                { key: 'credit', label: 'دائن', align: 'left' },
                { key: 'balanceState', label: 'الاتزان', align: 'center' },
            ],
            rows,
            totalsRow: {
                date: cellText('الإجمالي'),
                ref: cellText(`${formatArabicNumber(rows.length)} قيد`),
                source: cellText(''),
                description: cellText(''),
                accounts: cellText(''),
                linesCount: cellNumber(rows.reduce((s, r) => s + Number(r.cells.linesCount.sortValue), 0)),
                debit: cellAmount(sumDebit, currency),
                credit: cellAmount(sumCredit, currency),
                balanceState: cellText(unbalancedCount === 0 ? 'جميعها متزنة' : `${formatArabicNumber(unbalancedCount)} غير متزن`, {
                    tone: unbalancedCount === 0 ? 'positive' : 'negative',
                }),
            },
            kpis: [
                { label: 'عدد القيود اليومية', value: formatArabicNumber(rows.length) },
                { label: 'إجمالي الطرف المدين', value: `${formatArabicAmount(sumDebit)} ${currency}`, tone: 'positive' },
                { label: 'إجمالي الطرف الدائن', value: `${formatArabicAmount(sumCredit)} ${currency}`, tone: 'negative' },
                { label: 'قيود غير متزنة', value: formatArabicNumber(unbalancedCount), tone: unbalancedCount > 0 ? 'negative' : 'positive' },
            ],
        };
    }

    if (reportId === 'acc_income_statement') {
        const allEntries = getAllEntries(ctx);
        const hasCompare = Boolean(filters.compareDateFrom || filters.compareDateTo);
        const rows: ReportRow[] = [];

        const calcPeriodAcc = (acc: Account, from: string, to: string) => {
            const normal = inferNormal(acc);
            let sum = !from ? round2(acc.openingBalance ?? 0) : 0;
            for (const je of allEntries) {
                if (filters.journalSource !== 'all' && (je.source || 'manual') !== filters.journalSource) continue;
                if (!inDateRange(je.date, from, to)) continue;
                for (const l of je.lines) {
                    if (l.accountId !== acc.id) continue;
                    const delta = normal === 'دائن' ? l.credit - l.debit : l.debit - l.credit;
                    sum = round2(sum + delta);
                }
            }
            return round2(sum);
        };

        let revTotal = 0;
        let expTotal = 0;
        let revCompare = 0;
        let expCompare = 0;

        const targetAccounts = [...ctx.accounts]
            .filter(a => a.type === 'إيراد' || a.type === 'مصروف')
            .sort((a, b) => (a.code || a.id).localeCompare(b.code || b.id, 'en', { numeric: true }));

        for (const acc of targetAccounts) {
            if (!matchesSearch(filters.searchQuery, [acc.code, acc.name, acc.type])) continue;
            const currentVal = calcPeriodAcc(acc, filters.dateFrom, filters.dateTo);
            const compareVal = hasCompare ? calcPeriodAcc(acc, filters.compareDateFrom, filters.compareDateTo) : 0;
            const variance = round2(currentVal - compareVal);
            const varPct = Math.abs(compareVal) > 0.01 ? (variance / Math.abs(compareVal)) * 100 : 0;

            if (acc.type === 'إيراد') {
                revTotal = round2(revTotal + currentVal);
                revCompare = round2(revCompare + compareVal);
            } else {
                expTotal = round2(expTotal + currentVal);
                expCompare = round2(expCompare + compareVal);
            }

            rows.push({
                id: acc.id,
                cells: {
                    code: cellCode(acc.code || acc.id, { drilldown: { kind: 'page', page: 'accounts' } }),
                    name: cellText(acc.name),
                    category: cellText(acc.type, { tone: acc.type === 'إيراد' ? 'positive' : 'warning' }),
                    currentAmount: cellAmount(currentVal, currency, {
                        tone: acc.type === 'إيراد' ? 'positive' : 'negative',
                    }),
                    ...(hasCompare
                        ? {
                              compareAmount: cellAmount(compareVal, currency),
                              variance: cellAmount(variance, currency, {
                                  tone:
                                      acc.type === 'إيراد'
                                          ? variance >= 0
                                              ? 'positive'
                                              : 'negative'
                                          : variance <= 0
                                          ? 'positive'
                                          : 'negative',
                              }),
                              variancePct: cellPercent(varPct, 1),
                          }
                        : {}),
                },
            });
        }

        const netIncome = round2(revTotal - expTotal);
        const compareNet = round2(revCompare - expCompare);
        const netMargin = revTotal > 0 ? (netIncome / revTotal) * 100 : 0;

        const columns = [
            { key: 'code', label: 'كود الحساب' },
            { key: 'name', label: 'البند / الحساب' },
            { key: 'category', label: 'التصنيف' },
            { key: 'currentAmount', label: 'القيمة الحالية', align: 'left' as const },
            ...(hasCompare
                ? [
                      { key: 'compareAmount', label: 'فترة المقارنة', align: 'left' as const },
                      { key: 'variance', label: 'الانحراف', align: 'left' as const },
                      { key: 'variancePct', label: 'نسبة التغير', align: 'center' as const },
                  ]
                : []),
        ];

        return {
            reportId,
            generatedAtIso,
            columns,
            rows,
            totalsRow: {
                code: cellText('صافي النتيجة'),
                name: cellText(netIncome >= 0 ? 'صافي الربح التشغيلي' : 'صافي الخسارة'),
                category: cellText(`هامش ${formatArabicPercent(netMargin, 1)}`),
                currentAmount: cellAmount(netIncome, currency, { tone: netIncome >= 0 ? 'positive' : 'negative' }),
                ...(hasCompare
                    ? {
                          compareAmount: cellAmount(compareNet, currency),
                          variance: cellAmount(round2(netIncome - compareNet), currency),
                          variancePct: cellPercent(
                              Math.abs(compareNet) > 0.01 ? ((netIncome - compareNet) / Math.abs(compareNet)) * 100 : 0,
                              1
                          ),
                      }
                    : {}),
            },
            kpis: [
                { label: 'إجمالي الإيرادات (٤xxx)', value: `${formatArabicAmount(revTotal)} ${currency}`, tone: 'positive' },
                { label: 'التكاليف والمصروفات (٥xxx)', value: `${formatArabicAmount(expTotal)} ${currency}`, tone: 'negative' },
                { label: 'صافي الربح / الخسارة', value: `${formatArabicAmount(netIncome)} ${currency}`, tone: netIncome >= 0 ? 'positive' : 'negative' },
                { label: 'نسبة صافي الربح', value: formatArabicPercent(netMargin, 1), tone: 'info' },
            ],
        };
    }

    if (reportId === 'acc_balance_sheet') {
        const allEntries = getAllEntries(ctx);
        const rows: ReportRow[] = [];

        let totalAssets = 0;
        let totalLiabilities = 0;
        let totalEquity = 0;
        let totalRevenue = 0;
        let totalExpenses = 0;

        // Compute net in each account's normal direction up to dateTo
        const netByAcc = new Map<string, number>();
        for (const acc of ctx.accounts) {
            netByAcc.set(acc.id, round2(acc.openingBalance ?? 0));
        }
        for (const je of allEntries) {
            if (filters.dateTo && je.date.slice(0, 10) > filters.dateTo) continue;
            for (const line of je.lines) {
                const acc = accountMap.get(line.accountId);
                if (!acc) continue;
                const normal = inferNormal(acc);
                const delta = normal === 'مدين' ? line.debit - line.credit : line.credit - line.debit;
                netByAcc.set(acc.id, round2((netByAcc.get(acc.id) || 0) + delta));
            }
        }

        for (const acc of [...ctx.accounts].sort((a, b) => (a.code || a.id).localeCompare(b.code || b.id, 'en', { numeric: true }))) {
            const bal = round2(netByAcc.get(acc.id) || 0);
            if (acc.type === 'إيراد') {
                totalRevenue = round2(totalRevenue + bal);
                continue;
            }
            if (acc.type === 'مصروف') {
                totalExpenses = round2(totalExpenses + bal);
                continue;
            }

            if (acc.type === 'أصل') totalAssets = round2(totalAssets + bal);
            else if (acc.type === 'خصم') totalLiabilities = round2(totalLiabilities + bal);
            else if (acc.type === 'حقوق ملكية') totalEquity = round2(totalEquity + bal);

            if (!matchesSearch(filters.searchQuery, [acc.code, acc.name, acc.type])) continue;
            rows.push({
                id: acc.id,
                cells: {
                    code: cellCode(acc.code || acc.id, { drilldown: { kind: 'page', page: 'accounts' } }),
                    name: cellText(acc.name),
                    section: cellText(acc.type === 'أصل' ? 'الأصول' : acc.type === 'خصم' ? 'الالتزامات والخصوم' : 'حقوق الملكية', {
                        tone: acc.type === 'أصل' ? 'info' : acc.type === 'خصم' ? 'warning' : 'positive',
                    }),
                    normal: cellText(inferNormal(acc), { tone: 'muted' }),
                    balance: cellAmount(bal, currency, { tone: bal >= 0 ? 'default' : 'negative' }),
                },
            });
        }

        const currentPeriodNetProfit = round2(totalRevenue - totalExpenses);
        rows.push({
            id: '__net_profit_period',
            cells: {
                code: cellCode('٣٩٩٩'),
                name: cellText('صافي أرباح / خسائر الفترة الحالية (مرحل من قائمة الدخل)'),
                section: cellText('حقوق الملكية', { tone: 'positive' }),
                normal: cellText('دائن', { tone: 'muted' }),
                balance: cellAmount(currentPeriodNetProfit, currency, {
                    tone: currentPeriodNetProfit >= 0 ? 'positive' : 'negative',
                }),
            },
        });

        const totalLiabAndEquity = round2(totalLiabilities + totalEquity + currentPeriodNetProfit);
        const bsDiff = round2(totalAssets - totalLiabAndEquity);

        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'code', label: 'الكود' },
                { key: 'name', label: 'البند' },
                { key: 'section', label: 'القسم بالميزانية' },
                { key: 'normal', label: 'الطبيعة' },
                { key: 'balance', label: 'الرصيد', align: 'left' },
            ],
            rows,
            totalsRow: {
                code: cellText('توازن الميزانية'),
                name: cellText(Math.abs(bsDiff) < 0.05 ? 'الأصول تطابق الالتزامات وحقوق الملكية' : `يوجد فرق بقيمة ${formatArabicAmount(bsDiff)} ${currency}`),
                section: cellText(''),
                normal: cellText(''),
                balance: cellAmount(totalAssets, currency),
            },
            kpis: [
                { label: 'إجمالي الأصول', value: `${formatArabicAmount(totalAssets)} ${currency}`, tone: 'info' },
                { label: 'إجمالي الالتزامات', value: `${formatArabicAmount(totalLiabilities)} ${currency}`, tone: 'warning' },
                { label: 'حقوق الملكية + صافي الربح', value: `${formatArabicAmount(round2(totalEquity + currentPeriodNetProfit))} ${currency}`, tone: 'positive' },
                {
                    label: 'فرق المعادلة المحاسبية',
                    value: `${formatArabicAmount(bsDiff)} ${currency}`,
                    tone: Math.abs(bsDiff) < 0.05 ? 'positive' : 'negative',
                },
            ],
        };
    }

    if (reportId === 'acc_cash_flow') {
        const allEntries = getAllEntries(ctx);
        const treasuryAccounts = ctx.accounts.filter(
            a =>
                a.type === 'أصل' &&
                (a.code === '1101' || a.code === '1102' || a.name.includes('صندوق') || a.name.includes('خزينة') || a.name.includes('بنك'))
        );
        const treasuryIds = new Set(treasuryAccounts.map(a => a.id));
        const rows: ReportRow[] = [];

        let operatingNet = 0;
        let investingNet = 0;
        let financingNet = 0;

        for (const je of allEntries) {
            if (!inDateRange(je.date, filters.dateFrom, filters.dateTo)) continue;
            const treasuryLines = je.lines.filter(l => treasuryIds.has(l.accountId));
            if (treasuryLines.length === 0) continue;
            if (filters.accountId !== 'all' && !treasuryLines.some(l => l.accountId === filters.accountId)) continue;

            const cashDelta = round2(treasuryLines.reduce((s, l) => s + (l.debit - l.credit), 0));
            if (Math.abs(cashDelta) < 0.01) continue; // internal cash<->bank transfer nets to 0

            const counterLines = je.lines.filter(l => !treasuryIds.has(l.accountId));
            const counterAcc = counterLines[0] ? accountMap.get(counterLines[0].accountId) : undefined;
            let activity: 'تشغيلي' | 'استثماري' | 'تمويلي' = 'تشغيلي';
            if (counterAcc) {
                if (counterAcc.code?.startsWith('12') || counterAcc.name.includes('ثابت') || counterAcc.name.includes('معدات')) {
                    activity = 'استثماري';
                } else if (counterAcc.type === 'حقوق ملكية') {
                    activity = 'تمويلي';
                }
            }

            if (activity === 'تشغيلي') operatingNet = round2(operatingNet + cashDelta);
            else if (activity === 'استثماري') investingNet = round2(investingNet + cashDelta);
            else financingNet = round2(financingNet + cashDelta);

            const treasuryLabel = treasuryLines.map(l => accountMap.get(l.accountId)?.name || l.accountId).join('، ');
            if (!matchesSearch(filters.searchQuery, [je.reference, je.description, treasuryLabel, activity])) continue;

            rows.push({
                id: je.id,
                cells: {
                    date: cellDate(je.date),
                    ref: cellCode(je.reference || je.id, { drilldown: { kind: 'page', page: 'accounts' } }),
                    activity: cellText(`تدفق ${activity}`, {
                        tone: activity === 'تشغيلي' ? 'info' : activity === 'استثماري' ? 'warning' : 'positive',
                    }),
                    treasury: cellText(treasuryLabel),
                    description: cellText(toArabicDigits(je.description)),
                    inflow: cellAmount(cashDelta > 0 ? cashDelta : 0, undefined, { zeroAsDash: true, tone: 'positive' }),
                    outflow: cellAmount(cashDelta < 0 ? Math.abs(cashDelta) : 0, undefined, { zeroAsDash: true, tone: 'negative' }),
                },
            });
        }

        const totalNetFlow = round2(operatingNet + investingNet + financingNet);
        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'date', label: 'التاريخ' },
                { key: 'ref', label: 'المرجع' },
                { key: 'activity', label: 'التصنيف النقدي' },
                { key: 'treasury', label: 'حساب الخزينة / البنك' },
                { key: 'description', label: 'البيان' },
                { key: 'inflow', label: 'تدفق داخل (+)', align: 'left' },
                { key: 'outflow', label: 'تدفق خارج (-)', align: 'left' },
            ],
            rows,
            totalsRow: {
                date: cellText('صافي التدفق'),
                ref: cellText(`${formatArabicNumber(rows.length)} حركة نقدية`),
                activity: cellText(''),
                treasury: cellText(''),
                description: cellText(''),
                inflow: cellAmount(round2(rows.reduce((s, r) => s + Number(r.cells.inflow.sortValue), 0)), currency),
                outflow: cellAmount(round2(rows.reduce((s, r) => s + Number(r.cells.outflow.sortValue), 0)), currency),
            },
            kpis: [
                { label: 'التدفق التشغيلي', value: `${formatArabicAmount(operatingNet)} ${currency}`, tone: operatingNet >= 0 ? 'positive' : 'negative' },
                { label: 'التدفق الاستثماري', value: `${formatArabicAmount(investingNet)} ${currency}`, tone: 'warning' },
                { label: 'التدفق التمويلي', value: `${formatArabicAmount(financingNet)} ${currency}`, tone: 'info' },
                { label: 'صافي التغير النقدي', value: `${formatArabicAmount(totalNetFlow)} ${currency}`, tone: totalNetFlow >= 0 ? 'positive' : 'negative' },
            ],
            notices: ['التحويلات الداخلية بين الخزينة والبنك صافيها النقدي الإجمالي صفر ولا تُحتسب كتدفق خارجي.'],
        };
    }

    if (reportId === 'acc_posting_audit') {
        const integrity = auditSystemIntegrity({
            items: ctx.items,
            warehouses: ctx.warehouses,
            transactions: ctx.transactions,
            suppliers: ctx.suppliers,
            customers: ctx.customers,
            purchaseInvoices: ctx.purchaseInvoices,
            salesInvoices: ctx.salesInvoices,
            accounts: ctx.accounts,
            journalEntries: ctx.journalEntries,
            vouchers: ctx.vouchers,
            settings: ctx.settings,
        });

        const rows: ReportRow[] = [];
        for (const je of ctx.journalEntries) {
            const d = round2(je.lines.reduce((s, l) => s + l.debit, 0));
            const c = round2(je.lines.reduce((s, l) => s + l.credit, 0));
            if (Math.abs(d - c) >= 0.01) {
                rows.push({
                    id: `unbal_${je.id}`,
                    cells: {
                        category: cellText('قيد غير متزن', { tone: 'negative' }),
                        ref: cellCode(je.reference || je.id, { drilldown: { kind: 'page', page: 'accounts' } }),
                        date: cellDate(je.date),
                        details: cellText(`المدين (${formatArabicAmount(d)}) ≠ الدائن (${formatArabicAmount(c)}) — ${toArabicDigits(je.description)}`),
                        impact: cellAmount(round2(Math.abs(d - c)), currency, { tone: 'negative' }),
                    },
                });
            }
        }

        for (const issue of integrity.issues) {
            if (!matchesSearch(filters.searchQuery, [issue.domainLabel, issue.title, issue.details])) continue;
            rows.push({
                id: `iss_${issue.id}`,
                cells: {
                    category: cellText(issue.domainLabel, { tone: issue.severity === 'error' ? 'negative' : 'warning' }),
                    ref: cellCode(issue.id, { drilldown: { kind: 'page', page: 'backup' } }),
                    date: cellDate(todayIso),
                    details: cellText(`${issue.title}: ${toArabicDigits(issue.details)}`),
                    impact: cellText(issue.autoRepairable ? 'قابل للإصلاح التلقائي' : 'يتطلب مراجعة يدوية', {
                        tone: issue.autoRepairable ? 'info' : 'warning',
                    }),
                },
            });
        }

        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'category', label: 'التصنيف' },
                { key: 'ref', label: 'المستند / المعرف' },
                { key: 'date', label: 'التاريخ' },
                { key: 'details', label: 'وصف الخطأ أو الملاحظة' },
                { key: 'impact', label: 'الأثر / الإجراء', align: 'left' },
            ],
            rows,
            kpis: [
                { label: 'مؤشر سلامة الترحيل', value: `${formatArabicNumber(integrity.score)} / ١٠٠`, tone: integrity.isHealthy ? 'positive' : 'warning' },
                { label: 'فرق ميزان المراجعة', value: `${formatArabicAmount(integrity.reconciliation.trialBalanceDiff)} ${currency}`, tone: integrity.reconciliation.trialBalanceDiff < 0.05 ? 'positive' : 'negative' },
                { label: 'إجمالي الملاحظات', value: formatArabicNumber(rows.length), tone: rows.length === 0 ? 'positive' : 'warning' },
                { label: 'قابلة للإصلاح الآلي', value: formatArabicNumber(integrity.autoRepairableCount), tone: 'info' },
            ],
            emptyReason: 'لا توجد قيود غير متزنة أو أخطاء ترحيل محاسبية حالياً؛ جميع الدفاتر متطابقة.',
        };
    }

    // =========================================================================
    // 2. SALES & CUSTOMERS REPORTS
    // =========================================================================
    if (reportId === 'sal_invoices') {
        const filtered = ctx.salesInvoices.filter(inv => {
            if (!inDateRange(inv.date, filters.dateFrom, filters.dateTo)) return false;
            if (filters.warehouseId !== 'all' && inv.warehouseId !== filters.warehouseId) return false;
            if (filters.customerId !== 'all' && inv.customerId !== filters.customerId) return false;
            if (filters.paymentMethod !== 'all' && (inv.paymentMethod || 'نقدي') !== filters.paymentMethod) return false;
            const paid = round2(Math.min(inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0), inv.total));
            const st = inv.status || (paid >= inv.total - 0.01 ? 'مدفوعة' : paid > 0.01 ? 'جزئية' : 'آجلة');
            if (filters.invoiceStatus !== 'all' && st !== filters.invoiceStatus) return false;
            if (!inAmountRange(inv.total, filters)) return false;
            const custName = customerMap.get(inv.customerId)?.name || '';
            return matchesSearch(filters.searchQuery, [inv.id, custName, inv.notes]);
        });

        let totalGross = 0, totalTax = 0, totalDisc = 0, totalPaid = 0, totalRem = 0;
        const rows: ReportRow[] = [];

        if (filters.viewMode === 'summary') {
            const buckets = new Map<string, { count: number; total: number; tax: number; disc: number; paid: number; rem: number }>();
            for (const inv of filtered) {
                const key = getPeriodBucket(inv.date, filters.groupingPeriod);
                const paid = round2(Math.min(inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0), inv.total));
                const rem = round2(Math.max(0, inv.total - paid));
                const tax = round2(inv.taxAmount ?? 0);
                const disc = round2(inv.discount ?? 0);
                const b = buckets.get(key) || { count: 0, total: 0, tax: 0, disc: 0, paid: 0, rem: 0 };
                b.count += 1;
                b.total = round2(b.total + inv.total);
                b.tax = round2(b.tax + tax);
                b.disc = round2(b.disc + disc);
                b.paid = round2(b.paid + paid);
                b.rem = round2(b.rem + rem);
                buckets.set(key, b);
                totalGross = round2(totalGross + inv.total);
                totalTax = round2(totalTax + tax);
                totalDisc = round2(totalDisc + disc);
                totalPaid = round2(totalPaid + paid);
                totalRem = round2(totalRem + rem);
            }

            for (const [period, stat] of Array.from(buckets.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
                rows.push({
                    id: period,
                    cells: {
                        period: cellCode(period),
                        count: cellNumber(stat.count),
                        discount: cellAmount(stat.disc, currency),
                        tax: cellAmount(stat.tax, currency),
                        total: cellAmount(stat.total, currency, { tone: 'info' }),
                        paid: cellAmount(stat.paid, currency, { tone: 'positive' }),
                        remaining: cellAmount(stat.rem, currency, { tone: stat.rem > 0 ? 'warning' : 'muted' }),
                    },
                });
            }

            return {
                reportId,
                generatedAtIso,
                columns: [
                    { key: 'period', label: 'الفترة الزمنية' },
                    { key: 'count', label: 'عدد الفواتير', align: 'center' },
                    { key: 'discount', label: 'إجمالي الخصم', align: 'left' },
                    { key: 'tax', label: 'الضريبة', align: 'left' },
                    { key: 'total', label: 'إجمالي المبيعات', align: 'left' },
                    { key: 'paid', label: 'المحصل', align: 'left' },
                    { key: 'remaining', label: 'المتبقي', align: 'left' },
                ],
                rows,
                totalsRow: {
                    period: cellText('الإجمالي'),
                    count: cellNumber(filtered.length),
                    discount: cellAmount(totalDisc, currency),
                    tax: cellAmount(totalTax, currency),
                    total: cellAmount(totalGross, currency),
                    paid: cellAmount(totalPaid, currency),
                    remaining: cellAmount(totalRem, currency),
                },
                kpis: [
                    { label: 'عدد الفواتير', value: formatArabicNumber(filtered.length) },
                    { label: 'إجمالي المبيعات', value: `${formatArabicAmount(totalGross)} ${currency}`, tone: 'info' },
                    { label: 'المحصل الفعلي', value: `${formatArabicAmount(totalPaid)} ${currency}`, tone: 'positive' },
                    { label: 'ذمم آجلة غير محصلة', value: `${formatArabicAmount(totalRem)} ${currency}`, tone: totalRem > 0 ? 'warning' : 'positive' },
                ],
            };
        }

        for (const inv of filtered) {
            const paid = round2(Math.min(inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0), inv.total));
            const rem = round2(Math.max(0, inv.total - paid));
            const st = inv.status || (rem <= 0.01 ? 'مدفوعة' : paid > 0.01 ? 'جزئية' : 'آجلة');
            const tax = round2(inv.taxAmount ?? 0);
            const disc = round2(inv.discount ?? 0);
            totalGross = round2(totalGross + inv.total);
            totalTax = round2(totalTax + tax);
            totalDisc = round2(totalDisc + disc);
            totalPaid = round2(totalPaid + paid);
            totalRem = round2(totalRem + rem);

            rows.push({
                id: inv.id,
                cells: {
                    id: cellCode(inv.id, { drilldown: { kind: 'sales_invoice', invoiceId: inv.id } }),
                    date: cellDate(inv.date),
                    customer: cellText(customerMap.get(inv.customerId)?.name || 'عميل غير معروف'),
                    warehouse: cellText(warehouseMap.get(inv.warehouseId || '')?.name || '—'),
                    method: cellText(inv.paymentMethod || 'نقدي', { tone: 'muted' }),
                    discount: cellAmount(disc, undefined, { zeroAsDash: true }),
                    tax: cellAmount(tax, undefined, { zeroAsDash: true }),
                    total: cellAmount(inv.total, currency, { tone: 'info' }),
                    paid: cellAmount(paid, currency, { tone: 'positive' }),
                    remaining: cellAmount(rem, currency, { tone: rem > 0.01 ? 'warning' : 'muted' }),
                    status: cellText(st, { tone: st === 'مدفوعة' ? 'positive' : st === 'جزئية' ? 'warning' : 'negative' }),
                },
            });
        }

        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'id', label: 'رقم الفاتورة' },
                { key: 'date', label: 'التاريخ' },
                { key: 'customer', label: 'العميل' },
                { key: 'warehouse', label: 'المستودع' },
                { key: 'method', label: 'وسيلة الدفع' },
                { key: 'discount', label: 'الخصم', align: 'left' },
                { key: 'tax', label: 'الضريبة', align: 'left' },
                { key: 'total', label: 'الإجمالي', align: 'left' },
                { key: 'paid', label: 'المدفوع', align: 'left' },
                { key: 'remaining', label: 'المتبقي', align: 'left' },
                { key: 'status', label: 'الحالة' },
            ],
            rows,
            totalsRow: {
                id: cellText('الإجمالي'),
                date: cellText(`${formatArabicNumber(rows.length)} فاتورة`),
                customer: cellText(''),
                warehouse: cellText(''),
                method: cellText(''),
                discount: cellAmount(totalDisc, currency),
                tax: cellAmount(totalTax, currency),
                total: cellAmount(totalGross, currency),
                paid: cellAmount(totalPaid, currency),
                remaining: cellAmount(totalRem, currency),
                status: cellText(''),
            },
            kpis: [
                { label: 'عدد فواتير المبيعات', value: formatArabicNumber(rows.length) },
                { label: 'إجمالي المبيعات', value: `${formatArabicAmount(totalGross)} ${currency}`, tone: 'info' },
                { label: 'إجمالي التحصيل', value: `${formatArabicAmount(totalPaid)} ${currency}`, tone: 'positive' },
                { label: 'المتبقي للتحصيل', value: `${formatArabicAmount(totalRem)} ${currency}`, tone: totalRem > 0 ? 'warning' : 'positive' },
            ],
        };
    }

    if (reportId === 'sal_by_dimension') {
        const byItem = new Map<string, { name: string; sku: string; category: string; qty: number; netSales: number; invoices: Set<string> }>();
        let grandQty = 0;
        let grandNet = 0;

        for (const inv of ctx.salesInvoices) {
            if (!inDateRange(inv.date, filters.dateFrom, filters.dateTo)) continue;
            if (filters.warehouseId !== 'all' && inv.warehouseId !== filters.warehouseId) continue;
            if (filters.customerId !== 'all' && inv.customerId !== filters.customerId) continue;
            if (filters.paymentMethod !== 'all' && (inv.paymentMethod || 'نقدي') !== filters.paymentMethod) continue;

            for (const line of inv.items) {
                if (filters.itemId !== 'all' && line.itemId !== filters.itemId) continue;
                const it = itemMap.get(line.itemId);
                if (filters.category !== 'all' && (it?.category || '') !== filters.category) continue;
                const lineDiscPct = Math.min(100, Math.max(0, Number(line.discountPercent) || 0));
                const netLine = round2(line.quantity * line.unitPrice * (1 - lineDiscPct / 100));
                if (!matchesSearch(filters.searchQuery, [it?.name, it?.sku, it?.category, inv.id])) continue;

                const cur = byItem.get(line.itemId) || {
                    name: it?.name || line.itemId,
                    sku: it?.sku || '',
                    category: it?.category || 'عام',
                    qty: 0,
                    netSales: 0,
                    invoices: new Set<string>(),
                };
                cur.qty += getLineBaseQuantity(line);
                cur.netSales = round2(cur.netSales + netLine);
                cur.invoices.add(inv.id);
                byItem.set(line.itemId, cur);

                grandQty += getLineBaseQuantity(line);
                grandNet = round2(grandNet + netLine);
            }
        }

        const rows: ReportRow[] = Array.from(byItem.entries()).map(([itemId, d]) => ({
            id: itemId,
            cells: {
                sku: cellCode(d.sku, { drilldown: { kind: 'page', page: 'items' } }),
                name: cellText(d.name),
                category: cellText(d.category, { tone: 'muted' }),
                invoices: cellNumber(d.invoices.size),
                qty: cellNumber(d.qty),
                avgPrice: cellAmount(d.qty > 0 ? round2(d.netSales / d.qty) : 0, currency),
                netSales: cellAmount(d.netSales, currency, { tone: 'positive' }),
                share: cellPercent(grandNet > 0 ? (d.netSales / grandNet) * 100 : 0, 1),
            },
        }));

        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'sku', label: 'SKU' },
                { key: 'name', label: 'الصنف' },
                { key: 'category', label: 'التصنيف' },
                { key: 'invoices', label: 'الفواتير', align: 'center' },
                { key: 'qty', label: 'الكمية المباعة', align: 'center' },
                { key: 'avgPrice', label: 'متوسط السعر', align: 'left' },
                { key: 'netSales', label: 'صافي المبيعات', align: 'left' },
                { key: 'share', label: 'الحصة', align: 'center' },
            ],
            rows,
            totalsRow: {
                sku: cellText('الإجمالي'),
                name: cellText(`${formatArabicNumber(rows.length)} صنف`),
                category: cellText(''),
                invoices: cellText(''),
                qty: cellNumber(grandQty),
                avgPrice: cellText(''),
                netSales: cellAmount(grandNet, currency),
                share: cellPercent(rows.length > 0 ? 100 : 0, 0),
            },
            kpis: [
                { label: 'الأصناف المباعة', value: formatArabicNumber(rows.length) },
                { label: 'إجمالي الوحدات المباعة', value: formatArabicNumber(grandQty) },
                { label: 'صافي قيمة المبيعات', value: `${formatArabicAmount(grandNet)} ${currency}`, tone: 'positive' },
                { label: 'ملاحظة الهيكل', value: 'لا توجد مرتجعات أو مندوبون منفصلون بالنظام' },
            ],
        };
    }

    if (reportId === 'sal_customer_aging') {
        const custBalances = computeCustomerBalances(ctx.customers, ctx.salesInvoices, ctx.vouchers);
        const rows: ReportRow[] = [];
        let sum0_30 = 0, sum31_60 = 0, sum61_90 = 0, sumOver90 = 0, sumTotal = 0;

        for (const cus of ctx.customers) {
            if (filters.customerId !== 'all' && cus.id !== filters.customerId) continue;
            if (!matchesSearch(filters.searchQuery, [cus.name, cus.phone, cus.taxNumber, cus.category])) continue;

            const openInvoices = ctx.salesInvoices.filter(inv => {
                if (inv.customerId !== cus.id) return false;
                if (!inDateRange(inv.date, filters.dateFrom, filters.dateTo)) return false;
                const paid = round2(Math.min(inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0), inv.total));
                return inv.total - paid > 0.01;
            });

            let b0_30 = 0, b31_60 = 0, b61_90 = 0, bOver90 = 0, overdueCount = 0;
            const terms = Number(cus.paymentTermsDays ?? 30);

            for (const inv of openInvoices) {
                const paid = round2(Math.min(inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0), inv.total));
                const rem = round2(Math.max(0, inv.total - paid));
                const age = Math.max(0, daysBetweenIso(inv.date, todayIso));
                if (age > terms) overdueCount += 1;
                if (age <= 30) b0_30 = round2(b0_30 + rem);
                else if (age <= 60) b31_60 = round2(b31_60 + rem);
                else if (age <= 90) b61_90 = round2(b61_90 + rem);
                else bOver90 = round2(bOver90 + rem);
            }

            const summary = custBalances.get(cus.id);
            const netBal = round2(summary?.netBalance ?? 0);
            if (!inAmountRange(Math.abs(netBal), filters)) continue;

            const creditLimit = Number(cus.creditLimit ?? 0);
            const overLimit = creditLimit > 0 && netBal > creditLimit;

            sum0_30 = round2(sum0_30 + b0_30);
            sum31_60 = round2(sum31_60 + b31_60);
            sum61_90 = round2(sum61_90 + b61_90);
            sumOver90 = round2(sumOver90 + bOver90);
            sumTotal = round2(sumTotal + netBal);

            rows.push({
                id: cus.id,
                cells: {
                    customer: cellText(cus.name, { drilldown: { kind: 'page', page: 'sales' } }),
                    terms: cellNumber(terms, 0, { suffix: 'يوم' }),
                    b0_30: cellAmount(b0_30, undefined, { zeroAsDash: true }),
                    b31_60: cellAmount(b31_60, undefined, { zeroAsDash: true, tone: 'warning' }),
                    b61_90: cellAmount(b61_90, undefined, { zeroAsDash: true, tone: 'warning' }),
                    bOver90: cellAmount(bOver90, undefined, { zeroAsDash: true, tone: 'negative' }),
                    netBalance: cellAmount(netBal, currency, { tone: netBal > 0 ? 'info' : 'positive' }),
                    creditLimit: creditLimit > 0 ? cellAmount(creditLimit, currency) : cellText('غير محدد', { tone: 'muted' }),
                    creditState: cellText(
                        overLimit
                            ? `متجاوز (${formatArabicAmount(netBal - creditLimit)})`
                            : overdueCount > 0
                            ? `${formatArabicNumber(overdueCount)} فاتورة متأخرة`
                            : 'ضمن الحد',
                        { tone: overLimit ? 'negative' : overdueCount > 0 ? 'warning' : 'positive' }
                    ),
                },
            });
        }

        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'customer', label: 'العميل' },
                { key: 'terms', label: 'فترة السماح', align: 'center' },
                { key: 'b0_30', label: '٠-٣٠ يوم', align: 'left' },
                { key: 'b31_60', label: '٣١-٦٠ يوم', align: 'left' },
                { key: 'b61_90', label: '٦١-٩٠ يوم', align: 'left' },
                { key: 'bOver90', label: '+٩٠ يوم', align: 'left' },
                { key: 'netBalance', label: 'صافي الذمة', align: 'left' },
                { key: 'creditLimit', label: 'حد الائتمان', align: 'left' },
                { key: 'creditState', label: 'الائتمان والتأخير' },
            ],
            rows,
            totalsRow: {
                customer: cellText('الإجمالي'),
                terms: cellText(''),
                b0_30: cellAmount(sum0_30, currency),
                b31_60: cellAmount(sum31_60, currency),
                b61_90: cellAmount(sum61_90, currency),
                bOver90: cellAmount(sumOver90, currency),
                netBalance: cellAmount(sumTotal, currency),
                creditLimit: cellText(''),
                creditState: cellText(''),
            },
            kpis: [
                { label: 'إجمالي ذمم العملاء الصافية', value: `${formatArabicAmount(sumTotal)} ${currency}`, tone: 'info' },
                { label: 'مستحقات ٠-٣٠ يوماً', value: `${formatArabicAmount(sum0_30)} ${currency}` },
                { label: 'مستحقات ٣١-٩٠ يوماً', value: `${formatArabicAmount(round2(sum31_60 + sum61_90))} ${currency}`, tone: 'warning' },
                { label: 'متأخرات +٩٠ يوماً', value: `${formatArabicAmount(sumOver90)} ${currency}`, tone: sumOver90 > 0 ? 'negative' : 'positive' },
            ],
        };
    }

    if (reportId === 'sal_profitability') {
        if (!canViewCosts) {
            return {
                reportId,
                generatedAtIso,
                columns: [],
                rows: [],
                kpis: [],
                notices: ['هذا التقرير يتطلب صلاحية الاطلاع على تكاليف الأصناف (view_item_costs).'],
                emptyReason: 'غير مصرح لهذا الدور بالاطلاع على تكاليف الشراء وهوامش الربح.',
            };
        }

        const rowsMap = new Map<string, { name: string; sku: string; qty: number; netRevenue: number; cogs: number }>();
        let grandRev = 0, grandCogs = 0, grandQty = 0;

        for (const inv of ctx.salesInvoices) {
            if (!inDateRange(inv.date, filters.dateFrom, filters.dateTo)) continue;
            if (filters.warehouseId !== 'all' && inv.warehouseId !== filters.warehouseId) continue;
            if (filters.customerId !== 'all' && inv.customerId !== filters.customerId) continue;

            const invNetItemsSum = inv.items.reduce((s, l) => {
                const dp = Math.min(100, Math.max(0, Number(l.discountPercent) || 0));
                return s + l.quantity * l.unitPrice * (1 - dp / 100);
            }, 0);
            const invDiscRatio =
                invNetItemsSum > 0 && (inv.discount ?? 0) > 0
                    ? Math.max(0, 1 - (inv.discount ?? 0) / invNetItemsSum)
                    : 1;

            for (const line of inv.items) {
                if (filters.itemId !== 'all' && line.itemId !== filters.itemId) continue;
                const it = itemMap.get(line.itemId);
                if (filters.category !== 'all' && (it?.category || '') !== filters.category) continue;
                const discPct = Math.min(100, Math.max(0, Number(line.discountPercent) || 0));
                const netLineRev = round2(line.quantity * line.unitPrice * (1 - discPct / 100) * invDiscRatio);
                const unitCost = Number(it?.purchasePrice ?? 0);
                const lineCogs = round2(getLineBaseQuantity(line) * unitCost);
                if (!matchesSearch(filters.searchQuery, [it?.name, it?.sku, inv.id])) continue;

                const cur = rowsMap.get(line.itemId) || {
                    name: it?.name || line.itemId,
                    sku: it?.sku || '',
                    qty: 0,
                    netRevenue: 0,
                    cogs: 0,
                };
                cur.qty += getLineBaseQuantity(line);
                cur.netRevenue = round2(cur.netRevenue + netLineRev);
                cur.cogs = round2(cur.cogs + lineCogs);
                rowsMap.set(line.itemId, cur);

                grandQty += getLineBaseQuantity(line);
                grandRev = round2(grandRev + netLineRev);
                grandCogs = round2(grandCogs + lineCogs);
            }
        }

        const rows: ReportRow[] = Array.from(rowsMap.entries()).map(([itemId, d]) => {
            const profit = round2(d.netRevenue - d.cogs);
            const margin = d.netRevenue > 0 ? (profit / d.netRevenue) * 100 : 0;
            return {
                id: itemId,
                cells: {
                    sku: cellCode(d.sku, { drilldown: { kind: 'page', page: 'items' } }),
                    name: cellText(d.name),
                    qty: cellNumber(d.qty),
                    netRevenue: cellAmount(d.netRevenue, currency),
                    cogs: cellAmount(d.cogs, currency, { tone: 'warning' }),
                    profit: cellAmount(profit, currency, { tone: profit >= 0 ? 'positive' : 'negative' }),
                    margin: cellPercent(margin, 1, { tone: profit >= 0 ? 'positive' : 'negative' }),
                },
            };
        });

        const grandProfit = round2(grandRev - grandCogs);
        const grandMargin = grandRev > 0 ? (grandProfit / grandRev) * 100 : 0;

        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'sku', label: 'SKU' },
                { key: 'name', label: 'الصنف' },
                { key: 'qty', label: 'الكمية المباعة', align: 'center' },
                { key: 'netRevenue', label: 'صافي المبيعات (بدون ضريبة)', align: 'left' },
                { key: 'cogs', label: 'تكلفة البضاعة', align: 'left' },
                { key: 'profit', label: 'مجمل الربح', align: 'left' },
                { key: 'margin', label: 'هامش الربح', align: 'center' },
            ],
            rows,
            totalsRow: {
                sku: cellText('الإجمالي'),
                name: cellText(`${formatArabicNumber(rows.length)} صنف`),
                qty: cellNumber(grandQty),
                netRevenue: cellAmount(grandRev, currency),
                cogs: cellAmount(grandCogs, currency),
                profit: cellAmount(grandProfit, currency),
                margin: cellPercent(grandMargin, 1),
            },
            kpis: [
                { label: 'صافي المبيعات', value: `${formatArabicAmount(grandRev)} ${currency}`, tone: 'info' },
                { label: 'تكلفة المبيعات', value: `${formatArabicAmount(grandCogs)} ${currency}`, tone: 'warning' },
                { label: 'مجمل الربح', value: `${formatArabicAmount(grandProfit)} ${currency}`, tone: grandProfit >= 0 ? 'positive' : 'negative' },
                { label: 'متوسط هامش الربح', value: formatArabicPercent(grandMargin, 1), tone: 'positive' },
            ],
        };
    }

    if (reportId === 'sal_collections') {
        const voucherApplied = computeVoucherAppliedByInvoice(ctx.vouchers);
        const rows: ReportRow[] = [];
        let totalInvoiced = 0, totalDirect = 0, totalViaVoucher = 0, totalUnlinkedAdvances = 0;

        for (const inv of ctx.salesInvoices) {
            if (!inDateRange(inv.date, filters.dateFrom, filters.dateTo)) continue;
            if (filters.customerId !== 'all' && inv.customerId !== filters.customerId) continue;
            if (filters.paymentMethod !== 'all' && (inv.paymentMethod || 'نقدي') !== filters.paymentMethod) continue;

            const custName = customerMap.get(inv.customerId)?.name || 'عميل';
            if (!matchesSearch(filters.searchQuery, [inv.id, custName])) continue;

            const paidOnInv = round2(Math.min(inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0), inv.total));
            const viaVoucher = round2(voucherApplied.get(inv.id) || 0);
            const directAtInvoice = round2(Math.max(0, paidOnInv - viaVoucher));
            const remaining = round2(Math.max(0, inv.total - paidOnInv));

            totalInvoiced = round2(totalInvoiced + inv.total);
            totalDirect = round2(totalDirect + directAtInvoice);
            totalViaVoucher = round2(totalViaVoucher + viaVoucher);

            rows.push({
                id: inv.id,
                cells: {
                    ref: cellCode(inv.id, { drilldown: { kind: 'sales_invoice', invoiceId: inv.id } }),
                    date: cellDate(inv.date),
                    party: cellText(custName),
                    kind: cellText('فاتورة مبيعات'),
                    invTotal: cellAmount(inv.total, currency),
                    directCollected: cellAmount(directAtInvoice, currency),
                    voucherCollected: cellAmount(viaVoucher, currency, { tone: 'positive' }),
                    remaining: cellAmount(remaining, currency, { tone: remaining > 0.01 ? 'warning' : 'muted' }),
                },
            });
        }

        for (const v of ctx.vouchers) {
            if (!v.customerId || v.linkedInvoiceId) continue;
            if (!inDateRange(v.date, filters.dateFrom, filters.dateTo)) continue;
            if (filters.customerId !== 'all' && v.customerId !== filters.customerId) continue;
            if (v.type !== 'دفعة عميل' && v.type !== 'قبض نقدي' && v.type !== 'قبض شيك') continue;
            const settled = v.type === 'قبض شيك' ? getCheckSettled(v) : round2(v.amount);
            if (settled <= 0) continue;
            const custName = customerMap.get(v.customerId)?.name || v.partyName || 'عميل';
            if (!matchesSearch(filters.searchQuery, [v.voucherNumber, custName, v.notes])) continue;

            totalUnlinkedAdvances = round2(totalUnlinkedAdvances + settled);
            rows.push({
                id: `adv_${v.id}`,
                cells: {
                    ref: cellCode(v.voucherNumber, { drilldown: { kind: 'page', page: 'vouchers' } }),
                    date: cellDate(v.date),
                    party: cellText(custName),
                    kind: cellText(`${v.type} (على الحساب)`, { tone: 'info' }),
                    invTotal: cellAmount(0, undefined, { zeroAsDash: true }),
                    directCollected: cellAmount(0, undefined, { zeroAsDash: true }),
                    voucherCollected: cellAmount(settled, currency, { tone: 'positive' }),
                    remaining: cellText('دفعة مقدمة غير مربوطة', { tone: 'info' }),
                },
            });
        }

        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'ref', label: 'المستند' },
                { key: 'date', label: 'التاريخ' },
                { key: 'party', label: 'العميل' },
                { key: 'kind', label: 'النوع' },
                { key: 'invTotal', label: 'قيمة الفاتورة', align: 'left' },
                { key: 'directCollected', label: 'تحصيل مباشر', align: 'left' },
                { key: 'voucherCollected', label: 'تحصيل بسندات/شيكات', align: 'left' },
                { key: 'remaining', label: 'المتبقي / الملاحظة', align: 'left' },
            ],
            rows,
            kpis: [
                { label: 'إجمالي الفواتير', value: `${formatArabicAmount(totalInvoiced)} ${currency}` },
                { label: 'تحصيل مباشر بالفاتورة', value: `${formatArabicAmount(totalDirect)} ${currency}`, tone: 'info' },
                { label: 'تحصيل بسندات وشيكات مربوطة', value: `${formatArabicAmount(totalViaVoucher)} ${currency}`, tone: 'positive' },
                { label: 'دفعات مقدمة غير مربوطة', value: `${formatArabicAmount(totalUnlinkedAdvances)} ${currency}`, tone: 'warning' },
            ],
        };
    }

    // =========================================================================
    // 3. PURCHASES & SUPPLIERS REPORTS
    // =========================================================================
    if (reportId === 'pur_invoices') {
        const filtered = ctx.purchaseInvoices.filter(inv => {
            if (!inDateRange(inv.date, filters.dateFrom, filters.dateTo)) return false;
            if (filters.warehouseId !== 'all' && inv.warehouseId !== filters.warehouseId) return false;
            if (filters.supplierId !== 'all' && inv.supplierId !== filters.supplierId) return false;
            if (filters.paymentMethod !== 'all' && (inv.paymentMethod || 'نقدي') !== filters.paymentMethod) return false;
            const paid = round2(Math.min(inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0), inv.total));
            const st = inv.status || (paid >= inv.total - 0.01 ? 'مدفوعة' : paid > 0.01 ? 'جزئية' : 'آجلة');
            if (filters.invoiceStatus !== 'all' && st !== filters.invoiceStatus) return false;
            if (!inAmountRange(inv.total, filters)) return false;
            const supName = supplierMap.get(inv.supplierId)?.name || '';
            return matchesSearch(filters.searchQuery, [inv.id, supName, inv.notes]);
        });

        let totalGross = 0, totalPaid = 0, totalRem = 0, totalTax = 0, totalExp = 0;
        const rows: ReportRow[] = [];

        if (filters.viewMode === 'summary') {
            const buckets = new Map<string, { count: number; total: number; tax: number; exp: number; paid: number; rem: number }>();
            for (const inv of filtered) {
                const key = getPeriodBucket(inv.date, filters.groupingPeriod);
                const paid = round2(Math.min(inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0), inv.total));
                const rem = round2(Math.max(0, inv.total - paid));
                const tax = round2(inv.taxAmount ?? 0);
                const exp = round2(inv.expensesTotal ?? 0);
                const b = buckets.get(key) || { count: 0, total: 0, tax: 0, exp: 0, paid: 0, rem: 0 };
                b.count += 1;
                b.total = round2(b.total + inv.total);
                b.tax = round2(b.tax + tax);
                b.exp = round2(b.exp + exp);
                b.paid = round2(b.paid + paid);
                b.rem = round2(b.rem + rem);
                buckets.set(key, b);
                totalGross = round2(totalGross + inv.total);
                totalPaid = round2(totalPaid + paid);
                totalRem = round2(totalRem + rem);
                totalTax = round2(totalTax + tax);
                totalExp = round2(totalExp + exp);
            }

            for (const [period, stat] of Array.from(buckets.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
                rows.push({
                    id: period,
                    cells: {
                        period: cellCode(period),
                        count: cellNumber(stat.count),
                        expenses: cellAmount(stat.exp, currency),
                        tax: cellAmount(stat.tax, currency),
                        total: cellAmount(stat.total, currency, { tone: 'info' }),
                        paid: cellAmount(stat.paid, currency, { tone: 'positive' }),
                        remaining: cellAmount(stat.rem, currency, { tone: stat.rem > 0 ? 'warning' : 'muted' }),
                    },
                });
            }

            return {
                reportId,
                generatedAtIso,
                columns: [
                    { key: 'period', label: 'الفترة الزمنية' },
                    { key: 'count', label: 'عدد الفواتير', align: 'center' },
                    { key: 'expenses', label: 'مصاريف التوريد', align: 'left' },
                    { key: 'tax', label: 'ضريبة المدخلات', align: 'left' },
                    { key: 'total', label: 'إجمالي المشتريات', align: 'left' },
                    { key: 'paid', label: 'المسدد', align: 'left' },
                    { key: 'remaining', label: 'المتبقي', align: 'left' },
                ],
                rows,
                totalsRow: {
                    period: cellText('الإجمالي'),
                    count: cellNumber(filtered.length),
                    expenses: cellAmount(totalExp, currency),
                    tax: cellAmount(totalTax, currency),
                    total: cellAmount(totalGross, currency),
                    paid: cellAmount(totalPaid, currency),
                    remaining: cellAmount(totalRem, currency),
                },
                kpis: [
                    { label: 'فواتير المشتريات', value: formatArabicNumber(filtered.length) },
                    { label: 'إجمالي المشتريات', value: `${formatArabicAmount(totalGross)} ${currency}`, tone: 'info' },
                    { label: 'المسدد للموردين', value: `${formatArabicAmount(totalPaid)} ${currency}`, tone: 'positive' },
                    { label: 'مستحق للموردين', value: `${formatArabicAmount(totalRem)} ${currency}`, tone: totalRem > 0 ? 'warning' : 'positive' },
                ],
            };
        }

        for (const inv of filtered) {
            const paid = round2(Math.min(inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0), inv.total));
            const rem = round2(Math.max(0, inv.total - paid));
            const st = inv.status || (rem <= 0.01 ? 'مدفوعة' : paid > 0.01 ? 'جزئية' : 'آجلة');
            const tax = round2(inv.taxAmount ?? 0);
            const exp = round2(inv.expensesTotal ?? 0);
            totalGross = round2(totalGross + inv.total);
            totalPaid = round2(totalPaid + paid);
            totalRem = round2(totalRem + rem);
            totalTax = round2(totalTax + tax);
            totalExp = round2(totalExp + exp);

            rows.push({
                id: inv.id,
                cells: {
                    id: cellCode(inv.id, { drilldown: { kind: 'purchase_invoice', invoiceId: inv.id } }),
                    date: cellDate(inv.date),
                    supplier: cellText(supplierMap.get(inv.supplierId)?.name || 'مورد غير معروف'),
                    warehouse: cellText(warehouseMap.get(inv.warehouseId || '')?.name || '—'),
                    method: cellText(inv.paymentMethod || 'نقدي', { tone: 'muted' }),
                    expenses: cellAmount(exp, undefined, { zeroAsDash: true }),
                    tax: cellAmount(tax, undefined, { zeroAsDash: true }),
                    total: cellAmount(inv.total, currency, { tone: 'info' }),
                    paid: cellAmount(paid, currency, { tone: 'positive' }),
                    remaining: cellAmount(rem, currency, { tone: rem > 0.01 ? 'warning' : 'muted' }),
                    status: cellText(st, { tone: st === 'مدفوعة' ? 'positive' : st === 'جزئية' ? 'warning' : 'negative' }),
                },
            });
        }

        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'id', label: 'رقم الفاتورة' },
                { key: 'date', label: 'التاريخ' },
                { key: 'supplier', label: 'المورد' },
                { key: 'warehouse', label: 'المستودع' },
                { key: 'method', label: 'وسيلة الدفع' },
                { key: 'expenses', label: 'مصاريف التوريد', align: 'left' },
                { key: 'tax', label: 'الضريبة', align: 'left' },
                { key: 'total', label: 'الإجمالي', align: 'left' },
                { key: 'paid', label: 'المدفوع', align: 'left' },
                { key: 'remaining', label: 'المتبقي', align: 'left' },
                { key: 'status', label: 'الحالة' },
            ],
            rows,
            totalsRow: {
                id: cellText('الإجمالي'),
                date: cellText(`${formatArabicNumber(rows.length)} فاتورة`),
                supplier: cellText(''),
                warehouse: cellText(''),
                method: cellText(''),
                expenses: cellAmount(totalExp, currency),
                tax: cellAmount(totalTax, currency),
                total: cellAmount(totalGross, currency),
                paid: cellAmount(totalPaid, currency),
                remaining: cellAmount(totalRem, currency),
                status: cellText(''),
            },
            kpis: [
                { label: 'عدد فواتير الشراء', value: formatArabicNumber(rows.length) },
                { label: 'إجمالي المشتريات', value: `${formatArabicAmount(totalGross)} ${currency}`, tone: 'info' },
                { label: 'إجمالي المسدد', value: `${formatArabicAmount(totalPaid)} ${currency}`, tone: 'positive' },
                { label: 'المتبقي للموردين', value: `${formatArabicAmount(totalRem)} ${currency}`, tone: totalRem > 0 ? 'warning' : 'positive' },
            ],
            notices: ['لا توجد وحدة منفصلة لأوامر الشراء أو إشعارات الاستلام المبدئية بالنظام الحالي؛ تُعالج التوريدات عبر فواتير المشتريات وأذون الإضافة.'],
        };
    }

    if (reportId === 'pur_by_dimension') {
        const bySupItem = new Map<string, { supName: string; itemName: string; sku: string; whName: string; qty: number; netCost: number; count: number }>();
        let grandQty = 0, grandNet = 0;

        for (const inv of ctx.purchaseInvoices) {
            if (!inDateRange(inv.date, filters.dateFrom, filters.dateTo)) continue;
            if (filters.warehouseId !== 'all' && inv.warehouseId !== filters.warehouseId) continue;
            if (filters.supplierId !== 'all' && inv.supplierId !== filters.supplierId) continue;
            if (filters.paymentMethod !== 'all' && (inv.paymentMethod || 'نقدي') !== filters.paymentMethod) continue;

            const supName = supplierMap.get(inv.supplierId)?.name || 'مورد';
            const whName = warehouseMap.get(inv.warehouseId || '')?.name || '—';

            for (const line of inv.items) {
                if (filters.itemId !== 'all' && line.itemId !== filters.itemId) continue;
                const it = itemMap.get(line.itemId);
                if (filters.category !== 'all' && (it?.category || '') !== filters.category) continue;
                if (!matchesSearch(filters.searchQuery, [supName, it?.name, it?.sku, whName, inv.id])) continue;

                const discPct = Math.min(100, Math.max(0, Number(line.discountPercent) || 0));
                const net = round2(line.quantity * line.unitPrice * (1 - discPct / 100));
                const key = `${inv.supplierId}__${line.itemId}`;
                const cur = bySupItem.get(key) || {
                    supName,
                    itemName: it?.name || line.itemId,
                    sku: it?.sku || '',
                    whName,
                    qty: 0,
                    netCost: 0,
                    count: 0,
                };
                cur.qty += getLineBaseQuantity(line);
                cur.netCost = round2(cur.netCost + net);
                cur.count += 1;
                bySupItem.set(key, cur);

                grandQty += getLineBaseQuantity(line);
                grandNet = round2(grandNet + net);
            }
        }

        const rows: ReportRow[] = Array.from(bySupItem.entries()).map(([key, d]) => ({
            id: key,
            cells: {
                supplier: cellText(d.supName),
                sku: cellCode(d.sku),
                item: cellText(d.itemName),
                warehouse: cellText(d.whName, { tone: 'muted' }),
                count: cellNumber(d.count),
                qty: cellNumber(d.qty),
                avgCost: cellAmount(d.qty > 0 ? round2(d.netCost / d.qty) : 0, currency),
                netCost: cellAmount(d.netCost, currency, { tone: 'info' }),
            },
        }));

        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'supplier', label: 'المورد' },
                { key: 'sku', label: 'SKU' },
                { key: 'item', label: 'الصنف' },
                { key: 'warehouse', label: 'المستودع' },
                { key: 'count', label: 'مرات التوريد', align: 'center' },
                { key: 'qty', label: 'إجمالي الكمية', align: 'center' },
                { key: 'avgCost', label: 'متوسط سعر الشراء', align: 'left' },
                { key: 'netCost', label: 'صافي قيمة التوريد', align: 'left' },
            ],
            rows,
            totalsRow: {
                supplier: cellText('الإجمالي'),
                sku: cellText(''),
                item: cellText(`${formatArabicNumber(rows.length)} سجل`),
                warehouse: cellText(''),
                count: cellText(''),
                qty: cellNumber(grandQty),
                avgCost: cellText(''),
                netCost: cellAmount(grandNet, currency),
            },
            kpis: [
                { label: 'عدد بنود التوريد المجمعة', value: formatArabicNumber(rows.length) },
                { label: 'إجمالي الوحدات المشتراة', value: formatArabicNumber(grandQty) },
                { label: 'صافي قيمة المشتريات', value: `${formatArabicAmount(grandNet)} ${currency}`, tone: 'info' },
            ],
        };
    }

    if (reportId === 'pur_supplier_aging') {
        const supBalances = computeSupplierBalances(ctx.suppliers, ctx.purchaseInvoices, ctx.vouchers);
        const rows: ReportRow[] = [];
        let sum0_30 = 0, sum31_60 = 0, sum61_90 = 0, sumOver90 = 0, sumTotal = 0;

        for (const sup of ctx.suppliers) {
            if (filters.supplierId !== 'all' && sup.id !== filters.supplierId) continue;
            if (!matchesSearch(filters.searchQuery, [sup.name, sup.phone, sup.taxNumber])) continue;

            const openInvoices = ctx.purchaseInvoices.filter(inv => {
                if (inv.supplierId !== sup.id) return false;
                if (!inDateRange(inv.date, filters.dateFrom, filters.dateTo)) return false;
                const paid = round2(Math.min(inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0), inv.total));
                return inv.total - paid > 0.01;
            });

            let b0_30 = 0, b31_60 = 0, b61_90 = 0, bOver90 = 0, overdueCount = 0;
            const terms = Number(sup.paymentTermsDays ?? 30);

            for (const inv of openInvoices) {
                const paid = round2(Math.min(inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0), inv.total));
                const rem = round2(Math.max(0, inv.total - paid));
                const age = Math.max(0, daysBetweenIso(inv.date, todayIso));
                if (age > terms) overdueCount += 1;
                if (age <= 30) b0_30 = round2(b0_30 + rem);
                else if (age <= 60) b31_60 = round2(b31_60 + rem);
                else if (age <= 90) b61_90 = round2(b61_90 + rem);
                else bOver90 = round2(bOver90 + rem);
            }

            const netBal = round2(supBalances.get(sup.id)?.netBalance ?? 0);
            if (!inAmountRange(Math.abs(netBal), filters)) continue;

            sum0_30 = round2(sum0_30 + b0_30);
            sum31_60 = round2(sum31_60 + b31_60);
            sum61_90 = round2(sum61_90 + b61_90);
            sumOver90 = round2(sumOver90 + bOver90);
            sumTotal = round2(sumTotal + netBal);

            rows.push({
                id: sup.id,
                cells: {
                    supplier: cellText(sup.name, { drilldown: { kind: 'page', page: 'purchases' } }),
                    terms: cellNumber(terms, 0, { suffix: 'يوم' }),
                    b0_30: cellAmount(b0_30, undefined, { zeroAsDash: true }),
                    b31_60: cellAmount(b31_60, undefined, { zeroAsDash: true, tone: 'warning' }),
                    b61_90: cellAmount(b61_90, undefined, { zeroAsDash: true, tone: 'warning' }),
                    bOver90: cellAmount(bOver90, undefined, { zeroAsDash: true, tone: 'negative' }),
                    netBalance: cellAmount(netBal, currency, { tone: netBal > 0 ? 'warning' : 'positive' }),
                    state: cellText(overdueCount > 0 ? `${formatArabicNumber(overdueCount)} متأخرة` : 'منتظم', {
                        tone: overdueCount > 0 ? 'warning' : 'positive',
                    }),
                },
            });
        }

        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'supplier', label: 'المورد' },
                { key: 'terms', label: 'فترة السداد', align: 'center' },
                { key: 'b0_30', label: '٠-٣٠ يوم', align: 'left' },
                { key: 'b31_60', label: '٣١-٦٠ يوم', align: 'left' },
                { key: 'b61_90', label: '٦١-٩٠ يوم', align: 'left' },
                { key: 'bOver90', label: '+٩٠ يوم', align: 'left' },
                { key: 'netBalance', label: 'صافي المستحق للمورد', align: 'left' },
                { key: 'state', label: 'الالتزام' },
            ],
            rows,
            totalsRow: {
                supplier: cellText('الإجمالي'),
                terms: cellText(''),
                b0_30: cellAmount(sum0_30, currency),
                b31_60: cellAmount(sum31_60, currency),
                b61_90: cellAmount(sum61_90, currency),
                bOver90: cellAmount(sumOver90, currency),
                netBalance: cellAmount(sumTotal, currency),
                state: cellText(''),
            },
            kpis: [
                { label: 'إجمالي مستحقات الموردين', value: `${formatArabicAmount(sumTotal)} ${currency}`, tone: 'warning' },
                { label: 'مستحق خلال ٣٠ يوماً', value: `${formatArabicAmount(sum0_30)} ${currency}` },
                { label: 'متأخرات ٣١-٩٠ يوماً', value: `${formatArabicAmount(round2(sum31_60 + sum61_90))} ${currency}`, tone: 'warning' },
                { label: 'متأخرات +٩٠ يوماً', value: `${formatArabicAmount(sumOver90)} ${currency}`, tone: sumOver90 > 0 ? 'negative' : 'positive' },
            ],
        };
    }

    if (reportId === 'pur_price_variance') {
        if (!canViewCosts) {
            return {
                reportId,
                generatedAtIso,
                columns: [],
                rows: [],
                kpis: [],
                emptyReason: 'يتطلب هذا التقرير صلاحية الاطلاع على أسعار الشراء والتكاليف.',
            };
        }

        const rows: ReportRow[] = [];
        let varianceCount = 0;

        for (const inv of ctx.purchaseInvoices) {
            if (!inDateRange(inv.date, filters.dateFrom, filters.dateTo)) continue;
            if (filters.supplierId !== 'all' && inv.supplierId !== filters.supplierId) continue;
            const supName = supplierMap.get(inv.supplierId)?.name || 'مورد';

            inv.items.forEach((line, idx) => {
                if (filters.itemId !== 'all' && line.itemId !== filters.itemId) return;
                const it = itemMap.get(line.itemId);
                if (!it) return;
                if (filters.category !== 'all' && it.category !== filters.category) return;
                if (!matchesSearch(filters.searchQuery, [inv.id, supName, it.name, it.sku])) return;

                const refCost = round2(it.purchasePrice);
                const actualPrice = round2(getLineBaseUnitPrice(line));
                const diff = round2(actualPrice - refCost);
                const pct = refCost > 0 ? (diff / refCost) * 100 : 0;
                if (Math.abs(diff) > 0.01) varianceCount += 1;

                rows.push({
                    id: `${inv.id}_${idx}`,
                    cells: {
                        date: cellDate(inv.date),
                        invId: cellCode(inv.id, { drilldown: { kind: 'purchase_invoice', invoiceId: inv.id } }),
                        supplier: cellText(supName),
                        item: cellText(it.name),
                        qty: cellNumber(getLineBaseQuantity(line)),
                        refCost: cellAmount(refCost, currency),
                        actualPrice: cellAmount(actualPrice, currency),
                        diff: cellAmount(diff, currency, { tone: diff > 0.01 ? 'negative' : diff < -0.01 ? 'positive' : 'muted' }),
                        pct: cellPercent(pct, 1, { tone: diff > 0.01 ? 'negative' : diff < -0.01 ? 'positive' : 'muted' }),
                    },
                });
            });
        }

        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'date', label: 'التاريخ' },
                { key: 'invId', label: 'الفاتورة' },
                { key: 'supplier', label: 'المورد' },
                { key: 'item', label: 'الصنف' },
                { key: 'qty', label: 'الكمية', align: 'center' },
                { key: 'refCost', label: 'التكلفة القياسية بالبطاقة', align: 'left' },
                { key: 'actualPrice', label: 'سعر الفاتورة الفعلي', align: 'left' },
                { key: 'diff', label: 'فرق السعر للوحدة', align: 'left' },
                { key: 'pct', label: 'نسبة التغير', align: 'center' },
            ],
            rows,
            kpis: [
                { label: 'عدد بنود التوريد المفحوصة', value: formatArabicNumber(rows.length) },
                { label: 'بنود بها فرق سعر', value: formatArabicNumber(varianceCount), tone: varianceCount > 0 ? 'warning' : 'positive' },
            ],
        };
    }

    if (reportId === 'pur_payments') {
        const voucherApplied = computeVoucherAppliedByInvoice(ctx.vouchers);
        const rows: ReportRow[] = [];
        let totalInvoiced = 0, totalDirect = 0, totalViaVoucher = 0, totalAdvance = 0;

        for (const inv of ctx.purchaseInvoices) {
            if (!inDateRange(inv.date, filters.dateFrom, filters.dateTo)) continue;
            if (filters.supplierId !== 'all' && inv.supplierId !== filters.supplierId) continue;
            if (filters.paymentMethod !== 'all' && (inv.paymentMethod || 'نقدي') !== filters.paymentMethod) continue;

            const supName = supplierMap.get(inv.supplierId)?.name || 'مورد';
            if (!matchesSearch(filters.searchQuery, [inv.id, supName])) continue;

            const paidOnInv = round2(Math.min(inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0), inv.total));
            const viaVoucher = round2(voucherApplied.get(inv.id) || 0);
            const direct = round2(Math.max(0, paidOnInv - viaVoucher));
            const rem = round2(Math.max(0, inv.total - paidOnInv));

            totalInvoiced = round2(totalInvoiced + inv.total);
            totalDirect = round2(totalDirect + direct);
            totalViaVoucher = round2(totalViaVoucher + viaVoucher);

            rows.push({
                id: inv.id,
                cells: {
                    ref: cellCode(inv.id, { drilldown: { kind: 'purchase_invoice', invoiceId: inv.id } }),
                    date: cellDate(inv.date),
                    party: cellText(supName),
                    kind: cellText('فاتورة مشتريات'),
                    invTotal: cellAmount(inv.total, currency),
                    directPaid: cellAmount(direct, currency),
                    voucherPaid: cellAmount(viaVoucher, currency, { tone: 'positive' }),
                    remaining: cellAmount(rem, currency, { tone: rem > 0.01 ? 'warning' : 'muted' }),
                },
            });
        }

        for (const v of ctx.vouchers) {
            if (!v.supplierId || v.linkedInvoiceId) continue;
            if (!inDateRange(v.date, filters.dateFrom, filters.dateTo)) continue;
            if (filters.supplierId !== 'all' && v.supplierId !== filters.supplierId) continue;
            if (v.type !== 'دفعة مورد' && v.type !== 'صرف نقدي' && v.type !== 'صرف شيك') continue;
            const settled = v.type === 'صرف شيك' ? getCheckSettled(v) : round2(v.amount);
            if (settled <= 0) continue;
            const supName = supplierMap.get(v.supplierId)?.name || v.partyName || 'مورد';
            if (!matchesSearch(filters.searchQuery, [v.voucherNumber, supName, v.notes])) continue;

            totalAdvance = round2(totalAdvance + settled);
            rows.push({
                id: `adv_${v.id}`,
                cells: {
                    ref: cellCode(v.voucherNumber, { drilldown: { kind: 'page', page: 'vouchers' } }),
                    date: cellDate(v.date),
                    party: cellText(supName),
                    kind: cellText(`${v.type} (على الحساب)`, { tone: 'info' }),
                    invTotal: cellAmount(0, undefined, { zeroAsDash: true }),
                    directPaid: cellAmount(0, undefined, { zeroAsDash: true }),
                    voucherPaid: cellAmount(settled, currency, { tone: 'positive' }),
                    remaining: cellText('دفعة مقدمة غير مربوطة', { tone: 'info' }),
                },
            });
        }

        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'ref', label: 'المستند' },
                { key: 'date', label: 'التاريخ' },
                { key: 'party', label: 'المورد' },
                { key: 'kind', label: 'النوع' },
                { key: 'invTotal', label: 'قيمة الفاتورة', align: 'left' },
                { key: 'directPaid', label: 'سداد مباشر', align: 'left' },
                { key: 'voucherPaid', label: 'سداد بسندات/شيكات', align: 'left' },
                { key: 'remaining', label: 'المتبقي / الملاحظة', align: 'left' },
            ],
            rows,
            kpis: [
                { label: 'إجمالي الفواتير', value: `${formatArabicAmount(totalInvoiced)} ${currency}` },
                { label: 'سداد مباشر بالفواتير', value: `${formatArabicAmount(totalDirect)} ${currency}`, tone: 'info' },
                { label: 'سداد بسندات وشيكات مربوطة', value: `${formatArabicAmount(totalViaVoucher)} ${currency}`, tone: 'positive' },
                { label: 'دفعات مقدمة غير مربوطة', value: `${formatArabicAmount(totalAdvance)} ${currency}`, tone: 'warning' },
            ],
        };
    }

    return null;
}
