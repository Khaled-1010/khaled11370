'use strict';

const MIN_API_KEY_LENGTH = 10;
const MAX_API_KEY_LENGTH = 512;
const INVALID_KEY_CHARS_REGEX = /[\s\u0000-\u001f\u007f]/;

/**
 * Validates and trims a Gemini API key string.
 */
function validateGeminiApiKeyFormat(rawKey) {
    const apiKey = typeof rawKey === 'string' ? rawKey.trim() : '';
    if (
        apiKey.length < MIN_API_KEY_LENGTH ||
        apiKey.length > MAX_API_KEY_LENGTH ||
        INVALID_KEY_CHARS_REGEX.test(apiKey)
    ) {
        return {
            ok: false,
            apiKey: '',
            error: 'صيغة مفتاح Gemini API غير صالحة أو تحتوي على مسافات.',
        };
    }
    return { ok: true, apiKey };
}

/**
 * Produces a masked display hint without exposing the secret prefix or body.
 */
function maskGeminiApiKey(plain) {
    const trimmed = typeof plain === 'string' ? plain.trim() : '';
    if (!trimmed) return '';
    if (trimmed.length <= 8) return '••••••••';
    return `••••••••${trimmed.slice(-4)}`;
}

/**
 * Combines the decrypted secret (if readable), stored metadata, and environment variable
 * into a consistent status object without contradictory flags.
 */
function resolveGeminiKeyStatus({ encryptedKey, secretStatus, rawEnv }) {
    const trimmedEnv = typeof rawEnv === 'string' ? rawEnv.trim() : '';
    const envConfigured = Boolean(trimmedEnv && trimmedEnv !== 'PLACEHOLDER_API_KEY');
    const hasEncryptedRecord = Boolean(secretStatus && secretStatus.configured);
    const usableEncryptedKey = typeof encryptedKey === 'string' && encryptedKey.trim() ? encryptedKey.trim() : '';
    const decryptionFailed = hasEncryptedRecord && !usableEncryptedKey;

    if (usableEncryptedKey) {
        return {
            apiKey: usableEncryptedKey,
            keySource: 'encrypted-settings',
            encryptedKeyConfigured: true,
            decryptionFailed: false,
            maskedHint: secretStatus?.maskedHint || maskGeminiApiKey(usableEncryptedKey),
            encryptionMethod: secretStatus?.method || 'aes-256-gcm',
            updatedAt: secretStatus?.updatedAt || null,
            envConfigured,
        };
    }

    if (envConfigured) {
        return {
            apiKey: trimmedEnv,
            keySource: 'env',
            encryptedKeyConfigured: false,
            decryptionFailed,
            maskedHint: decryptionFailed ? (secretStatus?.maskedHint || '••••••••') : '',
            encryptionMethod: decryptionFailed ? (secretStatus?.method || null) : null,
            updatedAt: decryptionFailed ? (secretStatus?.updatedAt || null) : null,
            envConfigured: true,
        };
    }

    return {
        apiKey: '',
        keySource: 'none',
        encryptedKeyConfigured: false,
        decryptionFailed,
        maskedHint: decryptionFailed ? (secretStatus?.maskedHint || '••••••••') : '',
        encryptionMethod: decryptionFailed ? (secretStatus?.method || null) : null,
        updatedAt: decryptionFailed ? (secretStatus?.updatedAt || null) : null,
        envConfigured: false,
    };
}

/**
 * Normalizes raw Gemini SDK, HTTP, network, and Electron IPC errors into clear Arabic messages.
 */
