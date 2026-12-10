import type { Item, ItemUnit, InvoiceItem } from '../types.ts';

export const DEFAULT_BASE_UNIT_NAME = 'قطعة';

export function normalizeBaseUnitName(name?: string): string {
    const v = String(name || '').trim();
    return v || DEFAULT_BASE_UNIT_NAME;
}

export function normalizeUnitFactor(factor: unknown): number {
    const n = Number(factor);
    if (!Number.isFinite(n) || n <= 0) return 1;
    return Math.round(n * 1_000_000) / 1_000_000;
}

function toOptionalNonNegative(v: unknown): number | undefined {
    if (v === undefined || v === null || v === '') return undefined;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) return undefined;
    return Math.round(n * 1_000_000) / 1_000_000;
}

export function getItemUnits(item: Pick<Item, 'baseUnitName' | 'units'>): ItemUnit[] {
    const baseName = normalizeBaseUnitName(item.baseUnitName);
    const base: ItemUnit = {
        id: '__base__',
        name: baseName,
        factor: 1,
        isDefaultSale: true,
        isDefaultPurchase: true,
    };

    const extras: ItemUnit[] = [];
    const seen = new Set<string>([baseName.toLowerCase()]);
    for (const raw of item.units || []) {
        if (!raw || typeof raw !== 'object') continue;
        const name = String((raw as ItemUnit).name || '').trim();
        if (!name) continue;
        const rawFactor = Number((raw as ItemUnit).factor);
        if (!Number.isFinite(rawFactor) || rawFactor <= 0) continue;
        const key = name.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const factor = normalizeUnitFactor(rawFactor);
        extras.push({
            id: String((raw as ItemUnit).id || `u_${name}`),
            name,
            factor,
            salePrice: toOptionalNonNegative((raw as ItemUnit).salePrice),
            purchasePrice: toOptionalNonNegative((raw as ItemUnit).purchasePrice),
            minSalePrice: toOptionalNonNegative((raw as ItemUnit).minSalePrice),
            maxSalePrice: toOptionalNonNegative((raw as ItemUnit).maxSalePrice),
            isDefaultSale: Boolean((raw as ItemUnit).isDefaultSale),
            isDefaultPurchase: Boolean((raw as ItemUnit).isDefaultPurchase),
        });
    }

    if (extras.some((u) => u.isDefaultSale)) base.isDefaultSale = false;
    if (extras.some((u) => u.isDefaultPurchase)) base.isDefaultPurchase = false;

    return [base, ...extras];
}

export function getDefaultSaleUnit(item: Pick<Item, 'baseUnitName' | 'units'>): ItemUnit {
    const units = getItemUnits(item);
    return units.find((u) => u.isDefaultSale) || units[0];
}

export function getDefaultPurchaseUnit(item: Pick<Item, 'baseUnitName' | 'units'>): ItemUnit {
    const units = getItemUnits(item);
    return units.find((u) => u.isDefaultPurchase) || units[0];
}

export function findItemUnit(
    item: Pick<Item, 'baseUnitName' | 'units'>,
    unitId?: string,
    unitName?: string,
): ItemUnit {
    const units = getItemUnits(item);
    if (unitId) {
        const byId = units.find((u) => u.id === unitId);
        if (byId) return byId;
    }
    if (unitName) {
        const norm = String(unitName).trim().toLowerCase();
        const byName = units.find((u) => u.name.trim().toLowerCase() === norm);
        if (byName) return byName;
    }
    return units[0];
}

/**
 * يحل وحدة بند فاتورة محفوظ. إن كانت الوحدة حُذفت من الصنف لاحقاً، نحتفظ
 * باسمها ومعاملها المحفوظين في الفاتورة حتى تبقى الكميات والأسعار سليمة.
 */
