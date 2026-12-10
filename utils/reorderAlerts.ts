import type { AppSettings, InvoiceItem, Item, Warehouse } from '../types.ts';
import { getStorageAuthHeaders } from './storageBridge.ts';
import { getLineBaseQuantity } from './units.ts';

export interface ReorderEmailItemPayload {
    id: string;
    name: string;
    sku: string;
    currentStock: number;
    reorderPoint: number;
    suggestedQty: number;
    unitCost: number;
    lowestWarehouseName?: string;
}

export type SalesItemAlertSeverity = 'out' | 'below_reorder' | 'approaching';

export interface SalesLineStockAlert {
    item: Item;
    warehouseId: string;
    warehouseName: string;
    currentWhStock: number;
    requestedQty: number;
    afterSaleStock: number;
    totalPermittedStock: number;
    otherWarehousesStock: number;
    reorderPoint: number;
    approachingCeiling: number;
    severity: SalesItemAlertSeverity;
    reasonText: string;
    isInsufficient: boolean;
}

export interface SalesCatalogStockAlert {
    item: Item;
    totalPermittedStock: number;
    reorderPoint: number;
    approachingCeiling: number;
    severity: SalesItemAlertSeverity;
    lowestWarehouseId: string;
    lowestWarehouseName: string;
    lowestWarehouseQty: number;
    highestWarehouseId: string;
    highestWarehouseName: string;
    highestWarehouseQty: number;
    reasonText: string;
}

export interface ReorderEmailDispatchResult {
    ok: boolean;
    deliveryMode: 'smtp' | 'preview';
    recipient: string;
    subject: string;
    textBody?: string;
    mailtoUrl?: string;
    messageId?: string;
    sentAt: string;
}

