import express, { type Request, type Response, type NextFunction } from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { createRequire } from 'node:module';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, type GenerateContentResponse } from '@google/genai';
import { createStorageEngine, type StorageEngine } from './db/storage.ts';
import type { Permission, Role, User } from './types.ts';
import {
  DEFAULT_SYSTEM_ROLES,
  isSecuritySensitiveStoreKey,
  userCanExportBackup,
  userCanExportSecurityData,
  userCanRestoreBackup,
  userHasAnyPermission,
  userHasPermissions,
} from './utils/rbac.ts';

const require = createRequire(import.meta.url);
const { loadEnvFile } = require('./utils/envLoader.cjs') as {
  loadEnvFile: (options?: { cwd?: string }) => { loaded: boolean; files: string[] };
};
loadEnvFile({ cwd: path.dirname(fileURLToPath(import.meta.url)) });

const { sendOrPreviewReorderEmail } = require('./utils/reorderEmailService.cjs') as {
  sendOrPreviewReorderEmail: (payload: unknown) => Promise<{
    ok: boolean;
    deliveryMode: 'smtp' | 'preview';
    recipient: string;
    subject: string;
    textBody?: string;
    mailtoUrl?: string;
    messageId?: string;
    sentAt: string;
  }>;
};
const {
  formatGeminiErrorMessage,
  resolveGeminiKeyStatus,
  validateGeminiApiKeyFormat,
} = require('./utils/aiKeyHelpers.cjs') as {
  formatGeminiErrorMessage: (err: unknown, fallback?: string) => { statusCode: number; message: string };
  resolveGeminiKeyStatus: (input: {
    encryptedKey: string | null;
    secretStatus: { configured: boolean; maskedHint: string; method: 'aes-256-gcm' | 'electron-safe-storage' | null; updatedAt: string | null };
    rawEnv: string | undefined;
  }) => {
    apiKey: string;
    keySource: 'encrypted-settings' | 'env' | 'none';
    encryptedKeyConfigured: boolean;
    decryptionFailed: boolean;
    maskedHint: string;
    encryptionMethod: 'aes-256-gcm' | 'electron-safe-storage' | null;
    updatedAt: string | null;
    envConfigured: boolean;
  };
  validateGeminiApiKeyFormat: (rawKey: unknown) => { ok: boolean; apiKey: string; error?: string };
};
const { createServerAuditLog, auditContextFromRequest } = require('./utils/serverAuditLog.cjs') as {
  createServerAuditLog: (options: { filePath?: string; maxBytes?: number; maxFiles?: number }) => {
    filePath: string;
    log: (event: string, details?: Record<string, unknown>, context?: Record<string, unknown>) => void;
  };
  auditContextFromRequest: (
    req: Request,
    user?: { id?: string; username?: string }
  ) => Record<string, unknown>;
};
const { createBackupScheduler } = require('./utils/backupScheduler.cjs') as {
  createBackupScheduler: (options: {
    db: { backupToPath: (dir: string, name: string) => Promise<{ filePath: string; fileName: string; sizeBytes: number }> };
    backupDir: string;
    intervalHours: number;
    retention: number;
    remoteDir?: string;
    runOnStart?: boolean;
    logger?: (line: string) => void;
  }) => {
    runOnce: () => Promise<unknown>;
    status: () => {
      running: boolean;
      lastSuccessAt: string | null;
      lastFailureAt: string | null;
      lastError: string | null;
      lastFileName: string | null;
      lastSizeBytes: number;
    };
    stop: () => void;
  };
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const LAN_MODE = process.argv.includes('--lan');
const LISTEN_HOST = process.env.HOST?.trim() || (LAN_MODE ? '0.0.0.0' : '127.0.0.1');
// Only enable when the app is guaranteed to sit behind a trusted reverse proxy
// (e.g. the nginx service in docker-compose.prod.yml), otherwise clients could
// spoof X-Forwarded-For and dodge per-IP login throttling.
const TRUST_PROXY = (() => {
  const raw = process.env.TRUST_PROXY?.trim();
  if (!raw || raw === 'false' || raw === '0') return null;
  if (raw === 'true') return 1;
  const hops = Number(raw);
  return Number.isSafeInteger(hops) && hops > 0 ? hops : raw;
})();
const configuredSessionSecret = process.env.SESSION_SECRET?.trim();
const externallyBound = !['127.0.0.1', 'localhost', '::1'].includes(LISTEN_HOST);
if (externallyBound && Buffer.byteLength(configuredSessionSecret || '', 'utf8') < 32) {
  throw new Error('LAN/network binding requires a stable SESSION_SECRET of at least 32 bytes.');
}
const AUTO_PORT_ENABLED =
  process.argv.includes('--auto-port') ||
  process.env.AUTO_PORT === 'true' ||
  (process.env.PORT !== undefined && process.env.PORT.trim() === '0');
const PARSED_ENV_PORT =
  process.env.PORT !== undefined && process.env.PORT.trim() !== ''
    ? Number(process.env.PORT)
    : 3000;
const REQUESTED_PORT =
  AUTO_PORT_ENABLED || !Number.isFinite(PARSED_ENV_PORT) || PARSED_ENV_PORT < 0
    ? 0
    : PARSED_ENV_PORT;
const isProduction = process.env.NODE_ENV === 'production';
const SESSION_SECRET = configuredSessionSecret || crypto.randomBytes(32).toString('hex');
if (isProduction && !configuredSessionSecret) {
  console.error(
    'FATAL: Production mode requires a fixed SESSION_SECRET environment variable. ' +
    'A random secret will invalidate all sessions on restart.',
  );
  process.exit(1);
}
const SESSION_COOKIE_NAME = 'erp_sid';
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const LOGIN_ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_ATTEMPT_LIMIT = 8;
const LOCKOUT_THRESHOLD = 5;
const LOCKOUT_DURATION_MS = 30 * 60 * 1000; // 30 دقيقة
const loginAttempts = new Map<string, { count: number; resetAt: number }>();
const DEFAULT_BOOT_USERS: User[] = [
  { id: 'user_1', name: 'مدير النظام', username: 'admin', roleId: 'admin', isActive: true },
];

const GEMINI_MODEL = 'gemini-4-hydrogen';

let db: StorageEngine;
let auditLog: {
  log: (event: string, details?: Record<string, unknown>, context?: Record<string, unknown>) => void;
} | null = null;

function auditServerEvent(
  event: string,
  req: Request,
  user?: { id?: string; username?: string },
  details: Record<string, unknown> = {},
): void {
  auditLog?.log(event, details, auditContextFromRequest(req, user));
}

let cachedAiClient: { client: GoogleGenAI; apiKey: string } | null = null;

async function isAiAnalysisEnabled(): Promise<boolean> {
  const stored = await db.getItem('erp_settings');
  if (
    stored.found &&
    stored.value &&
    typeof stored.value === 'object' &&
    (stored.value as { aiAnalysisEnabled?: unknown }).aiAnalysisEnabled === false
  ) {
    return false;
  }
  return true;
}

async function resolveGeminiKeyInfo() {
  const encryptedKey = await db.getEncryptedSecret('gemini_api_key');
  const secretStatus = await db.getEncryptedSecretStatus('gemini_api_key');
  return resolveGeminiKeyStatus({
    encryptedKey,
    secretStatus,
    rawEnv: process.env.GEMINI_API_KEY,
  });
}

async function buildAiStatusPayload() {
  const info = await resolveGeminiKeyInfo();
  return {
    ok: true,
    model: GEMINI_MODEL,
    keySource: info.keySource,
    encryptedKeyConfigured: info.encryptedKeyConfigured,
    decryptionFailed: info.decryptionFailed,
    maskedHint: info.maskedHint,
    encryptionMethod: info.encryptionMethod,
    updatedAt: info.updatedAt,
    envConfigured: info.envConfigured,
    analysisEnabled: await isAiAnalysisEnabled(),
  };
}

function createGenAIClientForKey(apiKey: string): GoogleGenAI {
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function getGenAIClient(): Promise<{ client: GoogleGenAI; keySource: 'encrypted-settings' | 'env' }> {
  const info = await resolveGeminiKeyInfo();
  if (!info.apiKey || info.keySource === 'none') {
    const message = info.decryptionFailed
      ? 'تعذر فك تشفير مفتاح Gemini API المحفوظ في البيئة الحالية. يرجى إعادة إدخال المفتاح وحفظه من الإعدادات.'
      : 'مفتاح Gemini API غير مضبوط. يرجى إضافته في الإعدادات > الذكاء الاصطناعي أو متغيرات البيئة بالخادم.';
    throw Object.assign(new Error(message), { status: 400 });
  }
  if (!cachedAiClient || cachedAiClient.apiKey !== info.apiKey) {
    cachedAiClient = {
      apiKey: info.apiKey,
      client: createGenAIClientForKey(info.apiKey),
    };
  }
  return { client: cachedAiClient.client, keySource: info.keySource };
}

async function getSecurityEpoch(): Promise<string> {
  const stored = await db.getItem('erp_security_epoch');
  return stored.found && typeof stored.value === 'string' && stored.value.trim()
    ? stored.value.trim()
    : '0';
}

async function rotateSecurityEpoch(): Promise<string> {
  const next = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}`;
  await db.setItem('erp_security_epoch', next);
  return next;
}

async function signSessionToken(userId: string): Promise<string> {
  const sessionId = crypto.randomBytes(24).toString('base64url');
  const expiresAt = Date.now() + SESSION_TTL_MS;
  const payload = Buffer.from(
    JSON.stringify({
      uid: userId,
      exp: expiresAt,
      epoch: await getSecurityEpoch(),
      sid: sessionId,
    }),
    'utf8'
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  await db.createSession(sessionId, userId, expiresAt);
  return `${payload}.${sig}`;
}

async function verifySessionToken(token: string | undefined): Promise<{ userId: string; sessionId: string } | null> {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  if (!payload || !sig) return null;
  const expectedSig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as {
      uid?: string;
      exp?: number;
      epoch?: string;
      sid?: string;
    };
    if (
      !parsed.uid ||
      !parsed.sid ||
      !Number.isSafeInteger(parsed.exp) ||
      Date.now() > parsed.exp ||
      !(await db.isSessionActive(parsed.sid, parsed.uid, parsed.exp))
    ) {
      return null;
    }
    // الرموز القديمة بدون epoch تظل صالحة فقط ما لم تُدوَّر الجلسات بعد استعادة أمنية.
    const currentEpoch = await getSecurityEpoch();
    if (parsed.epoch !== undefined ? parsed.epoch !== currentEpoch : currentEpoch !== '0') {
      return null;
    }
    return { userId: parsed.uid, sessionId: parsed.sid };
  } catch {
    return null;
  }
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

function isHttpsRequest(req: Request): boolean {
  return Boolean(req.secure || req.headers['x-forwarded-proto'] === 'https');
}

function setSessionCookie(res: Response, req: Request, token: string): void {
  const https = isHttpsRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
    https ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (https) {
    parts.push('Secure', 'Partitioned');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearSessionCookie(res: Response, req: Request): void {
  const https = isHttpsRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'Max-Age=0',
    https ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (https) {
    parts.push('Secure', 'Partitioned');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function extractRequestToken(req: Request): string | undefined {
  const auth = req.headers.authorization;
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  const cookies = parseCookies(req.headers.cookie);
  return cookies[SESSION_COOKIE_NAME];
}

function verifyMutationCsrf(req: Request): boolean {
  if (req.method === 'GET' || req.method === 'HEAD') return true;
  if (req.headers['x-requested-with'] === 'ERP-Storage-Bridge') return true;
  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] as string) || req.headers.host;
  if (origin && host) {
    try {
      return new URL(origin).host === host;
    } catch {
      return false;
    }
  }
  return false;
}

function verifyErpPasswordHash(plain: string, storedHash: string): boolean {
  const parts = storedHash.split('$');
  if (parts[0] === 'erp_v1' && parts.length === 3 && /^[a-fA-F0-9]{32}$/.test(parts[1])) {
    const computed = crypto.createHash('sha256').update(`${parts[1]}:${plain}`, 'utf8').digest();
    const expected = /^[a-fA-F0-9]{64}$/.test(parts[2]) ? Buffer.from(parts[2], 'hex') : Buffer.alloc(0);
    return expected.length === computed.length && crypto.timingSafeEqual(computed, expected);
  }
  if (parts[0] !== 'erp_v2' || parts.length !== 4) return false;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 100_000 || iterations > 1_000_000) return false;
  if (!/^[a-fA-F0-9]{32}$/.test(parts[2]) || !/^[a-fA-F0-9]{64}$/.test(parts[3])) return false;
  const computed = crypto.pbkdf2Sync(plain, Buffer.from(parts[2], 'hex'), iterations, 32, 'sha256');
  const expected = Buffer.from(parts[3], 'hex');
  return crypto.timingSafeEqual(computed, expected);
}

function hashErpPassword(plain: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const iterations = 310_000;
  const hex = crypto.pbkdf2Sync(plain, Buffer.from(salt, 'hex'), iterations, 32, 'sha256').toString('hex');
  return `erp_v2$${iterations}$${salt}$${hex}`;
}

function getLoginAttemptKey(req: Request, username: string): string {
  // `req.ip` honours the configured trust-proxy setting, so each real client is
  // throttled separately when deployed behind nginx.
  return `${req.ip || req.socket.remoteAddress || 'unknown'}:${username}`;
}

function isLoopbackRequest(req: Request): boolean {
  const address = req.socket.remoteAddress || '';
  return address === '::1' || address === '::ffff:127.0.0.1' || address.startsWith('127.');
}

function isLoginRateLimited(key: string): boolean {
  const attempt = loginAttempts.get(key);
  if (!attempt) return false;
  if (attempt.resetAt <= Date.now()) {
    loginAttempts.delete(key);
    return false;
  }
  return attempt.count >= LOGIN_ATTEMPT_LIMIT;
}


function recordFailedLogin(key: string): void {
  const now = Date.now();
  for (const [attemptKey, attempt] of loginAttempts) {
    if (attempt.resetAt <= now) loginAttempts.delete(attemptKey);
  }
  const current = loginAttempts.get(key);
  if (!current || current.resetAt <= now) {
    loginAttempts.set(key, { count: 1, resetAt: now + LOGIN_ATTEMPT_WINDOW_MS });
    return;
  }
  current.count += 1;
}

function isAccountLocked(user: User | null | undefined): { locked: boolean; lockedUntil?: string | null } {
  if (!user) return { locked: false };
  if (!user.lockedUntil) return { locked: false };
  const lockTime = new Date(user.lockedUntil).getTime();
  if (isNaN(lockTime)) return { locked: false };
  if (Date.now() >= lockTime) {
    return { locked: false, lockedUntil: null };
  }
  return { locked: true, lockedUntil: user.lockedUntil };
}

async function recordFailedLoginToDb(username: string): Promise<void> {
  const users = await getDbUsers();
  const matched = users.find((u) => (u.username || u.id).trim().toLowerCase() === username.trim().toLowerCase());
  if (!matched) return;
  const attempts = Number(matched.failedLoginAttempts || 0) + 1;
  const now = Date.now();
  let lockedUntil: string | null = null;
  if (attempts >= LOCKOUT_THRESHOLD) {
    lockedUntil = new Date(now + LOCKOUT_DURATION_MS).toISOString();
  }
  const updatedUsers = users.map((u) => {
    if (u.id === matched.id || (u.username && u.username.toLowerCase() === matched.username?.toLowerCase())) {
      return { ...u, failedLoginAttempts: attempts, lockedUntil };
    }
    return u;
  });
  await db.setItem('erp_users', updatedUsers);
}

async function getDbUsers(): Promise<User[]> {
  const stored = await db.getItem('erp_users');
  if (stored.found && Array.isArray(stored.value) && stored.value.length > 0) {
    return stored.value as User[];
  }
  return DEFAULT_BOOT_USERS;
}

async function getDbRoles(): Promise<Role[]> {
  const stored = await db.getItem('erp_roles');
  if (stored.found && Array.isArray(stored.value) && stored.value.length > 0) {
    return stored.value as Role[];
  }
  return DEFAULT_SYSTEM_ROLES;
}

interface AuthenticatedRequest extends Request {
  sessionUserId?: string;
}

async function requireStorageSession(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  if (!verifyMutationCsrf(req)) {
    res.status(403).json({ ok: false, error: 'طلب مرفوض لعدم التحقق من المصدر.' });
    return;
  }
  const verified = await verifySessionToken(extractRequestToken(req));
  if (!verified) {
    res.status(401).json({ ok: false, error: 'يجب تسجيل الدخول للوصول إلى قاعدة البيانات.' });
    return;
  }
  const users = await getDbUsers();
  const active = users.find((u) => u.id === verified.userId && u.isActive !== false);
  if (!active) {
    res.status(401).json({ ok: false, error: 'انتهت صلاحية الجلسة أو تم إيقاف الحساب.' });
    return;
  }
  req.sessionUserId = active.id;
  next();
}

async function getActiveCallerWithRoles(req: AuthenticatedRequest): Promise<{ caller: User; roles: Role[] } | null> {
  const [users, roles] = await Promise.all([getDbUsers(), getDbRoles()]);
  const caller = users.find((u) => u.id === req.sessionUserId && u.isActive !== false);
  if (!caller) return null;
  return { caller, roles };
}

async function requireAnyPermission(req: AuthenticatedRequest, res: Response, candidates: Permission[]): Promise<boolean> {
  const ctx = await getActiveCallerWithRoles(req);
  if (!ctx || !userHasAnyPermission(ctx.caller, candidates, ctx.roles)) {
    res.status(403).json({ ok: false, error: 'ليست لديك الصلاحية المطلوبة لتنفيذ هذا الإجراء.' });
    return false;
  }
  return true;
}

const STORE_PERMISSIONS: Partial<Record<string, Permission[]>> = {
  erp_items: ['manage_items'],
  erp_warehouses: ['manage_warehouses'],
  erp_transactions: ['manage_transactions'],
  erp_stocktaking_drafts: ['perform_stocktaking'],
  erp_suppliers: ['manage_purchases'],
  erp_purchase_invoices: ['manage_purchases'],
  erp_customers: ['manage_sales'],
  erp_sales_invoices: ['manage_sales'],
  erp_accounts: ['manage_accounts'],
  erp_journal_entries: ['manage_accounts'],
  erp_vouchers: ['manage_vouchers'],
  erp_users: ['manage_users'],
  erp_roles: ['manage_users'],
  erp_settings: ['manage_settings'],
  erp_printer_profiles: ['manage_settings'],
  erp_printed_documents: ['view_dashboard'],
  erp_audit_logs: ['manage_users'],
  erp_backup_snapshots: ['manage_backup', 'export_backup', 'restore_backup'],
  erp_last_backup_at: ['manage_backup', 'export_backup', 'restore_backup'],
  erp_email_alert_sent_log: ['view_dashboard'],
  erp_read_notifications: ['view_dashboard'],
};

async function preservePasswordHashes(key: string, value: unknown): Promise<unknown> {
  if (key !== 'erp_users' || !Array.isArray(value)) return value;
  const stored = await db.getItem('erp_users');
  const existing = stored.found && Array.isArray(stored.value) ? (stored.value as User[]) : [];
  return (value as User[]).map((entry) => {
    if (!entry || typeof entry !== 'object') return entry;
    if (typeof entry.passwordHash === 'string' && entry.passwordHash) return entry;
    const match = existing.find(
      (candidate) =>
        candidate &&
        (candidate.id === entry.id ||
          (typeof entry.username === 'string' && candidate.username === entry.username))
    );
    return match?.passwordHash ? { ...entry, passwordHash: match.passwordHash } : entry;
  });
}

function canCallerReadStore(caller: User, roles: Role[], key: string): boolean {
  const canExportBackup = userCanExportBackup(caller, roles);
  if (isSecuritySensitiveStoreKey(key)) {
    if (userCanExportSecurityData(caller, roles)) return true;
    return userHasPermissions(caller, ['manage_users'], roles);
  }
  if (['erp_settings', 'erp_printer_profiles', 'erp_printed_documents'].includes(key)) return true;
  if (key === 'erp_items') {
    return canExportBackup || userHasAnyPermission(caller, [
      'manage_items', 'manage_transactions', 'perform_stocktaking', 'manage_sales', 'manage_purchases',
    ], roles);
  }
  if (key === 'erp_warehouses') {
    return canExportBackup || userHasAnyPermission(caller, [
      'manage_warehouses', 'manage_transactions', 'perform_stocktaking', 'manage_items',
      'manage_sales', 'manage_purchases',
    ], roles);
  }
  const reportPrefs = /^erp_report_prefs_([a-zA-Z0-9_-]{1,64})$/.exec(key);
  if (reportPrefs) return reportPrefs[1] === caller.id || userHasPermissions(caller, ['manage_users'], roles);
  const required = STORE_PERMISSIONS[key];
  return Boolean(
    (required && userHasAnyPermission(caller, required, roles)) ||
    (required && userCanExportBackup(caller, roles))
  );
}

function redactStoreValue(caller: User, roles: Role[], key: string, value: unknown): unknown {
  if (key === 'erp_users' && Array.isArray(value)) {
    return value.map((entry) => {
      if (!entry || typeof entry !== 'object') return entry;
      const { passwordHash: _omitPasswordHash, ...safeUser } = entry as Record<string, unknown>;
      return safeUser;
    });
  }
  if (key === 'erp_backup_snapshots' && Array.isArray(value) && !userCanExportSecurityData(caller, roles)) {
    return value.map((snapshot) => {
      if (!snapshot || typeof snapshot !== 'object') return snapshot;
      const record = snapshot as Record<string, unknown>;
      if (!record.payload || typeof record.payload !== 'object' || Array.isArray(record.payload)) return snapshot;
      const payload = record.payload as Record<string, unknown>;
      const hiddenCount = ['users', 'roles', 'auditLogs'].reduce((count, module) =>
        count + (Array.isArray(payload[module]) ? (payload[module] as unknown[]).length : 0), 0);
      const {
        users: _users,
        roles: _roles,
        auditLogs: _auditLogs,
        checksum: _checksum,
        manifest: _manifest,
        ...safePayload
      } = payload;
      return {
        ...record,
        totalRecords: typeof record.totalRecords === 'number'
          ? Math.max(0, record.totalRecords - hiddenCount)
          : record.totalRecords,
        payload: safePayload,
      };
    });
  }
  const warehouseIds = Array.isArray(caller.allowedWarehouseIds) && caller.allowedWarehouseIds.length > 0
    ? new Set(caller.allowedWarehouseIds)
    : null;
  if (key === 'erp_stocktaking_drafts' && value && typeof value === 'object' && !Array.isArray(value) && warehouseIds) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([warehouseId]) => warehouseIds.has(warehouseId))
    );
  }
  if (key === 'erp_warehouses' && Array.isArray(value) && warehouseIds) {
    return value.filter((warehouse) => warehouse && warehouseIds.has((warehouse as { id?: string }).id || ''));
  }
  if (
    ['erp_transactions', 'erp_purchase_invoices', 'erp_sales_invoices'].includes(key) &&
    Array.isArray(value) &&
    warehouseIds
  ) {
    return value.filter((record) =>
      record && warehouseIds.has((record as { warehouseId?: string }).warehouseId || '')
    );
  }
  if (key !== 'erp_items' || !Array.isArray(value)) {
    return value;
  }
  return value.map((item) => {
    if (!item || typeof item !== 'object') return item;
    const record = item as Record<string, unknown>;
    const canSeeCosts = userHasAnyPermission(caller, ['view_item_costs'], roles) ||
      userCanExportBackup(caller, roles);
    const visibleItem = { ...record };
    if (!canSeeCosts) delete visibleItem.purchasePrice;
    if (warehouseIds && visibleItem.stock && typeof visibleItem.stock === 'object' && !Array.isArray(visibleItem.stock)) {
      visibleItem.stock = Object.fromEntries(
        Object.entries(visibleItem.stock as Record<string, unknown>)
          .filter(([warehouseId]) => warehouseIds.has(warehouseId))
      );
    }
    return visibleItem;
  });
}

async function mergeScopedStoreValue(caller: User, roles: Role[], key: string, incoming: unknown): Promise<unknown> {
  const allowedWarehouseIds = Array.isArray(caller.allowedWarehouseIds) && caller.allowedWarehouseIds.length > 0
    ? new Set(caller.allowedWarehouseIds)
    : null;
  if (!allowedWarehouseIds) {
    if (key === 'erp_items' && Array.isArray(incoming) && !userHasAnyPermission(caller, ['view_item_costs'], roles)) {
      const current = await db.getItem('erp_items');
      const existing = current.found && Array.isArray(current.value) ? current.value as Record<string, unknown>[] : [];
      const currentById = new Map(existing.map((item) => [item.id, item]));
      return (incoming as Record<string, unknown>[]).map((item) => {
        const stored = currentById.get(item.id);
        return stored && !Object.prototype.hasOwnProperty.call(item, 'purchasePrice')
          ? { ...item, purchasePrice: stored.purchasePrice }
          : item;
      });
    }
    return incoming;
  }

  const stored = await db.getItem(key);
  if (
    key === 'erp_stocktaking_drafts' &&
    incoming &&
    typeof incoming === 'object' &&
    !Array.isArray(incoming)
  ) {
    const currentDrafts = stored.found && stored.value && typeof stored.value === 'object'
      ? stored.value as Record<string, unknown>
      : {};
    const submittedDrafts = incoming as Record<string, unknown>;
    return {
      ...currentDrafts,
      ...Object.fromEntries(
        Object.entries(submittedDrafts).filter(([warehouseId]) => allowedWarehouseIds.has(warehouseId))
      ),
    };
  }
  if (!Array.isArray(incoming)) return incoming;
  const existing = stored.found && Array.isArray(stored.value)
    ? stored.value as Record<string, unknown>[]
    : [];
  const submitted = incoming as Record<string, unknown>[];
  const existingById = new Map(existing.map((record) => [record.id, record]));

  if (key === 'erp_items') {
    const submittedIds = new Set(submitted.map((item) => item.id));
    const merged: Record<string, unknown>[] = submitted.map((item): Record<string, unknown> => {
      const storedItem = existingById.get(item.id);
      if (!storedItem) {
        return {
          ...item,
          stock: Object.fromEntries(
            Object.entries((item.stock && typeof item.stock === 'object' ? item.stock : {}) as Record<string, unknown>)
              .filter(([warehouseId]) => allowedWarehouseIds.has(warehouseId))
          ),
        };
      }
      const storedStock = storedItem.stock && typeof storedItem.stock === 'object'
        ? storedItem.stock as Record<string, unknown>
        : {};
      const incomingStock = item.stock && typeof item.stock === 'object'
        ? item.stock as Record<string, unknown>
        : {};
      const protectedStock = Object.fromEntries(
        Object.entries(storedStock).filter(([warehouseId]) => !allowedWarehouseIds.has(warehouseId))
      );
      return {
        ...item,
        ...(!userHasAnyPermission(caller, ['view_item_costs'], roles) &&
          !Object.prototype.hasOwnProperty.call(item, 'purchasePrice')
          ? { purchasePrice: storedItem.purchasePrice }
          : {}),
        stock: {
          ...protectedStock,
          ...Object.fromEntries(
            Object.entries(incomingStock).filter(([warehouseId]) => allowedWarehouseIds.has(warehouseId))
          ),
        },
      };
    });
    for (const storedItem of existing) {
      if (submittedIds.has(storedItem.id)) continue;
      const stock = storedItem.stock && typeof storedItem.stock === 'object'
        ? storedItem.stock as Record<string, unknown>
        : {};
      if (Object.entries(stock).some(([warehouseId, quantity]) =>
        !allowedWarehouseIds.has(warehouseId) && Number(quantity) !== 0
      )) {
        merged.push(storedItem);
      }
    }
    return merged;
  }

  const isAllowedRecord = (record: Record<string, unknown>) => {
    const warehouseId = key === 'erp_warehouses' ? record.id : record.warehouseId;
    return typeof warehouseId === 'string' && allowedWarehouseIds.has(warehouseId);
  };
  const scopedSubmitted = submitted.filter((record) => {
    if (!isAllowedRecord(record)) return false;
    const previous = existingById.get(record.id);
    return !previous || isAllowedRecord(previous);
  });
  const scopedIds = new Set(scopedSubmitted.map((record) => record.id));
  const preservedOutsideScope = existing.filter((record) => !isAllowedRecord(record));
  return [...scopedSubmitted, ...preservedOutsideScope.filter((record) => !scopedIds.has(record.id))];
}

async function canAppendAuditLogs(caller: User, value: unknown, roles?: Role[]): Promise<boolean> {
  const effectiveRoles = roles ?? await getDbRoles();
  if (!Array.isArray(value) || !userHasAnyPermission(caller, ['view_dashboard'], effectiveRoles)) return false;
  if (!userHasAnyPermission(caller, ['manage_users'], effectiveRoles)) {
    return value.every((entry) => entry && typeof entry === 'object' && typeof (entry as { id?: unknown }).id === 'string');
  }
  const stored = await db.getItem('erp_audit_logs');
  const previous = stored.found && Array.isArray(stored.value) ? stored.value : [];
  for (let added = 1; added <= Math.min(250, value.length); added += 1) {
    const retained = previous.slice(0, Math.max(0, previous.length - added));
    if (value.length !== Math.min(250, previous.length + added)) continue;
    if (JSON.stringify(value.slice(Math.min(added, value.length))) === JSON.stringify(retained)) return true;
  }
  return false;
}

async function mergeAuditLogAppend(caller: User, roles: Role[], incoming: unknown): Promise<unknown> {
  if (!Array.isArray(incoming) || userHasAnyPermission(caller, ['manage_users'], roles)) return incoming;
  const stored = await db.getItem('erp_audit_logs');
  const previous = stored.found && Array.isArray(stored.value) ? stored.value : [];
  const previousIds = new Set(previous.map((entry) => (entry as { id?: string })?.id).filter(Boolean));
  const appended = incoming.filter((entry) =>
    entry && typeof entry === 'object' && !previousIds.has((entry as { id?: string }).id)
  );
  return [...appended, ...previous].slice(0, 250);
}

async function canCallerMutateStoreKey(caller: User, roles: Role[], key: string, value?: unknown): Promise<boolean> {
  if (key === 'erp_audit_logs') return canAppendAuditLogs(caller, value, roles);
  if (isSecuritySensitiveStoreKey(key)) {
    return userHasPermissions(caller, ['manage_users'], roles);
  }
  if (key === 'erp_auth') return value === 'true';
  if (key === 'erp_current_user_id' || key === 'erp_active_report_user_id') return value === caller.id;
  const reportPrefs = /^erp_report_prefs_([a-zA-Z0-9_-]{1,64})$/.exec(key);
  if (reportPrefs) return reportPrefs[1] === caller.id || userHasAnyPermission(caller, ['manage_users'], roles);
  const required = STORE_PERMISSIONS[key];
  return Boolean(
    (required && userHasAnyPermission(caller, required, roles)) ||
    (required && userCanRestoreBackup(caller, roles))
  );
}

async function startServer() {
  db = await createStorageEngine();
  auditLog = createServerAuditLog({
    filePath: process.env.ERP_AUDIT_LOG_PATH?.trim()
      ? path.resolve(process.env.ERP_AUDIT_LOG_PATH.trim())
      : path.join(db.dataDir, 'erp_audit.log'),
    maxBytes: Number(process.env.ERP_AUDIT_LOG_MAX_BYTES || 10 * 1024 * 1024),
    maxFiles: Number(process.env.ERP_AUDIT_LOG_MAX_FILES || 5),
  });
  console.log(`[db] backend=${db.kind} target=${db.dbPath}`);

  const app = express();
  if (TRUST_PROXY !== null) {
    app.set('trust proxy', TRUST_PROXY);
  }
  app.use(express.json({ limit: '25mb' }));

  let backupScheduler: { stop: () => void; status?: () => { lastSuccessAt: string | null; lastFailureAt: string | null; lastSizeBytes: number } } | null = null;

  app.get('/health', async (_req: Request, res: Response) => {
    // A cheap `SELECT 1` proves the PostgreSQL connection is usable.
    const health = await db.health();
    res.status(health.ok ? 200 : 503).json({
      ok: health.ok,
      status: health.ok ? 'ok' : 'database_unavailable',
      engine: db.kind,
      uptimeSeconds: Math.round(process.uptime()),
      db: { sizeBytes: health.sizeBytes, walSizeBytes: health.walSizeBytes },
    });
  });

  app.get('/metrics', async (req: Request, res: Response) => {
    const metricsToken = process.env.METRICS_TOKEN?.trim();
    if (metricsToken) {
      const header = req.get('authorization') || '';
      const provided = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
      const a = Buffer.from(provided);
      const b = Buffer.from(metricsToken);
      const authorized = a.length === b.length && crypto.timingSafeEqual(a, b);
      if (!authorized) {
        res.status(401).json({ ok: false, error: 'Unauthorized' });
        return;
      }
    } else if (!isLoopbackRequest(req)) {
      res.status(404).end();
      return;
    }

    const mem = process.memoryUsage();
    const health = await db.health();
    const dbSize = health.sizeBytes;
    const walSize = health.walSizeBytes;
    const backupStatus = backupScheduler?.status?.() ?? null;
    const backupSuccessTs = backupStatus?.lastSuccessAt
      ? Math.floor(new Date(backupStatus.lastSuccessAt).getTime() / 1000)
      : 0;
    const lines = [
      '# HELP erp_up Application liveness (1 = up).',
      '# TYPE erp_up gauge',
      'erp_up 1',
      '# HELP erp_uptime_seconds Process uptime in seconds.',
      '# TYPE erp_uptime_seconds gauge',
      `erp_uptime_seconds ${Math.round(process.uptime())}`,
      '# HELP erp_memory_rss_bytes Resident memory.',
      '# TYPE erp_memory_rss_bytes gauge',
      `erp_memory_rss_bytes ${mem.rss}`,
      `erp_memory_heap_used_bytes ${mem.heapUsed}`,
      '# HELP erp_db_size_bytes Database size in bytes.',
      '# TYPE erp_db_size_bytes gauge',
      `erp_db_size_bytes ${dbSize}`,
      `erp_db_wal_size_bytes ${walSize}`,
      '# HELP erp_db_up Whether the database answered a liveness probe (1 = up).',
      '# TYPE erp_db_up gauge',
      `erp_db_up ${health.ok ? 1 : 0}`,
      '# HELP erp_db_engine PostgreSQL database backend.',
      '# TYPE erp_db_engine gauge',
      'erp_db_engine 2',
      '# HELP erp_backup_last_success_timestamp_seconds Unix time of the last successful backup (0 = never).',
      '# TYPE erp_backup_last_success_timestamp_seconds gauge',
      `erp_backup_last_success_timestamp_seconds ${backupSuccessTs}`,
      '# HELP erp_backup_last_size_bytes Size of the last successful backup.',
      '# TYPE erp_backup_last_size_bytes gauge',
      `erp_backup_last_size_bytes ${backupStatus?.lastSizeBytes || 0}`,
      '# HELP erp_backup_last_failed Whether the most recent scheduled backup failed (1 = failed).',
      '# TYPE erp_backup_last_failed gauge',
      `erp_backup_last_failed ${backupStatus?.lastFailureAt && backupStatus.lastFailureAt > (backupStatus.lastSuccessAt || '') ? 1 : 0}`,
    ];
    res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    res.send(`${lines.join('\n')}\n`);
  });

  app.get('/api/storage/bootstrap', async (req: Request, res: Response) => {
    const verified = await verifySessionToken(extractRequestToken(req));
    const users = await getDbUsers();
    const activeUser = verified ? users.find((u) => u.id === verified.userId && u.isActive !== false) : undefined;
    const settingsRes = await db.getItem('erp_settings');
    const settingsObj = settingsRes.found && settingsRes.value && typeof settingsRes.value === 'object'
      ? (settingsRes.value as { companyName?: string })
      : {};
    const stats = await db.getStats({ skipIntegrity: true });

    if (activeUser) {
      await db.revokeSession(verified.sessionId);
      const refreshedToken = await signSessionToken(activeUser.id);
      setSessionCookie(res, req, refreshedToken);
      const { passwordHash: _omitPasswordHash, ...safeUser } = activeUser;
      const activeRole = (await getDbRoles()).find((role) => role.id === activeUser.roleId);
      res.json({
        ok: true,
        authenticated: true,
        activeUserId: activeUser.id,
        activeUser: safeUser,
        activeRole,
        token: refreshedToken,
        hasConfiguredData: stats.storeKeysCount > 0,
        requiresSetup: false,
        companyName: settingsObj.companyName,
        dbKind: db.kind,
        backupFileExtension: db.backupFileExtension,
        dbPath: stats.dbPath,
        sizeBytes: stats.sizeBytes,
      });
      return;
    }

    res.json({
      ok: true,
      authenticated: false,
      hasConfiguredData: stats.storeKeysCount > 0,
      requiresSetup: !users.some((u) => Boolean(u.passwordHash)),
      companyName: settingsObj.companyName,
      dbKind: db.kind,
      backupFileExtension: db.backupFileExtension,
      dbPath: stats.dbPath,
      sizeBytes: stats.sizeBytes,
    });
  });

  app.post('/api/auth/setup', async (req: Request, res: Response) => {
    if (!verifyMutationCsrf(req)) {
      res.status(403).json({ ok: false, error: 'طلب تهيئة غير مصرح.' });
      return;
    }
    if (!isLoopbackRequest(req)) {
      res.status(403).json({ ok: false, error: 'يجب تنفيذ التهيئة الأولية من الجهاز الذي يستضيف الخادم.' });
      return;
    }
    const users = await getDbUsers();
    if (users.some((u) => Boolean(u.passwordHash))) {
      res.status(409).json({ ok: false, error: 'تم إكمال إعداد الحساب الأولي مسبقاً.' });
      return;
    }
    const { name, username, password } = (req.body || {}) as {
      name?: string;
      username?: string;
      password?: string;
    };
    const cleanName = typeof name === 'string' ? name.trim() : '';
    const cleanUsername = typeof username === 'string'
      ? username.trim().replace(/\s+/g, '_').toLowerCase()
      : '';
    const cleanPassword = typeof password === 'string' ? password : '';
    if (cleanName.length < 2 || cleanName.length > 100) {
      res.status(400).json({ ok: false, error: 'اسم مدير النظام غير صالح.' });
      return;
    }
    if (!/^[a-zA-Z0-9._-]{3,64}$/.test(cleanUsername)) {
      res.status(400).json({ ok: false, error: 'اسم المستخدم يجب أن يتكون من ٣ إلى ٦٤ حرفاً إنجليزياً أو رقماً.' });
      return;
    }
    if (cleanPassword.length < 12 || cleanPassword.length > 256) {
      res.status(400).json({ ok: false, error: 'كلمة المرور يجب ألا تقل عن ١٢ حرفاً.' });
      return;
    }
    const admin = users.find((u) => u.roleId === 'admin' && u.isActive !== false) || {
      id: 'user_1',
      name: cleanName,
      roleId: 'admin',
      isActive: true,
    };
    if (users.some((u) => u.id !== admin.id && (u.username || u.id).toLowerCase() === cleanUsername)) {
      res.status(409).json({ ok: false, error: 'اسم المستخدم مستخدم مسبقاً.' });
      return;
    }
    const configuredUser: User = {
      ...admin,
      name: cleanName,
      username: cleanUsername,
      roleId: 'admin',
      isActive: true,
      passwordHash: hashErpPassword(cleanPassword),
      lastLoginAt: new Date().toISOString(),
    };
    const updatedUsers = users.some((u) => u.id === configuredUser.id)
      ? users.map((u) => u.id === configuredUser.id ? configuredUser : u)
      : [configuredUser, ...users];
    await db.setBatch({
      erp_users: updatedUsers,
      erp_current_user_id: configuredUser.id,
      erp_active_report_user_id: configuredUser.id,
      erp_auth: 'true',
    });
    const token = await signSessionToken(configuredUser.id);
    setSessionCookie(res, req, token);
    auditServerEvent('auth.setup', req, configuredUser, { roleId: 'admin' });
    const { passwordHash: _omitPasswordHash, ...safeUser } = configuredUser;
    res.json({ ok: true, token, user: safeUser });
  });

  app.post('/api/auth/login', async (req: Request, res: Response) => {
    if (!verifyMutationCsrf(req)) {
      res.status(403).json({ ok: false, error: 'طلب تسجيل دخول غير مصرح.' });
      return;
    }
    const { username, password } = (req.body || {}) as { username?: string; password?: string };
    const normalizedInput = typeof username === 'string' ? username.trim().toLowerCase() : '';
    const rawPassword = typeof password === 'string' ? password : '';

    if (!normalizedInput || !rawPassword) {
      res.status(400).json({ ok: false, error: 'يرجى إدخال اسم المستخدم وكلمة المرور.', reasonCode: 'empty' });
      return;
    }

    const attemptKey = getLoginAttemptKey(req, normalizedInput);
    if (isLoginRateLimited(attemptKey)) {
      res.setHeader('Retry-After', String(Math.ceil(LOGIN_ATTEMPT_WINDOW_MS / 1000)));
      auditServerEvent('auth.login.rate_limited', req, { username: normalizedInput });
      res.status(429).json({ ok: false, error: 'محاولات دخول كثيرة. أعد المحاولة بعد ١٥ دقيقة.', reasonCode: 'rate_limited' });
      return;
    }


    const users = await getDbUsers();
    const lockedUser = users.find((u) => (u.username || u.id).trim().toLowerCase() === normalizedInput);
    if (lockedUser) {
      const lockStatus = isAccountLocked(lockedUser);
      if (lockStatus.locked) {
        const remainingMinutes = Math.ceil((new Date(lockStatus.lockedUntil!).getTime() - Date.now()) / 60000);
        auditServerEvent('auth.login.account_locked', req, { username: normalizedInput }, { lockedUntil: lockStatus.lockedUntil });
        res.status(423).json({
          ok: false,
          error: `الحساب مقفل مؤقتاً بسبب محاولات دخول فاشلة متكررة. يرجى المحاولة بعد ${remainingMinutes} دقيقة.`,
          reasonCode: 'account_locked',
          lockedUntil: lockStatus.lockedUntil,
        });
        return;
      }
    }

    const matched = users.find((u) => (u.username || u.id).trim().toLowerCase() === normalizedInput);

    if (!matched) {
      recordFailedLogin(attemptKey);
      await recordFailedLoginToDb(normalizedInput);
      auditServerEvent('auth.login.failed', req, { username: normalizedInput }, { reason: 'not_found' });
      res.status(401).json({ ok: false, error: 'اسم المستخدم أو كلمة المرور غير صحيحة.', reasonCode: 'not_found' });
      return;
    }

    if (matched.isActive === false) {
      recordFailedLogin(attemptKey);
      await recordFailedLoginToDb(normalizedInput);
      auditServerEvent('auth.login.failed', req, matched, { reason: 'disabled' });
      res.status(403).json({
        ok: false,
        error: 'هذا الحساب موقوف حالياً. يرجى مراجعة مدير النظام لتفعيله.',
        reasonCode: 'disabled',
      });
      return;
    }

    const nowIso = new Date().toISOString();
    if (!matched.passwordHash) {
      recordFailedLogin(attemptKey);
      await recordFailedLoginToDb(normalizedInput);
      auditServerEvent('auth.login.failed', req, matched, { reason: 'no_password' });
      res.status(401).json({
        ok: false,
        error: 'لم يتم تعيين كلمة مرور لهذا الحساب بعد. يرجى تعيينها من شاشة إدارة المستخدمين.',
        reasonCode: 'no_password',
      });
      return;
    }
    if (!verifyErpPasswordHash(rawPassword, matched.passwordHash)) {
      recordFailedLogin(attemptKey);
      await recordFailedLoginToDb(normalizedInput);
      auditServerEvent('auth.login.failed', req, matched, { reason: 'invalid_password' });
      res.status(401).json({
        ok: false,
        error: 'اسم المستخدم أو كلمة المرور غير صحيحة.',
        reasonCode: 'invalid_password',
      });
      return;
    }

    const upgradedPasswordHash = matched.passwordHash.startsWith('erp_v1$')
      ? hashErpPassword(rawPassword)
      : undefined;
    loginAttempts.delete(attemptKey);
    const persistedUser: User = {
      ...matched,
      ...(upgradedPasswordHash ? { passwordHash: upgradedPasswordHash } : {}),
      failedLoginAttempts: 0,
      lockedUntil: null,
      lastLoginAt: nowIso,
    };
    const updatedUsers = users.map((u) => (u.id === matched.id ? persistedUser : u));
    await db.setBatch({
      erp_users: updatedUsers,
      erp_auth: 'true',
      erp_current_user_id: matched.id,
      erp_active_report_user_id: matched.id,
    });

    const token = await signSessionToken(matched.id);
    setSessionCookie(res, req, token);
    auditServerEvent('auth.login.success', req, matched, {
      passwordUpgraded: Boolean(upgradedPasswordHash),
    });
    const { passwordHash: _omitPasswordHash, ...safeUser } = persistedUser;
    res.json({
      ok: true,
      token,
      user: safeUser,
      upgradedPasswordHash,
    });
  });

  app.post('/api/auth/switch-user', requireStorageSession, async (req: AuthenticatedRequest, res: Response) => {
    const [users, roles] = await Promise.all([getDbUsers(), getDbRoles()]);
    const caller = users.find((u) => u.id === req.sessionUserId);
    if (!caller || !userHasPermissions(caller, ['manage_users'], roles)) {
      res.status(403).json({ ok: false, error: 'صلاحيات إدارة المستخدمين مطلوبة لتبديل الجلسة.' });
      return;
    }
    const { targetUserId } = (req.body || {}) as { targetUserId?: string };
    const target = users.find((u) => u.id === targetUserId && u.isActive !== false);
    if (!target) {
      res.status(404).json({ ok: false, error: 'المستخدم المستهدف غير موجود أو موقوف.' });
      return;
    }
    const currentSession = await verifySessionToken(extractRequestToken(req));
    if (currentSession) await db.revokeSession(currentSession.sessionId);
    const token = await signSessionToken(target.id);
    setSessionCookie(res, req, token);
    await db.setBatch({
      erp_current_user_id: target.id,
      erp_active_report_user_id: target.id,
    });
    const actor = users.find((u) => u.id === req.sessionUserId);
    auditServerEvent('auth.switch_user', req, actor, { targetUserId: target.id });
    res.json({ ok: true, token, userId: target.id });
  });

  app.post('/api/auth/logout', async (req: Request, res: Response) => {
    if (!verifyMutationCsrf(req)) {
      res.status(403).json({ ok: false });
      return;
    }
    const session = await verifySessionToken(extractRequestToken(req));
    if (session) await db.revokeSession(session.sessionId);
    if (session) auditServerEvent('auth.logout', req, { id: session.userId, username: 'unknown' });
    clearSessionCookie(res, req);
    res.json({ ok: true });
  });

  app.get('/api/storage/load', requireStorageSession, async (req: AuthenticatedRequest, res: Response) => {
    const ctx = await getActiveCallerWithRoles(req);
    if (!ctx) {
      res.status(401).json({ ok: false, error: 'انتهت صلاحية الجلسة.' });
      return;
    }
    const loaded = await db.loadAll();
    const stores = Object.fromEntries(
      Object.entries(loaded.stores)
        .filter(([key]) => canCallerReadStore(ctx.caller, ctx.roles, key))
        .map(([key, value]) => [key, redactStoreValue(ctx.caller, ctx.roles, key, value)])
    );
    const revisionByKey = Object.fromEntries(
      Object.entries(loaded.revisionByKey).filter(([key]) => Object.prototype.hasOwnProperty.call(stores, key))
    );
    const { passwordHash: _omitPasswordHash, ...safeUser } = ctx.caller;
    const activeRole = ctx.roles.find((role) => role.id === ctx.caller.roleId) || null;
    res.json({ ...loaded, stores, revisionByKey, sessionContext: { user: safeUser, role: activeRole } });
  });

  const BUSINESS_ERROR_CODES = new Set([
    'NEGATIVE_STOCK',
    'INVALID_STOCK_QUANTITY',
    'INVALID_INVOICE',
    'INVALID_INVOICE_TOTAL',
    'INVALID_INVOICE_PAID',
    'INVOICE_OVERPAID',
    'INVALID_INVOICE_ITEMS',
    'INVALID_INVOICE_ITEM',
    'INVALID_INVOICE_QUANTITY',
    'INVALID_INVOICE_PRICE',
    'INVALID_INVOICE_DISCOUNT',
    'INVALID_INVOICE_PARTY',
    'CREDIT_LIMIT_EXCEEDED',
    'MISSING_WAREHOUSE_REFERENCE',
    'MISSING_ITEM_REFERENCE',
    'MISSING_CUSTOMER_REFERENCE',
    'MISSING_SUPPLIER_REFERENCE',
    'MISSING_INVOICE_REFERENCE',
    'MISSING_ACCOUNT_REFERENCE',
    'MISSING_ROLE_REFERENCE',
    'DUPLICATE_ID',
    'INVOICE_TOTAL_MISMATCH',
    'VOUCHER_PARTY_MISMATCH',
    'BUSINESS_RULE_VIOLATION',
  ]);

  const storageErrorStatus = (code?: string): number => {
    if (code === 'STORE_REVISION_CONFLICT') return 409;
    if (code === 'MISSING_STORE_REVISION') return 428;
    if (code && BUSINESS_ERROR_CODES.has(code)) return 422;
    return 400;
  };

  app.post('/api/storage/set', requireStorageSession, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { key, value, expectedRevision } = (req.body || {}) as {
        key?: string;
        value?: unknown;
        expectedRevision?: number;
      };
      if (!key || typeof key !== 'string') {
        res.status(400).json({ ok: false, error: 'مفتاح التخزين مطلوب.' });
        return;
      }
      if (!Number.isSafeInteger(expectedRevision) || (expectedRevision as number) < 0) {
        res.status(428).json({ ok: false, error: 'إصدار البيانات مطلوب لحماية التعديلات المتزامنة.' });
        return;
      }
      const ctx = await getActiveCallerWithRoles(req);
      if (!ctx || !(await canCallerMutateStoreKey(ctx.caller, ctx.roles, key, value))) {
        res.status(403).json({ ok: false, error: 'ليست لديك الصلاحية لتعديل هذا القسم من قاعدة البيانات.' });
        return;
      }
      const safeValue = key === 'erp_audit_logs'
        ? await mergeAuditLogAppend(ctx.caller, ctx.roles, value)
        : await preservePasswordHashes(key, await mergeScopedStoreValue(ctx.caller, ctx.roles, key, value));
      const result = await db.setBatch(
        { [key]: safeValue },
        { [key]: expectedRevision as number }
      );
      auditServerEvent('storage.set', req, ctx.caller, { key, revision: result.revisions?.[key] });
      res.json(result);
    } catch (err: unknown) {
      const error = err as { code?: string; message?: string; details?: unknown };
      const rejectCtx = await getActiveCallerWithRoles(req).catch(() => null);
      auditServerEvent('storage.set_rejected', req, rejectCtx?.caller, {
        code: error.code || 'unknown',
        key: typeof req.body?.key === 'string' ? req.body.key : undefined,
      });
      res.status(storageErrorStatus(error.code)).json({
        ok: false,
        error: error.message || 'تعذر حفظ البيانات في قاعدة البيانات.',
        code: error.code,
        details: error.details,
      });
    }
  });

  app.post('/api/storage/batch', requireStorageSession, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { entries, expectedRevisions } = (req.body || {}) as {
        entries?: Record<string, unknown>;
        expectedRevisions?: Record<string, number>;
      };
      if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
        res.status(400).json({ ok: false, error: 'بيانات الدفعة غير صالحة.' });
        return;
      }
      if (!expectedRevisions || typeof expectedRevisions !== 'object' || Array.isArray(expectedRevisions)) {
        res.status(428).json({ ok: false, error: 'إصدارات البيانات مطلوبة لحماية التعديلات المتزامنة.' });
        return;
      }
      const ctx = await getActiveCallerWithRoles(req);
      if (!ctx) {
        res.status(401).json({ ok: false, error: 'انتهت صلاحية الجلسة.' });
        return;
      }
      for (const [key, value] of Object.entries(entries)) {
        if (!(await canCallerMutateStoreKey(ctx.caller, ctx.roles, key, value))) {
          res.status(403).json({ ok: false, error: `ليست لديك الصلاحية لتعديل القسم (${key}).` });
          return;
        }
      }
      const safeEntries = { ...entries };
      if (Object.prototype.hasOwnProperty.call(safeEntries, 'erp_audit_logs')) {
        safeEntries.erp_audit_logs = await mergeAuditLogAppend(ctx.caller, ctx.roles, safeEntries.erp_audit_logs);
      }
      for (const key of Object.keys(safeEntries)) {
        safeEntries[key] = await preservePasswordHashes(
          key,
          await mergeScopedStoreValue(ctx.caller, ctx.roles, key, safeEntries[key])
        );
      }
      const result = await db.setBatch(safeEntries, expectedRevisions);
      auditServerEvent('storage.batch', req, ctx.caller, { keys: Object.keys(safeEntries) });
      res.json(result);
    } catch (err: unknown) {
      const error = err as { code?: string; message?: string; details?: unknown };
      const rejectCtx = await getActiveCallerWithRoles(req).catch(() => null);
      auditServerEvent('storage.batch_rejected', req, rejectCtx?.caller, {
        code: error.code || 'unknown',
        keys: req.body?.entries && typeof req.body.entries === 'object' ? Object.keys(req.body.entries) : [],
      });
      res.status(storageErrorStatus(error.code)).json({
        ok: false,
        error: error.message || 'تعذر حفظ الدفعة في قاعدة البيانات.',
        code: error.code,
        details: error.details,
      });
    }
  });

  app.post('/api/storage/remove', requireStorageSession, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const { key, expectedRevision } = (req.body || {}) as { key?: string; expectedRevision?: number };
      if (!key || typeof key !== 'string') {
        res.status(400).json({ ok: false, error: 'مفتاح التخزين مطلوب.' });
        return;
      }
      if (!Number.isSafeInteger(expectedRevision) || (expectedRevision as number) < 0) {
        res.status(428).json({ ok: false, error: 'إصدار البيانات مطلوب لحماية التعديلات المتزامنة.' });
        return;
      }
      const ctx = await getActiveCallerWithRoles(req);
      if (!ctx || key === 'erp_audit_logs' || !(await canCallerMutateStoreKey(ctx.caller, ctx.roles, key))) {
        res.status(403).json({ ok: false, error: 'ليست لديك الصلاحية لحذف هذا القسم من قاعدة البيانات.' });
        return;
      }
      if (
        Array.isArray(ctx.caller.allowedWarehouseIds) &&
        ctx.caller.allowedWarehouseIds.length > 0 &&
        ['erp_warehouses', 'erp_items', 'erp_transactions', 'erp_purchase_invoices', 'erp_sales_invoices'].includes(key)
      ) {
        res.status(403).json({ ok: false, error: 'لا يمكن حذف قسم كامل عند تقييد الحساب بمستودعات محددة.' });
        return;
      }
      const removeResult = await db.removeItem(key, expectedRevision);
      auditServerEvent('storage.remove', req, ctx.caller, { key });
      res.json(removeResult);
    } catch (err: unknown) {
      const error = err as { code?: string; message?: string; details?: unknown };
      const rejectCtx = await getActiveCallerWithRoles(req).catch(() => null);
      auditServerEvent('storage.remove_rejected', req, rejectCtx?.caller, {
        code: error.code || 'unknown',
        key: typeof req.body?.key === 'string' ? req.body.key : undefined,
      });
      res.status(storageErrorStatus(error.code)).json({
        ok: false,
        error: error.message || 'تعذر حذف المفتاح.',
        code: error.code,
        details: error.details,
      });
    }
  });

  app.post('/api/storage/migrate', requireStorageSession, async (req: AuthenticatedRequest, res: Response) => {
    if (!(await requireAnyPermission(req, res, ['manage_backup', 'manage_users']))) return;
    try {
      const { entries } = (req.body || {}) as { entries?: Record<string, unknown> };
      const result = await db.migrateFromLegacy(entries || {});
      const migrateCtx = await getActiveCallerWithRoles(req);
      auditServerEvent('storage.migrate', req, migrateCtx?.caller, {
        importedCount: result.importedCount,
        keys: Object.keys(entries || {}),
      });
      res.json(result);
    } catch (err: unknown) {
      const error = err as { code?: string; message?: string; details?: unknown };
      const msg = error.message || 'تعذر ترحيل البيانات السابقة.';
      res.status(storageErrorStatus(error.code)).json({
        ok: false,
        error: msg,
        code: error.code,
        details: error.details,
      });
    }
  });

  app.get('/api/storage/stats', requireStorageSession, async (req: AuthenticatedRequest, res: Response) => {
    if (!(await requireAnyPermission(req, res, ['manage_backup', 'manage_settings']))) return;
    res.json(await db.getStats());
  });

  app.post('/api/storage/verify', requireStorageSession, async (req: AuthenticatedRequest, res: Response) => {
    if (!(await requireAnyPermission(req, res, ['manage_backup', 'manage_settings']))) return;
    res.json(await db.verifyIntegrity());
  });

  app.get('/api/storage/export-db', requireStorageSession, async (req: AuthenticatedRequest, res: Response) => {
    const ctx = await getActiveCallerWithRoles(req);
    if (
      !ctx ||
      !userCanExportBackup(ctx.caller, ctx.roles) ||
      !userCanExportSecurityData(ctx.caller, ctx.roles)
    ) {
      res.status(403).json({ ok: false, error: 'صلاحية تصدير النسخ الاحتياطية وبيانات الأمان مطلوبة.' });
      return;
    }
    try {
      const exportDir = path.resolve(db.dataDir, 'exports');
      const exportName = `erp_backup_${Date.now()}${db.backupFileExtension}`;
      const backupRes = await db.backupToPath(exportDir, exportName);
      auditServerEvent('backup.export', req, ctx.caller, { fileName: backupRes.fileName, sizeBytes: backupRes.sizeBytes });
      res.download(backupRes.filePath, backupRes.fileName, () => {
        try {
          if (fs.existsSync(backupRes.filePath)) {
            fs.unlinkSync(backupRes.filePath);
          }
        } catch {
          // Ignore temp cleanup errors
        }
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'تعذر تصدير قاعدة البيانات.';
      res.status(500).json({ ok: false, error: msg });
    }
  });

  app.get('/api/settings/ai-config', requireStorageSession, async (req: AuthenticatedRequest, res: Response) => {
    if (!(await requireAnyPermission(req, res, ['manage_settings', 'view_reports']))) return;
    res.json(await buildAiStatusPayload());
  });

  app.post('/api/settings/ai-key', requireStorageSession, async (req: AuthenticatedRequest, res: Response) => {
    if (!(await requireAnyPermission(req, res, ['manage_settings']))) return;
    try {
      const { apiKey } = (req.body || {}) as { apiKey?: string };
      const validation = validateGeminiApiKeyFormat(apiKey);
      if (!validation.ok) {
        res.status(400).json({ ok: false, error: validation.error });
        return;
      }
      await db.setEncryptedSecret('gemini_api_key', validation.apiKey);
      cachedAiClient = null;
      const aiCtx = await getActiveCallerWithRoles(req);
      auditServerEvent('settings.ai_key.set', req, aiCtx?.caller);
      res.json(await buildAiStatusPayload());
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'تعذر تشفير وحفظ مفتاح API.';
      res.status(400).json({ ok: false, error: msg });
    }
  });

  app.delete('/api/settings/ai-key', requireStorageSession, async (req: AuthenticatedRequest, res: Response) => {
    if (!(await requireAnyPermission(req, res, ['manage_settings']))) return;
    await db.deleteEncryptedSecret('gemini_api_key');
    cachedAiClient = null;
    const aiCtx = await getActiveCallerWithRoles(req);
    auditServerEvent('settings.ai_key.delete', req, aiCtx?.caller);
    res.json(await buildAiStatusPayload());
  });

  app.post('/api/gemini/test', requireStorageSession, async (req: AuthenticatedRequest, res: Response) => {
    if (!(await requireAnyPermission(req, res, ['manage_settings']))) return;
    try {
      const { apiKey } = (req.body || {}) as { apiKey?: string };
      let client: GoogleGenAI;
      let keySource: 'encrypted-settings' | 'env' | 'unsaved-input';

      if (typeof apiKey === 'string' && apiKey.trim()) {
        const validation = validateGeminiApiKeyFormat(apiKey);
        if (!validation.ok) {
          res.status(400).json({ ok: false, error: validation.error });
          return;
        }
        client = createGenAIClientForKey(validation.apiKey);
        keySource = 'unsaved-input';
      } else {
        const resolved = await getGenAIClient();
        client = resolved.client;
        keySource = resolved.keySource;
      }

      const startedAt = Date.now();
      const response = await client.models.generateContent({
        model: GEMINI_MODEL,
        contents: 'أجب بكلمة واحدة فقط: جاهز',
      });
      const latencyMs = Date.now() - startedAt;
      res.json({
        ok: true,
        model: GEMINI_MODEL,
        keySource,
        reply: (response.text ?? '').trim() || 'جاهز',
        latencyMs,
      });
    } catch (err: unknown) {
      const formatted = formatGeminiErrorMessage(err);
      res.status(formatted.statusCode).json({ ok: false, error: formatted.message });
    }
  });

  app.post('/api/gemini/generate', requireStorageSession, async (req: AuthenticatedRequest, res: Response) => {
    if (!(await requireAnyPermission(req, res, ['view_reports', 'manage_settings']))) return;
    if (!(await isAiAnalysisEnabled())) {
      res.status(403).json({ error: 'تم تعطيل التحليل الذكي من إعدادات النظام (الإعدادات > الذكاء الاصطناعي).' });
      return;
    }
    try {
      const { prompt, stream = false } = req.body as {
        prompt?: string;
        stream?: boolean;
      };

      if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
        res.status(400).json({ error: 'نص الطلب (Prompt) مطلوب.' });
        return;
      }

      const { client: ai } = await getGenAIClient();
      const model = GEMINI_MODEL;

      if (stream) {
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');

        const responseStream = await ai.models.generateContentStream({
          model,
          contents: prompt,
        });

        for await (const chunk of responseStream) {
          const c = chunk as GenerateContentResponse;
          if (c.text) {
            res.write(`data: ${JSON.stringify({ text: c.text })}\n\n`);
          }
        }
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      const response = await ai.models.generateContent({
        model,
        contents: prompt,
      });

      res.json({ text: response.text ?? '' });
    } catch (err: unknown) {
      const formatted = formatGeminiErrorMessage(err, 'حدث خطأ أثناء الاتصال بخدمة Gemini.');

      if (res.headersSent) {
        res.write(`data: ${JSON.stringify({ error: formatted.message })}\n\n`);
        res.end();
        return;
      }

      res.status(formatted.statusCode).json({ error: formatted.message });
    }
  });

  app.post('/api/alerts/reorder-email', requireStorageSession, async (req: AuthenticatedRequest, res: Response) => {
    if (!(await requireAnyPermission(req, res, ['manage_settings', 'view_dashboard', 'manage_items', 'manage_transactions', 'perform_stocktaking', 'manage_sales', 'manage_purchases']))) return;
    try {
      const result = await sendOrPreviewReorderEmail(req.body);
      res.json(result);
    } catch (err: unknown) {
      const errorObj = err as { statusCode?: number; message?: string };
      const status = typeof errorObj?.statusCode === 'number' ? errorObj.statusCode : 500;
      res.status(status).json({
        error: errorObj?.message || 'تعذر إرسال تنبيه البريد الإلكتروني من الخادم.',
      });
    }
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.use((_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  const { server, port } = await new Promise<{
    server: ReturnType<express.Express['listen']>;
    port: number;
  }>((resolve, reject) => {
    let fellBackToAutoPort = REQUESTED_PORT === 0;
    const srv = app.listen(REQUESTED_PORT, LISTEN_HOST);

    const onListening = () => {
      srv.off('error', onError);
      const addr = srv.address();
      const boundPort = addr && typeof addr === 'object' ? addr.port : REQUESTED_PORT;
      resolve({ server: srv, port: boundPort });
    };

    const onError = (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE' && !fellBackToAutoPort) {
        fellBackToAutoPort = true;
        console.warn(`Port ${REQUESTED_PORT} is already in use; automatically binding to an available OS port (listen(0)).`);
        srv.listen(0, LISTEN_HOST);
        return;
      }
      srv.off('listening', onListening);
      reject(err);
    };

    srv.once('listening', onListening);
    srv.on('error', onError);
  });

  console.log(`Server running on http://${LISTEN_HOST}:${port}`);
  if (LISTEN_HOST === '0.0.0.0' || LISTEN_HOST === '::') {
    const addresses = [...new Set(
      Object.values(os.networkInterfaces())
        .flatMap((interfaces) => interfaces || [])
        .filter((networkInterface) => networkInterface.family === 'IPv4' && !networkInterface.internal)
        .map((networkInterface) => networkInterface.address)
    )];
    for (const address of addresses) {
      console.log(`LAN client URL: http://${address}:${port}`);
    }
    console.warn('LAN mode uses plain HTTP; restrict access to a trusted network or use HTTPS/VPN.');
  }

  if (process.env.ERP_BACKUP_ENABLED !== 'false') {
    const intervalHours = Number(process.env.ERP_BACKUP_INTERVAL_HOURS || 24);
    const retention = Number(process.env.ERP_BACKUP_RETENTION || 30);
    const backupDir = process.env.ERP_BACKUP_DIR?.trim()
      ? path.resolve(process.env.ERP_BACKUP_DIR.trim())
      : path.join(db.dataDir, 'backups');
    const remoteDir = process.env.ERP_BACKUP_REMOTE_DIR?.trim() || undefined;
    try {
      backupScheduler = createBackupScheduler({
        db: db,
        backupDir,
        intervalHours: Number.isFinite(intervalHours) && intervalHours > 0 ? intervalHours : 24,
        retention: Number.isSafeInteger(retention) && retention > 0 ? retention : 30,
        remoteDir,
        runOnStart: process.env.ERP_BACKUP_RUN_ON_START !== 'false',
        logger: (line) => {
          console.log(line);
          try {
            const parsed = JSON.parse(line) as Record<string, unknown>;
            auditLog.log(
              typeof parsed.event === 'string' ? parsed.event : 'backup.scheduler',
              {
                fileName: parsed.fileName,
                sizeBytes: parsed.sizeBytes,
                sha256: parsed.sha256,
                remotePath: parsed.remotePath,
                error: parsed.error,
                durationMs: parsed.durationMs,
              },
              { source: 'backupScheduler' }
            );
          } catch {
            auditLog.log('backup.scheduler', { message: line }, { source: 'backupScheduler' });
          }
        },
      });
      console.log(
        `[backup] scheduler enabled: every ${Number.isFinite(intervalHours) && intervalHours > 0 ? intervalHours : 24}h, ` +
        `retention ${Number.isSafeInteger(retention) && retention > 0 ? retention : 30}, dir ${backupDir}` +
        `${remoteDir ? `, remote ${remoteDir}` : ''}`
      );
    } catch (error) {
      console.error(`[backup] scheduler disabled: ${error instanceof Error ? error.message : error}`);
    }
  }

  const shutdown = () => {
    backupScheduler?.stop();
    Promise.resolve()
      .then(() => db.close())
      .catch((error) => {
        console.error(`[db] close failed: ${error instanceof Error ? error.message : error}`);
      })
      .finally(() => {
        server.close(() => process.exit(0));
        server.closeAllConnections?.();
      });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