export function resolveLineUnit(
    item: Pick<Item, 'baseUnitName' | 'units'>,
    line: Pick<InvoiceItem, 'unitId' | 'unitName' | 'unitFactor'>,
): ItemUnit {
    const units = getItemUnits(item);
    const unitId = String(line.unitId || '').trim();
    const unitName = String(line.unitName || '').trim();
    if (unitId) {
        const byId = units.find((u) => u.id === unitId);
        if (byId) return byId;
    }
    if (unitName) {
        const norm = unitName.toLowerCase();
        const byName = units.find((u) => u.name.trim().toLowerCase() === norm);
        if (byName) return byName;
    }
    const storedFactor = normalizeUnitFactor(line.unitFactor ?? 1);
    if (unitName || storedFactor !== 1) {
        return {
            id: unitId || `legacy_unit_${storedFactor}`,
            name: unitName || units[0].name,
            factor: storedFactor,
        };
    }
    return units[0];
}

export function toBaseQuantity(quantity: number, factor: number): number {
    const q = Number(quantity) || 0;
    const f = normalizeUnitFactor(factor);
    return Math.round((q * f + Number.EPSILON) * 1_000_000) / 1_000_000;
}

export function fromBaseQuantity(baseQuantity: number, factor: number): number {
    const q = Number(baseQuantity) || 0;
    const f = normalizeUnitFactor(factor);
    if (f === 0) return 0;
    return Math.round((q / f + Number.EPSILON) * 1_000_000) / 1_000_000;
}

export function toBaseUnitPrice(unitPrice: number, factor: number): number {
    const p = Number(unitPrice) || 0;
    const f = normalizeUnitFactor(factor);
    if (f === 0) return 0;
    return Math.round((p / f + Number.EPSILON) * 1_000_000) / 1_000_000;
}

export function fromBaseUnitPrice(baseUnitPrice: number, factor: number): number {
    const p = Number(baseUnitPrice) || 0;
    const f = normalizeUnitFactor(factor);
    return Math.round((p * f + Number.EPSILON) * 1_000_000) / 1_000_000;
}

export function resolveBaseSalePrice(item: Item, levelName?: string): number {
    const fallback = Math.max(0, Number(item.salePrice) || 0);
    const name = String(levelName || '').trim();
    if (!name) return fallback;
    const match = (item.priceLevels || []).find(
        (level) => String(level.name || '').trim().toLowerCase() === name.toLowerCase(),
    );
    if (!match) return fallback;
    const price = Math.max(0, Number(match.price) || 0);
    return price > 0 ? price : fallback;
}

export function resolveUnitSalePrice(item: Item, unit: ItemUnit, levelName?: string): number {
    if (unit.salePrice !== undefined && unit.salePrice !== null && Number(unit.salePrice) > 0) {
        return Math.max(0, Number(unit.salePrice) || 0);
    }
    const basePrice = resolveBaseSalePrice(item, levelName);
    return fromBaseUnitPrice(basePrice, unit.factor);
}

export function resolveUnitPurchasePrice(item: Item, unit: ItemUnit): number {
    if (unit.purchasePrice !== undefined && unit.purchasePrice !== null && Number(unit.purchasePrice) > 0) {
        return Math.max(0, Number(unit.purchasePrice) || 0);
    }
    const base = Math.max(0, Number(item.purchasePrice) || 0);
    return fromBaseUnitPrice(base, unit.factor);
}

export function getLineBaseQuantity(line: Pick<InvoiceItem, 'quantity' | 'unitFactor' | 'baseQuantity'>): number {
    if (line.baseQuantity !== undefined && line.baseQuantity !== null && Number.isFinite(Number(line.baseQuantity))) {
        const bq = Number(line.baseQuantity);
        if (bq > 0) return bq;
    }
    return toBaseQuantity(Number(line.quantity) || 0, normalizeUnitFactor(line.unitFactor ?? 1));
}

