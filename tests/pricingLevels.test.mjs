import assert from 'node:assert/strict';
import test from 'node:test';
import {
    collectPricingLevelNames,
    normalizePricingLevelName,
    resolveItemSalePrice,
} from '../utils/pricing.ts';

const makeItem = (overrides = {}) => ({
    id: 'item-1',
    name: 'صنف اختبار',
    description: '',
    sku: 'SKU-1',
    category: 'عام',
    stock: {},
    reorderPoint: 5,
    purchasePrice: 10,
    salePrice: 20,
    ...overrides,
});

test('pricing level names are trimmed and deduplicated across items', () => {
    const items = [
        makeItem({
            priceLevels: [
                { name: ' جملة ', price: 15 },
                { name: 'جملة', price: 14 },
                { name: 'تجزئة', price: 25 },
            ],
        }),
        makeItem({ id: 'item-2', priceLevels: [{ name: 'مميز', price: 30 }] }),
    ];

    const names = collectPricingLevelNames(items);

    assert.equal(new Set(names).size, names.length);
    assert.deepEqual(new Set(names), new Set(['جملة', 'تجزئة', 'مميز']));
});

test('item sale price follows the selected level and falls back when missing or zero', () => {
    const item = makeItem({
        salePrice: 20,
        priceLevels: [
            { name: 'جملة', price: 15 },
            { name: 'مميز', price: 0 },
        ],
    });

    assert.equal(resolveItemSalePrice(item, ' جملة '), 15);
    assert.equal(resolveItemSalePrice(item, 'غير موجود'), 20);
    assert.equal(resolveItemSalePrice(item, 'مميز'), 20);
    assert.equal(resolveItemSalePrice(item), 20);
    assert.equal(normalizePricingLevelName('  جملة  '), 'جملة');
});
