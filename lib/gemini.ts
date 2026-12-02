import { getStorageAuthHeaders, getStorageBackendMode } from '../utils/storageBridge.ts';

export const GEMINI_ACTIVE_MODEL = 'gemini-4-hydrogen';

export interface GeminiTextResponse {
    text: string;
}

export interface AiIntegrationStatus {
    ok: boolean;
    supported: boolean;
    model: string;
    keySource: 'encrypted-settings' | 'env' | 'none';
    encryptedKeyConfigured: boolean;
    decryptionFailed?: boolean;
    maskedHint: string;
    encryptionMethod: 'aes-256-gcm' | 'electron-safe-storage' | null;
    updatedAt: string | null;
    envConfigured: boolean;
    analysisEnabled?: boolean;
}

export interface AiConnectionTestResult {
    ok: boolean;
    model: string;
    keySource: 'encrypted-settings' | 'env' | 'unsaved-input';
    reply: string;
    latencyMs?: number;
}

const INVALID_KEY_CHARS_REGEX = /[\s\u0000-\u001f\u007f]/;

export function validateGeminiKeyInput(apiKey: string): string {
    const trimmed = apiKey.trim();
    if (trimmed.length < 10 || trimmed.length > 512 || INVALID_KEY_CHARS_REGEX.test(trimmed)) {
        throw new Error('صيغة مفتاح Gemini API غير صالحة أو تحتوي على مسافات.');
    }
    return trimmed;
}

function cleanClientAiError(err: unknown, fallback: string): Error {
    if (err instanceof Error) {
        if (err.name === 'AbortError') {
            return new Error('انتهت مهلة الاتصال بالخادم أثناء تنفيذ طلب الذكاء الاصطناعي.');
        }
        const cleaned = err.message
            .replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, '')
            .trim();
        return new Error(cleaned || fallback);
    }
    return new Error(fallback);
}

async function fetchAiWithTimeout(input: RequestInfo | URL, init: RequestInit, timeoutMs = 15000): Promise<Response> {
    if (typeof AbortController === 'undefined') {
        return fetch(input, init);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        return await fetch(input, { ...init, signal: controller.signal });
    } finally {
        clearTimeout(timer);
    }
}

async function parseErrorMessage(response: Response, fallback: string): Promise<string> {
    try {
        const data = (await response.json()) as { error?: string };
        if (data?.error) return data.error;
    } catch {
        // Ignore parse failures
    }
    return `${fallback} (${response.status})`;
}

export async function fetchAiIntegrationStatus(): Promise<AiIntegrationStatus> {
    if (typeof window !== 'undefined' && window.electronAi?.isElectron) {
        try {
            const res = await window.electronAi.getStatus();
            return { ...res, supported: true };
        } catch (err) {
            throw cleanClientAiError(err, 'تعذر قراءة حالة إعدادات الذكاء الاصطناعي');
        }
    }
    if (getStorageBackendMode() === 'node-sqlite') {
        try {
            const response = await fetchAiWithTimeout('/api/settings/ai-config', {
                method: 'GET',
                credentials: 'include',
                headers: getStorageAuthHeaders(false),
            }, 10000);
            if (!response.ok) {
                throw new Error(await parseErrorMessage(response, 'تعذر قراءة حالة إعدادات الذكاء الاصطناعي'));
            }
            const data = (await response.json()) as Omit<AiIntegrationStatus, 'supported'>;
            return { ...data, supported: true };
        } catch (err) {
            throw cleanClientAiError(err, 'تعذر قراءة حالة إعدادات الذكاء الاصطناعي');
        }
    }
    return {
        ok: true,
        supported: false,
        model: GEMINI_ACTIVE_MODEL,
        keySource: 'none',
        encryptedKeyConfigured: false,
        decryptionFailed: false,
        maskedHint: '',
        encryptionMethod: null,
        updatedAt: null,
        envConfigured: false,
    };
}

export async function saveEncryptedGeminiApiKey(apiKey: string): Promise<AiIntegrationStatus> {
    const trimmed = validateGeminiKeyInput(apiKey);

    if (typeof window !== 'undefined' && window.electronAi?.isElectron) {
        try {
            const res = await window.electronAi.saveKey(trimmed);
            return { ...res, supported: true };
        } catch (err) {
            throw cleanClientAiError(err, 'تعذر تشفير وحفظ مفتاح Gemini API');
        }
    }
    if (getStorageBackendMode() === 'node-sqlite') {
        try {
            const response = await fetchAiWithTimeout('/api/settings/ai-key', {
                method: 'POST',
                credentials: 'include',
                headers: getStorageAuthHeaders(true),
                body: JSON.stringify({ apiKey: trimmed }),
            }, 10000);
            if (!response.ok) {
                throw new Error(await parseErrorMessage(response, 'تعذر تشفير وحفظ مفتاح Gemini API'));
            }
            const data = (await response.json()) as Omit<AiIntegrationStatus, 'supported'>;
            return { ...data, supported: true };
        } catch (err) {
            throw cleanClientAiError(err, 'تعذر تشفير وحفظ مفتاح Gemini API');
        }
    }
    throw new Error('التخزين المشفر للمفاتيح متاح عند تشغيل الخادم المحلي أو تطبيق سطح المكتب (Electron).');
}