export function getLineBaseUnitPrice(line: Pick<InvoiceItem, 'unitPrice' | 'unitFactor' | 'baseUnitPrice'>): number {
    if (line.baseUnitPrice !== undefined && line.baseUnitPrice !== null && Number.isFinite(Number(line.baseUnitPrice))) {
        return Math.max(0, Number(line.baseUnitPrice) || 0);
    }
    return toBaseUnitPrice(Number(line.unitPrice) || 0, normalizeUnitFactor(line.unitFactor ?? 1));
}

export function getEffectiveMinSaleBase(item: Item, unit: ItemUnit): number | undefined {
    if (unit.minSalePrice !== undefined && unit.minSalePrice !== null && Number.isFinite(Number(unit.minSalePrice))) {
        return toBaseUnitPrice(Number(unit.minSalePrice), unit.factor);
    }
    if (item.minSalePrice !== undefined && item.minSalePrice !== null && Number.isFinite(Number(item.minSalePrice))) {
        return Math.max(0, Number(item.minSalePrice) || 0);
    }
    return undefined;
}

export function getEffectiveMaxSaleBase(item: Item, unit: ItemUnit): number | undefined {
    if (unit.maxSalePrice !== undefined && unit.maxSalePrice !== null && Number.isFinite(Number(unit.maxSalePrice))) {
        return toBaseUnitPrice(Number(unit.maxSalePrice), unit.factor);
    }
    if (item.maxSalePrice !== undefined && item.maxSalePrice !== null && Number.isFinite(Number(item.maxSalePrice))) {
        return Math.max(0, Number(item.maxSalePrice) || 0);
    }
    return undefined;
}

/** الحد الأدنى لسعر بيع الوحدة المختارة كما يعرضه المستخدم (وليس مكافئ الوحدة الأساسية). */
export function getUnitMinSalePrice(item: Item, unit: ItemUnit): number | undefined {
    if (unit.minSalePrice !== undefined && unit.minSalePrice !== null && Number.isFinite(Number(unit.minSalePrice))) {
        return Math.max(0, Number(unit.minSalePrice) || 0);
    }
    if (item.minSalePrice !== undefined && item.minSalePrice !== null && Number.isFinite(Number(item.minSalePrice))) {
        return fromBaseUnitPrice(Number(item.minSalePrice) || 0, unit.factor);
    }
    return undefined;
}

/** الحد الأقصى لسعر بيع الوحدة المختارة كما يعرضه المستخدم. */
export function getUnitMaxSalePrice(item: Item, unit: ItemUnit): number | undefined {
    if (unit.maxSalePrice !== undefined && unit.maxSalePrice !== null && Number.isFinite(Number(unit.maxSalePrice))) {
        return Math.max(0, Number(unit.maxSalePrice) || 0);
    }
    if (item.maxSalePrice !== undefined && item.maxSalePrice !== null && Number.isFinite(Number(item.maxSalePrice))) {
        return fromBaseUnitPrice(Number(item.maxSalePrice) || 0, unit.factor);
    }
    return undefined;
}

/**
 * يبني بند فاتورة محلياً (بوحدة العرض) من بند محفوظ.
 * البنود المحفوظة تحتفظ بالكمية والسعر بوحدة الفاتورة نفسها، لذا نستخدمهما مباشرة.
 */
export function toDisplayLineValues(
    item: Item,
    line: Pick<InvoiceItem, 'quantity' | 'unitPrice' | 'unitId' | 'unitName' | 'unitFactor'>,
): { unit: ItemUnit; quantity: number; unitPrice: number } {
    const unit = resolveLineUnit(item, line);
    const quantity = Math.max(0, Number(line.quantity) || 0);
    const unitPrice = Math.max(0, Number(line.unitPrice) || 0);
    return { unit, quantity, unitPrice };
}

export function formatUnitFactor(factor: number): string {
    const f = normalizeUnitFactor(factor);
    return Number.isInteger(f) ? String(f) : String(f);
}
