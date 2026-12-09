'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const projectRoot = path.resolve(__dirname, '..');
const testDatabaseUrl = process.env.ERP_TEST_AUTH_DATABASE_URL?.trim();
const testDatabaseIsDisposable = (() => {
    if (!testDatabaseUrl) return false;
    try {
        return /(?:^|[_-])auth[_-]test$/i.test(decodeURIComponent(new URL(testDatabaseUrl).pathname.slice(1)));
    } catch {
        return false;
    }
})();

function waitForServer(child) {
    let output = '';
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Server did not start in time.\n${output}`)), 20000);
        const onOutput = (chunk) => {
            output += chunk.toString();
            const match = output.match(/Server running on http:\/\/([^:\s]+):(\d+)/);
            if (match) {
                clearTimeout(timer);
                resolve({
                    boundHost: match[1],
                    baseUrl: `http://127.0.0.1:${match[2]}`,
                });
            }
        };
        child.stdout.on('data', onOutput);
        child.stderr.on('data', onOutput);
        child.once('error', (error) => {
            clearTimeout(timer);
            reject(error);
        });
        child.once('exit', (code) => {
            clearTimeout(timer);
            reject(new Error(`Server exited before starting (${code}).\n${output}`));
        });
    });
}

async function requestJson(baseUrl, route, { method = 'GET', token, body, csrf = true } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (csrf) headers['X-Requested-With'] = 'ERP-Storage-Bridge';

    const response = await fetch(`${baseUrl}${route}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    let payload = {};
    try {
        payload = await response.json();
    } catch {
        payload = {};
    }
    return { response, payload };
}

test('LAN server refuses network binding without a stable session secret', { timeout: 10000 }, async () => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'server.ts', '--lan'], {
        cwd: projectRoot,
        env: {
            ...process.env,
            HOST: '',
            SESSION_SECRET: '',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk.toString(); });
    child.stderr.on('data', (chunk) => { output += chunk.toString(); });
    const [exitCode] = await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', (...args) => resolve(args));
    });

    assert.notEqual(exitCode, 0);
    assert.match(output, /requires a stable SESSION_SECRET of at least 32 bytes/);
});

test('server setup, login, storage authorization, and item-cost redaction work end to end', {
    timeout: 30000,
    skip: !testDatabaseIsDisposable,
}, async () => {
    const directory = path.join(os.tmpdir(), `erp-server-auth-${Date.now()}`);
    const child = spawn(process.execPath, ['--import', 'tsx', 'server.ts', '--lan'], {
        cwd: projectRoot,
        env: {
            ...process.env,
            DATABASE_URL: testDatabaseUrl,
            HOST: '',
            PORT: '0',
            AUTO_PORT: 'true',
            SESSION_SECRET: 'integration-test-secret-with-at-least-32-bytes',
            ERP_DATA_DIR: directory,
            NODE_ENV: 'test',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    const childExited = new Promise((resolve) => child.once('exit', resolve));

    try {
        const { baseUrl, boundHost } = await waitForServer(child);
        assert.equal(boundHost, '0.0.0.0');
        const bootstrap = await requestJson(baseUrl, '/api/storage/bootstrap');
        assert.equal(bootstrap.payload.requiresSetup, true);

        const anonymousLoad = await requestJson(baseUrl, '/api/storage/load');
        assert.equal(anonymousLoad.response.status, 401);

        const missingCsrf = await requestJson(baseUrl, '/api/auth/setup', {
            method: 'POST',
            body: { name: 'Owner', username: 'owner', password: 'Strong-Password-2026' },
            csrf: false,
        });
        assert.equal(missingCsrf.response.status, 403);

        const setup = await requestJson(baseUrl, '/api/auth/setup', {
            method: 'POST',
            body: { name: 'Owner', username: 'owner', password: 'Strong-Password-2026' },
        });
        assert.equal(setup.response.status, 200);
        assert.ok(setup.payload.token);
        const adminToken = setup.payload.token;

        const exportedDatabase = await fetch(`${baseUrl}/api/storage/export-db`, {
            headers: {
                Authorization: `Bearer ${adminToken}`,
                'X-Requested-With': 'ERP-Storage-Bridge',
            },
        });
        assert.equal(exportedDatabase.status, 200);
        assert.ok((await exportedDatabase.arrayBuffer()).byteLength > 0);
        assert.ok(fs.existsSync(path.join(directory, 'exports')));

        const repeatedSetup = await requestJson(baseUrl, '/api/auth/setup', {
            method: 'POST',
            body: { name: 'Another Owner', username: 'another', password: 'Another-Password-2026' },
        });
        assert.equal(repeatedSetup.response.status, 409);

        const { hashPassword } = await import('../utils/rbac.ts');
        const salesPassword = 'Sales-Password-2026';
        const exporterPassword = 'Backup-Exporter-2026';
        const salesUser = {
            id: 'sales-1',
            name: 'Sales User',
            username: 'sales',
            roleId: 'sales',
            allowedWarehouseIds: ['wh-1'],
            isActive: true,
            passwordHash: await hashPassword(salesPassword),
        };
        const exporterUser = {
            id: 'exporter-1',
            name: 'Backup Exporter',
            username: 'backup_exporter',
            roleId: 'sales',
            extraPermissions: ['export_backup'],
            isActive: true,
            passwordHash: await hashPassword(exporterPassword),
        };
        const adminLoad = await requestJson(baseUrl, '/api/storage/load', { token: adminToken });
        assert.equal(adminLoad.response.status, 200);
        assert.ok(Array.isArray(adminLoad.payload.stores.erp_users));

        const seeded = await requestJson(baseUrl, '/api/storage/batch', {
            method: 'POST',
            token: adminToken,
            body: {
                entries: {
                    erp_users: [...adminLoad.payload.stores.erp_users, salesUser, exporterUser],
                    erp_warehouses: [
                        { id: 'wh-1', name: 'Main', isActive: true },
                        { id: 'wh-2', name: 'Restricted', isActive: true },
                    ],
                    erp_items: [{
                        id: 'item-1',
                        name: 'Item',
                        sku: 'ITEM-1',
                        category: 'General',
                        stock: { 'wh-1': 3, 'wh-2': 9 },
                        purchasePrice: 40,
                        salePrice: 60,
                        reorderPoint: 1,
                    }],
                    erp_customers: [{ id: 'customer-1', name: 'Customer' }],
                    erp_sales_invoices: [
                        { id: 'SINV-0001', warehouseId: 'wh-1', customerId: 'customer-1', total: 60, items: [] },
                        { id: 'SINV-0002', warehouseId: 'wh-2', customerId: 'customer-1', total: 90, items: [] },
                    ],
                    erp_suppliers: [{ id: 'supplier-1', name: 'Supplier' }],
                    erp_purchase_invoices: [{ id: 'PINV-0001', supplierId: 'supplier-1', total: 40, items: [] }],
                    erp_accounts: [{ id: 'cash', name: 'Cash' }],
                    erp_journal_entries: [],
                    erp_backup_snapshots: [{
                        id: 'snapshot-security-test',
                        label: 'Security payload',
                        totalRecords: 3,
                        payload: {
                            items: [],
                            users: [{ id: 'secret-user' }],
                            roles: [{ id: 'secret-role' }],
                            auditLogs: [{ id: 'secret-audit' }],
                            checksum: 'secret-checksum',
                            manifest: { counts: { users: 1, roles: 1, auditLogs: 1 } },
                        },
                    }],
                },
                expectedRevisions: Object.fromEntries(
                    Object.keys({
                        erp_users: true,
                        erp_warehouses: true,
                        erp_items: true,
                        erp_customers: true,
                        erp_sales_invoices: true,
                        erp_suppliers: true,
                        erp_purchase_invoices: true,
                        erp_accounts: true,
                        erp_journal_entries: true,
                        erp_backup_snapshots: true,
                    }).map((key) => [key, adminLoad.payload.revisionByKey[key] ?? 0])
                ),
            },
        });
        assert.equal(seeded.response.status, 200);

        const brokenReference = await requestJson(baseUrl, '/api/storage/set', {
            method: 'POST',
            token: adminToken,
            body: {
                key: 'erp_transactions',
                value: [{ id: 'T-ORPHAN', itemId: 'missing-item', warehouseId: 'wh-1' }],
                expectedRevision: 0,
            },
        });
        assert.equal(brokenReference.response.status, 422);
        assert.equal(brokenReference.payload.code, 'MISSING_ITEM_REFERENCE');

        const failedLogin = await requestJson(baseUrl, '/api/auth/login', {
            method: 'POST',
            body: { username: 'sales', password: 'Wrong-Password-2026' },
        });
        assert.equal(failedLogin.response.status, 401);

        const login = await requestJson(baseUrl, '/api/auth/login', {
            method: 'POST',
            body: { username: 'sales', password: salesPassword },
        });
        assert.equal(login.response.status, 200);
        const salesToken = login.payload.token;

        const salesLoad = await requestJson(baseUrl, '/api/storage/load', { token: salesToken });
        assert.equal(salesLoad.response.status, 200);
        assert.deepEqual(salesLoad.payload.stores.erp_sales_invoices.map((invoice) => invoice.id), ['SINV-0001']);
        assert.equal('erp_purchase_invoices' in salesLoad.payload.stores, false);
        assert.equal('erp_accounts' in salesLoad.payload.stores, false);
        assert.equal('erp_accounts' in salesLoad.payload.revisionByKey, false);
        assert.equal('purchasePrice' in salesLoad.payload.stores.erp_items[0], false);
        assert.deepEqual(salesLoad.payload.stores.erp_items[0].stock, { 'wh-1': 3 });

        const missingRevision = await requestJson(baseUrl, '/api/storage/set', {
            method: 'POST',
            token: adminToken,
            body: { key: 'erp_customers', value: [] },
        });
        assert.equal(missingRevision.response.status, 428);

        const forbiddenWrite = await requestJson(baseUrl, '/api/storage/set', {
            method: 'POST',
            token: salesToken,
            body: {
                key: 'erp_accounts',
                value: [{ id: 'stolen', name: 'No' }],
                expectedRevision: 0,
            },
        });
        assert.equal(forbiddenWrite.response.status, 403);

        const outOfScopeWrite = await requestJson(baseUrl, '/api/storage/set', {
            method: 'POST',
            token: salesToken,
            body: {
                key: 'erp_sales_invoices',
                value: [
                    ...salesLoad.payload.stores.erp_sales_invoices,
                    { id: 'SINV-0002', warehouseId: 'wh-2', customerId: 'customer-1', total: 1, items: [] },
                ],
                expectedRevision: salesLoad.payload.revisionByKey.erp_sales_invoices,
            },
        });
        assert.equal(outOfScopeWrite.response.status, 200);
        const adminReload = await requestJson(baseUrl, '/api/storage/load', { token: adminToken });
        assert.equal(
            adminReload.payload.stores.erp_sales_invoices.find((invoice) => invoice.id === 'SINV-0002').total,
            90
        );

        const staleWrite = await requestJson(baseUrl, '/api/storage/set', {
            method: 'POST',
            token: adminToken,
            body: {
                key: 'erp_customers',
                value: [{ id: 'customer-stale', name: 'Stale' }],
                expectedRevision: adminLoad.payload.revisionByKey.erp_customers ?? 0,
            },
        });
        assert.equal(staleWrite.response.status, 409);

        await requestJson(baseUrl, '/api/auth/logout', { method: 'POST', token: salesToken });
        const revokedSession = await requestJson(baseUrl, '/api/storage/load', { token: salesToken });
        assert.equal(revokedSession.response.status, 401);

        const exporterLogin = await requestJson(baseUrl, '/api/auth/login', {
            method: 'POST',
            body: { username: 'backup_exporter', password: exporterPassword },
        });
        assert.equal(exporterLogin.response.status, 200);
        const exporterToken = exporterLogin.payload.token;
        const exporterLoad = await requestJson(baseUrl, '/api/storage/load', { token: exporterToken });
        const sanitizedSnapshot = exporterLoad.payload.stores.erp_backup_snapshots[0];
        assert.equal('users' in sanitizedSnapshot.payload, false);
        assert.equal('roles' in sanitizedSnapshot.payload, false);
        assert.equal('auditLogs' in sanitizedSnapshot.payload, false);
        const exporterDatabase = await fetch(`${baseUrl}/api/storage/export-db`, {
            headers: {
                Authorization: `Bearer ${exporterToken}`,
                'X-Requested-With': 'ERP-Storage-Bridge',
            },
        });
        assert.equal(exporterDatabase.status, 403);
    } finally {
        child.kill('SIGTERM');
        await Promise.race([
            childExited,
            new Promise((resolve) => setTimeout(resolve, 5000)),
        ]);
        if (child.exitCode === null) child.kill('SIGKILL');
        fs.rmSync(directory, { recursive: true, force: true });
    }
});
