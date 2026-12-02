import type { Account, JournalEntry, ReportFilterPreset, Transaction } from '../types.ts';
import { getStoredJson } from './storageBridge.ts';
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
    type ReportColumn,
    type ReportDataContext,
    type ReportRow,
} from './reportTypes.ts';

function inferNormal(acc: Account): 'مدين' | 'دائن' {
    if (acc.normalBalance) return acc.normalBalance;
    return acc.type === 'أصل' || acc.type === 'مصروف' ? 'مدين' : 'دائن';
}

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

function txDelta(tx: Transaction): number {
    const q = Math.max(0, Number(tx.quantity) || 0);
    return tx.type === 'إذن إضافة' ? q : -q;
}

function readStocktakingDraftCount(): number {
    try {
        const parsed = getStoredJson<Record<string, Record<string, { raw?: string }>> | null>(
            'erp_stocktaking_drafts',
            null
        );
        if (!parsed || typeof parsed !== 'object') return 0;
        let count = 0;
        for (const whMap of Object.values(parsed as Record<string, Record<string, { raw?: string }>>)) {
            if (!whMap || typeof whMap !== 'object') continue;
            for (const entry of Object.values(whMap)) {
                if (entry && typeof entry.raw === 'string' && entry.raw.trim() !== '') count += 1;
            }
        }
        return count;
    } catch {
        return 0;
    }
}

