import type { Item } from '../types.ts';

/** القيمة الفارغة تعني استخدام سعر البيع الافتراضي للصنف. */
export const DEFAULT_PRICING_LEVEL = '';

export const normalizePricingLevelName = (value?: string): string => String(value || '').trim();

/** يجمع أسماء مستويات التسعير المعرّفة على كل الأصناف، بدون تكرار، للاستخدام في قوائم الاختيار. */
export const collectPricingLevelNames = (items: Item[]): string[] => {
    const names = new Set<string>();
    for (const item of items) {
        for (const level of item.priceLevels || []) {
            const name = normalizePricingLevelName(level.name);
            if (name) names.add(name);
        }
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b, 'ar'));
};

/** يعيد سعر البيع المناسب للصنف حسب مستوى التسعير المطلوب، مع الرجوع للسعر الافتراضي. */
export const resolveItemSalePrice = (item: Item, levelName?: string): number => {
    const fallback = Math.max(0, Number(item.salePrice) || 0);
    const name = normalizePricingLevelName(levelName);
    if (!name) return fallback;
    const match = (item.priceLevels || []).find(
        level => normalizePricingLevelName(level.name).toLowerCase() === name.toLowerCase()
    );
    if (!match) return fallback;
    const price = Math.max(0, Number(match.price) || 0);
    return price > 0 ? price : fallback;
};
