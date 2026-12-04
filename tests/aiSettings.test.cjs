'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const Database = require('better-sqlite3');

const { initSqliteDatabase } = require('../db/sqliteEngine.cjs');
const {
    formatGeminiErrorMessage,
    maskGeminiApiKey,
    resolveGeminiKeyStatus,
    validateGeminiApiKeyFormat,
} = require('../utils/aiKeyHelpers.cjs');

const projectRoot = path.resolve(__dirname, '..');

function waitForServer(child) {
    let output = '';
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Server did not start in time.\n${output}`)), 20000);
        const onOutput = (chunk) => {
            output += chunk.toString();
            const match = output.match(/Server running on http:\/\/([^:\s]+):(\d+)/);
            if (match) {
                clearTimeout(timer);
                resolve({ baseUrl: `http://127.0.0.1:${match[2]}` });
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

test('validateGeminiApiKeyFormat and maskGeminiApiKey enforce format and masking rules', () => {
    assert.equal(validateGeminiApiKeyFormat('  AIzaSyTestKey123456789  ').ok, true);
    assert.equal(validateGeminiApiKeyFormat('  AIzaSyTestKey123456789  ').apiKey, 'AIzaSyTestKey123456789');
    assert.equal(validateGeminiApiKeyFormat('short').ok, false);
    assert.equal(validateGeminiApiKeyFormat('AIzaSy invalid space 123').ok, false);
    assert.equal(validateGeminiApiKeyFormat('AIzaSy\nnewline123456').ok, false);
    assert.equal(validateGeminiApiKeyFormat(null).ok, false);

    assert.equal(maskGeminiApiKey('12345678'), '••••••••');
    assert.equal(maskGeminiApiKey('AIzaSyDemoKeyABCD'), '••••••••ABCD');
});

test('modern Gemini model replaces deprecated model in defaults and normalized settings', async () => {
    const { GEMINI_ACTIVE_MODEL } = await import('../lib/gemini.ts');
    const { normalizeAppSettings } = await import('../utils/settingsUtils.ts');

    assert.equal(GEMINI_ACTIVE_MODEL, 'gemini-4-hydrogen');

    const fallback = {
        companyName: 'Test Co',
        companyPhone: '',
        companyAddress: '',
        taxNumber: '',
        currencyCode: 'EGP',
        currencySymbol: 'ج.م',
        taxRate: 14,
        invoicePrefixSales: 'SINV',
        invoicePrefixPurchase: 'PINV',
        invoiceFooterNote: '',
        lowStockAlertEnabled: true,
        defaultWarehouseId: '',
    };
    const normalized = normalizeAppSettings(
        { aiModel: 'gemini-2.5-flash', aiAnalysisEnabled: true },
        fallback,
        []
    );
    assert.equal(normalized.aiModel, 'gemini-4-hydrogen');
});

test('resolveGeminiKeyStatus prioritizes encrypted key, detects unreadable records, and ignores placeholder env', () => {
    const encryptedPriority = resolveGeminiKeyStatus({
        encryptedKey: 'AIzaSyEncryptedKey1234',
        secretStatus: {
            configured: true,
            maskedHint: '••••••••1234',
            method: 'aes-256-gcm',
            updatedAt: '2026-12-01T00:00:00.000Z',
        },
        rawEnv: 'AIzaSyEnvKey9999',
    });
    assert.equal(encryptedPriority.keySource, 'encrypted-settings');
    assert.equal(encryptedPriority.encryptedKeyConfigured, true);
    assert.equal(encryptedPriority.decryptionFailed, false);
    assert.equal(encryptedPriority.envConfigured, true);

    const unreadable = resolveGeminiKeyStatus({
        encryptedKey: null,
        secretStatus: {
            configured: true,
            maskedHint: '••••••••7777',
            method: 'electron-safe-storage',
            updatedAt: '2026-12-01T00:00:00.000Z',
        },
        rawEnv: 'PLACEHOLDER_API_KEY',
    });
    assert.equal(unreadable.keySource, 'none');
    assert.equal(unreadable.encryptedKeyConfigured, false);
    assert.equal(unreadable.decryptionFailed, true);
    assert.equal(unreadable.maskedHint, '••••••••7777');
    assert.equal(unreadable.encryptionMethod, 'electron-safe-storage');
    assert.equal(unreadable.envConfigured, false);
});

test('formatGeminiErrorMessage normalizes IPC wrappers, SDK JSON errors, and network failures', () => {
    const ipcWrapped = new Error(
        `Error invoking remote method 'erp-ai:test': Error: {"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT"}}`
    );
    const invalidKeyRes = formatGeminiErrorMessage(ipcWrapped);
    assert.equal(invalidKeyRes.statusCode, 400);
    assert.match(invalidKeyRes.message, /غير صالح/);

    const quotaRes = formatGeminiErrorMessage({ status: 429, message: 'RESOURCE_EXHAUSTED: quota exceeded' });
    assert.equal(quotaRes.statusCode, 429);
    assert.match(quotaRes.message, /الاستخدام|الحصة/);

    const networkRes = formatGeminiErrorMessage(new Error('fetch failed: ENOTFOUND generativelanguage.googleapis.com'));
    assert.equal(networkRes.statusCode, 502);
    assert.match(networkRes.message, /شبكة|الإنترنت|خوادم/);
});

test('sqliteEngine encrypts, isolates, detects unreadable secrets, and deletes cleanly', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-ai-secret-'));
    const dbPath = path.join(dir, 'erp.sqlite');
    const sampleSecret = 'AIzaSySecretKeyTest_987654321';

    let dbEngine = initSqliteDatabase(dbPath);
    try {
        assert.throws(() => dbEngine.setEncryptedSecret('other_secret', sampleSecret), /INVALID_SECRET_NAME/);
        assert.throws(() => dbEngine.setEncryptedSecret('gemini_api_key', 'bad key with spaces'), /صيغة مفتاح/);

        const saved = dbEngine.setEncryptedSecret('gemini_api_key', sampleSecret);
        assert.equal(saved.ok, true);
        assert.equal(saved.method, 'aes-256-gcm');
        assert.equal(saved.maskedHint, '••••••••4321');

        // Plaintext key must never appear in stores or raw erp_meta ciphertext
        const loaded = dbEngine.loadAll();
        assert.equal(JSON.stringify(loaded.stores).includes(sampleSecret), false);

        const rawDb = new Database(dbPath, { readonly: true });
        const metaRow = rawDb.prepare("SELECT meta_value FROM erp_meta WHERE meta_key = 'secret:gemini_api_key'").get();
        rawDb.close();
        assert.ok(metaRow && metaRow.meta_value.startsWith('aes256gcm_v1:'));
        assert.equal(metaRow.meta_value.includes(sampleSecret), false);

        assert.equal(dbEngine.getEncryptedSecret('gemini_api_key'), sampleSecret);

        // Simulate mismatched master key file
        dbEngine.checkpointAndClose();
        fs.writeFileSync(path.join(dir, '.erp_secrets.key'), 'f'.repeat(64), 'utf8');
        dbEngine = initSqliteDatabase(dbPath);
        assert.equal(dbEngine.getEncryptedSecret('gemini_api_key'), null);
        const statusAfterMismatch = resolveGeminiKeyStatus({
            encryptedKey: dbEngine.getEncryptedSecret('gemini_api_key'),
            secretStatus: dbEngine.getEncryptedSecretStatus('gemini_api_key'),
            rawEnv: '',
        });
        assert.equal(statusAfterMismatch.decryptionFailed, true);
        assert.equal(statusAfterMismatch.encryptedKeyConfigured, false);

        // Simulate electron-safe-storage record read in Node mode
        dbEngine.setEncryptedSecret('gemini_api_key', '', {
            ciphertext: 'safe_v1:AAAA',
            method: 'electron-safe-storage',
            maskedHint: '••••••••4321',
        });
        assert.equal(dbEngine.getEncryptedSecret('gemini_api_key'), null);
        assert.equal(dbEngine.getEncryptedSecretStatus('gemini_api_key').method, 'electron-safe-storage');

        dbEngine.deleteEncryptedSecret('gemini_api_key');
        assert.equal(dbEngine.getEncryptedSecretStatus('gemini_api_key').configured, false);
    } finally {
        dbEngine.checkpointAndClose();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('AI settings API endpoints enforce RBAC, encryption, disabled-analysis guard, and deletion', { timeout: 30000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-ai-server-'));
    const child = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
        cwd: projectRoot,
        env: {
            ...process.env,
            HOST: '127.0.0.1',
            PORT: '0',
            AUTO_PORT: 'true',
            SESSION_SECRET: 'ai-settings-integration-secret-at-least-32-bytes',
            ERP_DB_PATH: path.join(dir, 'ai_integration.sqlite'),
            GEMINI_API_KEY: '',
            NODE_ENV: 'development',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    const childExited = new Promise((resolve) => child.once('exit', resolve));

    try {
        const { baseUrl } = await waitForServer(child);

        const unauthConfig = await requestJson(baseUrl, '/api/settings/ai-config');
        assert.equal(unauthConfig.response.status, 401);

        const setup = await requestJson(baseUrl, '/api/auth/setup', {
            method: 'POST',
            body: { name: 'Admin', username: 'admin', password: 'Strong-Password-2026' },
        });
        assert.equal(setup.response.status, 200);
        const adminToken = setup.payload.token;

        // Seed a sales user (has view_reports, no manage_settings) and a restricted user (revoked view_reports)
        const { hashPassword } = await import('../utils/rbac.ts');
        const salesPassword = 'Sales-Password-2026';
        const restrictedPassword = 'Restricted-Password-2026';
        const adminLoad = await requestJson(baseUrl, '/api/storage/load', { token: adminToken });
        await requestJson(baseUrl, '/api/storage/set', {
            method: 'POST',
            token: adminToken,
            body: {
                key: 'erp_users',
                value: [
                    ...adminLoad.payload.stores.erp_users,
                    {
                        id: 'sales-ai-1',
                        name: 'Sales User',
                        username: 'sales_ai',
                        roleId: 'sales',
                        isActive: true,
                        passwordHash: await hashPassword(salesPassword),
                    },
                    {
                        id: 'restricted-ai-1',
                        name: 'Restricted User',
                        username: 'restricted_ai',
                        roleId: 'sales',
                        revokedPermissions: ['view_reports'],
                        isActive: true,
                        passwordHash: await hashPassword(restrictedPassword),
                    },
                ],
                expectedRevision: adminLoad.payload.revisionByKey.erp_users ?? 0,
            },
        });
        const salesLogin = await requestJson(baseUrl, '/api/auth/login', {
            method: 'POST',
            body: { username: 'sales_ai', password: salesPassword },
        });
        const salesToken = salesLogin.payload.token;

        const restrictedLogin = await requestJson(baseUrl, '/api/auth/login', {
            method: 'POST',
            body: { username: 'restricted_ai', password: restrictedPassword },
        });
        const restrictedToken = restrictedLogin.payload.token;

        // Sales user with view_reports can inspect AI status, but cannot modify or test keys
        const salesConfig = await requestJson(baseUrl, '/api/settings/ai-config', { token: salesToken });
        assert.equal(salesConfig.response.status, 200);
        const salesSave = await requestJson(baseUrl, '/api/settings/ai-key', {
            method: 'POST',
            token: salesToken,
            body: { apiKey: 'AIzaSyUnauthorizedKey123456' },
        });
        assert.equal(salesSave.response.status, 403);
        const salesDelete = await requestJson(baseUrl, '/api/settings/ai-key', {
            method: 'DELETE',
            token: salesToken,
        });
        assert.equal(salesDelete.response.status, 403);
        const salesTest = await requestJson(baseUrl, '/api/gemini/test', {
            method: 'POST',
            token: salesToken,
            body: {},
        });
        assert.equal(salesTest.response.status, 403);

        // User without view_reports or manage_settings cannot read AI status or generate
        const restrictedConfig = await requestJson(baseUrl, '/api/settings/ai-config', { token: restrictedToken });
        assert.equal(restrictedConfig.response.status, 403);
        const restrictedGenerate = await requestJson(baseUrl, '/api/gemini/generate', {
            method: 'POST',
            token: restrictedToken,
            body: { prompt: 'hello' },
        });
        assert.equal(restrictedGenerate.response.status, 403);

        // Initial config & test without key returns 400 (not 500)
        const initialConfig = await requestJson(baseUrl, '/api/settings/ai-config', { token: adminToken });
        assert.equal(initialConfig.response.status, 200);
        assert.equal(initialConfig.payload.keySource, 'none');
        assert.equal(initialConfig.payload.model, 'gemini-4-hydrogen');
        assert.equal(initialConfig.payload.encryptedKeyConfigured, false);
        assert.equal(initialConfig.payload.decryptionFailed, false);
        assert.equal(initialConfig.payload.analysisEnabled, true);

        const missingKeyTest = await requestJson(baseUrl, '/api/gemini/test', {
            method: 'POST',
            token: adminToken,
            body: {},
        });
        assert.equal(missingKeyTest.response.status, 400);
        assert.match(missingKeyTest.payload.error, /غير مضبوط/);

        // Invalid unsaved key format on test -> 400
        const invalidUnsavedTest = await requestJson(baseUrl, '/api/gemini/test', {
            method: 'POST',
            token: adminToken,
            body: { apiKey: 'bad key' },
        });
        assert.equal(invalidUnsavedTest.response.status, 400);

        // Invalid key on save -> 400
        const invalidSave = await requestJson(baseUrl, '/api/settings/ai-key', {
            method: 'POST',
            token: adminToken,
            body: { apiKey: 'short' },
        });
        assert.equal(invalidSave.response.status, 400);

        // Save valid key -> encrypted & masked, plaintext never returned
        const secretKey = 'AIzaSyIntegrationTestKey_998877';
        const saved = await requestJson(baseUrl, '/api/settings/ai-key', {
            method: 'POST',
            token: adminToken,
            body: { apiKey: `  ${secretKey}  ` },
        });
        assert.equal(saved.response.status, 200);
        assert.equal(saved.payload.encryptedKeyConfigured, true);
        assert.equal(saved.payload.keySource, 'encrypted-settings');
        assert.equal(saved.payload.encryptionMethod, 'aes-256-gcm');
        assert.equal(saved.payload.maskedHint, '••••••••8877');
        assert.equal(JSON.stringify(saved.payload).includes(secretKey), false);

        // Disable AI analysis in erp_settings -> /api/gemini/generate returns 403
        const latestAdminLoad = await requestJson(baseUrl, '/api/storage/load', { token: adminToken });
        const settingsUpdate = await requestJson(baseUrl, '/api/storage/set', {
            method: 'POST',
            token: adminToken,
            body: {
                key: 'erp_settings',
                value: {
                    companyName: 'Test Co',
                    aiAnalysisEnabled: false,
                    aiModel: 'gemini-4-hydrogen',
                },
                expectedRevision: latestAdminLoad.payload.revisionByKey.erp_settings ?? 0,
            },
        });
        assert.equal(settingsUpdate.response.status, 200);
        const configDisabled = await requestJson(baseUrl, '/api/settings/ai-config', { token: adminToken });
        assert.equal(configDisabled.payload.analysisEnabled, false);

        const generateDisabled = await requestJson(baseUrl, '/api/gemini/generate', {
            method: 'POST',
            token: adminToken,
            body: { prompt: 'hello' },
        });
        assert.equal(generateDisabled.response.status, 403);
        assert.match(generateDisabled.payload.error, /تعطيل التحليل الذكي/);

        // Delete encrypted key
        const deleted = await requestJson(baseUrl, '/api/settings/ai-key', {
            method: 'DELETE',
            token: adminToken,
        });
        assert.equal(deleted.response.status, 200);
        assert.equal(deleted.payload.encryptedKeyConfigured, false);
        assert.equal(deleted.payload.keySource, 'none');
        assert.equal(deleted.payload.maskedHint, '');
    } finally {
        child.kill('SIGTERM');
        await Promise.race([
            childExited,
            new Promise((resolve) => setTimeout(resolve, 5000)),
        ]);
        if (child.exitCode === null) child.kill('SIGKILL');
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