export function generateOperationsReport(
    reportId: string,
    ctx: ReportDataContext,
    filters: ReportFilterPreset,
    canViewCosts: boolean
): GeneratedReportResult | null {
    const currency = ctx.settings.currencySymbol || 'ج.م';
    const generatedAtIso = new Date().toISOString();
    const todayIso = generatedAtIso.slice(0, 10);

    const warehouseIds = new Set(ctx.warehouses.map(w => w.id));
    const warehouseMap = new Map(ctx.warehouses.map(w => [w.id, w]));
    const itemMap = new Map(ctx.items.map(i => [i.id, i]));
    const customerMap = new Map(ctx.customers.map(c => [c.id, c]));
    const supplierMap = new Map(ctx.suppliers.map(s => [s.id, s]));
    const accountMap = new Map(ctx.accounts.map(a => [a.id, a]));
    const salesInvIds = new Set(ctx.salesInvoices.map(i => i.id));
    const purchaseInvIds = new Set(ctx.purchaseInvoices.map(i => i.id));

    const getTxDrilldown = (tx: Transaction) => {
        if (tx.reference && salesInvIds.has(tx.reference)) {
            return { kind: 'sales_invoice' as const, invoiceId: tx.reference };
        }
        if (tx.reference && purchaseInvIds.has(tx.reference)) {
            return { kind: 'purchase_invoice' as const, invoiceId: tx.reference };
        }
        return { kind: 'page' as const, page: 'transactions' as const };
    };

    // =========================================================================
    // 4. INVENTORY & WAREHOUSES REPORTS (7 Reports)
    // =========================================================================
    if (reportId === 'inv_balances') {
        if (filters.viewMode === 'summary') {
            const rows: ReportRow[] = [];
            let sumDistinct = 0, sumUnits = 0, sumCost = 0, sumSale = 0;

            for (const wh of ctx.warehouses) {
                if (filters.warehouseId !== 'all' && wh.id !== filters.warehouseId) continue;
                if (!matchesSearch(filters.searchQuery, [wh.name, wh.code, wh.location, wh.manager])) continue;

                let distinct = 0, units = 0, costVal = 0, saleVal = 0;
                for (const it of ctx.items) {
                    if (filters.category !== 'all' && it.category !== filters.category) continue;
                    if (filters.itemId !== 'all' && it.id !== filters.itemId) continue;
                    const q = Number(it.stock[wh.id] ?? 0);
                    if (q !== 0) distinct += 1;
                    units += q;
                    costVal = round2(costVal + q * (Number(it.purchasePrice) || 0));
                    saleVal = round2(saleVal + q * (Number(it.salePrice) || 0));
                }

                sumDistinct += distinct;
                sumUnits += units;
                sumCost = round2(sumCost + costVal);
                sumSale = round2(sumSale + saleVal);

                rows.push({
                    id: wh.id,
                    cells: {
                        warehouse: cellText(wh.name, { drilldown: { kind: 'page', page: 'warehouses' } }),
                        location: cellText(wh.location || '—', { tone: 'muted' }),
                        status: cellText(wh.isActive === false ? 'معطل' : 'نشط', {
                            tone: wh.isActive === false ? 'muted' : 'positive',
                        }),
                        distinct: cellNumber(distinct),
                        units: cellNumber(units),
                        ...(canViewCosts ? { costVal: cellAmount(costVal, currency, { tone: 'warning' }) } : {}),
                        saleVal: cellAmount(saleVal, currency, { tone: 'positive' }),
                    },
                });
            }

            const columns: ReportColumn[] = [
                { key: 'warehouse', label: 'المستودع' },
                { key: 'location', label: 'الموقع' },
                { key: 'status', label: 'الحالة', align: 'center' },
                { key: 'distinct', label: 'أصناف متوفرة', align: 'center' },
                { key: 'units', label: 'إجمالي الوحدات', align: 'center' },
                ...(canViewCosts ? [{ key: 'costVal', label: 'قيمة التكلفة', align: 'left' as const }] : []),
                { key: 'saleVal', label: 'القيمة البيعية', align: 'left' },
            ];

            return {
                reportId,
                generatedAtIso,
                columns,
                rows,
                totalsRow: {
                    warehouse: cellText('الإجمالي'),
                    location: cellText(''),
                    status: cellText(''),
                    distinct: cellNumber(sumDistinct),
                    units: cellNumber(sumUnits),
                    ...(canViewCosts ? { costVal: cellAmount(sumCost, currency) } : {}),
                    saleVal: cellAmount(sumSale, currency),
                },
                kpis: [
                    { label: 'عدد المستودعات', value: formatArabicNumber(rows.length) },
                    { label: 'إجمالي وحدات المخزون', value: formatArabicNumber(sumUnits), tone: 'info' },
                    ...(canViewCosts
                        ? [{ label: 'التكلفة الإجمالية للمخزون', value: `${formatArabicAmount(sumCost)} ${currency}`, tone: 'warning' as const }]
                        : []),
                    { label: 'القيمة البيعية المتوقعة', value: `${formatArabicAmount(sumSale)} ${currency}`, tone: 'positive' },
                ],
                notices: [
                    canViewCosts
                        ? 'التقييم محسوب حسب تكلفة الشراء وسعر البيع المسجلين في بطاقة كل صنف.'
                        : 'تم إخفاء أعمدة التكلفة وسعر الشراء لأن الدور النشط لا يملك صلاحية view_item_costs.',
                ],
            };
        }

        const rows: ReportRow[] = [];
        let grandUnits = 0, grandCost = 0, grandSale = 0, lowCount = 0;

        for (const it of ctx.items) {
            if (filters.category !== 'all' && it.category !== filters.category) continue;
            if (filters.itemId !== 'all' && it.id !== filters.itemId) continue;
            if (!matchesSearch(filters.searchQuery, [it.name, it.sku, it.category])) continue;

            let qty = 0;
            if (filters.warehouseId !== 'all') {
                qty = Number(it.stock[filters.warehouseId] ?? 0);
            } else {
                for (const [whId, q] of Object.entries(it.stock)) {
                    if (warehouseIds.size === 0 || warehouseIds.has(whId)) {
                        qty += Number(q) || 0;
                    }
                }
            }

            const costVal = round2(qty * (Number(it.purchasePrice) || 0));
            const saleVal = round2(qty * (Number(it.salePrice) || 0));
            if (qty <= it.reorderPoint) lowCount += 1;

            grandUnits += qty;
            grandCost = round2(grandCost + costVal);
            grandSale = round2(grandSale + saleVal);

            rows.push({
                id: it.id,
                cells: {
                    sku: cellCode(it.sku, { drilldown: { kind: 'page', page: 'items' } }),
                    name: cellText(it.name),
                    category: cellText(it.category || 'عام', { tone: 'muted' }),
                    qty: cellNumber(qty, 0, {
                        tone: qty < 0 ? 'negative' : qty === 0 ? 'warning' : qty <= it.reorderPoint ? 'warning' : 'positive',
                    }),
                    reorder: cellNumber(it.reorderPoint),
                    ...(canViewCosts
                        ? {
                              unitCost: cellAmount(it.purchasePrice, currency),
                              costVal: cellAmount(costVal, currency, { tone: 'warning' }),
                          }
                        : {}),
                    salePrice: cellAmount(it.salePrice, currency),
                    saleVal: cellAmount(saleVal, currency, { tone: 'positive' }),
                },
            });
        }

        const columns: ReportColumn[] = [
            { key: 'sku', label: 'SKU' },
            { key: 'name', label: 'الصنف' },
            { key: 'category', label: 'التصنيف' },
            { key: 'qty', label: 'الرصيد الفعلي', align: 'center' },
            { key: 'reorder', label: 'حد الطلب', align: 'center' },
            ...(canViewCosts
                ? [
                      { key: 'unitCost', label: 'تكلفة الوحدة', align: 'left' as const },
                      { key: 'costVal', label: 'قيمة التكلفة', align: 'left' as const },
                  ]
                : []),
            { key: 'salePrice', label: 'سعر البيع', align: 'left' },
            { key: 'saleVal', label: 'القيمة البيعية', align: 'left' },
        ];

        return {
            reportId,
            generatedAtIso,
            columns,
            rows,
            totalsRow: {
                sku: cellText('الإجمالي'),
                name: cellText(`${formatArabicNumber(rows.length)} صنف`),
                category: cellText(''),
                qty: cellNumber(grandUnits),
                reorder: cellText(''),
                ...(canViewCosts
                    ? {
                          unitCost: cellText(''),
                          costVal: cellAmount(grandCost, currency),
                      }
                    : {}),
                salePrice: cellText(''),
                saleVal: cellAmount(grandSale, currency),
            },
            kpis: [
                { label: 'عدد الأصناف المعروضة', value: formatArabicNumber(rows.length) },
                { label: 'إجمالي الوحدات', value: formatArabicNumber(grandUnits), tone: 'info' },
                ...(canViewCosts
                    ? [{ label: 'إجمالي قيمة التكلفة', value: `${formatArabicAmount(grandCost)} ${currency}`, tone: 'warning' as const }]
                    : []),
                { label: 'أصناف عند/تحت حد الطلب', value: formatArabicNumber(lowCount), tone: lowCount > 0 ? 'warning' : 'positive' },
            ],
            notices: canViewCosts
                ? undefined
                : ['تم حجب أعمدة سعر الشراء وتقييم التكلفة وفق صلاحيات المستخدم الحالي.'],
        };
    }

    if (reportId === 'inv_item_card') {
        // Group all txs per (itemId, warehouseId) to anchor opening balance accurately to live stock without double counting
        const netByPair = new Map<string, number>();
        for (const tx of ctx.transactions) {
            const k = `${tx.itemId}__${tx.warehouseId}`;
            netByPair.set(k, (netByPair.get(k) || 0) + txDelta(tx));
        }

        const runningByPair = new Map<string, number>();
        for (const it of ctx.items) {
            for (const wh of ctx.warehouses) {
                const k = `${it.id}__${wh.id}`;
                const live = Number(it.stock[wh.id] ?? 0);
                const netAll = netByPair.get(k) || 0;
                runningByPair.set(k, live - netAll);
            }
        }

        const sortedTxs = [...ctx.transactions].sort((a, b) => a.date.localeCompare(b.date));
        const rows: ReportRow[] = [];
        let sumIn = 0, sumOut = 0;

        for (const tx of sortedTxs) {
            const k = `${tx.itemId}__${tx.warehouseId}`;
            const beforeBal = runningByPair.get(k) ?? 0;
            const delta = txDelta(tx);
            const afterBal = beforeBal + delta;
            runningByPair.set(k, afterBal);

            if (filters.warehouseId !== 'all' && tx.warehouseId !== filters.warehouseId) continue;
            if (filters.itemId !== 'all' && tx.itemId !== filters.itemId) continue;
            if (!inDateRange(tx.date, filters.dateFrom, filters.dateTo)) continue;
            if (filters.performedBy !== 'all' && (tx.performedBy || 'النظام') !== filters.performedBy) continue;

            const it = itemMap.get(tx.itemId);
            const wh = warehouseMap.get(tx.warehouseId);
            if (!matchesSearch(filters.searchQuery, [it?.name, it?.sku, wh?.name, tx.reference, tx.notes, tx.performedBy])) continue;

            const inQ = tx.type === 'إذن إضافة' ? tx.quantity : 0;
            const outQ = tx.type === 'إذن صرف' ? tx.quantity : 0;
            sumIn += inQ;
            sumOut += outQ;

            rows.push({
                id: tx.id,
                cells: {
                    date: cellDate(tx.date),
                    ref: cellCode(tx.reference || tx.id, { drilldown: getTxDrilldown(tx) }),
                    item: cellText(it ? `${it.name} (${toArabicDigits(it.sku)})` : tx.itemId),
                    warehouse: cellText(wh?.name || tx.warehouseId, { tone: 'muted' }),
                    type: cellText(tx.type, { tone: tx.type === 'إذن إضافة' ? 'positive' : 'negative' }),
                    beforeBal: cellNumber(beforeBal),
                    inQty: cellNumber(inQ, 0, { zeroAsDash: true, tone: 'positive' }),
                    outQty: cellNumber(outQ, 0, { zeroAsDash: true, tone: 'negative' }),
                    afterBal: cellNumber(afterBal, 0, { tone: afterBal < 0 ? 'negative' : 'info' }),
                    user: cellText(tx.performedBy || 'النظام', { tone: 'muted' }),
                    notes: cellText(toArabicDigits(tx.notes || '—'), { tone: 'muted' }),
                },
            });
        }

        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'date', label: 'التاريخ' },
                { key: 'ref', label: 'المستند المرجعي' },
                { key: 'item', label: 'الصنف' },
                { key: 'warehouse', label: 'المستودع' },
                { key: 'type', label: 'نوع الحركة' },
                { key: 'beforeBal', label: 'الرصيد قبل', align: 'center' },
                { key: 'inQty', label: 'وارد (+)', align: 'center' },
                { key: 'outQty', label: 'منصرف (-)', align: 'center' },
                { key: 'afterBal', label: 'الرصيد بعد', align: 'center' },
                { key: 'user', label: 'المنفذ' },
                { key: 'notes', label: 'ملاحظات' },
            ],
            rows,
            totalsRow: {
                date: cellText('الإجمالي'),
                ref: cellText(`${formatArabicNumber(rows.length)} حركة`),
                item: cellText(''),
                warehouse: cellText(''),
                type: cellText(''),
                beforeBal: cellText(''),
                inQty: cellNumber(sumIn, 0, { tone: 'positive' }),
                outQty: cellNumber(sumOut, 0, { tone: 'negative' }),
                afterBal: cellNumber(sumIn - sumOut),
                user: cellText(''),
                notes: cellText(''),
            },
            kpis: [
                { label: 'عدد الحركات المخزنية', value: formatArabicNumber(rows.length) },
                { label: 'إجمالي الوارد بالفترة', value: formatArabicNumber(sumIn), tone: 'positive' },
                { label: 'إجمالي المنصرف بالفترة', value: formatArabicNumber(sumOut), tone: 'negative' },
                { label: 'صافي التغير', value: formatArabicNumber(sumIn - sumOut), tone: 'info' },
            ],
            notices: [
                'يُحسب الرصيد المتحرك تاريخياً لكل (صنف × مستودع) انطلاقاً من الرصيد الفعلي الحالي رجوعاً لمنع أي ازدواج مع أرصدة الفواتير.',
            ],
        };
    }

    if (reportId === 'inv_period_movement') {
        const rows: ReportRow[] = [];
        let sumOpen = 0, sumIn = 0, sumOut = 0, sumTrfNet = 0, sumAdjNet = 0, sumEnd = 0;

        for (const it of ctx.items) {
            if (filters.category !== 'all' && it.category !== filters.category) continue;
            if (filters.itemId !== 'all' && it.id !== filters.itemId) continue;
            if (!matchesSearch(filters.searchQuery, [it.name, it.sku, it.category])) continue;

            const currentQty =
                filters.warehouseId !== 'all'
                    ? Number(it.stock[filters.warehouseId] ?? 0)
                    : Object.entries(it.stock).reduce(
                          (s, [whId, q]) => (warehouseIds.size === 0 || warehouseIds.has(whId) ? s + (Number(q) || 0) : s),
                          0
                      );

            const itemTxs = ctx.transactions.filter(
                tx =>
                    tx.itemId === it.id &&
                    (filters.warehouseId === 'all' ? warehouseIds.size === 0 || warehouseIds.has(tx.warehouseId) : tx.warehouseId === filters.warehouseId)
            );

            const totalAllNet = itemTxs.reduce((s, tx) => s + txDelta(tx), 0);
            const baselineBeforeAll = currentQty - totalAllNet;

            let openQty = baselineBeforeAll;
            let inQty = 0;
            let outQty = 0;
            let trfNet = 0;
            let adjNet = 0;

            for (const tx of itemTxs) {
                const d = tx.date.slice(0, 10);
                const delta = txDelta(tx);
                if (filters.dateFrom && d < filters.dateFrom) {
                    openQty += delta;
                } else if (!filters.dateTo || d <= filters.dateTo) {
                    if (tx.reference?.startsWith('TRF-')) {
                        trfNet += delta;
                    } else if (tx.reference?.startsWith('ADJ-')) {
                        adjNet += delta;
                    } else if (tx.type === 'إذن إضافة') {
                        inQty += tx.quantity;
                    } else {
                        outQty += tx.quantity;
                    }
                }
            }

            const endQty = openQty + inQty - outQty + trfNet + adjNet;
            sumOpen += openQty;
            sumIn += inQty;
            sumOut += outQty;
            sumTrfNet += trfNet;
            sumAdjNet += adjNet;
            sumEnd += endQty;

            rows.push({
                id: it.id,
                cells: {
                    sku: cellCode(it.sku, { drilldown: { kind: 'page', page: 'items' } }),
                    name: cellText(it.name),
                    openQty: cellNumber(openQty),
                    inQty: cellNumber(inQty, 0, { zeroAsDash: true, tone: 'positive' }),
                    outQty: cellNumber(outQty, 0, { zeroAsDash: true, tone: 'negative' }),
                    trfNet: cellNumber(trfNet, 0, { zeroAsDash: true, tone: 'info' }),
                    adjNet: cellNumber(adjNet, 0, { zeroAsDash: true, tone: 'warning' }),
                    endQty: cellNumber(endQty, 0, { tone: endQty < 0 ? 'negative' : 'positive' }),
                },
            });
        }

        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'sku', label: 'SKU' },
                { key: 'name', label: 'الصنف' },
                { key: 'openQty', label: 'أول المدة', align: 'center' },
                { key: 'inQty', label: 'الوارد (+)', align: 'center' },
                { key: 'outQty', label: 'المنصرف (-)', align: 'center' },
                { key: 'trfNet', label: 'صافي التحويلات', align: 'center' },
                { key: 'adjNet', label: 'تسويات الجرد', align: 'center' },
                { key: 'endQty', label: 'آخر المدة', align: 'center' },
            ],
            rows,
            totalsRow: {
                sku: cellText('الإجمالي'),
                name: cellText(`${formatArabicNumber(rows.length)} صنف`),
                openQty: cellNumber(sumOpen),
                inQty: cellNumber(sumIn),
                outQty: cellNumber(sumOut),
                trfNet: cellNumber(sumTrfNet),
                adjNet: cellNumber(sumAdjNet),
                endQty: cellNumber(sumEnd),
            },
            kpis: [
                { label: 'أرصدة أول المدة', value: formatArabicNumber(sumOpen) },
                { label: 'إجمالي الوارد', value: formatArabicNumber(sumIn), tone: 'positive' },
                { label: 'إجمالي المنصرف', value: formatArabicNumber(sumOut), tone: 'negative' },
                { label: 'رصيد آخر المدة', value: formatArabicNumber(sumEnd), tone: 'info' },
            ],
        };
    }

    if (reportId === 'inv_stocktaking') {
        const draftEntriesCount = readStocktakingDraftCount();
        const rows: ReportRow[] = [];
        let surplusQty = 0, shortageQty = 0, financialNet = 0;

        for (const tx of ctx.transactions) {
            const isAdj =
                Boolean(tx.reference?.startsWith('ADJ-')) ||
                Boolean(tx.notes?.includes('جرد')) ||
                Boolean(tx.notes?.includes('تسوية')) ||
                Boolean(tx.notes?.includes('تالف'));
            if (!isAdj) continue;
            if (!inDateRange(tx.date, filters.dateFrom, filters.dateTo)) continue;
            if (filters.warehouseId !== 'all' && tx.warehouseId !== filters.warehouseId) continue;
            if (filters.itemId !== 'all' && tx.itemId !== filters.itemId) continue;
            if (filters.performedBy !== 'all' && (tx.performedBy || 'النظام') !== filters.performedBy) continue;

            const it = itemMap.get(tx.itemId);
            const wh = warehouseMap.get(tx.warehouseId);
            if (!matchesSearch(filters.searchQuery, [tx.reference, it?.name, it?.sku, wh?.name, tx.notes])) continue;

            const isSurplus = tx.type === 'إذن إضافة';
            const signedQty = isSurplus ? tx.quantity : -tx.quantity;
            if (isSurplus) surplusQty += tx.quantity;
            else shortageQty += tx.quantity;

            const unitRef = canViewCosts ? Number(it?.purchasePrice ?? 0) : Number(it?.salePrice ?? 0);
            const impactVal = round2(signedQty * unitRef);
            financialNet = round2(financialNet + impactVal);

            rows.push({
                id: tx.id,
                cells: {
                    date: cellDate(tx.date),
                    ref: cellCode(tx.reference || tx.id, { drilldown: { kind: 'page', page: 'stocktaking' } }),
                    item: cellText(it ? `${it.name} (${toArabicDigits(it.sku)})` : tx.itemId),
                    warehouse: cellText(wh?.name || tx.warehouseId),
                    varianceType: cellText(isSurplus ? 'فائض جرد (+)' : 'عجز / تالف (-)', {
                        tone: isSurplus ? 'positive' : 'negative',
                    }),
                    qtyDelta: cellNumber(signedQty),
                    valImpact: cellAmount(impactVal, currency, { tone: impactVal >= 0 ? 'positive' : 'negative' }),
                    performer: cellText(tx.performedBy || 'النظام', { tone: 'muted' }),
                    notes: cellText(toArabicDigits(tx.notes || '—'), { tone: 'muted' }),
                },
            });
        }

        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'date', label: 'التاريخ' },
                { key: 'ref', label: 'مرجع التسوية' },
                { key: 'item', label: 'الصنف' },
                { key: 'warehouse', label: 'المستودع' },
                { key: 'varianceType', label: 'طبيعة الفرق' },
                { key: 'qtyDelta', label: 'كمية الفرق', align: 'center' },
                { key: 'valImpact', label: canViewCosts ? 'الأثر المالي (بالتكلفة)' : 'الأثر التقديري', align: 'left' },
                { key: 'performer', label: 'المنفذ' },
                { key: 'notes', label: 'السبب / الملاحظة' },
            ],
            rows,
            kpis: [
                { label: 'حركات التسوية المعتمدة', value: formatArabicNumber(rows.length) },
                { label: 'إجمالي الفوائض (+)', value: formatArabicNumber(surplusQty), tone: 'positive' },
                { label: 'إجمالي العجز والتالف (-)', value: formatArabicNumber(shortageQty), tone: shortageQty > 0 ? 'negative' : 'positive' },
                {
                    label: 'صافي الأثر المالي للتسويات',
                    value: `${formatArabicAmount(financialNet)} ${currency}`,
                    tone: financialNet >= 0 ? 'positive' : 'negative',
                },
            ],
            notices: [
                `تُعرض تسويات الجرد الفعلية المعتمدة (${formatArabicNumber(rows.length)}) بالإضافة إلى متابعة مسودات الجرد المحفوظة غير المرحلة (${formatArabicNumber(draftEntriesCount)}).`,
            ],
        };
    }

    if (reportId === 'inv_velocity') {
        let minDate = todayIso;
        for (const tx of ctx.transactions) {
            const d = tx.date.slice(0, 10);
            if (d && d < minDate) minDate = d;
        }
        const periodDays =
            filters.dateFrom && filters.dateTo
                ? Math.max(1, daysBetweenIso(filters.dateFrom, filters.dateTo) + 1)
                : Math.max(30, daysBetweenIso(minDate, todayIso) + 1);

        const rows: ReportRow[] = [];
        let fastCount = 0, slowCount = 0, deadCount = 0;

        for (const it of ctx.items) {
            if (filters.category !== 'all' && it.category !== filters.category) continue;
            if (filters.itemId !== 'all' && it.id !== filters.itemId) continue;
            if (!matchesSearch(filters.searchQuery, [it.name, it.sku, it.category])) continue;

            const currentStock =
                filters.warehouseId !== 'all'
                    ? Math.max(0, Number(it.stock[filters.warehouseId] ?? 0))
                    : Object.entries(it.stock).reduce(
                          (s, [whId, q]) => (warehouseIds.size === 0 || warehouseIds.has(whId) ? s + Math.max(0, Number(q) || 0) : s),
                          0
                      );

            let outboundQty = 0;
            for (const tx of ctx.transactions) {
                if (tx.itemId !== it.id || tx.type !== 'إذن صرف') continue;
                if (tx.reference?.startsWith('TRF-')) continue; // exclude internal transfers from consumption velocity
                if (filters.warehouseId !== 'all' && tx.warehouseId !== filters.warehouseId) continue;
                if (!inDateRange(tx.date, filters.dateFrom, filters.dateTo)) continue;
                outboundQty += Number(tx.quantity) || 0;
            }

            const avgBase = currentStock + outboundQty * 0.5;
            const turnover = avgBase > 0 ? round2(outboundQty / Math.max(1, currentStock || avgBase)) : 0;
            const dailyRate = outboundQty / periodDays;
            const daysCoverage = dailyRate > 0 ? Math.round(currentStock / dailyRate) : currentStock > 0 ? 999 : 0;

            let speedClass = 'متوسطة الحركة';
            let speedTone: 'positive' | 'warning' | 'negative' | 'info' | 'muted' = 'info';
            if (outboundQty === 0 && currentStock > 0) {
                speedClass = 'راكدة (بدون صرف)';
                speedTone = 'negative';
                deadCount += 1;
            } else if (outboundQty === 0 && currentStock === 0) {
                speedClass = 'نافدة دون حركة';
                speedTone = 'muted';
            } else if (turnover >= 2) {
                speedClass = 'سريعة الحركة';
                speedTone = 'positive';
                fastCount += 1;
            } else if (turnover < 0.5) {
                speedClass = 'بطيئة الحركة';
                speedTone = 'warning';
                slowCount += 1;
            }

            rows.push({
                id: it.id,
                cells: {
                    sku: cellCode(it.sku, { drilldown: { kind: 'page', page: 'items' } }),
                    name: cellText(it.name),
                    category: cellText(it.category || 'عام', { tone: 'muted' }),
                    currentStock: cellNumber(currentStock),
                    outboundQty: cellNumber(outboundQty, 0, { tone: outboundQty > 0 ? 'info' : 'muted' }),
                    turnover: cellNumber(turnover, 2),
                    daysCoverage: daysCoverage >= 999 ? cellText('∞ راكد', { tone: 'negative' }) : cellNumber(daysCoverage, 0, { suffix: 'يوم' }),
                    classification: cellText(speedClass, { tone: speedTone }),
                },
            });
        }

        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'sku', label: 'SKU' },
                { key: 'name', label: 'الصنف' },
                { key: 'category', label: 'التصنيف' },
                { key: 'currentStock', label: 'الرصيد الحالي', align: 'center' },
                { key: 'outboundQty', label: 'المنصرف/المباع', align: 'center' },
                { key: 'turnover', label: 'معدل الدوران', align: 'center' },
                { key: 'daysCoverage', label: 'متوسط التغطية', align: 'center' },
                { key: 'classification', label: 'التصنيف الحركي' },
            ],
            rows,
            kpis: [
                { label: 'أصناف سريعة الحركة', value: formatArabicNumber(fastCount), tone: 'positive' },
                { label: 'أصناف بطيئة الحركة', value: formatArabicNumber(slowCount), tone: 'warning' },
                { label: 'أصناف راكدة (بالمخزن بلا صرف)', value: formatArabicNumber(deadCount), tone: deadCount > 0 ? 'negative' : 'positive' },
                { label: 'نطاق التحليل الزمني', value: `${formatArabicNumber(periodDays)} يوم` },
            ],
        };
    }

    if (reportId === 'inv_reorder_alerts') {
        const rows: ReportRow[] = [];
        let negativeCount = 0, outCount = 0, lowCount = 0;

        for (const it of ctx.items) {
            if (filters.category !== 'all' && it.category !== filters.category) continue;
            if (filters.itemId !== 'all' && it.id !== filters.itemId) continue;
            if (!matchesSearch(filters.searchQuery, [it.name, it.sku, it.category])) continue;

            const whPairs =
                filters.warehouseId !== 'all'
                    ? [[filters.warehouseId, Number(it.stock[filters.warehouseId] ?? 0)] as [string, number]]
                    : Object.entries(it.stock).map(([k, v]) => [k, Number(v) || 0] as [string, number]);

            const negWhs = whPairs.filter(([, q]) => q < 0);
            const qty =
                filters.warehouseId !== 'all'
                    ? Number(it.stock[filters.warehouseId] ?? 0)
                    : whPairs.reduce((s, [whId, q]) => (warehouseIds.has(whId) ? s + q : s), 0);

            if (negWhs.length === 0 && qty > it.reorderPoint) continue;

            let alertType = 'تحت حد إعادة الطلب';
            let alertTone: 'negative' | 'warning' = 'warning';
            let rootCause = `الرصيد (${formatArabicNumber(qty)}) أقل من أو يساوي حد إعادة الطلب (${formatArabicNumber(it.reorderPoint)}).`;

            if (negWhs.length > 0 || qty < 0) {
                negativeCount += 1;
                alertType = 'رصيد سالب شاذ';
                alertTone = 'negative';
                const whNames = negWhs.map(([whId, q]) => `${warehouseMap.get(whId)?.name || whId}: ${formatArabicNumber(q)}`).join('، ');
                rootCause = `يوجد رصيد سالب (${whNames}) نتيجة صرف دون رصيد متاح أو عدم مزامنة حركة التوريد.`;
            } else if (qty === 0) {
                outCount += 1;
                alertType = 'نفاد تام (صفر)';
                alertTone = 'negative';
                rootCause = 'الكمية المتاحة بالمخزون صفر وتحتاج لطلب توريد فوري.';
            } else {
                lowCount += 1;
            }

            rows.push({
                id: it.id,
                cells: {
                    sku: cellCode(it.sku, { drilldown: { kind: 'page', page: 'items' } }),
                    name: cellText(it.name),
                    category: cellText(it.category || 'عام', { tone: 'muted' }),
                    qty: cellNumber(qty, 0, { tone: alertTone }),
                    reorderPoint: cellNumber(it.reorderPoint),
                    shortageGap: cellNumber(Math.max(0, it.reorderPoint - qty)),
                    state: cellText(alertType, { tone: alertTone }),
                    cause: cellText(rootCause, { tone: 'muted' }),
                },
            });
        }

        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'sku', label: 'SKU' },
                { key: 'name', label: 'الصنف' },
                { key: 'category', label: 'التصنيف' },
                { key: 'qty', label: 'الرصيد الحالي', align: 'center' },
                { key: 'reorderPoint', label: 'حد الطلب', align: 'center' },
                { key: 'shortageGap', label: 'كمية العجز عن الحد', align: 'center' },
                { key: 'state', label: 'التصنيف' },
                { key: 'cause', label: 'السبب والتشخيص' },
            ],
            rows,
            kpis: [
                { label: 'أرصدة سالبة شاذة', value: formatArabicNumber(negativeCount), tone: negativeCount > 0 ? 'negative' : 'positive' },
                { label: 'أصناف نافدة (صفر)', value: formatArabicNumber(outCount), tone: outCount > 0 ? 'negative' : 'positive' },
                { label: 'تحت حد إعادة الطلب', value: formatArabicNumber(lowCount), tone: lowCount > 0 ? 'warning' : 'positive' },
                { label: 'إجمالي التنبيهات', value: formatArabicNumber(rows.length) },
            ],
            emptyReason: 'جميع الأصناف متوفرة فوق حد إعادة الطلب ولا توجد أرصدة سالبة أو نافدة.',
        };
    }

    if (reportId === 'inv_transfers') {
        const grouped = new Map<
            string,
            {
                ref: string;
                itemId: string;
                date: string;
                fromWhs: Set<string>;
                toWhs: Set<string>;
                sentQty: number;
                receivedQty: number;
                performer: string;
            }
        >();

        for (const tx of ctx.transactions) {
            if (!tx.reference?.startsWith('TRF-')) continue;
            if (!inDateRange(tx.date, filters.dateFrom, filters.dateTo)) continue;
            if (filters.itemId !== 'all' && tx.itemId !== filters.itemId) continue;
            if (filters.performedBy !== 'all' && (tx.performedBy || 'النظام') !== filters.performedBy) continue;

            const key = `${tx.reference}__${tx.itemId}`;
            const cur = grouped.get(key) || {
                ref: tx.reference,
                itemId: tx.itemId,
                date: tx.date,
                fromWhs: new Set<string>(),
                toWhs: new Set<string>(),
                sentQty: 0,
                receivedQty: 0,
                performer: tx.performedBy || 'النظام',
            };
            if (tx.type === 'إذن صرف') {
                cur.sentQty += tx.quantity;
                cur.fromWhs.add(warehouseMap.get(tx.warehouseId)?.name || tx.warehouseId);
            } else {
                cur.receivedQty += tx.quantity;
                cur.toWhs.add(warehouseMap.get(tx.warehouseId)?.name || tx.warehouseId);
            }
            grouped.set(key, cur);
        }

        const rows: ReportRow[] = [];
        let varianceCount = 0;

        for (const [key, g] of grouped.entries()) {
            const it = itemMap.get(g.itemId);
            const fromLabel = Array.from(g.fromWhs).join('، ') || 'غير محدد';
            const toLabel = Array.from(g.toWhs).join('، ') || 'غير محدد';
            if (filters.warehouseId !== 'all') {
                const whName = warehouseMap.get(filters.warehouseId)?.name || filters.warehouseId;
                if (!g.fromWhs.has(whName) && !g.toWhs.has(whName)) continue;
            }
            if (!matchesSearch(filters.searchQuery, [g.ref, it?.name, it?.sku, fromLabel, toLabel, g.performer])) continue;

            const variance = g.sentQty - g.receivedQty;
            if (variance !== 0) varianceCount += 1;

            const state =
                g.sentQty > 0 && g.receivedQty === 0
                    ? 'منصرف دون استلام مقابل'
                    : variance === 0
                    ? 'تحويل متطابق بالكامل'
                    : `فرق استلام (${formatArabicNumber(Math.abs(variance))})`;

            rows.push({
                id: key,
                cells: {
                    date: cellDate(g.date),
                    ref: cellCode(g.ref, { drilldown: { kind: 'page', page: 'transactions' } }),
                    item: cellText(it ? `${it.name} (${toArabicDigits(it.sku)})` : g.itemId),
                    fromWh: cellText(fromLabel),
                    toWh: cellText(toLabel),
                    sentQty: cellNumber(g.sentQty),
                    receivedQty: cellNumber(g.receivedQty),
                    variance: cellNumber(variance, 0, { tone: variance === 0 ? 'positive' : 'negative' }),
                    status: cellText(state, { tone: variance === 0 ? 'positive' : 'warning' }),
                    performer: cellText(g.performer, { tone: 'muted' }),
                },
            });
        }

        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'date', label: 'التاريخ' },
                { key: 'ref', label: 'رقم التحويل' },
                { key: 'item', label: 'الصنف' },
                { key: 'fromWh', label: 'من مستودع' },
                { key: 'toWh', label: 'إلى مستودع' },
                { key: 'sentQty', label: 'الكمية المرسلة', align: 'center' },
                { key: 'receivedQty', label: 'الكمية المستلمة', align: 'center' },
                { key: 'variance', label: 'الفرق', align: 'center' },
                { key: 'status', label: 'حالة المطابقة' },
                { key: 'performer', label: 'المنفذ' },
            ],
            rows,
            kpis: [
                { label: 'عمليات التحويل المسجلة', value: formatArabicNumber(rows.length) },
                { label: 'تحويلات بفروق استلام', value: formatArabicNumber(varianceCount), tone: varianceCount > 0 ? 'negative' : 'positive' },
            ],
            emptyReason: 'لا توجد حركات تحويل بين المستودعات (TRF) مسجلة في النطاق المحدد.',
        };
    }

    // =========================================================================
    // 5. TREASURY, VOUCHERS & CHECKS REPORTS (4 Reports)
    // =========================================================================
    if (reportId === 'trs_cashboxes_banks') {
        const allEntries = getAllEntries(ctx);
        const treasuryAccounts = ctx.accounts.filter(
            a =>
                a.type === 'أصل' &&
                (a.code === '1101' || a.code === '1102' || a.name.includes('صندوق') || a.name.includes('خزينة') || a.name.includes('بنك'))
        );

        const rows: ReportRow[] = [];
        let sumOpen = 0, sumIn = 0, sumOut = 0, sumEnd = 0;

        for (const acc of treasuryAccounts) {
            if (filters.accountId !== 'all' && acc.id !== filters.accountId) continue;
            if (!matchesSearch(filters.searchQuery, [acc.code, acc.name, acc.description])) continue;

            const normal = inferNormal(acc);
            const rawOpen = round2(acc.openingBalance ?? 0);
            let openBefore = normal === 'مدين' ? rawOpen : -rawOpen;
            let inflow = 0;
            let outflow = 0;

            for (const je of allEntries) {
                const d = je.date.slice(0, 10);
                for (const l of je.lines) {
                    if (l.accountId !== acc.id) continue;
                    const ld = round2(l.debit);
                    const lc = round2(l.credit);
                    if (filters.dateFrom && d < filters.dateFrom) {
                        openBefore = round2(openBefore + ld - lc);
                    } else if (!filters.dateTo || d <= filters.dateTo) {
                        inflow = round2(inflow + ld);
                        outflow = round2(outflow + lc);
                    }
                }
            }

            const ending = round2(openBefore + inflow - outflow);
            sumOpen = round2(sumOpen + openBefore);
            sumIn = round2(sumIn + inflow);
            sumOut = round2(sumOut + outflow);
            sumEnd = round2(sumEnd + ending);

            rows.push({
                id: acc.id,
                cells: {
                    code: cellCode(acc.code || acc.id, { drilldown: { kind: 'page', page: 'vouchers' } }),
                    name: cellText(acc.name),
                    openBal: cellAmount(openBefore, currency),
                    inflow: cellAmount(inflow, currency, { tone: 'positive' }),
                    outflow: cellAmount(outflow, currency, { tone: 'negative' }),
                    netMove: cellAmount(round2(inflow - outflow), currency, { tone: inflow - outflow >= 0 ? 'info' : 'warning' }),
                    endBal: cellAmount(ending, currency, { tone: ending >= 0 ? 'positive' : 'negative' }),
                },
            });
        }

        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'code', label: 'كود الحساب' },
                { key: 'name', label: 'الخزينة / الحساب البنكي' },
                { key: 'openBal', label: 'رصيد أول المدة', align: 'left' },
                { key: 'inflow', label: 'إجمالي المقبوضات', align: 'left' },
                { key: 'outflow', label: 'إجمالي المدفوعات', align: 'left' },
                { key: 'netMove', label: 'صافي الحركة', align: 'left' },
                { key: 'endBal', label: 'الرصيد الختامي الفعلي', align: 'left' },
            ],
            rows,
            totalsRow: {
                code: cellText('الإجمالي'),
                name: cellText(`${formatArabicNumber(rows.length)} حساب نقدي/بنكي`),
                openBal: cellAmount(sumOpen, currency),
                inflow: cellAmount(sumIn, currency),
                outflow: cellAmount(sumOut, currency),
                netMove: cellAmount(round2(sumIn - sumOut), currency),
                endBal: cellAmount(sumEnd, currency),
            },
            kpis: [
                { label: 'رصيد أول المدة', value: `${formatArabicAmount(sumOpen)} ${currency}` },
                { label: 'إجمالي المقبوضات', value: `${formatArabicAmount(sumIn)} ${currency}`, tone: 'positive' },
                { label: 'إجمالي المدفوعات', value: `${formatArabicAmount(sumOut)} ${currency}`, tone: 'negative' },
                { label: 'إجمالي السيولة الفعلية الآن', value: `${formatArabicAmount(sumEnd)} ${currency}`, tone: 'info' },
            ],
        };
    }

    if (reportId === 'trs_vouchers') {
        const journalIds = new Set(ctx.journalEntries.map(j => j.id));
        const rows: ReportRow[] = [];
        let postedCount = 0, unpostedCount = 0, sumTotal = 0;

        for (const v of ctx.vouchers) {
            if (!inDateRange(v.date, filters.dateFrom, filters.dateTo)) continue;
            if (filters.voucherType !== 'all' && v.type !== filters.voucherType) continue;
            if (filters.paymentMethod !== 'all' && v.paymentMethod !== filters.paymentMethod) continue;
            if (filters.accountId !== 'all' && v.fromAccountId !== filters.accountId && v.toAccountId !== filters.accountId) continue;
            if (filters.performedBy !== 'all' && (v.performedBy || 'النظام') !== filters.performedBy) continue;
            if (!inAmountRange(v.amount, filters)) continue;

            const partyLabel =
                (v.customerId && customerMap.get(v.customerId)?.name) ||
                (v.supplierId && supplierMap.get(v.supplierId)?.name) ||
                v.partyName ||
                v.expenseCategory ||
                '—';
            if (!matchesSearch(filters.searchQuery, [v.voucherNumber, v.type, partyLabel, v.linkedInvoiceId, v.notes, v.checkNumber])) continue;

            const isCheck = v.type === 'قبض شيك' || v.type === 'صرف شيك';
            let postingStatus = 'غير مرحّل بالأستاذ';
            let postingTone: 'positive' | 'warning' | 'negative' = 'negative';

            if (isCheck) {
                const settled = getCheckSettled(v);
                const insts = v.checkInstallments ?? [];
                const instsAllPosted = insts.every(i => i.journalEntryId && journalIds.has(i.journalEntryId));
                if (v.checkStatus === 'مرتد') {
                    postingStatus = 'شيك مرتد (ملغى)';
                    postingTone = 'negative';
                    unpostedCount += 1;
                } else if (settled >= v.amount - 0.01 && instsAllPosted) {
                    postingStatus = 'محصّل/مسدد ومرحّل';
                    postingTone = 'positive';
                    postedCount += 1;
                } else if (settled > 0.01 && instsAllPosted) {
                    postingStatus = 'تحصيل جزئي مرحّل';
                    postingTone = 'warning';
                    postedCount += 1;
                } else {
                    postingStatus = 'بانتظار التحصيل/الترحيل';
                    postingTone = 'warning';
                    unpostedCount += 1;
                }
            } else {
                const isPosted = Boolean(v.journalEntryId && journalIds.has(v.journalEntryId));
                if (isPosted) {
                    postingStatus = `مرحّل (${toArabicDigits(v.journalEntryId || '')})`;
                    postingTone = 'positive';
                    postedCount += 1;
                } else {
                    postingStatus = 'مفقود القيد المحاسبي';
                    postingTone = 'negative';
                    unpostedCount += 1;
                }
            }

            sumTotal = round2(sumTotal + v.amount);
            const fromName = v.fromAccountId ? accountMap.get(v.fromAccountId)?.name || v.fromAccountId : '—';
            const toName = v.toAccountId ? accountMap.get(v.toAccountId)?.name || v.toAccountId : '—';

            const invDrill = v.linkedInvoiceId
                ? salesInvIds.has(v.linkedInvoiceId)
                    ? { kind: 'sales_invoice' as const, invoiceId: v.linkedInvoiceId }
                    : purchaseInvIds.has(v.linkedInvoiceId)
                    ? { kind: 'purchase_invoice' as const, invoiceId: v.linkedInvoiceId }
                    : { kind: 'page' as const, page: 'vouchers' as const }
                : { kind: 'page' as const, page: 'vouchers' as const };

            rows.push({
                id: v.id,
                cells: {
                    num: cellCode(v.voucherNumber, { drilldown: { kind: 'page', page: 'vouchers' } }),
                    date: cellDate(v.date),
                    type: cellText(v.type),
                    method: cellText(v.paymentMethod, { tone: 'muted' }),
                    party: cellText(partyLabel),
                    flowAccs: cellText(`${fromName} ← ${toName}`, { tone: 'muted' }),
                    linkedInv: v.linkedInvoiceId ? cellCode(v.linkedInvoiceId, { drilldown: invDrill }) : cellText('—', { tone: 'muted' }),
                    amount: cellAmount(v.amount, currency, { tone: 'info' }),
                    posting: cellText(postingStatus, { tone: postingTone }),
                },
            });
        }

        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'num', label: 'رقم السند' },
                { key: 'date', label: 'التاريخ' },
                { key: 'type', label: 'النوع' },
                { key: 'method', label: 'الوسيلة' },
                { key: 'party', label: 'الطرف / البند' },
                { key: 'flowAccs', label: 'من ← إلى' },
                { key: 'linkedInv', label: 'الفاتورة المرتبطة' },
                { key: 'amount', label: 'القيمة', align: 'left' },
                { key: 'posting', label: 'حالة الترحيل الفعلي' },
            ],
            rows,
            totalsRow: {
                num: cellText('الإجمالي'),
                date: cellText(`${formatArabicNumber(rows.length)} سند`),
                type: cellText(''),
                method: cellText(''),
                party: cellText(''),
                flowAccs: cellText(''),
                linkedInv: cellText(''),
                amount: cellAmount(sumTotal, currency),
                posting: cellText(`${formatArabicNumber(postedCount)} مرحّل`),
            },
            kpis: [
                { label: 'إجمالي السندات', value: formatArabicNumber(rows.length) },
                { label: 'سندات مرحلة فعلياً بالأستاذ', value: formatArabicNumber(postedCount), tone: 'positive' },
                { label: 'غير مرحلة / معلقة / مرتدة', value: formatArabicNumber(unpostedCount), tone: unpostedCount > 0 ? 'warning' : 'positive' },
                { label: 'إجمالي قيمة السندات', value: `${formatArabicAmount(sumTotal)} ${currency}`, tone: 'info' },
            ],
            notices: [
                'لا يُعتبر إنشاء السند وحده دليلاً على التأثير المالي ما لم يتحقق النظام من وجود قيد يومية مرحّل مرتبط به.',
            ],
        };
    }

    if (reportId === 'trs_checks') {
        const journalIds = new Set(ctx.journalEntries.map(j => j.id));
        const rows: ReportRow[] = [];
        let faceTotal = 0, settledTotal = 0, remainingOpenTotal = 0, overdueTotal = 0;

        for (const v of ctx.vouchers) {
            if (v.type !== 'قبض شيك' && v.type !== 'صرف شيك') continue;
            if (!inDateRange(v.date, filters.dateFrom, filters.dateTo)) continue;
            if (filters.customerId !== 'all' && v.customerId !== filters.customerId) continue;
            if (filters.supplierId !== 'all' && v.supplierId !== filters.supplierId) continue;
            if (filters.checkStatus !== 'all' && (v.checkStatus || 'تحت التحصيل') !== filters.checkStatus) continue;
            if (!inAmountRange(v.amount, filters)) continue;

            const party =
                (v.customerId && customerMap.get(v.customerId)?.name) ||
                (v.supplierId && supplierMap.get(v.supplierId)?.name) ||
                v.partyName ||
                '—';
            if (!matchesSearch(filters.searchQuery, [v.voucherNumber, v.checkNumber, v.bankName, party])) continue;

            const settled = v.checkStatus === 'مرتد' ? 0 : Math.min(v.amount, getCheckSettled(v));
            const remaining = v.checkStatus === 'مرتد' ? 0 : round2(Math.max(0, v.amount - settled));
            const insts = v.checkInstallments ?? [];
            const due = v.dueDate || v.date;
            const overdueDays = remaining > 0.01 ? Math.max(0, daysBetweenIso(due, todayIso)) : 0;

            faceTotal = round2(faceTotal + v.amount);
            settledTotal = round2(settledTotal + settled);
            remainingOpenTotal = round2(remainingOpenTotal + remaining);
            if (overdueDays > 0) overdueTotal = round2(overdueTotal + remaining);

            const postedInstCount = insts.filter(i => i.journalEntryId && journalIds.has(i.journalEntryId)).length;
            const st = v.checkStatus || (v.type === 'قبض شيك' ? 'تحت التحصيل' : 'قيد السداد');

            rows.push({
                id: v.id,
                cells: {
                    voucherNum: cellCode(v.voucherNumber, { drilldown: { kind: 'page', page: 'vouchers' } }),
                    dir: cellText(v.type, { tone: v.type === 'قبض شيك' ? 'positive' : 'warning' }),
                    checkNum: cellCode(v.checkNumber || '—'),
                    bank: cellText(v.bankName || '—', { tone: 'muted' }),
                    party: cellText(party),
                    dueDate: cellDate(due),
                    faceAmount: cellAmount(v.amount, currency),
                    settled: cellAmount(settled, currency, { tone: 'positive' }),
                    remaining: cellAmount(remaining, currency, { tone: remaining > 0.01 ? 'warning' : 'muted' }),
                    installments: cellText(`${formatArabicNumber(postedInstCount)}/${formatArabicNumber(insts.length)} مرحّل`, { tone: 'muted' }),
                    status: cellText(overdueDays > 0 ? `${st} (متأخر ${formatArabicNumber(overdueDays)} ي)` : st, {
                        tone: st === 'مرتد' || overdueDays > 0 ? 'negative' : remaining <= 0.01 ? 'positive' : 'warning',
                    }),
                },
            });
        }

        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'voucherNum', label: 'رقم السند' },
                { key: 'dir', label: 'الاتجاه' },
                { key: 'checkNum', label: 'رقم الشيك' },
                { key: 'bank', label: 'البنك المسحوب عليه' },
                { key: 'party', label: 'الطرف' },
                { key: 'dueDate', label: 'الاستحقاق' },
                { key: 'faceAmount', label: 'قيمة الشيك', align: 'left' },
                { key: 'settled', label: 'المحصّل / المسدد', align: 'left' },
                { key: 'remaining', label: 'المتبقي', align: 'left' },
                { key: 'installments', label: 'الدفعات المرحلة', align: 'center' },
                { key: 'status', label: 'حالة الشيك' },
            ],
            rows,
            totalsRow: {
                voucherNum: cellText('الإجمالي'),
                dir: cellText(`${formatArabicNumber(rows.length)} شيك`),
                checkNum: cellText(''),
                bank: cellText(''),
                party: cellText(''),
                dueDate: cellText(''),
                faceAmount: cellAmount(faceTotal, currency),
                settled: cellAmount(settledTotal, currency),
                remaining: cellAmount(remainingOpenTotal, currency),
                installments: cellText(''),
                status: cellText(''),
            },
            kpis: [
                { label: 'إجمالي قيمة المحفظة', value: `${formatArabicAmount(faceTotal)} ${currency}` },
                { label: 'المحصّل / المسدد فعلياً', value: `${formatArabicAmount(settledTotal)} ${currency}`, tone: 'positive' },
                { label: 'المتبقي قيد التحصيل/السداد', value: `${formatArabicAmount(remainingOpenTotal)} ${currency}`, tone: 'warning' },
                { label: 'شيكات مستحقة ومتأخرة', value: `${formatArabicAmount(overdueTotal)} ${currency}`, tone: overdueTotal > 0 ? 'negative' : 'positive' },
            ],
        };
    }

    if (reportId === 'trs_sources_flow') {
        const journalIds = new Set(ctx.journalEntries.map(j => j.id));
        const core = resolveCoreAccountIds(ctx.accounts);
        const voucherApplied = computeVoucherAppliedByInvoice(ctx.vouchers);
        const rows: ReportRow[] = [];
        let totalIn = 0, totalOut = 0;

        // 1) Direct collections on Sales Invoices
        for (const inv of ctx.salesInvoices) {
            if (!inDateRange(inv.date, filters.dateFrom, filters.dateTo)) continue;
            const totalPaid = round2(Math.min(inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0), inv.total));
            const viaV = round2(voucherApplied.get(inv.id) || 0);
            const direct = round2(Math.max(0, totalPaid - viaV));
            if (direct <= 0.01) continue;
            const targetAccId = inv.paymentMethod === 'تحويل بنكي' || inv.paymentMethod === 'بطاقة' ? core.bankId : core.cashId;
            if (filters.accountId !== 'all' && targetAccId !== filters.accountId) continue;
            if (filters.paymentMethod !== 'all' && (inv.paymentMethod || 'نقدي') !== filters.paymentMethod) continue;
            if (!inAmountRange(direct, filters)) continue;

            const custName = customerMap.get(inv.customerId)?.name || 'عميل';
            const destName = accountMap.get(targetAccId)?.name || targetAccId;
            if (!matchesSearch(filters.searchQuery, [inv.id, custName, destName])) continue;

            totalIn = round2(totalIn + direct);
            rows.push({
                id: `dir_s_${inv.id}`,
                cells: {
                    date: cellDate(inv.date),
                    ref: cellCode(inv.id, { drilldown: { kind: 'sales_invoice', invoiceId: inv.id } }),
                    direction: cellText('تحصيل مبيعات مباشر (+)', { tone: 'positive' }),
                    source: cellText(`عميل: ${custName}`),
                    destination: cellText(destName),
                    method: cellText(inv.paymentMethod || 'نقدي', { tone: 'muted' }),
                    amount: cellAmount(direct, currency, { tone: 'positive' }),
                },
            });
        }

        // 2) Direct payments on Purchase Invoices
        for (const inv of ctx.purchaseInvoices) {
            if (!inDateRange(inv.date, filters.dateFrom, filters.dateTo)) continue;
            const totalPaid = round2(Math.min(inv.paidAmount ?? (inv.status === 'مدفوعة' ? inv.total : 0), inv.total));
            const viaV = round2(voucherApplied.get(inv.id) || 0);
            const direct = round2(Math.max(0, totalPaid - viaV));
            if (direct <= 0.01) continue;
            const srcAccId = inv.paymentMethod === 'تحويل بنكي' || inv.paymentMethod === 'بطاقة' ? core.bankId : core.cashId;
            if (filters.accountId !== 'all' && srcAccId !== filters.accountId) continue;
            if (filters.paymentMethod !== 'all' && (inv.paymentMethod || 'نقدي') !== filters.paymentMethod) continue;
            if (!inAmountRange(direct, filters)) continue;

            const supName = supplierMap.get(inv.supplierId)?.name || 'مورد';
            const srcName = accountMap.get(srcAccId)?.name || srcAccId;
            if (!matchesSearch(filters.searchQuery, [inv.id, supName, srcName])) continue;

            totalOut = round2(totalOut + direct);
            rows.push({
                id: `dir_p_${inv.id}`,
                cells: {
                    date: cellDate(inv.date),
                    ref: cellCode(inv.id, { drilldown: { kind: 'purchase_invoice', invoiceId: inv.id } }),
                    direction: cellText('سداد مشتريات مباشر (-)', { tone: 'negative' }),
                    source: cellText(srcName),
                    destination: cellText(`مورد: ${supName}`),
                    method: cellText(inv.paymentMethod || 'نقدي', { tone: 'muted' }),
                    amount: cellAmount(direct, currency, { tone: 'negative' }),
                },
            });
        }

        // 3) Posted Vouchers & Posted Check Installments
        for (const v of ctx.vouchers) {
            if (filters.voucherType !== 'all' && v.type !== filters.voucherType) continue;
            const party =
                (v.customerId && customerMap.get(v.customerId)?.name) ||
                (v.supplierId && supplierMap.get(v.supplierId)?.name) ||
                v.partyName ||
                v.expenseCategory ||
                v.type;

            const isCheck = v.type === 'قبض شيك' || v.type === 'صرف شيك';
            if (isCheck) {
                for (const inst of v.checkInstallments ?? []) {
                    if (!inst.journalEntryId || !journalIds.has(inst.journalEntryId)) continue;
                    if (!inDateRange(inst.date, filters.dateFrom, filters.dateTo)) continue;
                    if (filters.accountId !== 'all' && inst.accountId !== filters.accountId) continue;
                    if (!inAmountRange(inst.amount, filters)) continue;
                    const accName = (inst.accountId && accountMap.get(inst.accountId)?.name) || 'البنك / الصندوق';
                    if (!matchesSearch(filters.searchQuery, [v.voucherNumber, v.checkNumber, party, accName])) continue;

                    const isIn = v.type === 'قبض شيك';
                    if (isIn) totalIn = round2(totalIn + inst.amount);
                    else totalOut = round2(totalOut + inst.amount);

                    rows.push({
                        id: `chk_${v.id}_${inst.id}`,
                        cells: {
                            date: cellDate(inst.date),
                            ref: cellCode(inst.reference || v.voucherNumber, { drilldown: { kind: 'page', page: 'vouchers' } }),
                            direction: cellText(isIn ? 'تحصيل شيك (+)' : 'سداد شيك (-)', { tone: isIn ? 'positive' : 'negative' }),
                            source: cellText(isIn ? `شيك من ${party}` : accName),
                            destination: cellText(isIn ? accName : `شيك إلى ${party}`),
                            method: cellText(inst.method, { tone: 'muted' }),
                            amount: cellAmount(inst.amount, currency, { tone: isIn ? 'positive' : 'negative' }),
                        },
                    });
                }
            } else {
                if (!v.journalEntryId || !journalIds.has(v.journalEntryId)) continue;
                if (!inDateRange(v.date, filters.dateFrom, filters.dateTo)) continue;
                if (filters.paymentMethod !== 'all' && v.paymentMethod !== filters.paymentMethod) continue;
                if (filters.accountId !== 'all' && v.fromAccountId !== filters.accountId && v.toAccountId !== filters.accountId) continue;
                if (!inAmountRange(v.amount, filters)) continue;

                const fromName = (v.fromAccountId && accountMap.get(v.fromAccountId)?.name) || party;
                const toName = (v.toAccountId && accountMap.get(v.toAccountId)?.name) || party;
                if (!matchesSearch(filters.searchQuery, [v.voucherNumber, party, fromName, toName, v.notes])) continue;

                const isInflowType = v.type === 'دفعة عميل' || v.type === 'قبض نقدي';
                const isTransfer = v.type === 'سند تحويل' || v.type === 'تحويل نقدي';
                if (isInflowType) totalIn = round2(totalIn + v.amount);
                else if (!isTransfer) totalOut = round2(totalOut + v.amount);

                rows.push({
                    id: `vch_${v.id}`,
                    cells: {
                        date: cellDate(v.date),
                        ref: cellCode(v.voucherNumber, { drilldown: { kind: 'page', page: 'vouchers' } }),
                        direction: cellText(v.type, { tone: isInflowType ? 'positive' : isTransfer ? 'info' : 'negative' }),
                        source: cellText(fromName),
                        destination: cellText(toName),
                        method: cellText(v.paymentMethod, { tone: 'muted' }),
                        amount: cellAmount(v.amount, currency, { tone: isInflowType ? 'positive' : isTransfer ? 'info' : 'negative' }),
                    },
                });
            }
        }

        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'date', label: 'التاريخ' },
                { key: 'ref', label: 'المستند المصدر' },
                { key: 'direction', label: 'نوع العملية' },
                { key: 'source', label: 'مصدر المبلغ' },
                { key: 'destination', label: 'وجهة المبلغ' },
                { key: 'method', label: 'الوسيلة' },
                { key: 'amount', label: 'المبلغ', align: 'left' },
            ],
            rows,
            kpis: [
                { label: 'عدد التدفقات المرحلة', value: formatArabicNumber(rows.length) },
                { label: 'إجمالي المصادر الداخلة (+)', value: `${formatArabicAmount(totalIn)} ${currency}`, tone: 'positive' },
                { label: 'إجمالي المدفوعات الخارجة (-)', value: `${formatArabicAmount(totalOut)} ${currency}`, tone: 'negative' },
                { label: 'صافي الحركة النقدية', value: `${formatArabicAmount(round2(totalIn - totalOut))} ${currency}`, tone: 'info' },
            ],
        };
    }

    // =========================================================================
    // 6. TAXES, DISCOUNTS & E-INVOICING REPORTS (4 Reports)
    // =========================================================================
    if (reportId === 'tax_vat_report') {
        const rows: ReportRow[] = [];
        let outputBase = 0, outputVat = 0, inputBase = 0, inputVat = 0;

        const bucketMap = new Map<string, { outBase: number; outVat: number; inBase: number; inVat: number; docs: number }>();

        for (const inv of ctx.salesInvoices) {
            if (!inDateRange(inv.date, filters.dateFrom, filters.dateTo)) continue;
            if (filters.warehouseId !== 'all' && inv.warehouseId !== filters.warehouseId) continue;
            if (filters.customerId !== 'all' && inv.customerId !== filters.customerId) continue;

            const cust = customerMap.get(inv.customerId);
            if (!matchesSearch(filters.searchQuery, [inv.id, cust?.name, cust?.taxNumber])) continue;

            const vat = round2(inv.taxAmount ?? 0);
            const rate = Number(inv.taxRate ?? (vat > 0 ? ctx.settings.taxRate : 0));
            const base = round2(inv.total - vat);
            outputBase = round2(outputBase + base);
            outputVat = round2(outputVat + vat);

            const p = getPeriodBucket(inv.date, filters.groupingPeriod);
            const cur = bucketMap.get(p) || { outBase: 0, outVat: 0, inBase: 0, inVat: 0, docs: 0 };
            cur.outBase = round2(cur.outBase + base);
            cur.outVat = round2(cur.outVat + vat);
            cur.docs += 1;
            bucketMap.set(p, cur);

            if (filters.viewMode === 'detailed') {
                rows.push({
                    id: `s_${inv.id}`,
                    cells: {
                        date: cellDate(inv.date),
                        ref: cellCode(inv.id, { drilldown: { kind: 'sales_invoice', invoiceId: inv.id } }),
                        direction: cellText('مخرجات (مبيعات)', { tone: 'warning' }),
                        party: cellText(cust?.name || 'عميل'),
                        taxNum: cellCode(cust?.taxNumber || '—'),
                        taxRate: cellPercent(rate, 1),
                        taxBase: cellAmount(base, currency),
                        taxAmt: cellAmount(vat, currency, { tone: 'warning' }),
                        gross: cellAmount(inv.total, currency),
                    },
                });
            }
        }

        for (const inv of ctx.purchaseInvoices) {
            if (!inDateRange(inv.date, filters.dateFrom, filters.dateTo)) continue;
            if (filters.warehouseId !== 'all' && inv.warehouseId !== filters.warehouseId) continue;
            if (filters.supplierId !== 'all' && inv.supplierId !== filters.supplierId) continue;

            const sup = supplierMap.get(inv.supplierId);
            if (!matchesSearch(filters.searchQuery, [inv.id, sup?.name, sup?.taxNumber])) continue;

            const vat = round2(inv.taxAmount ?? 0);
            const rate = Number(inv.taxRate ?? (vat > 0 ? ctx.settings.taxRate : 0));
            const base = round2(inv.total - vat);
            inputBase = round2(inputBase + base);
            inputVat = round2(inputVat + vat);

            const p = getPeriodBucket(inv.date, filters.groupingPeriod);
            const cur = bucketMap.get(p) || { outBase: 0, outVat: 0, inBase: 0, inVat: 0, docs: 0 };
            cur.inBase = round2(cur.inBase + base);
            cur.inVat = round2(cur.inVat + vat);
            cur.docs += 1;
            bucketMap.set(p, cur);

            if (filters.viewMode === 'detailed') {
                rows.push({
                    id: `p_${inv.id}`,
                    cells: {
                        date: cellDate(inv.date),
                        ref: cellCode(inv.id, { drilldown: { kind: 'purchase_invoice', invoiceId: inv.id } }),
                        direction: cellText('مدخلات (مشتريات)', { tone: 'info' }),
                        party: cellText(sup?.name || 'مورد'),
                        taxNum: cellCode(sup?.taxNumber || '—'),
                        taxRate: cellPercent(rate, 1),
                        taxBase: cellAmount(base, currency),
                        taxAmt: cellAmount(vat, currency, { tone: 'info' }),
                        gross: cellAmount(inv.total, currency),
                    },
                });
            }
        }

        const netVat = round2(outputVat - inputVat);

        if (filters.viewMode === 'summary') {
            const sumRows: ReportRow[] = Array.from(bucketMap.entries())
                .sort((a, b) => a[0].localeCompare(b[0]))
                .map(([period, d]) => {
                    const netP = round2(d.outVat - d.inVat);
                    return {
                        id: period,
                        cells: {
                            period: cellCode(period),
                            docs: cellNumber(d.docs),
                            outBase: cellAmount(d.outBase, currency),
                            outVat: cellAmount(d.outVat, currency, { tone: 'warning' }),
                            inBase: cellAmount(d.inBase, currency),
                            inVat: cellAmount(d.inVat, currency, { tone: 'info' }),
                            netVat: cellAmount(netP, currency, { tone: netP >= 0 ? 'negative' : 'positive' }),
                        },
                    };
                });

            return {
                reportId,
                generatedAtIso,
                columns: [
                    { key: 'period', label: 'الفترة الضريبية' },
                    { key: 'docs', label: 'الفواتير', align: 'center' },
                    { key: 'outBase', label: 'وعاء المبيعات', align: 'left' },
                    { key: 'outVat', label: 'ضريبة المخرجات', align: 'left' },
                    { key: 'inBase', label: 'وعاء المشتريات', align: 'left' },
                    { key: 'inVat', label: 'ضريبة المدخلات', align: 'left' },
                    { key: 'netVat', label: 'صافي الضريبة المستحقة', align: 'left' },
                ],
                rows: sumRows,
                kpis: [
                    { label: 'ضريبة المخرجات (مبيعات)', value: `${formatArabicAmount(outputVat)} ${currency}`, tone: 'warning' },
                    { label: 'ضريبة المدخلات (مشتريات)', value: `${formatArabicAmount(inputVat)} ${currency}`, tone: 'info' },
                    { label: netVat >= 0 ? 'صافي الضريبة واجبة السداد' : 'رصيد ضريبي دائن (مسترد)', value: `${formatArabicAmount(Math.abs(netVat))} ${currency}`, tone: netVat >= 0 ? 'negative' : 'positive' },
                    { label: 'معدل الضريبة الافتراضي بالإعدادات', value: formatArabicPercent(ctx.settings.taxRate, 1) },
                ],
            };
        }

        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'date', label: 'التاريخ' },
                { key: 'ref', label: 'رقم الفاتورة' },
                { key: 'direction', label: 'الوعاء الضريبي' },
                { key: 'party', label: 'الطرف' },
                { key: 'taxNum', label: 'الرقم الضريبي' },
                { key: 'taxRate', label: 'النسبة', align: 'center' },
                { key: 'taxBase', label: 'الصافي الخاضع', align: 'left' },
                { key: 'taxAmt', label: 'قيمة الضريبة', align: 'left' },
                { key: 'gross', label: 'الإجمالي', align: 'left' },
            ],
            rows,
            kpis: [
                { label: 'ضريبة المخرجات (مبيعات)', value: `${formatArabicAmount(outputVat)} ${currency}`, tone: 'warning' },
                { label: 'ضريبة المدخلات (مشتريات)', value: `${formatArabicAmount(inputVat)} ${currency}`, tone: 'info' },
                { label: netVat >= 0 ? 'صافي ضريبة مستحقة للمصلحة' : 'رصيد ضريبي دائن', value: `${formatArabicAmount(Math.abs(netVat))} ${currency}`, tone: netVat >= 0 ? 'negative' : 'positive' },
                { label: 'معدل الإعدادات الافتراضي', value: formatArabicPercent(ctx.settings.taxRate, 1) },
            ],
            notices: ['تُحتسب الضريبة من واقع النسبة والقيمة المسجلة فعلياً على كل فاتورة دون فرض نسبة ثابتة على الفواتير المعفاة.'],
        };
    }

    if (reportId === 'tax_discounts') {
        const rows: ReportRow[] = [];
        let allowedLineTotal = 0, allowedInvTotal = 0, earnedLineTotal = 0, earnedInvTotal = 0;

        for (const inv of ctx.salesInvoices) {
            if (!inDateRange(inv.date, filters.dateFrom, filters.dateTo)) continue;
            if (filters.customerId !== 'all' && inv.customerId !== filters.customerId) continue;
            const lineDisc = round2(
                inv.items.reduce((s, l) => {
                    const gross = l.quantity * l.unitPrice;
                    const amt = l.discountAmount ?? gross * ((Number(l.discountPercent) || 0) / 100);
                    return s + amt;
                }, 0)
            );
            const invDisc = round2(inv.discount ?? 0);
            if (lineDisc <= 0 && invDisc <= 0) continue;

            const custName = customerMap.get(inv.customerId)?.name || 'عميل';
            if (!matchesSearch(filters.searchQuery, [inv.id, custName])) continue;

            allowedLineTotal = round2(allowedLineTotal + lineDisc);
            allowedInvTotal = round2(allowedInvTotal + invDisc);

            rows.push({
                id: `sd_${inv.id}`,
                cells: {
                    date: cellDate(inv.date),
                    ref: cellCode(inv.id, { drilldown: { kind: 'sales_invoice', invoiceId: inv.id } }),
                    kind: cellText('خصم مسموح به (مبيعات)', { tone: 'warning' }),
                    party: cellText(custName),
                    lineDisc: cellAmount(lineDisc, currency),
                    invDisc: cellAmount(invDisc, currency),
                    totalDisc: cellAmount(round2(lineDisc + invDisc), currency, { tone: 'warning' }),
                },
            });
        }

        for (const inv of ctx.purchaseInvoices) {
            if (!inDateRange(inv.date, filters.dateFrom, filters.dateTo)) continue;
            if (filters.supplierId !== 'all' && inv.supplierId !== filters.supplierId) continue;
            const lineDisc = round2(
                inv.items.reduce((s, l) => {
                    const gross = l.quantity * l.unitPrice;
                    const amt = l.discountAmount ?? gross * ((Number(l.discountPercent) || 0) / 100);
                    return s + amt;
                }, 0)
            );
            const invDisc = round2(inv.discount ?? 0);
            if (lineDisc <= 0 && invDisc <= 0) continue;

            const supName = supplierMap.get(inv.supplierId)?.name || 'مورد';
            if (!matchesSearch(filters.searchQuery, [inv.id, supName])) continue;

            earnedLineTotal = round2(earnedLineTotal + lineDisc);
            earnedInvTotal = round2(earnedInvTotal + invDisc);

            rows.push({
                id: `pd_${inv.id}`,
                cells: {
                    date: cellDate(inv.date),
                    ref: cellCode(inv.id, { drilldown: { kind: 'purchase_invoice', invoiceId: inv.id } }),
                    kind: cellText('خصم مكتسب (مشتريات)', { tone: 'positive' }),
                    party: cellText(supName),
                    lineDisc: cellAmount(lineDisc, currency),
                    invDisc: cellAmount(invDisc, currency),
                    totalDisc: cellAmount(round2(lineDisc + invDisc), currency, { tone: 'positive' }),
                },
            });
        }

        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'date', label: 'التاريخ' },
                { key: 'ref', label: 'رقم الفاتورة' },
                { key: 'kind', label: 'تصنيف الخصم' },
                { key: 'party', label: 'العميل / المورد' },
                { key: 'lineDisc', label: 'خصومات البنود', align: 'left' },
                { key: 'invDisc', label: 'خصم إجمالي الفاتورة', align: 'left' },
                { key: 'totalDisc', label: 'إجمالي الخصم', align: 'left' },
            ],
            rows,
            kpis: [
                { label: 'خصومات مبيعات (أصناف + فواتير)', value: `${formatArabicAmount(round2(allowedLineTotal + allowedInvTotal))} ${currency}`, tone: 'warning' },
                { label: 'خصومات مشتريات مكتسبة', value: `${formatArabicAmount(round2(earnedLineTotal + earnedInvTotal))} ${currency}`, tone: 'positive' },
                { label: 'خصم إجمالي فواتير البيع', value: `${formatArabicAmount(allowedInvTotal)} ${currency}` },
                { label: 'خصم إجمالي فواتير الشراء', value: `${formatArabicAmount(earnedInvTotal)} ${currency}` },
            ],
            emptyReason: 'لا توجد خصومات مسجلة على البنود أو إجماليات الفواتير في الفترة المحددة.',
        };
    }

    if (reportId === 'tax_gl_reconciliation') {
        const core = resolveCoreAccountIds(ctx.accounts);
        const allEntries = getAllEntries(ctx);

        const sumVatOutputInv = round2(
            ctx.salesInvoices
                .filter(i => inDateRange(i.date, filters.dateFrom, filters.dateTo))
                .reduce((s, i) => s + (Number(i.taxAmount) || 0), 0)
        );
        const sumVatInputInv = round2(
            ctx.purchaseInvoices
                .filter(i => inDateRange(i.date, filters.dateFrom, filters.dateTo))
                .reduce((s, i) => s + (Number(i.taxAmount) || 0), 0)
        );

        let glVatOutput = 0;
        let glVatInput = 0;
        for (const je of allEntries) {
            if (!inDateRange(je.date, filters.dateFrom, filters.dateTo)) continue;
            for (const l of je.lines) {
                if (l.accountId === core.vatOutputId) glVatOutput = round2(glVatOutput + l.credit - l.debit);
                if (l.accountId === core.vatInputId) glVatInput = round2(glVatInput + l.debit - l.credit);
            }
        }

        const outDiff = round2(sumVatOutputInv - glVatOutput);
        const inDiff = round2(sumVatInputInv - glVatInput);

        const rows: ReportRow[] = [
            {
                id: 'vat_out',
                cells: {
                    account: cellText('ضريبة القيمة المضافة - مخرجات (٢١٠٢)', { drilldown: { kind: 'page', page: 'accounts' } }),
                    invTotal: cellAmount(sumVatOutputInv, currency),
                    glTotal: cellAmount(glVatOutput, currency),
                    diff: cellAmount(outDiff, currency, { tone: Math.abs(outDiff) < 0.05 ? 'positive' : 'negative' }),
                    status: cellText(Math.abs(outDiff) < 0.05 ? 'متطابق ١٠٠%' : 'يوجد فرق ترحيل', {
                        tone: Math.abs(outDiff) < 0.05 ? 'positive' : 'negative',
                    }),
                },
            },
            {
                id: 'vat_in',
                cells: {
                    account: cellText('ضريبة القيمة المضافة - مدخلات (١١٠٥)', { drilldown: { kind: 'page', page: 'accounts' } }),
                    invTotal: cellAmount(sumVatInputInv, currency),
                    glTotal: cellAmount(glVatInput, currency),
                    diff: cellAmount(inDiff, currency, { tone: Math.abs(inDiff) < 0.05 ? 'positive' : 'negative' }),
                    status: cellText(Math.abs(inDiff) < 0.05 ? 'متطابق ١٠٠%' : 'يوجد فرق تسوية', {
                        tone: Math.abs(inDiff) < 0.05 ? 'positive' : 'warning',
                    }),
                },
            },
        ].filter(r => matchesSearch(filters.searchQuery, [r.cells.account.display, r.cells.status.display]));

        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'account', label: 'الحساب الضريبي' },
                { key: 'invTotal', label: 'مجموع سجل الفواتير', align: 'left' },
                { key: 'glTotal', label: 'رصيد الأستاذ العام', align: 'left' },
                { key: 'diff', label: 'الفرق', align: 'left' },
                { key: 'status', label: 'نتيجة المطابقة' },
            ],
            rows,
            kpis: [
                { label: 'ضريبة المخرجات بالفواتير', value: `${formatArabicAmount(sumVatOutputInv)} ${currency}` },
                { label: 'ضريبة المخرجات بالأستاذ', value: `${formatArabicAmount(glVatOutput)} ${currency}`, tone: 'info' },
                { label: 'ضريبة المدخلات بالفواتير', value: `${formatArabicAmount(sumVatInputInv)} ${currency}` },
                { label: 'ضريبة المدخلات بالأستاذ', value: `${formatArabicAmount(glVatInput)} ${currency}`, tone: 'info' },
            ],
        };
    }

    if (reportId === 'tax_einvoice_readiness') {
        const companyIssues: string[] = [];
        if (!ctx.settings.companyName?.trim()) companyIssues.push('اسم الشركة');
        if (!ctx.settings.taxNumber?.trim()) companyIssues.push('الرقم الضريبي للمنشأة');
        if (!ctx.settings.companyAddress?.trim()) companyIssues.push('عنوان المنشأة');

        const rows: ReportRow[] = [];
        let readyCount = 0, issueCount = 0;

        for (const inv of ctx.salesInvoices) {
            if (!inDateRange(inv.date, filters.dateFrom, filters.dateTo)) continue;
            if (filters.customerId !== 'all' && inv.customerId !== filters.customerId) continue;
            const cust = customerMap.get(inv.customerId);
            if (!matchesSearch(filters.searchQuery, [inv.id, cust?.name, cust?.taxNumber])) continue;

            const missing = [...companyIssues];
            if (!cust?.taxNumber?.trim()) missing.push('الرقم الضريبي للعميل');
            if (!cust?.address?.trim()) missing.push('عنوان العميل');
            if (inv.items.length === 0) missing.push('بنود الفاتورة');

            if (missing.length === 0) readyCount += 1;
            else issueCount += 1;

            rows.push({
                id: `eta_s_${inv.id}`,
                cells: {
                    ref: cellCode(inv.id, { drilldown: { kind: 'sales_invoice', invoiceId: inv.id } }),
                    date: cellDate(inv.date),
                    kind: cellText('فاتورة مبيعات'),
                    party: cellText(cust?.name || 'عميل غير معروف'),
                    partyTax: cellCode(cust?.taxNumber || 'غير مسجل'),
                    total: cellAmount(inv.total, currency),
                    missing: cellText(missing.length === 0 ? 'مكتملة البيانات' : missing.join(' · '), {
                        tone: missing.length === 0 ? 'positive' : 'warning',
                    }),
                },
            });
        }

        for (const inv of ctx.purchaseInvoices) {
            if (!inDateRange(inv.date, filters.dateFrom, filters.dateTo)) continue;
            if (filters.supplierId !== 'all' && inv.supplierId !== filters.supplierId) continue;
            const sup = supplierMap.get(inv.supplierId);
            if (!matchesSearch(filters.searchQuery, [inv.id, sup?.name, sup?.taxNumber])) continue;

            const missing = [...companyIssues];
            if (!sup?.taxNumber?.trim()) missing.push('الرقم الضريبي للمورد');
            if (!sup?.address?.trim()) missing.push('عنوان المورد');

            if (missing.length === 0) readyCount += 1;
            else issueCount += 1;

            rows.push({
                id: `eta_p_${inv.id}`,
                cells: {
                    ref: cellCode(inv.id, { drilldown: { kind: 'purchase_invoice', invoiceId: inv.id } }),
                    date: cellDate(inv.date),
                    kind: cellText('فاتورة مشتريات'),
                    party: cellText(sup?.name || 'مورد غير معروف'),
                    partyTax: cellCode(sup?.taxNumber || 'غير مسجل'),
                    total: cellAmount(inv.total, currency),
                    missing: cellText(missing.length === 0 ? 'مكتملة البيانات' : missing.join(' · '), {
                        tone: missing.length === 0 ? 'positive' : 'warning',
                    }),
                },
            });
        }

        const totalDocs = readyCount + issueCount;
        const readyPct = totalDocs > 0 ? (readyCount / totalDocs) * 100 : 100;

        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'ref', label: 'رقم الفاتورة' },
                { key: 'date', label: 'التاريخ' },
                { key: 'kind', label: 'النوع' },
                { key: 'party', label: 'الطرف' },
                { key: 'partyTax', label: 'الرقم الضريبي للطرف' },
                { key: 'total', label: 'الإجمالي', align: 'left' },
                { key: 'missing', label: 'النواقص والمتطلبات' },
            ],
            rows,
            kpis: [
                { label: 'فواتير مكتملة المتطلبات', value: formatArabicNumber(readyCount), tone: 'positive' },
                { label: 'فواتير تحتاج استكمال بيانات', value: formatArabicNumber(issueCount), tone: issueCount > 0 ? 'warning' : 'positive' },
                { label: 'نسبة الجاهزية للفوترة', value: formatArabicPercent(readyPct, 1), tone: readyPct >= 90 ? 'positive' : 'warning' },
                { label: 'الرقم الضريبي للمنشأة', value: ctx.settings.taxNumber ? toArabicDigits(ctx.settings.taxNumber) : 'غير مسجل', tone: ctx.settings.taxNumber ? 'info' : 'negative' },
            ],
            notices:
                companyIssues.length > 0
                    ? [`بيانات المنشأة الناقصة بالإعدادات: ${companyIssues.join('، ')}. يمكنك استكمالها من شاشة الإعدادات.`]
                    : undefined,
        };
    }

    // =========================================================================
    // 7. USERS, CONTROL & AUDIT REPORTS (3 Reports)
    // =========================================================================
    if (reportId === 'aud_subledger_reconciliation') {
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

        const rec = integrity.reconciliation;
        const custDiff = round2(rec.customerSubLedgerTotal - rec.customerGlBalance);
        const supDiff = round2(rec.supplierSubLedgerTotal - rec.supplierGlBalance);

        const rows: ReportRow[] = [
            {
                id: 'rec_tb',
                cells: {
                    domain: cellText('ميزان المراجعة العام'),
                    subledger: cellText('الأطراف المدينة والدائنة'),
                    glVal: cellAmount(rec.trialBalanceDiff, currency),
                    diff: cellAmount(rec.trialBalanceDiff, currency, { tone: rec.trialBalanceDiff < 0.05 ? 'positive' : 'negative' }),
                    status: cellText(rec.trialBalanceDiff < 0.05 ? 'متزن' : 'غير متزن', {
                        tone: rec.trialBalanceDiff < 0.05 ? 'positive' : 'negative',
                    }),
                },
            },
            {
                id: 'rec_cust',
                cells: {
                    domain: cellText('ذمم العملاء (١١٠٤)'),
                    subledger: cellAmount(rec.customerSubLedgerTotal, currency),
                    glVal: cellAmount(rec.customerGlBalance, currency),
                    diff: cellAmount(custDiff, currency, { tone: Math.abs(custDiff) < 0.05 ? 'positive' : 'warning' }),
                    status: cellText(Math.abs(custDiff) < 0.05 ? 'مطابق تماماً' : 'فرق مطابقة', {
                        tone: Math.abs(custDiff) < 0.05 ? 'positive' : 'warning',
                    }),
                },
            },
            {
                id: 'rec_sup',
                cells: {
                    domain: cellText('ذمم الموردين (٢١٠١)'),
                    subledger: cellAmount(rec.supplierSubLedgerTotal, currency),
                    glVal: cellAmount(rec.supplierGlBalance, currency),
                    diff: cellAmount(supDiff, currency, { tone: Math.abs(supDiff) < 0.05 ? 'positive' : 'warning' }),
                    status: cellText(Math.abs(supDiff) < 0.05 ? 'مطابق تماماً' : 'فرق مطابقة', {
                        tone: Math.abs(supDiff) < 0.05 ? 'positive' : 'warning',
                    }),
                },
            },
            ...integrity.issues.map(iss => ({
                id: `issue_${iss.id}`,
                cells: {
                    domain: cellText(`${iss.domainLabel} — ${iss.title}`, { tone: iss.severity === 'error' ? 'negative' : 'warning' }),
                    subledger: cellText(toArabicDigits(iss.details), { tone: 'muted' }),
                    glVal: cellText('—'),
                    diff: cellText('—'),
                    status: cellText(iss.autoRepairable ? 'قابل للإصلاح التلقائي' : 'مراجعة يدوية', {
                        tone: iss.autoRepairable ? 'info' : 'warning',
                    }),
                },
            })),
        ].filter(r => matchesSearch(filters.searchQuery, [r.cells.domain.display, r.cells.subledger.display, r.cells.status.display]));

        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'domain', label: 'نطاق المطابقة / الفحص' },
                { key: 'subledger', label: 'رصيد السجل الفرعي / التفاصيل', align: 'left' },
                { key: 'glVal', label: 'رصيد الأستاذ العام', align: 'left' },
                { key: 'diff', label: 'الفرق', align: 'left' },
                { key: 'status', label: 'نتيجة الفحص' },
            ],
            rows,
            kpis: [
                { label: 'مؤشر سلامة التكامل', value: `${formatArabicNumber(integrity.score)} / ١٠٠`, tone: integrity.isHealthy ? 'positive' : 'warning' },
                { label: 'فرق ميزان المراجعة', value: `${formatArabicAmount(rec.trialBalanceDiff)} ${currency}`, tone: rec.trialBalanceDiff < 0.05 ? 'positive' : 'negative' },
                { label: 'فرق ذمم العملاء', value: `${formatArabicAmount(custDiff)} ${currency}`, tone: Math.abs(custDiff) < 0.05 ? 'positive' : 'warning' },
                { label: 'فرق ذمم الموردين', value: `${formatArabicAmount(supDiff)} ${currency}`, tone: Math.abs(supDiff) < 0.05 ? 'positive' : 'warning' },
            ],
        };
    }

    if (reportId === 'aud_user_operations') {
        const rows: ReportRow[] = [];
        let deniedCount = 0, successCount = 0;

        for (const entry of ctx.auditLogs) {
            const d = entry.timestamp.slice(0, 10);
            if (!inDateRange(d, filters.dateFrom, filters.dateTo)) continue;
            if (filters.performedBy !== 'all' && entry.userName !== filters.performedBy) continue;
            if (!matchesSearch(filters.searchQuery, [entry.userName, entry.action, entry.domain, entry.documentRef, entry.details])) continue;

            if (entry.status === 'مرفوض_صلاحيات') deniedCount += 1;
            else successCount += 1;

            rows.push({
                id: entry.id,
                cells: {
                    timestamp: cellDate(entry.timestamp),
                    user: cellText(entry.userName),
                    role: cellText(entry.roleId, { tone: 'muted' }),
                    domain: cellText(entry.domain),
                    action: cellText(entry.action),
                    docRef: cellCode(entry.documentRef || '—'),
                    status: cellText(
                        entry.status === 'مرفوض_صلاحيات' ? 'محاولة غير مصرح بها' : entry.status,
                        { tone: entry.status === 'مرفوض_صلاحيات' ? 'negative' : entry.status === 'تنبيه' ? 'warning' : 'positive' }
                    ),
                    details: cellText(toArabicDigits(entry.details), { tone: 'muted' }),
                },
            });
        }

        // Also surface real recorded performers on stock transactions & vouchers
        for (const tx of ctx.transactions) {
            if (!inDateRange(tx.date, filters.dateFrom, filters.dateTo)) continue;
            const performer = tx.performedBy || 'النظام';
            if (filters.performedBy !== 'all' && performer !== filters.performedBy) continue;
            if (!matchesSearch(filters.searchQuery, [performer, tx.type, tx.reference, tx.notes])) continue;
            successCount += 1;

            rows.push({
                id: `op_tx_${tx.id}`,
                cells: {
                    timestamp: cellDate(tx.date),
                    user: cellText(performer),
                    role: cellText('المخازن', { tone: 'muted' }),
                    domain: cellText('حركة مخزنية'),
                    action: cellText(tx.type),
                    docRef: cellCode(tx.reference || tx.id, { drilldown: getTxDrilldown(tx) }),
                    status: cellText('منفذ', { tone: 'positive' }),
                    details: cellText(toArabicDigits(tx.notes || `كمية: ${tx.quantity}`), { tone: 'muted' }),
                },
            });
        }

        for (const v of ctx.vouchers) {
            if (!inDateRange(v.date, filters.dateFrom, filters.dateTo)) continue;
            const performer = v.performedBy || 'النظام';
            if (filters.performedBy !== 'all' && performer !== filters.performedBy) continue;
            if (!matchesSearch(filters.searchQuery, [performer, v.type, v.voucherNumber, v.notes])) continue;
            successCount += 1;

            rows.push({
                id: `op_v_${v.id}`,
                cells: {
                    timestamp: cellDate(v.date),
                    user: cellText(performer),
                    role: cellText('المالية', { tone: 'muted' }),
                    domain: cellText('سندات مالية'),
                    action: cellText(v.type),
                    docRef: cellCode(v.voucherNumber, { drilldown: { kind: 'page', page: 'vouchers' } }),
                    status: cellText(v.journalEntryId ? 'منفذ ومرحّل' : 'مسجل', { tone: v.journalEntryId ? 'positive' : 'warning' }),
                    details: cellText(`${formatArabicAmount(v.amount)} ${currency} — ${toArabicDigits(v.notes || v.partyName || '')}`, { tone: 'muted' }),
                },
            });
        }

        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'timestamp', label: 'التاريخ' },
                { key: 'user', label: 'المستخدم' },
                { key: 'role', label: 'النطاق / الدور' },
                { key: 'domain', label: 'الوحدة' },
                { key: 'action', label: 'العملية' },
                { key: 'docRef', label: 'المستند' },
                { key: 'status', label: 'الحالة' },
                { key: 'details', label: 'التفاصيل' },
            ],
            rows,
            kpis: [
                { label: 'إجمالي العمليات المسجلة', value: formatArabicNumber(rows.length) },
                { label: 'عمليات ناجحة / منفذة', value: formatArabicNumber(successCount), tone: 'positive' },
                { label: 'محاولات مرفوضة للصلاحيات', value: formatArabicNumber(deniedCount), tone: deniedCount > 0 ? 'negative' : 'positive' },
            ],
        };
    }

    if (reportId === 'aud_duplicates_anomalies') {
        const rows: ReportRow[] = [];
        const txRefs = new Set(ctx.transactions.map(t => t.reference).filter(Boolean));
        const journalIds = new Set(ctx.journalEntries.map(j => j.id));

        // 1) Duplicate Sales Invoice IDs
        const salesCountMap = new Map<string, number>();
        for (const inv of ctx.salesInvoices) salesCountMap.set(inv.id, (salesCountMap.get(inv.id) || 0) + 1);
        for (const [id, c] of salesCountMap.entries()) {
            if (c > 1) {
                rows.push({
                    id: `dup_sinv_${id}`,
                    cells: {
                        type: cellText('رقم فاتورة مبيعات مكرر', { tone: 'negative' }),
                        ref: cellCode(id, { drilldown: { kind: 'sales_invoice', invoiceId: id } }),
                        date: cellDate(todayIso),
                        details: cellText(`الرقم مكرر ${formatArabicNumber(c)} مرات في سجل المبيعات.`),
                        action: cellText('مراجعة وتعديل الترقيم', { tone: 'warning' }),
                    },
                });
            }
        }

        // 2) Duplicate Purchase Invoice IDs
        const purCountMap = new Map<string, number>();
        for (const inv of ctx.purchaseInvoices) purCountMap.set(inv.id, (purCountMap.get(inv.id) || 0) + 1);
        for (const [id, c] of purCountMap.entries()) {
            if (c > 1) {
                rows.push({
                    id: `dup_pinv_${id}`,
                    cells: {
                        type: cellText('رقم فاتورة مشتريات مكرر', { tone: 'negative' }),
                        ref: cellCode(id, { drilldown: { kind: 'purchase_invoice', invoiceId: id } }),
                        date: cellDate(todayIso),
                        details: cellText(`الرقم مكرر ${formatArabicNumber(c)} مرات في سجل المشتريات.`),
                        action: cellText('مراجعة وتعديل الترقيم', { tone: 'warning' }),
                    },
                });
            }
        }

        // 3) Duplicate Voucher Numbers
        const vCountMap = new Map<string, number>();
        for (const v of ctx.vouchers) vCountMap.set(v.voucherNumber, (vCountMap.get(v.voucherNumber) || 0) + 1);
        for (const [num, c] of vCountMap.entries()) {
            if (c > 1) {
                rows.push({
                    id: `dup_vch_${num}`,
                    cells: {
                        type: cellText('رقم سند مكرر', { tone: 'negative' }),
                        ref: cellCode(num, { drilldown: { kind: 'page', page: 'vouchers' } }),
                        date: cellDate(todayIso),
                        details: cellText(`رقم السند مكرر ${formatArabicNumber(c)} مرات.`),
                        action: cellText('مراجعة السندات', { tone: 'warning' }),
                    },
                });
            }
        }

        // 4) Sales/Purchase invoices missing stock movement
        for (const inv of ctx.salesInvoices) {
            if (!inDateRange(inv.date, filters.dateFrom, filters.dateTo)) continue;
            if (inv.items.length > 0 && !txRefs.has(inv.id)) {
                rows.push({
                    id: `nostock_s_${inv.id}`,
                    cells: {
                        type: cellText('فاتورة بيع بلا حركة مخزنية', { tone: 'warning' }),
                        ref: cellCode(inv.id, { drilldown: { kind: 'sales_invoice', invoiceId: inv.id } }),
                        date: cellDate(inv.date),
                        details: cellText('الفاتورة لا تملك إذن صرف مخزني مطابق برقم المرجع.'),
                        action: cellText('تشغيل المزامنة في النسخ الاحتياطي', { tone: 'info' }),
                    },
                });
            }
        }
        for (const inv of ctx.purchaseInvoices) {
            if (!inDateRange(inv.date, filters.dateFrom, filters.dateTo)) continue;
            if (inv.items.length > 0 && !txRefs.has(inv.id)) {
                rows.push({
                    id: `nostock_p_${inv.id}`,
                    cells: {
                        type: cellText('فاتورة شراء بلا حركة مخزنية', { tone: 'warning' }),
                        ref: cellCode(inv.id, { drilldown: { kind: 'purchase_invoice', invoiceId: inv.id } }),
                        date: cellDate(inv.date),
                        details: cellText('الفاتورة لا تملك إذن إضافة مخزني مطابق برقم المرجع.'),
                        action: cellText('تشغيل المزامنة في النسخ الاحتياطي', { tone: 'info' }),
                    },
                });
            }
        }

        // 5) Non-check vouchers lacking posted journal entry
        for (const v of ctx.vouchers) {
            if (!inDateRange(v.date, filters.dateFrom, filters.dateTo)) continue;
            const isCheck = v.type === 'قبض شيك' || v.type === 'صرف شيك';
            if (!isCheck && (!v.journalEntryId || !journalIds.has(v.journalEntryId))) {
                rows.push({
                    id: `noje_v_${v.id}`,
                    cells: {
                        type: cellText('سند بدون أثر محاسبي (قيد مفقود)', { tone: 'negative' }),
                        ref: cellCode(v.voucherNumber, { drilldown: { kind: 'page', page: 'vouchers' } }),
                        date: cellDate(v.date),
                        details: cellText(`${v.type} بمبلغ ${formatArabicAmount(v.amount)} ${currency} غير مربوط بقيد يومية صالح.`),
                        action: cellText('إعادة الترحيل من مركز الفحص', { tone: 'warning' }),
                    },
                });
            }
        }

        const filteredRows = rows.filter(r =>
            matchesSearch(filters.searchQuery, [r.cells.type.display, r.cells.ref.display, r.cells.details.display])
        );

        return {
            reportId,
            generatedAtIso,
            columns: [
                { key: 'type', label: 'نوع الخلل / التكرار' },
                { key: 'ref', label: 'المستند' },
                { key: 'date', label: 'التاريخ' },
                { key: 'details', label: 'التفاصيل' },
                { key: 'action', label: 'التوصية' },
            ],
            rows: filteredRows,
            kpis: [
                { label: 'إجمالي الحالات المكتشفة', value: formatArabicNumber(filteredRows.length), tone: filteredRows.length > 0 ? 'warning' : 'positive' },
            ],
            emptyReason: 'لم يتم العثور على أي مستندات مكررة أو فواتير/سندات فاقدة للأثر المخزني أو المحاسبي.',
        };
    }

    return null;
}
