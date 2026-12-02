'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const REMEMBERED_SESSION_VERSION = 1;
const REMEMBERED_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

function credentialFingerprint(passwordHash) {
    return crypto.createHash('sha256').update(String(passwordHash || '')).digest('hex');
}

function clearRememberedSession(filePath) {
    fs.rmSync(filePath, { force: true });
}

function saveRememberedSession({ filePath, safeStorage, user, now = Date.now() }) {
    if (!safeStorage.isEncryptionAvailable()) {
        throw new Error('REMEMBER_ME_ENCRYPTION_UNAVAILABLE');
    }
    if (!user || typeof user.id !== 'string' || typeof user.passwordHash !== 'string' || !user.passwordHash) {
        throw new Error('REMEMBER_ME_USER_INVALID');
    }

    const record = {
        version: REMEMBERED_SESSION_VERSION,
        userId: user.id,
        credentialFingerprint: credentialFingerprint(user.passwordHash),
        expiresAt: now + REMEMBERED_SESSION_TTL_MS,
    };
    const encrypted = safeStorage.encryptString(JSON.stringify(record));
    const tempPath = `${filePath}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`;

    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    try {
        fs.writeFileSync(tempPath, encrypted, { mode: 0o600 });
        fs.renameSync(tempPath, filePath);
    } finally {
        fs.rmSync(tempPath, { force: true });
    }
}

function readRememberedSession({ filePath, safeStorage, now = Date.now() }) {
    if (!fs.existsSync(filePath)) return null;
    if (!safeStorage.isEncryptionAvailable()) {
        clearRememberedSession(filePath);
        return null;
    }

    let record;
    try {
        record = JSON.parse(safeStorage.decryptString(fs.readFileSync(filePath)));
    } catch {
        clearRememberedSession(filePath);
        return null;
    }

    if (
        record?.version !== REMEMBERED_SESSION_VERSION ||
        typeof record.userId !== 'string' ||
        typeof record.credentialFingerprint !== 'string' ||
        !Number.isFinite(record.expiresAt) ||
        record.expiresAt <= now
    ) {
        clearRememberedSession(filePath);
        return null;
    }

    return {
        userId: record.userId,
        credentialFingerprint: record.credentialFingerprint,
    };
}

module.exports = {
    clearRememberedSession,
    credentialFingerprint,
    readRememberedSession,
    saveRememberedSession,
};