function formatGeminiErrorMessage(err, fallback = 'فشل الاتصال بنموذج Gemini. تأكد من صحة المفتاح واتصال الشبكة.') {
    const rawStatus =
        err && typeof err === 'object' && typeof err.status === 'number' && err.status >= 400
            ? err.status
            : err && typeof err === 'object' && typeof err.statusCode === 'number' && err.statusCode >= 400
            ? err.statusCode
            : null;

    let rawMessage =
        err instanceof Error
            ? err.message
            : typeof err === 'string'
            ? err
            : err && typeof err === 'object' && typeof err.message === 'string'
            ? err.message
            : '';

    rawMessage = rawMessage
        .replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, '')
        .trim();

    let parsedCode = rawStatus;
    let parsedApiStatus = '';
    let parsedDetails = rawMessage;

    if (rawMessage.startsWith('{') || rawMessage.includes('"error"')) {
        const jsonStart = rawMessage.indexOf('{');
        if (jsonStart >= 0) {
            try {
                const parsed = JSON.parse(rawMessage.slice(jsonStart));
                const apiErr = parsed && typeof parsed === 'object' ? (parsed.error || parsed) : null;
                if (apiErr && typeof apiErr === 'object') {
                    if (typeof apiErr.code === 'number') parsedCode = apiErr.code;
                    if (typeof apiErr.status === 'string') parsedApiStatus = apiErr.status;
                    if (typeof apiErr.message === 'string' && apiErr.message.trim()) {
                        parsedDetails = apiErr.message.trim();
                    }
                }
            } catch {
                // Keep raw text when not valid JSON
            }
        }
    }

    const lower = `${parsedApiStatus} ${parsedDetails} ${rawMessage}`.toLowerCase();

    if (
        lower.includes('api_key_invalid') ||
        lower.includes('api key not valid') ||
        lower.includes('invalid api key') ||
        lower.includes('api key expired')
    ) {
        return {
            statusCode: 400,
            message: 'مفتاح Gemini API غير صالح أو منتهي الصلاحية. يرجى التحقق من المفتاح وإعادة حفظه.',
        };
    }

    if (parsedCode === 429 || lower.includes('resource_exhausted') || lower.includes('quota') || lower.includes('rate limit')) {
        return {
            statusCode: 429,
            message: 'تم تجاوز حد الاستخدام أو الحصة المتاحة (Quota) لمفتاح Gemini API. حاول لاحقاً أو راجع خطة المفاتيح.',
        };
    }

    if (parsedCode === 403 || lower.includes('permission_denied')) {
        return {
            statusCode: 403,
            message: 'تم رفض الوصول لنموذج Gemini. تأكد من تفعيل Generative Language API وصلاحيات المفتاح.',
        };
    }

    if (parsedCode === 404 || lower.includes('not_found') || lower.includes('is not found for api version')) {
        return {
            statusCode: 404,
            message: 'النموذج المحدد غير متاح لهذا المفتاح أو لإصدار الواجهة الحالي.',
        };
    }

    if (
        lower.includes('aborterror') ||
        lower.includes('timeout') ||
        lower.includes('etimedout') ||
        lower.includes('timed out')
    ) {
        return {
            statusCode: 504,
            message: 'انتهت مهلة الاتصال بخدمة Google Gemini. تحقق من استقرار الإنترنت وأعد المحاولة.',
        };
    }

    if (
        lower.includes('fetch failed') ||
        lower.includes('enotfound') ||
        lower.includes('econnrefused') ||
        lower.includes('eai_again') ||
        lower.includes('network')
    ) {
        return {
            statusCode: 502,
            message: 'تعذر الوصول إلى خوادم Google Gemini. تحقق من اتصال الإنترنت أو إعدادات الشبكة والجدار الناري.',
        };
    }

    if (parsedDetails) {
        return {
            statusCode: parsedCode && parsedCode >= 400 && parsedCode < 600 ? parsedCode : 500,
            message: parsedDetails,
        };
    }

    return {
        statusCode: parsedCode && parsedCode >= 400 && parsedCode < 600 ? parsedCode : 500,
        message: fallback,
    };
}

module.exports = {
    validateGeminiApiKeyFormat,
    maskGeminiApiKey,
    resolveGeminiKeyStatus,
    formatGeminiErrorMessage,
};