export function isValidEmail(email: string | undefined): boolean {
    if (!email) return false;
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

export function getApproachingReorderCeiling(reorderPoint: number): number {
    const safeReorder = Math.max(0, Number(reorderPoint) || 0);
    if (safeReorder <= 0) return 0;
    return safeReorder + Math.max(2, Math.ceil(safeReorder * 0.25));
}

export function getItemTotalStock(item: Item, warehouses: Warehouse[]): number {
    if (warehouses.length === 0) {
        return Object.values(item.stock).reduce((sum: number, q) => sum + Math.max(0, Number(q) || 0), 0);
    }
    return warehouses.reduce(
        (sum: number, wh) => sum + Math.max(0, Number(item.stock[wh.id] ?? 0)),
        0
    );
}

const SEVERITY_RANK: Record<SalesItemAlertSeverity, number> = {
    out: 0,
    below_reorder: 1,
    approaching: 2,
};

export function evaluateSalesInvoiceDraftAlerts(params: {
    lines: InvoiceItem[];
    items: Item[];
    warehouses: Warehouse[];
    warehouseId: string;
    restoredQtyByItem?: Record<string, number>;
}): SalesLineStockAlert[] {
    const { lines, items, warehouses, warehouseId, restoredQtyByItem } = params;
    if (!lines || lines.length === 0) return [];

    const itemMap = new Map(items.map(i => [i.id, i]));
    const whMap = new Map(warehouses.map(w => [w.id, w]));
    const warehouseName = whMap.get(warehouseId)?.name || 'المستودع المحدد';

    const requestedByItem = new Map<string, number>();
    const orderedItemIds: string[] = [];

    for (const line of lines) {
        if (!line.itemId) continue;
        if (!requestedByItem.has(line.itemId)) {
            orderedItemIds.push(line.itemId);
        }
        requestedByItem.set(
            line.itemId,
            (requestedByItem.get(line.itemId) || 0) + Math.max(0, getLineBaseQuantity(line))
        );
    }

    const alerts: SalesLineStockAlert[] = [];

    for (const itemId of orderedItemIds) {
        const item = itemMap.get(itemId);
        if (!item) continue;

        const restored = Math.max(0, Number(restoredQtyByItem?.[itemId] || 0));
        const rawWhStock = Math.max(0, Number(item.stock[warehouseId] ?? 0));
        const currentWhStock = rawWhStock + restored;
        const requestedQty = requestedByItem.get(itemId) || 0;
        const afterSaleStock = currentWhStock - requestedQty;
        const totalPermittedStock = getItemTotalStock(item, warehouses) + restored;
        const otherWarehousesStock = Math.max(0, totalPermittedStock - currentWhStock);
        const reorderPoint = Math.max(0, Number(item.reorderPoint) || 0);
        const approachingCeiling = getApproachingReorderCeiling(reorderPoint);
        const isInsufficient = requestedQty > currentWhStock;

        let severity: SalesItemAlertSeverity | null = null;
        let reasonText = '';

        if (currentWhStock <= 0) {
            severity = 'out';
            reasonText = 'نفد رصيد الصنف بالكامل في هذا المستودع';
        } else if (isInsufficient) {
            severity = 'out';
            reasonText = 'الكمية المطلوبة تتجاوز الرصيد المتاح في المستودع';
        } else if (afterSaleStock <= 0) {
            severity = 'out';
            reasonText = 'سينفد رصيد الصنف في هذا المستودع فور إتمام الفاتورة';
        } else if (reorderPoint > 0 && currentWhStock <= reorderPoint) {
            severity = 'below_reorder';
            reasonText = 'الرصيد الحالي وصل إلى حد إعادة الطلب أو دونه';
        } else if (reorderPoint > 0 && afterSaleStock <= reorderPoint) {
            severity = 'below_reorder';
            reasonText = 'سينخفض الرصيد بعد البيع إلى حد إعادة الطلب أو دونه';
        } else if (reorderPoint > 0 && afterSaleStock <= approachingCeiling) {
            severity = 'approaching';
            reasonText =
                currentWhStock <= approachingCeiling
                    ? 'الرصيد الحالي قريب من حد إعادة الطلب'
                    : 'سيقترب الرصيد من حد إعادة الطلب بعد إتمام الفاتورة';
        }

        if (!severity) continue;

        alerts.push({
            item,
            warehouseId,
            warehouseName,
            currentWhStock,
            requestedQty,
            afterSaleStock,
            totalPermittedStock,
            otherWarehousesStock,
            reorderPoint,
            approachingCeiling,
            severity,
            reasonText,
            isInsufficient,
        });
    }

    return alerts.sort(
        (a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.afterSaleStock - b.afterSaleStock
    );
}

export function buildSalesStockWatchlist(
    items: Item[],
    warehouses: Warehouse[]
): SalesCatalogStockAlert[] {
    const activeWarehouses = warehouses.filter(w => w.isActive !== false);
    const whCandidates = activeWarehouses.length > 0 ? activeWarehouses : warehouses;

    const results: SalesCatalogStockAlert[] = [];

    for (const item of items) {
        const totalPermittedStock = getItemTotalStock(item, whCandidates);
        const reorderPoint = Math.max(0, Number(item.reorderPoint) || 0);
        const approachingCeiling = getApproachingReorderCeiling(reorderPoint);

        let severity: SalesItemAlertSeverity | null = null;
        let reasonText = '';

        if (totalPermittedStock <= 0) {
            severity = 'out';
            reasonText = 'نفد الرصيد بالكامل من المستودعات المتاحة';
        } else if (reorderPoint > 0 && totalPermittedStock <= reorderPoint) {
            severity = 'below_reorder';
            reasonText = 'وصل المخزون الإجمالي إلى حد إعادة الطلب أو دونه';
        } else if (reorderPoint > 0 && totalPermittedStock <= approachingCeiling) {
            severity = 'approaching';
            reasonText = 'اقترب المخزون الإجمالي من حد إعادة الطلب';
        }

        if (!severity) continue;

        let lowestWh = whCandidates[0];
        let lowestQty = lowestWh ? Math.max(0, Number(item.stock[lowestWh.id] ?? 0)) : 0;
        let highestWh = whCandidates[0];
        let highestQty = highestWh ? Math.max(0, Number(item.stock[highestWh.id] ?? 0)) : 0;

        for (const wh of whCandidates) {
            const qty = Math.max(0, Number(item.stock[wh.id] ?? 0));
            if (qty < lowestQty) {
                lowestQty = qty;
                lowestWh = wh;
            }
            if (qty > highestQty) {
                highestQty = qty;
                highestWh = wh;
            }
        }

        results.push({
            item,
            totalPermittedStock,
            reorderPoint,
            approachingCeiling,
            severity,
            lowestWarehouseId: lowestWh?.id || '',
            lowestWarehouseName: lowestWh?.name || '—',
            lowestWarehouseQty: lowestQty,
            highestWarehouseId: highestWh?.id || '',
            highestWarehouseName: highestWh?.name || '—',
            highestWarehouseQty: highestQty,
            reasonText,
        });
    }

    return results.sort(
        (a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.totalPermittedStock - b.totalPermittedStock
    );
}

export function buildReorderEmailPayloads(
    items: Item[],
    warehouses: Warehouse[],
    triggerLevel: 'reorder' | 'out_only' = 'reorder'
): ReorderEmailItemPayload[] {
    const activeWarehouses = warehouses.filter(w => w.isActive !== false);
    const whCandidates = activeWarehouses.length > 0 ? activeWarehouses : warehouses;

    const results: ReorderEmailItemPayload[] = [];
    for (const item of items) {
        const currentStock = getItemTotalStock(item, warehouses);
        const matches =
            triggerLevel === 'out_only'
                ? currentStock === 0
                : currentStock <= item.reorderPoint;
        if (!matches) continue;

        let lowestWh = whCandidates[0];
        let lowestQty = lowestWh ? Math.max(0, Number(item.stock[lowestWh.id] ?? 0)) : 0;
        for (const wh of whCandidates) {
            const q = Math.max(0, Number(item.stock[wh.id] ?? 0));
            if (q < lowestQty) {
                lowestQty = q;
                lowestWh = wh;
            }
        }

        const targetBuffer = Math.max(item.reorderPoint * 2, item.reorderPoint + 5, 5);
        const suggestedQty = Math.max(1, targetBuffer - currentStock);

        results.push({
            id: item.id,
            name: item.name,
            sku: item.sku,
            currentStock,
            reorderPoint: item.reorderPoint,
            suggestedQty,
            unitCost: item.purchasePrice,
            lowestWarehouseName: lowestWh?.name,
        });
    }

    return results.sort((a, b) => a.currentStock - b.currentStock);
}

export async function dispatchReorderEmail(params: {
    settings: AppSettings;
    alertItems: ReorderEmailItemPayload[];
    isTest?: boolean;
}): Promise<ReorderEmailDispatchResult> {
    const payload = {
        managerEmail: params.settings.managerEmail?.trim() || '',
        managerName: params.settings.managerName?.trim(),
        companyName: params.settings.companyName,
        currencySymbol: params.settings.currencySymbol || 'ج.م',
        alertItems: params.alertItems,
        isTest: Boolean(params.isTest),
    };

    if (typeof window !== 'undefined' && window.electronAlerts?.isElectron) {
        return window.electronAlerts.sendReorderEmail(payload);
    }

    const response = await fetch('/api/alerts/reorder-email', {
        method: 'POST',
        credentials: 'include',
        headers: getStorageAuthHeaders(true),
        body: JSON.stringify(payload),
    });

    const data = await response.json();
    if (!response.ok) {
        throw new Error(data?.error || 'فشل إرسال تنبيه البريد الإلكتروني.');
    }
    return data as ReorderEmailDispatchResult;
}
