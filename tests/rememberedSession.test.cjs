'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
    clearRememberedSession,
    credentialFingerprint,
    readRememberedSession,
    saveRememberedSession,
} = require('../electron/rememberedSession.cjs');

function createSafeStorage() {
    const key = Buffer.from('test-only remembered session key');
    return {
        isEncryptionAvailable: () => true,
        encryptString: (value) => {
            const iv = crypto.randomBytes(12);
            const cipher = crypto.createCipheriv('aes-256-gcm', crypto.createHash('sha256').update(key).digest(), iv);
            const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
            return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
        },
        decryptString: (encrypted) => {
            const data = Buffer.from(encrypted);
            const decipher = crypto.createDecipheriv(
                'aes-256-gcm',
                crypto.createHash('sha256').update(key).digest(),
                data.subarray(0, 12)
            );
            decipher.setAuthTag(data.subarray(12, 28));
            return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8');
        },
    };
}

test('remembered session is encrypted and restores only while the account password is unchanged', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-remember-session-'));
    const filePath = path.join(directory, 'remembered-session.bin');
    const safeStorage = createSafeStorage();
    const now = Date.now();
    const user = { id: 'user-1', passwordHash: 'salted-password-hash' };

    try {
        saveRememberedSession({ filePath, safeStorage, user, now });
        const encrypted = fs.readFileSync(filePath);
        assert.equal(encrypted.includes(Buffer.from(user.id)), false);
        assert.equal(encrypted.includes(Buffer.from(user.passwordHash)), false);
        assert.deepEqual(readRememberedSession({ filePath, safeStorage, now }), {
            userId: user.id,
            credentialFingerprint: credentialFingerprint(user.passwordHash),
        });
        assert.notEqual(
            credentialFingerprint('changed-password-hash'),
            credentialFingerprint(user.passwordHash)
        );
    } finally {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

test('expired, corrupt, and explicitly cleared remembered sessions cannot restore', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-remember-session-'));
    const filePath = path.join(directory, 'remembered-session.bin');
    const safeStorage = createSafeStorage();
    const user = { id: 'user-1', passwordHash: 'salted-password-hash' };
    const now = Date.now();

    try {
        saveRememberedSession({ filePath, safeStorage, user, now });
        assert.equal(readRememberedSession({ filePath, safeStorage, now: now + 31 * 24 * 60 * 60 * 1000 }), null);
        assert.equal(fs.existsSync(filePath), false);

        fs.writeFileSync(filePath, 'invalid encrypted data');
        assert.equal(readRememberedSession({ filePath, safeStorage, now }), null);
        assert.equal(fs.existsSync(filePath), false);

        saveRememberedSession({ filePath, safeStorage, user, now });
        clearRememberedSession(filePath);
        assert.equal(readRememberedSession({ filePath, safeStorage, now }), null);
    } finally {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

test('remembering a session fails explicitly when OS encryption is unavailable', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'erp-remember-session-'));
    try {
        assert.throws(
            () => saveRememberedSession({
                filePath: path.join(directory, 'remembered-session.bin'),
                safeStorage: { isEncryptionAvailable: () => false },
                user: { id: 'user-1', passwordHash: 'salted-password-hash' },
            }),
            { message: 'REMEMBER_ME_ENCRYPTION_UNAVAILABLE' }
        );
    } finally {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});
