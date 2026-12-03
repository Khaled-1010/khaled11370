'use strict';

function supportsAutomaticUpdates(configText, options = {}) {
    if (typeof configText !== 'string') return false;

    const hasPublisherName = /^\s*publisherName:\s*["']?[^"'\s][^"']*["']?\s*$/m.test(configText);
    const allowUnsignedUpdates = options != null && options.allowUnsignedUpdates === true;
    if (!hasPublisherName && !allowUnsignedUpdates) return false;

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