export async function deleteEncryptedGeminiApiKey(): Promise<AiIntegrationStatus> {
    if (typeof window !== 'undefined' && window.electronAi?.isElectron) {
        try {
            const res = await window.electronAi.deleteKey();
            return { ...res, supported: true };
        } catch (err) {
            throw cleanClientAiError(err, 'تعذر حذف المفتاح المشفر');
        }
    }
    if (getStorageBackendMode() === 'node-sqlite') {
        try {
            const response = await fetchAiWithTimeout('/api/settings/ai-key', {
                method: 'DELETE',
                credentials: 'include',
                headers: getStorageAuthHeaders(false),
            }, 10000);
            if (!response.ok) {
                throw new Error(await parseErrorMessage(response, 'تعذر حذف المفتاح المشفر'));
            }
            const data = (await response.json()) as Omit<AiIntegrationStatus, 'supported'>;
            return { ...data, supported: true };
        } catch (err) {
            throw cleanClientAiError(err, 'تعذر حذف المفتاح المشفر');
        }
    }
    throw new Error('التخزين المشفر للمفاتيح متاح عند تشغيل الخادم المحلي أو تطبيق سطح المكتب (Electron).');
}

export async function testGeminiConnection(apiKey?: string): Promise<AiConnectionTestResult> {
    const trimmed = typeof apiKey === 'string' && apiKey.trim() ? validateGeminiKeyInput(apiKey) : undefined;

    if (typeof window !== 'undefined' && window.electronAi?.isElectron) {
        try {
            return await window.electronAi.testConnection(trimmed);
        } catch (err) {
            throw cleanClientAiError(err, 'فشل اختبار الاتصال بنموذج Gemini');
        }
    }
    if (getStorageBackendMode() === 'node-sqlite') {
        try {
            const response = await fetchAiWithTimeout('/api/gemini/test', {
                method: 'POST',
                credentials: 'include',
                headers: getStorageAuthHeaders(true),
                body: JSON.stringify(trimmed ? { apiKey: trimmed } : {}),
            }, 25000);
            if (!response.ok) {
                throw new Error(await parseErrorMessage(response, 'فشل اختبار الاتصال بنموذج Gemini'));
            }
            return (await response.json()) as AiConnectionTestResult;
        } catch (err) {
            throw cleanClientAiError(err, 'فشل اختبار الاتصال بنموذج Gemini');
        }
    }
    throw new Error('يتطلب اختبار الاتصال تشغيل الخادم المحلي أو تطبيق سطح المكتب (Electron).');
}

async function* streamFromServer(prompt: string): AsyncGenerator<GeminiTextResponse> {
    if (typeof window !== 'undefined' && window.electronAi?.isElectron) {
        const res = await window.electronAi.generate(prompt);
        if (res.text) {
            yield { text: res.text };
        }
        return;
    }

    const response = await fetch('/api/gemini/generate', {
        method: 'POST',
        credentials: 'include',
        headers: getStorageAuthHeaders(true),
        body: JSON.stringify({ prompt, stream: true }),
    });

    if (!response.ok) {
        throw new Error(await parseErrorMessage(response, 'تعذر الاتصال بخدمة التحليل الذكي'));
    }

    const reader = response.body?.getReader();
    if (!reader) {
        throw new Error('Streaming response body is unavailable.');
    }

    const decoder = new TextDecoder();
    let buffer = '';

    const processLine = (line: string): { done?: boolean; text?: string } => {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) return {};
        const payload = trimmed.slice(5).trim();
        if (payload === '[DONE]') return { done: true };
        const parsed = JSON.parse(payload) as { text?: string; error?: string };
        if (parsed.error) {
            throw new Error(parsed.error);
        }
        return { text: parsed.text };
    };

    while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
            const event = processLine(line);
            if (event.done) return;
            if (event.text) {
                yield { text: event.text };
            }
        }
    }

    if (buffer.trim()) {
        const event = processLine(buffer);
        if (event.text) {
            yield { text: event.text };
        }
    }
}

async function generateFromServer(prompt: string): Promise<GeminiTextResponse> {
    if (typeof window !== 'undefined' && window.electronAi?.isElectron) {
        try {
            const res = await window.electronAi.generate(prompt);
            return { text: res.text ?? '' };
        } catch (err) {
            throw cleanClientAiError(err, 'تعذر الاتصال بخدمة التحليل الذكي');
        }
    }

    try {
        const response = await fetchAiWithTimeout('/api/gemini/generate', {
            method: 'POST',
            credentials: 'include',
            headers: getStorageAuthHeaders(true),
            body: JSON.stringify({ prompt, stream: false }),
        }, 45000);

        const data = (await response.json().catch(() => ({}))) as { text?: string; error?: string };
        if (!response.ok) {
            throw new Error(data.error || `Request failed with status ${response.status}`);
        }

        return { text: data.text ?? '' };
    } catch (err) {
        throw cleanClientAiError(err, 'تعذر الاتصال بخدمة التحليل الذكي');
    }
}

/**
 * Gets a response from the Gemini 4 Hydrogen model via the authenticated server or Electron IPC bridge.
 */
export async function getGeminiProResponse(prompt: string, stream: true): Promise<AsyncGenerator<GeminiTextResponse>>;
export async function getGeminiProResponse(prompt: string, stream?: false): Promise<GeminiTextResponse>;
export async function getGeminiProResponse(prompt: string, stream = false): Promise<GeminiTextResponse | AsyncGenerator<GeminiTextResponse>> {
    if (stream) {
        return streamFromServer(prompt);
    }
    return generateFromServer(prompt);
}

/**
 * Gets a response from the Gemini 4 Hydrogen model for quick tasks.
 */
export async function getGeminiFlashResponse(prompt: string): Promise<GeminiTextResponse> {
    return generateFromServer(prompt);
}
