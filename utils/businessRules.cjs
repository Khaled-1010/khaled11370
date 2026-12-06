'use strict';

/**
 * Server-side business invariants.
 *
 * The UI already validates stock, invoice totals and credit limits, but a trusted
 * authenticated client must never be the only line of defence. These pure
 * functions are used by the SQLite engine before any live write is committed so
 * the same rules apply to the Express server and the Electron desktop build.
 */

const EPSILON = 0.005;

function round2(value) {
    return Math.round((Number(value || 0) + Number.EPSILON) * 100) / 100;
}

function asArray(value) {
    return Array.isArray(value) ? value : [];
}

function getCheckSettled(voucher) {
    const installments = Array.isArray(voucher.checkInstallments) ? voucher.checkInstallments : [];
    if (installments.length > 0) {
        const sum = installments.reduce((total, installment) => total + (Number(installment.amount) || 0), 0);
        return round2(sum);
    }
    return round2(Math.max(0, Number(voucher.settledAmount ?? 0)));
}

function computeVoucherAppliedByInvoice(vouchers) {
    const applied = new Map();
    for (const voucher of asArray(vouchers)) {
        if (!voucher || typeof voucher !== 'object' || !voucher.linkedInvoiceId) continue;
        const amount = voucher.type === 'قبض شيك' || voucher.type === 'صرف شيك'
            ? getCheckSettled(voucher)
            : round2(Math.max(0, Number(voucher.amount) || 0));
        if (amount <= 0) continue;
        applied.set(voucher.linkedInvoiceId, round2((applied.get(voucher.linkedInvoiceId) || 0) + amount));
    }
    return applied;
}

/**
 * Per-party outstanding balance (what the customer owes us / what we owe the
 * supplier). Mirrors utils/erpIntegrity.ts but computes every party in
 * isolation instead of mixing all vouchers into one global total.
 */
function computePartyBalances(parties, invoices, vouchers, partyKey) {
    const balances = new Map();
    for (const party of asArray(parties)) {
        if (!party || typeof party !== 'object' || typeof party.id !== 'string') continue;
        balances.set(party.id, 0);
    }

    const appliedByInvoice = computeVoucherAppliedByInvoice(vouchers);
    const directPaidByParty = new Map();
    const invoicedByParty = new Map();

    for (const invoice of asArray(invoices)) {
        if (!invoice || typeof invoice !== 'object') continue;
        const partyId = invoice[partyKey];
        if (typeof partyId !== 'string' || !balances.has(partyId)) continue;
        const total = round2(invoice.total);
        const paid = round2(Math.min(invoice.paidAmount ?? (invoice.status === 'مدفوعة' ? total : 0), total));
        const appliedViaVouchers = round2(appliedByInvoice.get(invoice.id) || 0);
        invoicedByParty.set(partyId, round2((invoicedByParty.get(partyId) || 0) + total));
        directPaidByParty.set(
            partyId,
            round2((directPaidByParty.get(partyId) || 0) + Math.max(0, paid - appliedViaVouchers))
        );
    }

    const settledByParty = new Map();
    for (const voucher of asArray(vouchers)) {
        if (!voucher || typeof voucher !== 'object') continue;
        const partyId = voucher[partyKey];
        if (typeof partyId !== 'string' || !balances.has(partyId)) continue;
        let settled = 0;
        if (voucher.type === 'قبض شيك' || voucher.type === 'صرف شيك') {
            settled = getCheckSettled(voucher);
        } else if (
            voucher.type === 'دفعة عميل' ||
            voucher.type === 'دفعة مورد' ||
            voucher.type === 'قبض نقدي' ||
            voucher.type === 'صرف نقدي'
        ) {
            settled = Math.max(0, Number(voucher.amount) || 0);
        }
        if (settled > 0) {
            settledByParty.set(partyId, round2((settledByParty.get(partyId) || 0) + settled));
        }
    }

    for (const partyId of balances.keys()) {
        balances.set(
            partyId,
            round2(
                (invoicedByParty.get(partyId) || 0) -
                    (directPaidByParty.get(partyId) || 0) -
                    (settledByParty.get(partyId) || 0)
            )
        );
    }
    return balances;
}

