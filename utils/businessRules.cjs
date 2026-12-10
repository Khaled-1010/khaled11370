'use strict';

/**
 * Server-side business invariants.
 *
 * The UI already validates stock, invoice totals and credit limits, but a trusted
 * authenticated client must never be the only line of defence. These pure
 * functions run in both storage engines before writes are committed, keeping
 * server and Electron behavior consistent.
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

function normalizeUnitFactor(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return 1;
    return Math.round(n * 1_000_000) / 1_000_000;
}

function roundUnitPrice(value) {
    return Math.round((Number(value) || 0) * 1_000_000) / 1_000_000;
}

function resolveLineUnit(item, line) {
    const baseName = String(item?.baseUnitName || '').trim() || 'قطعة';
    const units = Array.isArray(item?.units) ? item.units : [];
    const unitId = typeof line.unitId === 'string' ? line.unitId.trim() : '';
    const unitName = typeof line.unitName === 'string' ? line.unitName.trim() : '';
    if (unitId && unitId !== '__base__') {
        const byId = units.find((unit) => unit && String(unit.id || '').trim() === unitId);
        if (byId) return byId;
    }
    if (unitName) {
        const norm = unitName.toLowerCase();
        if (norm === baseName.toLowerCase()) {
            return { id: '__base__', name: baseName, factor: 1 };
        }
        const byName = units.find(
            (unit) => unit && String(unit.name || '').trim().toLowerCase() === norm
        );
        if (byName) return byName;
    }
    const storedFactor = normalizeUnitFactor(line.unitFactor);
    if ((unitName || unitId) && storedFactor !== 1) {
        return { id: unitId || `legacy_unit_${storedFactor}`, name: unitName || baseName, factor: storedFactor };
    }
    return { id: '__base__', name: baseName, factor: 1 };
}

function validateInvoiceLinePricing(invoice, line, item, kind) {
    const unit = resolveLineUnit(item, line);
    const resolvedFactor = normalizeUnitFactor(unit.factor);
    const unitPrice = Number(line.unitPrice) || 0;

    const declaredFactor = line.unitFactor === undefined || line.unitFactor === null
        ? resolvedFactor
        : Number(line.unitFactor);
    if (!Number.isFinite(declaredFactor) || declaredFactor <= 0) {
        return {
            ok: false,
            code: 'INVALID_INVOICE_UNIT',
            error: `معامل تحويل الوحدة في الفاتورة ${invoice.id} غير صالح.`,
            details: { invoiceId: invoice.id, itemId: line.itemId },
        };
    }

    // نستخدم معامل التحويل المثبت في الفاتورة لضمان بقاء الحسابات صحيحة حتى لو تغيّر الصنف لاحقاً.
    const factor = declaredFactor;
    const baseUnitPrice = roundUnitPrice(unitPrice / factor);

    const declaredBaseQuantity = line.baseQuantity;
    if (declaredBaseQuantity !== undefined && declaredBaseQuantity !== null) {
        const expectedBaseQuantity = roundUnitPrice((Number(line.quantity) || 0) * declaredFactor);
        if (Math.abs(Number(declaredBaseQuantity) - expectedBaseQuantity) > 0.000001) {
            return {
                ok: false,
                code: 'INVALID_INVOICE_UNIT',
                error: `الكمية بالوحدة الأساسية في الفاتورة ${invoice.id} لا تطابق الكمية × معامل التحويل.`,
                details: { invoiceId: invoice.id, itemId: line.itemId },
            };
        }
    }

    const declaredBasePrice = line.baseUnitPrice;
    if (declaredBasePrice !== undefined && declaredBasePrice !== null) {
        const expectedBasePrice = roundUnitPrice(unitPrice / declaredFactor);
        if (Math.abs(Number(declaredBasePrice) - expectedBasePrice) > 0.0001) {
            return {
                ok: false,
                code: 'INVALID_INVOICE_UNIT',
                error: `سعر الوحدة الأساسية في الفاتورة ${invoice.id} لا يطابق سعر الوحدة ÷ معامل التحويل.`,
                details: { invoiceId: invoice.id, itemId: line.itemId },
            };
        }
    }

    if (kind !== 'sales' || !item) return { ok: true };

    const unitMin = unit.minSalePrice !== undefined && unit.minSalePrice !== null
        ? Number(unit.minSalePrice) / factor
        : undefined;
    const unitMax = unit.maxSalePrice !== undefined && unit.maxSalePrice !== null
        ? Number(unit.maxSalePrice) / factor
        : undefined;
    const itemMin = item.minSalePrice !== undefined && item.minSalePrice !== null
        ? Number(item.minSalePrice)
        : undefined;
    const itemMax = item.maxSalePrice !== undefined && item.maxSalePrice !== null
        ? Number(item.maxSalePrice)
        : undefined;
    const effectiveMin = unitMin !== undefined && Number.isFinite(unitMin) ? unitMin : itemMin;
    const effectiveMax = unitMax !== undefined && Number.isFinite(unitMax) ? unitMax : itemMax;
    const tolerance = 0.01;

    if (effectiveMin !== undefined && Number.isFinite(effectiveMin) && baseUnitPrice + tolerance < effectiveMin) {
        return {
            ok: false,
            code: 'BELOW_MIN_SALE_PRICE',
            error: `سعر بيع الصنف "${item.name}" في الفاتورة ${invoice.id} أقل من الحد الأدنى المسموح للوحدة الأساسية (${effectiveMin}).`,
            details: { invoiceId: invoice.id, itemId: item.id, baseUnitPrice, minSalePrice: effectiveMin },
        };
    }
    if (effectiveMax !== undefined && Number.isFinite(effectiveMax) && baseUnitPrice - tolerance > effectiveMax) {
        return {
            ok: false,
            code: 'ABOVE_MAX_SALE_PRICE',
            error: `سعر بيع الصنف "${item.name}" في الفاتورة ${invoice.id} أعلى من الحد الأقصى المسموح للوحدة الأساسية (${effectiveMax}).`,
            details: { invoiceId: invoice.id, itemId: item.id, baseUnitPrice, maxSalePrice: effectiveMax },
        };
    }

    return { ok: true };
}

function validateInvoiceFields(invoice, kind, options) {
    const itemMap = options && options.itemMap instanceof Map ? options.itemMap : null;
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
            const item = itemMap ? itemMap.get(line.itemId) : undefined;
            const unitResult = validateInvoiceLinePricing(invoice, line, item, kind);
            if (!unitResult.ok) return unitResult;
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

function validateChangedInvoices(previousInvoices, nextInvoices, kind, options) {
    const items = options && Array.isArray(options.items) ? options.items : null;
    const itemMap = items
        ? new Map(items.filter((item) => item && typeof item.id === 'string').map((item) => [item.id, item]))
        : null;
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
        const result = validateInvoiceFields(invoice, kind, { itemMap });
        if (!result.ok) return result;
        const totalResult = validateInvoiceTotal(invoice, kind);
        if (!totalResult.ok) return totalResult;
    }
    return { ok: true };
}

const BUILT_IN_ROLE_IDS = new Set(['admin', 'accountant', 'sales', 'warehouse_manager']);

function computeInvoiceTotal(invoice) {
    const items = asArray(invoice.items);
    const linesNet = items.reduce((sum, line) => {
        const qty = Number(line.quantity) || 0;
        const unit = Number(line.unitPrice) || 0;
        const pct = Math.min(100, Math.max(0, Number(line.discountPercent) || 0));
        const lineGross = round2(qty * unit);
        const lineDiscount = round2(lineGross * (pct / 100));
        return sum + round2(lineGross - lineDiscount);
    }, 0);
    const subtotal = invoice.subtotal !== undefined && invoice.subtotal !== null
        ? Number(invoice.subtotal)
        : round2(linesNet);
    const discount = invoice.discount !== undefined && invoice.discount !== null
        ? Number(invoice.discount)
        : 0;
    const taxableBase = round2(Math.max(0, subtotal - discount));
    const taxRate = invoice.taxRate !== undefined && invoice.taxRate !== null
        ? Number(invoice.taxRate)
        : 0;
    const taxAmount = invoice.taxAmount !== undefined && invoice.taxAmount !== null
        ? Number(invoice.taxAmount)
        : round2(taxableBase * (Math.max(0, taxRate) / 100));
    const expensesTotal = invoice.expensesTotal !== undefined && invoice.expensesTotal !== null
        ? Number(invoice.expensesTotal)
        : round2(asArray(invoice.extraExpenses).reduce((sum, entry) => sum + Math.max(0, Number(entry.amount) || 0), 0));
    return round2(taxableBase + taxAmount + Math.max(0, expensesTotal));
}

function validateInvoiceTotal(invoice, kind) {
    const items = asArray(invoice.items);
    if (items.length === 0) return { ok: true };
    const expected = computeInvoiceTotal(invoice);
    const actual = round2(invoice.total);
    if (Math.abs(expected - actual) > 0.05) {
        return {
            ok: false,
            code: 'INVOICE_TOTAL_MISMATCH',
            error: `إجمالي الفاتورة ${invoice.id} لا يطابق مجموع البنود (${actual} ≠ ${expected}).`,
            details: { invoiceId: invoice.id, kind, actual, expected },
        };
    }
    return { ok: true };
}

function collectReferenceIssues(state) {
    const warehouses = asArray(state.erp_warehouses);
    const items = asArray(state.erp_items);
    const transactions = asArray(state.erp_transactions);
    const customers = asArray(state.erp_customers);
    const suppliers = asArray(state.erp_suppliers);
    const salesInvoices = asArray(state.erp_sales_invoices);
    const purchaseInvoices = asArray(state.erp_purchase_invoices);
    const vouchers = asArray(state.erp_vouchers);
    const warehouseIds = new Set(warehouses.map((entry) => entry?.id).filter((id) => typeof id === 'string'));
    const itemIds = new Set(items.map((entry) => entry?.id).filter((id) => typeof id === 'string'));
    const customerIds = new Set(customers.map((entry) => entry?.id).filter((id) => typeof id === 'string'));
    const supplierIds = new Set(suppliers.map((entry) => entry?.id).filter((id) => typeof id === 'string'));
    const accounts = asArray(state.erp_accounts);
    const accountIds = new Set(accounts.map((entry) => entry?.id).filter((id) => typeof id === 'string'));
    const roles = asArray(state.erp_roles);
    const roleIds = new Set(roles.map((entry) => entry?.id).filter((id) => typeof id === 'string'));
    const users = asArray(state.erp_users);
    const stocktakingDrafts = asArray(state.erp_stocktaking_drafts);
    const journalEntries = asArray(state.erp_journal_entries);
    const salesById = new Map(salesInvoices.map((entry) => [entry?.id, entry]));
    const purchasesById = new Map(purchaseInvoices.map((entry) => [entry?.id, entry]));
    const issues = [];

    const addIssue = (code, message, relation, ownerId, targetId, index = '') => {
        issues.push({
            code,
            error: message,
            signature: JSON.stringify([relation, ownerId ?? '', targetId ?? '', index]),
        });
    };

    for (const item of items) {
        if (!item || typeof item !== 'object' || !item.stock || typeof item.stock !== 'object' || Array.isArray(item.stock)) {
            continue;
        }
        for (const warehouseId of Object.keys(item.stock)) {
            if (!warehouseIds.has(warehouseId)) {
                addIssue(
                    'MISSING_WAREHOUSE_REFERENCE',
                    `الصنف "${item.name || item.id}" يشير إلى مستودع غير موجود (${warehouseId}).`,
                    'item-stock-warehouse',
                    item.id,
                    warehouseId
                );
            }
        }
    }

    for (const transaction of transactions) {
        if (!transaction || typeof transaction !== 'object') continue;
        if (!itemIds.has(transaction.itemId)) {
            addIssue(
                'MISSING_ITEM_REFERENCE',
                `الحركة "${transaction.id || ''}" تشير إلى صنف غير موجود (${transaction.itemId ?? ''}).`,
                'transaction-item',
                transaction.id,
                transaction.itemId
            );
        }
        if (!warehouseIds.has(transaction.warehouseId)) {
            addIssue(
                'MISSING_WAREHOUSE_REFERENCE',
                `الحركة "${transaction.id || ''}" تشير إلى مستودع غير موجود (${transaction.warehouseId ?? ''}).`,
                'transaction-warehouse',
                transaction.id,
                transaction.warehouseId
            );
        }
    }

    const collectInvoiceReferences = (invoices, kind, partyIds, partyKey, partyLabel) => {
        for (const invoice of invoices) {
            if (!invoice || typeof invoice !== 'object') continue;
            if (!partyIds.has(invoice[partyKey])) {
                addIssue(
                    kind === 'sales' ? 'MISSING_CUSTOMER_REFERENCE' : 'MISSING_SUPPLIER_REFERENCE',
                    `الفاتورة "${invoice.id || ''}" تشير إلى ${partyLabel} غير موجود (${invoice[partyKey] ?? ''}).`,
                    `invoice-${partyKey}`,
                    invoice.id,
                    invoice[partyKey]
                );
            }
            if (
                typeof invoice.warehouseId === 'string' &&
                invoice.warehouseId.trim() &&
                !warehouseIds.has(invoice.warehouseId)
            ) {
                addIssue(
                    'MISSING_WAREHOUSE_REFERENCE',
                    `الفاتورة "${invoice.id || ''}" تشير إلى مستودع غير موجود (${invoice.warehouseId}).`,
                    'invoice-warehouse',
                    invoice.id,
                    invoice.warehouseId
                );
            }
            asArray(invoice.items).forEach((line, index) => {
                if (!line || typeof line !== 'object' || itemIds.has(line.itemId)) return;
                addIssue(
                    'MISSING_ITEM_REFERENCE',
                    `الفاتورة "${invoice.id || ''}" تحتوي على صنف غير موجود (${line.itemId ?? ''}).`,
                    'invoice-item',
                    invoice.id,
                    line.itemId,
                    index
                );
            });
        }
    };
    collectInvoiceReferences(salesInvoices, 'sales', customerIds, 'customerId', 'عميل');
    collectInvoiceReferences(purchaseInvoices, 'purchase', supplierIds, 'supplierId', 'مورد');

    for (const voucher of vouchers) {
        if (!voucher || typeof voucher !== 'object') continue;
        const linkedSalesInvoice = voucher.linkedInvoiceId
            ? salesById.get(voucher.linkedInvoiceId)
            : undefined;
        const linkedPurchaseInvoice = voucher.linkedInvoiceId
            ? purchasesById.get(voucher.linkedInvoiceId)
            : undefined;
        if (
            voucher.linkedInvoiceId &&
            !linkedSalesInvoice &&
            !linkedPurchaseInvoice
        ) {
            addIssue(
                'MISSING_INVOICE_REFERENCE',
                `السند "${voucher.id || ''}" يشير إلى فاتورة غير موجودة (${voucher.linkedInvoiceId}).`,
                'voucher-invoice',
                voucher.id,
                voucher.linkedInvoiceId
            );
        }
        if (voucher.customerId && !customerIds.has(voucher.customerId)) {
            addIssue(
                'MISSING_CUSTOMER_REFERENCE',
                `السند "${voucher.id || ''}" يشير إلى عميل غير موجود (${voucher.customerId}).`,
                'voucher-customer',
                voucher.id,
                voucher.customerId
            );
        }
        if (voucher.supplierId && !supplierIds.has(voucher.supplierId)) {
            addIssue(
                'MISSING_SUPPLIER_REFERENCE',
                `السند "${voucher.id || ''}" يشير إلى مورد غير موجود (${voucher.supplierId}).`,
                'voucher-supplier',
                voucher.id,
                voucher.supplierId
            );
        }
        if (
            linkedSalesInvoice &&
            voucher.customerId &&
            voucher.customerId !== linkedSalesInvoice.customerId
        ) {
            addIssue(
                'VOUCHER_PARTY_MISMATCH',
                `العميل المرتبط بالسند "${voucher.id || ''}" لا يطابق عميل الفاتورة.`,
                'voucher-sales-party',
                voucher.id,
                voucher.customerId
            );
        }
        if (
            linkedPurchaseInvoice &&
            voucher.supplierId &&
            voucher.supplierId !== linkedPurchaseInvoice.supplierId
        ) {
            addIssue(
                'VOUCHER_PARTY_MISMATCH',
                `المورد المرتبط بالسند "${voucher.id || ''}" لا يطابق مورد الفاتورة.`,
                'voucher-purchase-party',
                voucher.id,
                voucher.supplierId
            );
        }
    }

    // Voucher account references
    for (const voucher of vouchers) {
        if (!voucher || typeof voucher !== 'object') continue;
        const accountRefs = [
            ['voucher-from-account', voucher.fromAccountId],
            ['voucher-to-account', voucher.toAccountId],
        ];
        for (const [relation, accountId] of accountRefs) {
            if (accountId && !accountIds.has(accountId)) {
                addIssue(
                    'MISSING_ACCOUNT_REFERENCE',
                    `السند "${voucher.voucherNumber || voucher.id || ''}" يشير إلى حساب غير موجود (${accountId}).`,
                    relation,
                    voucher.id,
                    accountId
                );
            }
        }
        asArray(voucher.checkInstallments).forEach((installment, index) => {
            if (!installment || typeof installment !== 'object') return;
            if (installment.accountId && !accountIds.has(installment.accountId)) {
                addIssue(
                    'MISSING_ACCOUNT_REFERENCE',
                    `قسط شيك في السند "${voucher.voucherNumber || voucher.id || ''}" يشير إلى حساب غير موجود (${installment.accountId}).`,
                    'voucher-installment-account',
                    voucher.id,
                    installment.accountId,
                    index
                );
            }
        });
    }

    // Journal entry account references
    for (const entry of journalEntries) {
        if (!entry || typeof entry !== 'object') continue;
        asArray(entry.lines).forEach((line, index) => {
            if (!line || typeof line !== 'object') return;
            if (line.accountId && !accountIds.has(line.accountId)) {
                addIssue(
                    'MISSING_ACCOUNT_REFERENCE',
                    `القيد "${entry.id || ''}" يشير إلى حساب غير موجود (${line.accountId}).`,
                    'journal-account',
                    entry.id,
                    line.accountId,
                    index
                );
            }
        });
    }

    // User role references (built-in roles always exist even before the roles store is seeded)
    for (const user of users) {
        if (!user || typeof user !== 'object') continue;
        if (user.roleId && !BUILT_IN_ROLE_IDS.has(user.roleId) && !roleIds.has(user.roleId)) {
            addIssue(
                'MISSING_ROLE_REFERENCE',
                `المستخدم "${user.username || user.id || ''}" يشير إلى دور غير موجود (${user.roleId}).`,
                'user-role',
                user.id,
                user.roleId
            );
        }
    }

    // Stocktaking draft references
    for (const draft of stocktakingDrafts) {
        if (!draft || typeof draft !== 'object') continue;
        if (draft.warehouseId && !warehouseIds.has(draft.warehouseId)) {
            addIssue(
                'MISSING_WAREHOUSE_REFERENCE',
                `مسودة الجرد "${draft.id || ''}" تشير إلى مستودع غير موجود (${draft.warehouseId}).`,
                'stocktaking-warehouse',
                draft.id,
                draft.warehouseId
            );
        }
        asArray(draft.lines).forEach((line, index) => {
            if (!line || typeof line !== 'object') return;
            if (line.itemId && !itemIds.has(line.itemId)) {
                addIssue(
                    'MISSING_ITEM_REFERENCE',
                    `مسودة الجرد "${draft.id || ''}" تحتوي على صنف غير موجود (${line.itemId}).`,
                    'stocktaking-item',
                    draft.id,
                    line.itemId,
                    index
                );
            }
        });
    }

    // Duplicate identifiers (a newly introduced duplicate id is rejected; legacy duplicates are tolerated)
    const duplicateScan = [
        ['erp_warehouses', warehouses],
        ['erp_items', items],
        ['erp_customers', customers],
        ['erp_suppliers', suppliers],
        ['erp_accounts', accounts],
        ['erp_roles', roles],
        ['erp_users', users],
        ['erp_sales_invoices', salesInvoices],
        ['erp_purchase_invoices', purchaseInvoices],
        ['erp_transactions', transactions],
        ['erp_vouchers', vouchers],
        ['erp_journal_entries', journalEntries],
        ['erp_stocktaking_drafts', stocktakingDrafts],
    ];
    for (const [store, records] of duplicateScan) {
        const seen = new Set();
        const reported = new Set();
        for (const record of asArray(records)) {
            if (!record || typeof record !== 'object' || typeof record.id !== 'string') continue;
            if (!seen.has(record.id)) {
                seen.add(record.id);
                continue;
            }
            if (reported.has(record.id)) continue;
            reported.add(record.id);
            addIssue(
                'DUPLICATE_ID',
                `معرّف مكرر (${record.id}) في ${store}.`,
                'duplicate-id',
                store,
                record.id
            );
        }
    }

    return issues;
}

function validateNewReferences(previousState, nextState) {
    const previousSignatures = new Set(
        collectReferenceIssues(previousState).map((issue) => issue.signature)
    );
    const newIssue = collectReferenceIssues(nextState).find(
        (issue) => !previousSignatures.has(issue.signature)
    );
    return newIssue ? { ok: false, code: newIssue.code, error: newIssue.error } : { ok: true };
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
    'erp_warehouses',
    'erp_items',
    'erp_transactions',
    'erp_customers',
    'erp_suppliers',
    'erp_sales_invoices',
    'erp_purchase_invoices',
    'erp_vouchers',
    'erp_accounts',
    'erp_journal_entries',
    'erp_roles',
    'erp_users',
    'erp_stocktaking_drafts',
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
            'sales',
            { items: nextState.erp_items }
        );
        if (!salesResult.ok) return salesResult;
    }

    if (changed.has('erp_purchase_invoices')) {
        const purchaseResult = validateChangedInvoices(
            previousState.erp_purchase_invoices,
            nextState.erp_purchase_invoices,
            'purchase',
            { items: nextState.erp_items }
        );
        if (!purchaseResult.ok) return purchaseResult;
    }

    const referenceResult = validateNewReferences(previousState, nextState);
    if (!referenceResult.ok) return referenceResult;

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
    validateNewReferences,
    validatePartyCredit,
    validateStockNonNegative,
};
