#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const opts = {
    mode: 'auto', // auto | web | dev | desktop | packaged
    port: undefined,
    rebuild: false,
    openBrowser: true,
    devDesktop: false,
    help: false,
  };

  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--rebuild') {
      opts.rebuild = true;
    } else if (arg === '--no-open') {
      opts.openBrowser = false;
    } else if (arg === '--dev-desktop') {
      opts.mode = 'desktop';
      opts.devDesktop = true;
    } else if (arg === '--web' || arg === '--dev' || arg === '--desktop' || arg === '--packaged' || arg === '--auto') {
      opts.mode = arg.slice(2);
    } else if (arg.startsWith('--mode=')) {
      const value = arg.split('=')[1]?.trim().toLowerCase();
      if (['auto', 'web', 'dev', 'desktop', 'packaged'].includes(value)) {
        opts.mode = value;
      } else {
        throw new Error(`وضع تشغيل غير معروف: ${value}. القيم المتاحة: auto, web, dev, desktop, packaged`);
      }
    } else if (arg.startsWith('--port=')) {
      const parsed = Number(arg.split('=')[1]);
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
        throw new Error(`رقم منفذ غير صالح: ${arg.split('=')[1]}`);
      }
      opts.port = String(parsed);
    } else {
      throw new Error(`خيار غير معروف: ${arg}. استخدم --help لعرض التعليمات.`);
    }
  }

  return opts;
}

function printHelp() {
  console.log(`
استخدام مشغّل التطبيق دفعة واحدة (One-Shot Boot):
  node scripts/boot-app.mjs [الخيارات]

الخيارات:
  --mode=auto|web|dev|desktop|packaged   وضع التشغيل (الافتراضي: auto)
  --web                                  تشغيل خادم الإنتاج (Node + SQLite + dist) وفتح المتصفح
  --dev                                  تشغيل بيئة التطوير الكاملة (tsx + Vite + SQLite) وفتح المتصفح
  --desktop                              بناء الواجهة عند الحاجة وتشغيل تطبيق سطح المكتب Electron
  --dev-desktop                          تشغيل خادم التطوير وربطه مباشرة بنافذة Electron في خطوة واحدة
  --packaged                             تشغيل النسخة المجمعة للويندوز مباشرة (release/win-unpacked)
  --port=<رقم>                           تحديد منفذ مخصص (الافتراضي: حجز تلقائي عند التعارض)
  --rebuild                              إعادة بناء واجهة الإنتاج قبل التشغيل
  --no-open                              عدم فتح المتصفح تلقائياً في وضعي web و dev
  -h, --help                             عرض هذه المساعدة
`);
}

function runViteBuildIfNeeded(forceRebuild) {
  const distIndex = path.join(ROOT_DIR, 'dist', 'index.html');
  if (!forceRebuild && fs.existsSync(distIndex)) {
    return;
  }
  const viteBin = path.join(ROOT_DIR, 'node_modules', 'vite', 'bin', 'vite.js');
  if (!fs.existsSync(viteBin)) {
    throw new Error('لم يتم العثور على Vite. شغّل "npm ci" أولاً.');
  }
  console.log('[تهيئة] بناء واجهة الإنتاج (dist/)...');
  const buildRes = spawnSync(process.execPath, [viteBin, 'build'], {
    cwd: ROOT_DIR,
    stdio: 'inherit',
  });
  if (buildRes.status !== 0) {
    throw new Error('فشل بناء الواجهة الأمامية.');
  }
}

function cleanStaleNativeBuildDir() {
  const sqliteBuildDir = path.join(ROOT_DIR, 'node_modules', 'better-sqlite3', 'build');
  const compiledNode = path.join(sqliteBuildDir, 'Release', 'better_sqlite3.node');
  if (fs.existsSync(sqliteBuildDir) && !fs.existsSync(compiledNode)) {
    fs.rmSync(sqliteBuildDir, { recursive: true, force: true });
  }
}

function openExternalUrl(url) {
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {
    // Ignore browser launch errors cleanly
  }
}