function validateStockNonNegative(previousItems, nextItems) {
    const previousById = new Map();
    for (const item of asArray(previousItems)) {
        if (item && typeof item === 'object' && typeof item.id === 'string') {
            previousById.set(item.id, item);
        }
    }

    for (const item of asArray(nextItems)) {
        if (!item || typeof item !== 'object' || typeof item.id !== 'string') continue;
        const stock = item.stock;
        if (!stock || typeof stock !== 'object' || Array.isArray(stock)) continue;
        const previousStock = previousById.get(item.id)?.stock;
        for (const [warehouseId, rawQuantity] of Object.entries(stock)) {
            const quantity = Number(rawQuantity);
            if (!Number.isFinite(quantity)) {
                return {
                    ok: false,
                    code: 'INVALID_STOCK_QUANTITY',
                    error: `كمية المخزون غير صالحة للصنف "${item.name || item.id}" في المستودع ${warehouseId}.`,
                    details: { itemId: item.id, warehouseId },
                };
            }
            if (quantity >= 0) continue;
            const previousQuantity = Number(previousStock?.[warehouseId] ?? 0);
            const isNewNegative = previousQuantity >= 0;
            const isFurtherDecrease = quantity < previousQuantity - EPSILON;
            if (isNewNegative || isFurtherDecrease) {
                return {
                    ok: false,
                    code: 'NEGATIVE_STOCK',
                    error:
                        `لا يمكن حفظ مخزون سالب للصنف "${item.name || item.id}" في المستودع ${warehouseId}. ` +
                        `الكمية الحالية: ${previousQuantity}، الكمية المطلوبة: ${quantity}.`,
                    details: { itemId: item.id, warehouseId, previousQuantity, quantity },
                };
            }
        }
    }
    return { ok: true };
}

function validateInvoiceFields(invoice, kind) {
    if (!invoice || typeof invoice !== 'object' || Array.isArray(invoice)) {
        return { ok: false, code: 'INVALID_INVOICE', error: 'بيانات الفاتورة غير صالحة.' };
    }
    if (typeof invoice.id !== 'string' || !invoice.id.trim()) {
        return { ok: false, code: 'INVALID_INVOICE', error: 'معرّف الفاتورة مطلوب.' };
    }

    const total = Number(invoice.total);
    if (!Number.isFinite(total) || total < 0) {
        return { ok: false, code: 'INVALID_INVOICE_TOTAL', error: `إجمالي الفاتورة ${invoice.id} غير صالح.` };
    }

    if (invoice.paidAmount !== undefined && invoice.paidAmount !== null) {
        const paid = Number(invoice.paidAmount);
        if (!Number.isFinite(paid) || paid < 0) {
            return { ok: false, code: 'INVALID_INVOICE_PAID', error: `المبلغ المدفوع في الفاتورة ${invoice.id} غير صالح.` };
        }
        if (paid > total + EPSILON) {
            return {
                ok: false,
                code: 'INVOICE_OVERPAID',
                error: `المبلغ المدفوع في الفاتورة ${invoice.id} يتجاوز إجماليها (${total}).`,
                details: { invoiceId: invoice.id, total, paid },
            };
        }
    }

    if (invoice.items !== undefined && invoice.items !== null) {
        if (!Array.isArray(invoice.items)) {
            return { ok: false, code: 'INVALID_INVOICE_ITEMS', error: `بنود الفاتورة ${invoice.id} غير صالحة.` };
        }
        for (const line of invoice.items) {
            if (!line || typeof line !== 'object' || typeof line.itemId !== 'string' || !line.itemId.trim()) {
                return { ok: false, code: 'INVALID_INVOICE_ITEM', error: `يوجد بند غير صالح في الفاتورة ${invoice.id}.` };
            }
            const quantity = Number(line.quantity);
            const unitPrice = Number(line.unitPrice);
            const discountPercent = line.discountPercent === undefined ? 0 : Number(line.discountPercent);
            if (!Number.isFinite(quantity) || quantity <= 0) {
                return { ok: false, code: 'INVALID_INVOICE_QUANTITY', error: `كمية غير صالحة في الفاتورة ${invoice.id}.` };
            }
            if (!Number.isFinite(unitPrice) || unitPrice < 0) {
                return { ok: false, code: 'INVALID_INVOICE_PRICE', error: `سعر غير صالح في الفاتورة ${invoice.id}.` };
            }
            if (!Number.isFinite(discountPercent) || discountPercent < 0 || discountPercent > 100) {
                return { ok: false, code: 'INVALID_INVOICE_DISCOUNT', error: `نسبة خصم غير صالحة في الفاتورة ${invoice.id}.` };
            }
        }
    }

    if (kind === 'sales' && typeof invoice.customerId !== 'string') {
        return { ok: false, code: 'INVALID_INVOICE_PARTY', error: `الفاتورة ${invoice.id} لا تشير إلى عميل.` };
    }
    if (kind === 'purchase' && typeof invoice.supplierId !== 'string') {
        return { ok: false, code: 'INVALID_INVOICE_PARTY', error: `الفاتورة ${invoice.id} لا تشير إلى مورد.` };
    }
    return { ok: true };
}

