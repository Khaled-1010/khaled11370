'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

let rbacModule;
let integrityModule;
let backupModule;

async function loadRbac() {
    rbacModule ||= await import('../utils/rbac.ts');
    return rbacModule;
}

async function loadIntegrity() {
    integrityModule ||= await import('../utils/erpIntegrity.ts');
    return integrityModule;
}

async function loadBackup() {
    backupModule ||= await import('../utils/backupUtils.ts');
    return backupModule;
}

test('role permissions deny inactive users and honor explicit revocations', async () => {
    const { userHasPermissions, canAccessPage } = await loadRbac();
    const salesUser = { id: 'sales-1', name: 'Sales', roleId: 'sales' };
    const restrictedUser = {
        ...salesUser,
        revokedPermissions: ['manage_sales'],
    };

    assert.equal(userHasPermissions(salesUser, ['manage_sales']), true);
    assert.equal(userHasPermissions(salesUser, ['view_item_costs']), false);
    assert.equal(canAccessPage(salesUser, 'accounts'), false);
    assert.equal(canAccessPage(salesUser, 'unknown-page'), false);
    assert.equal(userHasPermissions(restrictedUser, ['manage_sales']), false);
    assert.equal(userHasPermissions({ ...salesUser, isActive: false }, ['manage_sales']), false);
});

test('warehouse allowlists do not become unrestricted when all assigned IDs are stale', async () => {
    const { getAllowedWarehousesForUser, isUserWarehouseAllowed } = await loadRbac();
    const warehouses = [{ id: 'wh-1' }, { id: 'wh-2' }];

    assert.deepEqual(
        getAllowedWarehousesForUser({ id: 'u1', roleId: 'sales', allowedWarehouseIds: ['wh-1'] }, warehouses),
        [warehouses[0]]
    );
    assert.deepEqual(
        getAllowedWarehousesForUser({ id: 'u2', roleId: 'sales', allowedWarehouseIds: ['deleted-wh'] }, warehouses),
        []
    );
    assert.equal(isUserWarehouseAllowed({ id: 'u2', roleId: 'sales', allowedWarehouseIds: ['deleted-wh'] }, 'wh-1'), false);
});

test('new password hashes verify and legacy hashes remain compatible', async () => {
    const { hashPassword, verifyPassword } = await loadRbac();
    const password = 'Long-Unique-Password-2026';
    const hash = await hashPassword(password);

    assert.match(hash, /^erp_v2\$310000\$/);
    assert.equal(await verifyPassword(password, hash), true);
    assert.equal(await verifyPassword(`${password}-wrong`, hash), false);

    const salt = 'a'.repeat(64);
    const legacyHash = crypto.createHash('sha256').update(`${salt}:${password}`).digest('hex');
    assert.equal(await verifyPassword(password, `erp_v1$${salt}$${legacyHash}`), true);
});

test('sales and purchase invoice journal entries balance with discounts, taxes, and partial payments', async () => {
    const { computeAutoInvoiceJournalEntries } = await loadIntegrity();
    const accounts = ['acc1', 'acc2', 'acc4', 'acc5', 'acc7', 'acc8', 'acc9', 'acc11', 'acc15', 'acc16', 'acc17', 'acc18']
        .map(id => ({ id, name: id, type: 'أصل' }));
    const entries = computeAutoInvoiceJournalEntries({
        salesInvoices: [{
            id: 'S-1',
            date: '2026-11-24',
            customerId: 'customer-1',
            items: [{ itemId: 'item-1', quantity: 1, unitPrice: 100 }],
            subtotal: 100,
            discount: 10,
            taxRate: 14,
            taxAmount: 14.4,
            extraExpenses: [{ id: 'ship-1', label: 'Shipping', amount: 2 }],
            expensesTotal: 2,
            total: 106.4,
            paidAmount: 20,
        }],
        purchaseInvoices: [{
            id: 'P-1',
            date: '2026-11-24',
            supplierId: 'supplier-1',
            items: [{ itemId: 'item-1', quantity: 1, unitPrice: 100 }],
            subtotal: 100,
            discount: 10,
            taxRate: 14,
            taxAmount: 12.6,
            extraExpenses: [{ id: 'ship-2', label: 'Shipping', amount: 4 }],
            expensesTotal: 4,
            total: 106.6,
            paidAmount: 50,
        }],
        vouchers: [],
        accounts,
        customers: [{ id: 'customer-1', name: 'Customer' }],
        suppliers: [{ id: 'supplier-1', name: 'Supplier' }],
    });

    assert.equal(entries.length, 2);
    for (const entry of entries) {
        const debitCents = Math.round(entry.lines.reduce((sum, line) => sum + line.debit, 0) * 100);
        const creditCents = Math.round(entry.lines.reduce((sum, line) => sum + line.credit, 0) * 100);
        assert.equal(debitCents, creditCents, entry.id);
    }
});

test('integrity audit flags negative stock and unbalanced manual journals', async () => {
    const { auditSystemIntegrity } = await loadIntegrity();
    const report = auditSystemIntegrity({
        items: [{ id: 'item-1', name: 'Item', stock: { 'wh-1': -2 } }],
        warehouses: [{ id: 'wh-1', name: 'Main' }],
        transactions: [],
        suppliers: [],
        customers: [],
        purchaseInvoices: [],
        salesInvoices: [],
        accounts: [
            { id: 'cash', name: 'Cash', type: 'أصل', normalBalance: 'مدين', openingBalance: 0 },
            { id: 'sales', name: 'Sales', type: 'إيراد', normalBalance: 'دائن', openingBalance: 0 },
        ],
        journalEntries: [{
            id: 'JE-0001',
            date: '2026-11-24',
            description: 'Unbalanced',
            lines: [
                { accountId: 'cash', debit: 10, credit: 0 },
                { accountId: 'sales', debit: 0, credit: 9 },
            ],
        }],
        vouchers: [],
        settings: {
            companyName: '',
            companyPhone: '',
            companyAddress: '',
            taxNumber: '',
            currencyCode: 'EGP',
            currencySymbol: 'ج.م',
            taxRate: 14,
            invoicePrefixSales: 'SINV',
            invoicePrefixPurchase: 'PINV',
            invoiceFooterNote: '',
            lowStockAlertEnabled: false,
            defaultWarehouseId: 'wh-1',
        },
    });

    assert.equal(report.isHealthy, false);
    assert.ok(report.issues.some(issue => issue.id === 'inv_negative_stock'));
    assert.ok(report.issues.some(issue => issue.id === 'acc_unbalanced_je'));
});

test('backup payloads detect tampering and reject invalid module shapes', async () => {
    const { finalizeBackupPayload, validateBackupPayload } = await loadBackup();
    const payload = finalizeBackupPayload(
        { items: [{ id: 'item-1', name: 'Item' }] },
        ['items']
    );

    const valid = validateBackupPayload(payload);
    assert.equal(valid.valid, true);
    assert.equal(valid.checksumStatus, 'verified');

    const tampered = validateBackupPayload({ ...payload, items: [{ id: 'item-1', name: 'Changed' }] });
    assert.equal(tampered.valid, true);
    assert.equal(tampered.checksumStatus, 'modified');

    const invalidShape = validateBackupPayload({ items: {} });
    assert.equal(invalidShape.valid, false);
});
