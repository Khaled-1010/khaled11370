import assert from 'node:assert/strict';
import test from 'node:test';
import {
    findItemUnit,
    fromBaseQuantity,
    getDefaultSaleUnit,
    getEffectiveMaxSaleBase,
    getEffectiveMinSaleBase,
    getItemUnits,
    getLineBaseQuantity,
    getLineBaseUnitPrice,
    getUnitMaxSalePrice,
    getUnitMinSalePrice,
    resolveBaseSalePrice,
    resolveLineUnit,
    resolveUnitPurchasePrice,
    resolveUnitSalePrice,
    toBaseQuantity,
    toBaseUnitPrice,
} from '../utils/units.ts';

const makeItem = (overrides = {}) => ({
    id: 'item-1',
    name: 'صنف اختبار',
    description: '',
    sku: 'SKU-1',
    category: 'عام',
    stock: { w1: 24 },
    reorderPoint: 5,
    purchasePrice: 8,
    salePrice: 10,
    baseUnitName: 'قطعة',
    units: [
        {
            id: 'carton',
            name: 'كرتونة',
            factor: 12,
            salePrice: 120,
            purchasePrice: 96,
            minSalePrice: 108,
            maxSalePrice: 144,
        },
    ],
    ...overrides,
});

test('quantities and prices convert between cartons and base pieces', () => {
    assert.equal(toBaseQuantity(2, 12), 24);
    assert.equal(fromBaseQuantity(24, 12), 2);
    assert.equal(toBaseUnitPrice(120, 12), 10);
    assert.equal(toBaseQuantity(0.5, 12), 6);
});

test('item units expose the base unit first and ignore duplicate or invalid entries', () => {
    const item = makeItem({
        units: [
            { id: 'carton', name: 'كرتونة', factor: 12 },
            { id: 'dup', name: ' قطعة ', factor: 1 },
            { id: 'bad', name: 'علبة', factor: 0 },
            { id: 'pack', name: 'علبة', factor: 6 },
        ],
    });
    const units = getItemUnits(item);
    assert.deepEqual(
        units.map(unit => `${unit.name}:${unit.factor}`),
        ['قطعة:1', 'كرتونة:12', 'علبة:6']
    );
    assert.equal(findItemUnit(item, 'pack').name, 'علبة');
});

test('a default sale unit replaces the implicit base default', () => {
    const item = makeItem({
        units: [{ id: 'carton', name: 'كرتونة', factor: 12, isDefaultSale: true }],
    });
    assert.equal(getDefaultSaleUnit(item).name, 'كرتونة');
    assert.equal(getDefaultSaleUnit(makeItem({ units: [] })).name, 'قطعة');
});

test('unit sale prices follow explicit prices, then pricing levels, then the base price', () => {
    const item = makeItem({
        salePrice: 10,
        priceLevels: [{ name: 'جملة', price: 9 }],
    });
    const carton = findItemUnit(item, 'carton');
    assert.equal(resolveBaseSalePrice(item, 'جملة'), 9);
    assert.equal(resolveUnitSalePrice(item, carton, 'جملة'), 120);

    const itemWithoutOverride = makeItem({
        units: [{ id: 'carton', name: 'كرتونة', factor: 12 }],
        priceLevels: [{ name: 'جملة', price: 9 }],
    });
    const plainCarton = findItemUnit(itemWithoutOverride, 'carton');
    assert.equal(resolveUnitSalePrice(itemWithoutOverride, plainCarton, 'جملة'), 108);
    assert.equal(resolveUnitPurchasePrice(itemWithoutOverride, plainCarton), 96);
});

test('saved invoice lines always reduce stock by their base quantity', () => {
    const line = { quantity: 2, unitPrice: 120, unitFactor: 12, baseQuantity: 24, baseUnitPrice: 10 };
    assert.equal(getLineBaseQuantity(line), 24);
    assert.equal(getLineBaseUnitPrice(line), 10);
    assert.equal(getLineBaseQuantity({ quantity: 3, unitPrice: 10 }), 3);
});

test('price limits resolve per unit and fall back to the item base limits', () => {
    const item = makeItem({ minSalePrice: 9, maxSalePrice: 12 });
    const carton = findItemUnit(item, 'carton');
    assert.equal(getEffectiveMinSaleBase(item, carton), 9);
    assert.equal(getEffectiveMaxSaleBase(item, carton), 12);
    assert.equal(getUnitMinSalePrice(item, carton), 108);
    assert.equal(getUnitMaxSalePrice(item, carton), 144);

    const itemWithoutUnitLimits = makeItem({
        minSalePrice: 9,
        maxSalePrice: 12,
        units: [{ id: 'carton', name: 'كرتونة', factor: 12 }],
    });
    const plainCarton = findItemUnit(itemWithoutUnitLimits, 'carton');
    assert.equal(getEffectiveMinSaleBase(itemWithoutUnitLimits, plainCarton), 9);
    assert.equal(getUnitMinSalePrice(itemWithoutUnitLimits, plainCarton), 108);
});

test('invoice lines whose unit was later removed keep their stored name and factor', () => {
    const item = makeItem({ units: [] });
    const resolved = resolveLineUnit(item, {
        unitId: 'removed-unit',
        unitName: 'كرتونة',
        unitFactor: 12,
    });
    assert.equal(resolved.name, 'كرتونة');
    assert.equal(resolved.factor, 12);
    assert.equal(getLineBaseQuantity({ quantity: 2, unitPrice: 120, unitId: 'removed-unit', unitName: 'كرتونة', unitFactor: 12 }), 24);
});
