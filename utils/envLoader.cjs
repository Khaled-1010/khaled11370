'use strict';

const fs = require('node:fs');
const path = require('node:path');

function unquoteEnvValue(raw) {
    const trimmed = raw.trim();
    if (!trimmed) return '';
    if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
        return trimmed
            .slice(1, -1)
            .replace(/\\n/g, '\n')
            .replace(/\\r/g, '\r')
            .replace(/\\t/g, '\t')
            .replace(/\\"/g, '"')
            .replace(/\\\\/g, '\\');
    }
    if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
        return trimmed.slice(1, -1);
    }
    const inlineCommentIdx = trimmed.search(/\s+#/);
    return (inlineCommentIdx >= 0 ? trimmed.slice(0, inlineCommentIdx) : trimmed).trim();
}

function parseEnvContent(content) {
    const parsed = {};
    if (typeof content !== 'string' || !content) return parsed;
    const clean = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
    for (const rawLine of clean.split(/\r?\n/)) {
        const trimmed = rawLine.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const line = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
        const eqIdx = line.indexOf('=');
        if (eqIdx <= 0) continue;
        const key = line.slice(0, eqIdx).trim();
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
        parsed[key] = unquoteEnvValue(line.slice(eqIdx + 1));
    }
    return parsed;
}

function resolveCandidateEnvFiles(cwd, env) {
    const explicitFile = typeof env.ERP_ENV_FILE === 'string' ? env.ERP_ENV_FILE.trim() : '';
    if (explicitFile) {
        return [path.resolve(cwd, explicitFile)];
    }
    if (env.NODE_ENV === 'production') {
        return [path.resolve(cwd, '.env.production'), path.resolve(cwd, '.env')];
    }
    return [path.resolve(cwd, '.env.local'), path.resolve(cwd, '.env')];
}

function loadEnvFile(options = {}) {
    const env = options.env || process.env;
    const cwd = path.resolve(options.cwd || process.cwd());

    if (
        env.ERP_SKIP_ENV_FILE === '1' ||
        env.ERP_SKIP_ENV_FILE === 'true' ||
        env.NODE_ENV === 'test'
    ) {
        return { loaded: false, files: [] };
    }

    const loadedFiles = [];
    for (const filePath of resolveCandidateEnvFiles(cwd, env)) {
        if (!fs.existsSync(filePath)) continue;
        const content = fs.readFileSync(filePath, 'utf8');
        const entries = parseEnvContent(content);
        for (const [key, value] of Object.entries(entries)) {
            if (Object.prototype.hasOwnProperty.call(env, key)) continue;
            env[key] = value;
        }
        loadedFiles.push(filePath);
    }

    return { loaded: loadedFiles.length > 0, files: loadedFiles };
}

module.exports = {
    loadEnvFile,
    parseEnvContent,
    resolveCandidateEnvFiles,
};
