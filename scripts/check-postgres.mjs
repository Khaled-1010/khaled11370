#!/usr/bin/env node
'use strict';

/**
 * PostgreSQL connectivity, schema, and readiness check for the ERP system.
 *
 * Usage:
 *   node scripts/check-postgres.mjs [--env-file .env] [--init-schema]
 */

import net from 'node:net';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { loadEnvFile } = require('../utils/envLoader.cjs');
const { Pool } = require('pg');
const { describeConnection, initPostgresDatabase } = require('../db/postgresEngine.cjs');

function parseArgs(argv) {
    const opts = {
        envFile: '',
        initSchema: false,
        help: false,
    };
    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];
        if (arg === '--env-file') {
            const val = argv[i + 1];
            if (!val) throw new Error('--env-file يتطلب مسار الملف.');
            opts.envFile = val;
            i += 1;
        } else if (arg === '--init-schema') {
            opts.initSchema = true;
        } else if (arg === '--help' || arg === '-h') {
            opts.help = true;
        } else {
            throw new Error(`وسيط غير معروف: ${arg}`);
        }
    }
    return opts;
}

function checkTcpPort(host, port, timeoutMs = 3000) {
    return new Promise((resolve) => {
        const socket = net.createConnection({ host, port });
        let settled = false;
        const done = (ok, reason = '') => {
            if (settled) return;
            settled = true;
            socket.destroy();
            resolve({ ok, reason });
        };
        socket.setTimeout(timeoutMs);
        socket.once('connect', () => done(true));
        socket.once('timeout', () => done(false, `timeout after ${timeoutMs}ms`));
        socket.once('error', (err) => done(false, err.message));
    });
}

function resolveTargetHostPort() {
    const urlStr = process.env.DATABASE_URL?.trim();
    if (urlStr) {
        try {
            const u = new URL(urlStr);
            return {
                host: u.hostname || '127.0.0.1',
                port: Number(u.port || 5432),
                hasConfig: true,
            };
        } catch {
            return { host: '127.0.0.1', port: 5432, hasConfig: true };
        }
    }
    const host = (process.env.PGHOST || process.env.POSTGRES_HOST || '127.0.0.1').trim();
    const port = Number(process.env.PGPORT || process.env.POSTGRES_PORT || 5432);
    const hasConfig = Boolean(
        (process.env.PGHOST && process.env.PGDATABASE) ||
        (process.env.POSTGRES_DB && (process.env.POSTGRES_USER || process.env.POSTGRES_PASSWORD))
    );
    return { host, port: Number.isInteger(port) && port > 0 ? port : 5432, hasConfig };
}

async function main() {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
        console.log('الاستخدام: node scripts/check-postgres.mjs [--env-file <path>] [--init-schema]');
        return 0;
    }

    if (opts.envFile) {
        process.env.ERP_ENV_FILE = opts.envFile;
    }
    const envResult = loadEnvFile({
        cwd: process.cwd(),
        env: process.env,
    });

    console.log('=== فحص جاهزية PostgreSQL ===');
    console.log(
        `[1/4] ملفات البيئة المحمّلة: ${
            envResult.files.length > 0 ? envResult.files.map((f) => path.basename(f)).join(', ') : 'لا يوجد (متغيرات الجلسة فقط)'
        }`
    );

    const { host, port, hasConfig } = resolveTargetHostPort();
    const tcp = await checkTcpPort(host, port);
    console.log(
        `[2/4] اختبار TCP (${host}:${port}): ${tcp.ok ? 'متاح ويقبل الاتصالات' : `فشل (${tcp.reason})`}`
    );
    if (!tcp.ok) {
        console.error('تأكد من تشغيل خدمة PostgreSQL وأن المنفذ مفتوح.');
        return 1;
    }

    if (!hasConfig) {
        console.warn('[3/4] متغيرات الاتصال (DATABASE_URL أو POSTGRES_DB/POSTGRES_USER/POSTGRES_PASSWORD) غير مضبوطة.');
        console.warn('      لا يمكن اختبار المصادقة على القاعدة دون ضبطها في .env أو متغيرات البيئة.');
        return 2;
    }

    const target = describeConnection(process.env.DATABASE_URL?.trim() || '');
    console.log(`[3/4] محاولة الاتصال بـ ${target}...`);

    if (opts.initSchema) {
        const engine = await initPostgresDatabase({ connectAttempts: 1, retryDelayMs: 0 });
        try {
            const stats = await engine.getStats();
            console.log(
                `[4/4] الاتصال والتهيئة ناجحان | الجداول مهيأة | عدد المفاتيح: ${stats.storeKeysCount} | السجلات: ${stats.totalRows} | الحجم: ${stats.sizeBytes} bytes`
            );
            return 0;
        } finally {
            await engine.close();
        }
    }

    const sslRaw = (process.env.DATABASE_SSL || '').trim().toLowerCase();
    const ssl = ['false', '0', 'disable', 'disabled', 'off'].includes(sslRaw)
        ? false
        : ['no-verify', 'insecure', 'allow', 'prefer'].includes(sslRaw)
        ? { rejectUnauthorized: false }
        : sslRaw
        ? { rejectUnauthorized: true }
        : undefined;

    const poolConfig = process.env.DATABASE_URL?.trim()
        ? { connectionString: process.env.DATABASE_URL.trim(), connectionTimeoutMillis: 5000, ...(ssl !== undefined ? { ssl } : {}) }
        : {
              host,
              port,
              database: (process.env.PGDATABASE || process.env.POSTGRES_DB).trim(),
              user: (process.env.PGUSER || process.env.POSTGRES_USER || 'erp').trim(),
              password: process.env.PGPASSWORD ?? process.env.POSTGRES_PASSWORD,
              connectionTimeoutMillis: 5000,
              ...(ssl !== undefined ? { ssl } : {}),
          };

    const pool = new Pool(poolConfig);
    try {
        const { rows: verRows } = await pool.query('SELECT version() AS v, current_database() AS db, current_user AS usr');
        const { rows: tblRows } = await pool.query(
            `SELECT table_name FROM information_schema.tables
             WHERE table_schema = 'public' AND table_name IN ('erp_store', 'erp_meta', 'erp_sessions')
             ORDER BY table_name`
        );
        const info = verRows[0];
        const tables = tblRows.map((r) => r.table_name);
        console.log(`[4/4] متصل بنجاح! DB=${info.db} User=${info.usr}`);
        console.log(`      الإصدار: ${String(info.v).split(',')[0]}`);
        console.log(
            `      جداول النظام: ${
                tables.length === 3 ? tables.join(', ') + ' (مكتملة)' : (tables.join(', ') || 'غير منشأة بعد — شغّل الخادم أو أضف --init-schema')
            }`
        );
        return 0;
    } catch (error) {
        console.error(`[4/4] فشل الاتصال أو الاستعلام: ${error instanceof Error ? error.message : String(error)}`);
        return 1;
    } finally {
        await pool.end().catch(() => {});
    }
}

main()
    .then((code) => process.exit(code))
    .catch((error) => {
        console.error(`[pg:check] خطأ: ${error instanceof Error ? error.message : String(error)}`);
        process.exit(1);
    });
