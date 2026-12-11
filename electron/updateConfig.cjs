'use strict';

function supportsAutomaticUpdates(configText, options = {}) {
    if (typeof configText !== 'string') return false;

    // Free update mode: GitHub or HTTPS is authoritative, and electron-builder
    // validates the downloaded artifact against latest.yml's SHA-512 checksum.

    const provider = /^\s*provider:\s*["']?(github|generic)["']?\s*$/m.exec(configText)?.[1];
    if (provider === 'github') {
        return /^\s*owner:\s*["']?[\w.-]+["']?\s*$/m.test(configText)
            && /^\s*repo:\s*["']?[\w.-]+["']?\s*$/m.test(configText);
    }
    if (provider !== 'generic') return false;

    const rawUrl = /^\s*url:\s*["']?([^"'#\s]+)["']?\s*$/m.exec(configText)?.[1];
    if (!rawUrl) return false;
    try {
        const url = new URL(rawUrl);
        return url.protocol === 'https:' && !url.username && !url.password;
    } catch {
        return false;
    }
}

module.exports = { supportsAutomaticUpdates };