function validateChangedInvoices(previousInvoices, nextInvoices, kind) {
    const previousById = new Map();
    for (const invoice of asArray(previousInvoices)) {
        if (invoice && typeof invoice === 'object' && typeof invoice.id === 'string') {
            previousById.set(invoice.id, invoice);
        }
    }
    for (const invoice of asArray(nextInvoices)) {
        if (!invoice || typeof invoice !== 'object' || typeof invoice.id !== 'string') continue;
        const previous = previousById.get(invoice.id);
        if (previous && JSON.stringify(previous) === JSON.stringify(invoice)) continue;
        const result = validateInvoiceFields(invoice, kind);
        if (!result.ok) return result;
    }
    return { ok: true };
}

function validatePartyCredit(previousState, nextState, config) {
    const prevBalances = computePartyBalances(
        previousState[config.partiesKey],
        previousState[config.invoicesKey],
        previousState.erp_vouchers,
        config.invoicePartyKey
    );
    const nextBalances = computePartyBalances(
        nextState[config.partiesKey],
        nextState[config.invoicesKey],
        nextState.erp_vouchers,
        config.invoicePartyKey
    );

    for (const party of asArray(nextState[config.partiesKey])) {
        if (!party || typeof party !== 'object' || typeof party.id !== 'string') continue;
        const limit = Number(party.creditLimit);
        if (!Number.isFinite(limit) || limit <= 0) continue;
        const previousBalance = Number(prevBalances.get(party.id) ?? 0);
        const nextBalance = Number(nextBalances.get(party.id) ?? 0);
        if (nextBalance > limit + EPSILON && nextBalance > previousBalance + EPSILON) {
            return {
                ok: false,
                code: 'CREDIT_LIMIT_EXCEEDED',
                error:
                    `تجاوز ${config.partyLabel} "${party.name || party.id}" الحد الائتماني. ` +
                    `الرصيد بعد العملية: ${nextBalance}، الحد: ${limit}.`,
                details: {
                    partyId: party.id,
                    previousBalance,
                    nextBalance,
                    creditLimit: limit,
                },
            };
        }
    }
    return { ok: true };
}

const BUSINESS_KEYS = new Set([
    'erp_items',
    'erp_customers',
    'erp_suppliers',
    'erp_sales_invoices',
    'erp_purchase_invoices',
    'erp_vouchers',
]);

function validateBusinessState(previousState, nextState, changedKeys) {
    const changed = new Set(changedKeys);
    if (![...changed].some((key) => BUSINESS_KEYS.has(key))) return { ok: true };

    if (changed.has('erp_items')) {
        const stockResult = validateStockNonNegative(previousState.erp_items, nextState.erp_items);
        if (!stockResult.ok) return stockResult;
    }

    if (changed.has('erp_sales_invoices')) {
        const salesResult = validateChangedInvoices(
            previousState.erp_sales_invoices,
            nextState.erp_sales_invoices,
            'sales'
        );
        if (!salesResult.ok) return salesResult;
    }

    if (changed.has('erp_purchase_invoices')) {
        const purchaseResult = validateChangedInvoices(
            previousState.erp_purchase_invoices,
            nextState.erp_purchase_invoices,
            'purchase'
        );
        if (!purchaseResult.ok) return purchaseResult;
    }

    if (
        changed.has('erp_sales_invoices') ||
        changed.has('erp_customers') ||
        changed.has('erp_vouchers')
    ) {
        const customerResult = validatePartyCredit(previousState, nextState, {
            partiesKey: 'erp_customers',
            invoicesKey: 'erp_sales_invoices',
            invoicePartyKey: 'customerId',
            partyLabel: 'العميل',
        });
        if (!customerResult.ok) return customerResult;
    }

    if (
        changed.has('erp_purchase_invoices') ||
        changed.has('erp_suppliers') ||
        changed.has('erp_vouchers')
    ) {
        const supplierResult = validatePartyCredit(previousState, nextState, {
            partiesKey: 'erp_suppliers',
            invoicesKey: 'erp_purchase_invoices',
            invoicePartyKey: 'supplierId',
            partyLabel: 'المورد',
        });
        if (!supplierResult.ok) return supplierResult;
    }

    return { ok: true };
}

module.exports = {
    BUSINESS_KEYS,
    computePartyBalances,
    computeVoucherAppliedByInvoice,
    getCheckSettled,
    round2,
    validateBusinessState,
    validateChangedInvoices,
    validateInvoiceFields,
    validatePartyCredit,
    validateStockNonNegative,
};
