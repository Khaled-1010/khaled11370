'use strict';

/**
 * Append-only server audit trail (JSON Lines).
 *
 * Written by the trusted server process, not by the browser, so it records
 * security-relevant events even when the UI is compromised or the SQLite store
 * is altered. The file is rotated by size and kept next to the database (or in
 * ERP_AUDIT_LOG_PATH) so it survives an application restart.
 */

const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
const DEFAULT_MAX_FILES = 5;

function sanitize(value, maxLength = 512) {
    if (value === undefined || value === null) return undefined;
    const text = String(value);
    return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

function createServerAuditLog(options = {}) {
    const filePath = path.resolve(options.filePath || path.join(process.cwd(), 'data', 'erp_audit.log'));
    const maxBytes = Number(options.maxBytes) > 0 ? Number(options.maxBytes) : DEFAULT_MAX_BYTES;
    const maxFiles = Number.isSafeInteger(options.maxFiles) && options.maxFiles > 0
        ? options.maxFiles
        : DEFAULT_MAX_FILES;

    let writable = true;
    try {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
    } catch (error) {
        writable = false;
        console.error(`[audit] disabled, cannot create directory: ${error instanceof Error ? error.message : error}`);
    }

    function rotateIfNeeded() {
        try {
            const stat = fs.statSync(filePath);
            if (stat.size < maxBytes) return;
        } catch {
            return;
        }
        try {
            for (let index = maxFiles - 1; index >= 1; index -= 1) {
                const from = index === 1 ? filePath : `${filePath}.${index - 1}`;
                const to = `${filePath}.${index}`;
                if (fs.existsSync(from)) fs.renameSync(from, to);
            }
        } catch (error) {
            console.error(`[audit] rotation failed: ${error instanceof Error ? error.message : error}`);
        }
    }

    function log(event, details = {}, context = {}) {
        if (!writable) return;
        try {
            const entry = {
                at: new Date().toISOString(),
                event: sanitize(event, 120),
                userId: sanitize(context.userId, 120),
                username: sanitize(context.username, 120),
                ip: sanitize(context.ip, 80),
                method: sanitize(context.method, 12),
                path: sanitize(context.path, 300),
                userAgent: sanitize(context.userAgent, 300),
                ...details,
            };
            rotateIfNeeded();
            fs.appendFileSync(filePath, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', mode: 0o600 });
        } catch (error) {
            // Auditing must never take down a request; surface it on stderr.
            console.error(`[audit] write failed: ${error instanceof Error ? error.message : error}`);
        }
    }

    return { filePath, log };
}

/** Extracts request metadata without leaking credentials or cookies. */
function auditContextFromRequest(req, user) {
    return {
        userId: user?.id,
        username: user?.username,
        ip: req?.ip || req?.socket?.remoteAddress,
        method: req?.method,
        path: req?.originalUrl || req?.url,
        userAgent: req?.get?.('user-agent'),
    };
}

module.exports = {
    auditContextFromRequest,
    createServerAuditLog,
};
