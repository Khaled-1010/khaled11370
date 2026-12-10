import assert from 'node:assert/strict';
import test from 'node:test';
import {
    getWarehouseDeleteBlockReason,
    normalizeWarehouseCode,
    suggestWarehouseCode,
    validateWarehouseFields,
    validateWarehouseTransfer,
} from '../utils/warehouses.ts';

const warehouse = (overrides = {}) => ({
    id: 'wh-1',
    code: 'WH-01',
    name: 'المستودع الرئيسي',
    location: 'القاهرة',
    isActive: true,
    ...overrides,
});

const item = (overrides = {}) => ({
    id: 'item-1',
    name: 'صنف اختبار',
    description: '',
    sku: 'SKU-1',
    category: 'عام',
    stock: { 'wh-1': 10, 'wh-2': 3 },
    reorderPoint: 2,
    purchasePrice: 4,
    salePrice: 6,
    ...overrides,
});

test('warehouse codes are normalized and suggested codes stay unique', () => {
    assert.equal(normalizeWarehouseCode(' wh-01 '), 'WH-01');
    assert.equal(
        suggestWarehouseCode([warehouse(), warehouse({ id: 'wh-2', code: 'WH-02' })]),
        'WH-03'
    );
    assert.equal(
        suggestWarehouseCode([warehouse(), warehouse({ id: 'wh-2', code: 'wh-02' })]),
        'WH-03'
    );
});

test('warehouse fields reject missing values and duplicate names or codes', () => {
    const existing = [warehouse()];
    assert.match(validateWarehouseFields(existing, { code: '', name: 'فرع', location: 'موقع' }) || '', /كود المستودع/);
    assert.match(validateWarehouseFields(existing, { code: 'WH-99', name: 'المستودع الرئيسي', location: 'موقع' }) || '', /اسم/);
    assert.match(validateWarehouseFields(existing, { code: 'wh-01', name: 'فرع', location: 'موقع' }) || '', /الكود/);
    assert.equal(validateWarehouseFields(existing, { code: 'WH-02', name: 'فرع', location: 'موقع' }, 'new-id'), null);
});

test('warehouse transfer rejects inactive endpoints, same warehouse, invalid quantity and insufficient stock', () => {
    const activeSource = warehouse();
    const activeDestination = warehouse({ id: 'wh-2', code: 'WH-02', name: 'فرع' });
    const warehouses = [activeSource, activeDestination];
    const items = [item()];

    assert.equal(validateWarehouseTransfer({
        fromWarehouseId: 'wh-1', toWarehouseId: 'wh-1', itemId: 'item-1', quantity: 2, warehouses, items,
    }).ok, false);

    assert.equal(validateWarehouseTransfer({
        fromWarehouseId: 'wh-1', toWarehouseId: 'wh-2', itemId: 'item-1', quantity: 0, warehouses, items,
    }).ok, false);

    assert.equal(validateWarehouseTransfer({
        fromWarehouseId: 'wh-1', toWarehouseId: 'wh-2', itemId: 'item-1', quantity: 11, warehouses, items,
    }).ok, false);

    const result = validateWarehouseTransfer({
        fromWarehouseId: 'wh-1', toWarehouseId: 'wh-2', itemId: 'item-1', quantity: '5', warehouses, items,
    });
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.quantity, 5);

    const inactiveResult = validateWarehouseTransfer({
        fromWarehouseId: 'wh-1', toWarehouseId: 'wh-2', itemId: 'item-1', quantity: 2,
        warehouses: [activeSource, warehouse({ id: 'wh-2', code: 'WH-02', name: 'فرع', isActive: false })],
        items,
    });
    assert.match(inactiveResult.ok ? '' : inactiveResult.error, /موقوف/);
});

test('warehouse deletion is blocked by default setting, balances, transactions and invoices', () => {
    const wh1 = warehouse();
    const wh2 = warehouse({ id: 'wh-2', code: 'WH-02', name: 'فرع' });

    assert.match(getWarehouseDeleteBlockReason({
        warehouses: [wh1, wh2], warehouse: wh1, defaultWarehouseId: 'wh-1', items: [item()], transactions: [], salesInvoices: [], purchaseInvoices: [],
    }) || '', /افتراضي/);

    assert.match(getWarehouseDeleteBlockReason({
        warehouses: [wh1, wh2], warehouse: wh2, items: [item()], transactions: [], salesInvoices: [], purchaseInvoices: [],
    }) || '', /أرصدة/);

    assert.match(getWarehouseDeleteBlockReason({
        warehouses: [wh1, wh2], warehouse: wh2, items: [item({ stock: { 'wh-1': 10, 'wh-2': 0 } })], transactions: [{ id: 'tx-1', date: '2026-01-01', type: 'إذن إضافة', itemId: 'item-1', quantity: 1, warehouseId: 'wh-2' }], salesInvoices: [], purchaseInvoices: [],
    }) || '', /حركة/);

    assert.equal(getWarehouseDeleteBlockReason({
        warehouses: [wh1, wh2], warehouse: wh2, items: [item({ stock: { 'wh-1': 10, 'wh-2': 0 } })], transactions: [], salesInvoices: [], purchaseInvoices: [],
    }), null);
});
