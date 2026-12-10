import type { Item, PurchaseInvoice, SalesInvoice, Transaction, Warehouse } from '../types.ts';

export interface WarehouseStats {
    distinctItems: number;
    totalUnits: number;
    costValue: number;
    saleValue: number;
    lowStockItems: number;
    txCount: number;
}

export function normalizeWarehouseCode(code: string): string {
    return String(code || '').trim().replace(/\s+/g, ' ').toUpperCase();
}

export function suggestWarehouseCode(warehouses: Warehouse[]): string {
    const used = new Set(
        warehouses
            .map((warehouse) => normalizeWarehouseCode(String(warehouse.code || '')))
            .filter(Boolean)
    );
    let index = warehouses.length + 1;
    while (used.has(normalizeWarehouseCode(`WH-${String(index).padStart(2, '0')}`))) {
        index += 1;
    }
    return `WH-${String(index).padStart(2, '0')}`;
}

export function validateWarehouseFields(
    warehouses: Warehouse[],
    draft: Pick<Warehouse, 'code' | 'name' | 'location'>,
    editingId?: string,
): string | null {
    const code = normalizeWarehouseCode(String(draft.code || ''));
    const name = String(draft.name || '').trim();
    const location = String(draft.location || '').trim();
    if (!code || !name || !location) {
        return 'يرجى إدخال كود المستودع، الاسم، والموقع.';
    }
    if (warehouses.some((warehouse) => warehouse.id !== editingId && String(warehouse.name || '').trim().toLowerCase() === name.toLowerCase())) {
        return `يوجد مستودع آخر مسجل باسم "${name}".`;
    }
    if (warehouses.some((warehouse) => warehouse.id !== editingId && normalizeWarehouseCode(String(warehouse.code || '')) === code)) {
        return `الكود "${code}" مستخدم بالفعل لمستودع آخر.`;
    }
    return null;
}

export function getWarehouseDeleteBlockReason(params: {
    warehouses: Warehouse[];
    warehouse: Warehouse;
    defaultWarehouseId?: string;
    items: Item[];
    transactions: Transaction[];
    salesInvoices: SalesInvoice[];
    purchaseInvoices: PurchaseInvoice[];
}): string | null {
    const { warehouses, warehouse, defaultWarehouseId, items, transactions, salesInvoices, purchaseInvoices } = params;
    if (warehouses.length <= 1) {
        return 'لا يمكن حذف جميع المستودعات؛ يجب أن يبقى مستودع واحد على الأقل في النظام.';
    }
    if (warehouse.id === defaultWarehouseId) {
        return 'لا يمكن حذف المستودع الافتراضي المحدد في إعدادات النظام. قم بتغيير المستودع الافتراضي أولاً.';
    }
    const totalUnits = items.reduce(
        (sum, item) => sum + Math.max(0, Number(item.stock?.[warehouse.id] ?? 0)),
        0,
    );
    if (totalUnits > 0) {
        return `لا يمكن حذف المستودع "${warehouse.name}" لاحتوائه على أرصدة مخزنية. قم بتحويل الأرصدة لمستودع آخر أولاً.`;
    }
    const txCount = transactions.filter((tx) => tx.warehouseId === warehouse.id).length;
    if (txCount > 0) {
        return `لا يمكن حذف المستودع "${warehouse.name}" لارتباطه بـ ${txCount} حركة مخزنية. يمكنك تعطيل حالته بدلاً من الحذف.`;
    }
    const invoiceCount =
        salesInvoices.filter((invoice) => invoice.warehouseId === warehouse.id).length +
        purchaseInvoices.filter((invoice) => invoice.warehouseId === warehouse.id).length;
    if (invoiceCount > 0) {
        return `لا يمكن حذف المستودع "${warehouse.name}" لارتباطه بـ ${invoiceCount} فاتورة مبيعات/مشتريات. يمكنك تعطيل حالته بدلاً من الحذف.`;
    }
    return null;
}

export function validateWarehouseTransfer(params: {
    fromWarehouseId: string;
    toWarehouseId: string;
    itemId: string;
    quantity: unknown;
    warehouses: Warehouse[];
    items: Item[];
}): { ok: true; quantity: number } | { ok: false; error: string } {
    const { fromWarehouseId, toWarehouseId, itemId, quantity, warehouses, items } = params;
    if (!fromWarehouseId || !toWarehouseId || !itemId) {
        return { ok: false, error: 'يرجى تحديد المستودع المصدر والوجهة والصنف.' };
    }
    if (fromWarehouseId === toWarehouseId) {
        return { ok: false, error: 'يجب أن يكون المستودع الوجهة مختلفاً عن المستودع المصدر.' };
    }
    const source = warehouses.find((warehouse) => warehouse.id === fromWarehouseId);
    const destination = warehouses.find((warehouse) => warehouse.id === toWarehouseId);
    if (!source || !destination) {
        return { ok: false, error: 'المستودع المصدر أو الوجهة غير مسجل.' };
    }
    if (source.isActive === false) {
        return { ok: false, error: `المستودع المصدر "${source.name}" موقوف ولا يمكن التحويل منه.` };
    }
    if (destination.isActive === false) {
        return { ok: false, error: `المستودع الوجهة "${destination.name}" موقوف ولا يمكن التحويل إليه.` };
    }
    const item = items.find((candidate) => candidate.id === itemId);
    if (!item) {
        return { ok: false, error: 'الصنف المحدد غير مسجل.' };
    }
    const qty = Math.floor(Number(quantity) || 0);
    if (!Number.isFinite(qty) || qty <= 0) {
        return { ok: false, error: 'يرجى إدخال كمية صحيحة أكبر من صفر.' };
    }
    const available = Math.max(0, Number(item.stock?.[fromWarehouseId] ?? 0));
    if (qty > available) {
        return { ok: false, error: `الكمية المطلوبة (${qty}) تتجاوز الرصيد المتاح بالمستودع المصدر (${available}).` };
    }
    return { ok: true, quantity: qty };
}