async function waitForHttpBootstrap(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/storage/bootstrap`);
      if (res.ok) return true;
    } catch {
      // Server still booting
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return false;
}

function startServerProcess({ isDev, requestedPort }) {
  const args = isDev
    ? [path.join(ROOT_DIR, 'node_modules', 'tsx', 'dist', 'cli.mjs'), 'server.ts', '--auto-port']
    : ['server.ts', '--auto-port'];

  if (isDev && !fs.existsSync(args[0])) {
    throw new Error('لم يتم العثور على tsx. شغّل "npm ci" أولاً.');
  }

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: ROOT_DIR,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        NODE_ENV: isDev ? 'development' : 'production',
        PORT: requestedPort ?? process.env.PORT ?? '3000',
        AUTO_PORT: 'true',
      },
    });

    let resolved = false;
    let outputBuffer = '';

    const handleLine = (chunk, isErr = false) => {
      const text = chunk.toString();
      outputBuffer += text;
      (isErr ? process.stderr : process.stdout).write(text);

      if (!resolved) {
        const match = outputBuffer.match(/Server running on (https?:\/\/[^\s]+)/);
        if (match) {
          resolved = true;
          const rawUrl = match[1].replace('0.0.0.0', '127.0.0.1');
          resolve({ child, url: rawUrl });
        }
      }
    };

    child.stdout.on('data', (chunk) => handleLine(chunk, false));
    child.stderr.on('data', (chunk) => handleLine(chunk, true));

    child.once('error', (err) => {
      if (!resolved) reject(err);
    });

    child.once('exit', (code) => {
      if (!resolved) {
        reject(new Error(`توقف الخادم مبكراً أثناء التشغيل (exit code: ${code ?? 'unknown'}).`));
      }
    });
  });
}

function resolveAutoMode() {
  const packagedWinExe = path.join(ROOT_DIR, 'release', 'win-unpacked', 'erp-warehouse-system.exe');
  const electronCli = path.join(ROOT_DIR, 'node_modules', 'electron', 'cli.js');
  const hasDesktopDisplay = process.platform === 'win32' || process.platform === 'darwin' || Boolean(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);

  if (process.platform === 'win32' && fs.existsSync(packagedWinExe)) {
    return 'packaged';
  }
  if (hasDesktopDisplay && fs.existsSync(electronCli)) {
    return 'desktop';
  }
  return 'web';
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const nodeMajor = Number(process.versions.node.split('.')[0]);
  if (!Number.isFinite(nodeMajor) || nodeMajor < 22) {
    throw new Error(`يتطلب التشغيل Node.js الإصدار 22 أو أحدث (الحالي: ${process.versions.node}).`);
  }

  cleanStaleNativeBuildDir();

  const activeMode = opts.mode === 'auto' ? resolveAutoMode() : opts.mode;
  const children = [];

  const shutdownAll = () => {
    for (const child of children) {
      if (!child.killed) {
        try {
          child.kill('SIGTERM');
        } catch {
          // Ignore cleanup errors
        }
      }
    }
  };
  process.on('SIGINT', () => {
    shutdownAll();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    shutdownAll();
    process.exit(0);
  });

  console.log('==============================================================');
  console.log(`  تشغيل نظام إدارة المخازن والمحاسبة دفعة واحدة (الوضع: ${activeMode})`);
  console.log('==============================================================');

  if (activeMode === 'packaged') {
    const packagedWinExe = path.join(ROOT_DIR, 'release', 'win-unpacked', 'erp-warehouse-system.exe');
    if (process.platform !== 'win32') {
      throw new Error('وضع packaged مخصص لتشغيل release/win-unpacked/erp-warehouse-system.exe على نظام ويندوز.');
    }
    if (!fs.existsSync(packagedWinExe)) {
      throw new Error('لم يتم العثور على release/win-unpacked/erp-warehouse-system.exe. نفّذ npm run build:win أولاً.');
    }
    console.log(`[تشغيل] فتح النسخة المكتبية المجمعة: ${packagedWinExe}`);
    const desktopProc = spawn(packagedWinExe, [], { cwd: path.dirname(packagedWinExe), stdio: 'inherit' });
    children.push(desktopProc);
    desktopProc.on('exit', (code) => process.exit(code ?? 0));
    return;
  }

  if (activeMode === 'desktop') {
    const electronCli = path.join(ROOT_DIR, 'node_modules', 'electron', 'cli.js');
    if (!fs.existsSync(electronCli)) {
      throw new Error('حزمة Electron غير مثبتة. نفّذ npm ci أولاً.');
    }

    const electronEnv = { ...process.env };
    let backendChild = null;

    if (opts.devDesktop) {
      console.log('[1/2] تشغيل خادم التطوير والمزامنة المحلية...');
      const { child, url } = await startServerProcess({ isDev: true, requestedPort: opts.port ?? '0' });
      backendChild = child;
      children.push(child);
      const healthy = await waitForHttpBootstrap(url, 15000);
      if (!healthy) {
        shutdownAll();
        throw new Error(`الخادم لم يستجب في الوقت المحدد على ${url}`);
      }
      electronEnv.ELECTRON_DEV_URL = url;
      console.log(`[2/2] تشغيل نافذة Electron المتصلة بـ ${url}...`);
    } else {
      runViteBuildIfNeeded(opts.rebuild);
      console.log('[تشغيل] فتح تطبيق سطح المكتب Electron...');
    }

    const electronProc = spawn(process.execPath, [electronCli, '.'], {
      cwd: ROOT_DIR,
      stdio: 'inherit',
      env: electronEnv,
    });
    children.push(electronProc);
    electronProc.on('exit', (code) => {
      if (backendChild && !backendChild.killed) {
        backendChild.kill('SIGTERM');
      }
      process.exit(code ?? 0);
    });
    return;
  }

  // web (production static + SQLite API) or dev (tsx + Vite middleware + SQLite API)
  const isDev = activeMode === 'dev';
  if (!isDev) {
    runViteBuildIfNeeded(opts.rebuild);
  }

  console.log(`[تشغيل] بدء خادم النظام (${isDev ? 'وضع التطوير' : 'وضع الإنتاج'})...`);
  const { child, url } = await startServerProcess({ isDev, requestedPort: opts.port });
  children.push(child);

  const ready = await waitForHttpBootstrap(url, 15000);
  if (!ready) {
    shutdownAll();
    throw new Error(`تعذر التحقق من جاهزية الخادم على ${url}`);
  }

  console.log(`\n[جاهز] النظام يعمل بنجاح على: ${url}`);
  if (opts.openBrowser) {
    openExternalUrl(url);
  }

  child.on('exit', (code) => {
    process.exit(code ?? 0);
  });
}

main().catch((error) => {
  console.error(`\n[فشل التشغيل] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
