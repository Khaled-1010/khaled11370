#!/usr/bin/env node
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const opts = {
    target: 'all',
    skipLint: false,
    clean: true,
    help: false,
  };

  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
    } else if (arg === '--skip-lint') {
      opts.skipLint = true;
    } else if (arg === '--no-clean') {
      opts.clean = false;
    } else if (arg === '--nsis' || arg === '--portable' || arg === '--zip' || arg === '--dir' || arg === '--all') {
      opts.target = arg.slice(2);
    } else if (arg.startsWith('--target=')) {
      const value = arg.split('=')[1]?.trim().toLowerCase();
      if (['all', 'nsis', 'portable', 'zip', 'dir'].includes(value)) {
        opts.target = value;
      } else {
        throw new Error(`هدف بناء غير معروف: ${value}. القيم المتاحة: all, nsis, portable, zip, dir`);
      }
    } else {
      throw new Error(`خيار غير معروف: ${arg}. استخدم --help لعرض الخيارات المتاحة.`);
    }
  }

  return opts;
}

function printHelp() {
  console.log(`
استخدام سكربت البناء للويندوز:
  node scripts/build-windows.mjs [الخيارات]

الخيارات:
  --target=all|nsis|portable|zip|dir   تحديد هدف البناء (الافتراضي: all على ويندوز)
  --nsis                               بناء مثبت الويندوز (Setup .exe) فقط
  --portable                           بناء النسخة المحمولة (Portable .exe) فقط
  --zip                                بناء الحزمة المضغوطة (win-x64.zip) ومجلد التشغيل
  --dir                                بناء مجلد التشغيل المفكوك (win-unpacked) فقط
  --skip-lint                          تخطي فحص TypeScript (tsc --noEmit)
  --no-clean                           عدم حذف مجلد release قبل البناء
  -h, --help                           عرض رسالة المساعدة
`);
}

function logStep(step, title) {
  console.log(`\n[${step}] ${title}`);
}

function runNodeScript(scriptPath, args, label) {
  if (!fs.existsSync(scriptPath)) {
    throw new Error(`ملف الأداة غير موجود: ${path.relative(ROOT_DIR, scriptPath)}. شغّل "npm ci" أولاً.`);
  }
  const result = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: ROOT_DIR,
    stdio: 'inherit',
    env: {
      ...process.env,
      FORCE_COLOR: process.env.NO_COLOR ? '0' : '1',
    },
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`فشلت مرحلة "${label}" برمز خروج (${result.status ?? 'unknown'}).`);
  }
}

function hasCommandOnPath(cmd) {
  const probe = process.platform === 'win32' ? 'where' : 'which';
  const result = spawnSync(probe, [cmd], { stdio: 'ignore' });
  return result.status === 0;
}

function validateIconIco(icoPath) {
  if (!fs.existsSync(icoPath)) {
    throw new Error(`ملف الأيقونة غير موجود: ${path.relative(ROOT_DIR, icoPath)}`);
  }
  const buf = fs.readFileSync(icoPath);
  if (buf.length < 22 || buf.readUInt16LE(0) !== 0 || buf.readUInt16LE(2) !== 1 || buf.readUInt16LE(4) < 1) {
    throw new Error(`ملف الأيقونة ${path.relative(ROOT_DIR, icoPath)} تالف أو بصيغة ICO غير صالحة.`);
  }
}

function formatSizeMB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const startedAt = Date.now();
  const pkgPath = path.join(ROOT_DIR, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const version = pkg.version || '1.0.0';

  console.log('==============================================================');
  console.log(`  بناء التوزيعة الرسمية للويندوز — ${pkg.build?.productName || pkg.name}`);
  console.log(`  الإصدار: ${version} | المنصة المضيفة: ${process.platform} (${process.arch})`);
  console.log('==============================================================');

  logStep('1/6', 'فحص المتطلبات والملفات الأساسية...');
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  if (!Number.isFinite(nodeMajor) || nodeMajor < 22) {
    throw new Error(`يتطلب البناء Node.js الإصدار 22 أو أحدث (المتوفر حالياً: ${process.versions.node}).`);
  }

  validateIconIco(path.join(ROOT_DIR, 'build', 'icon.ico'));
  if (!fs.existsSync(path.join(ROOT_DIR, 'build', 'icon.png'))) {
    throw new Error('ملف الأيقونة build/icon.png غير موجود.');
  }

  const winPrebuildPath = path.join(ROOT_DIR, 'node_modules', 'better-sqlite3', 'prebuilds', 'win32-x64.node');
  if (!fs.existsSync(winPrebuildPath)) {
    throw new Error('ملف الإضافة الأصلية للويندوز better-sqlite3/prebuilds/win32-x64.node غير موجود. أعد تشغيل npm ci.');
  }

  const sqliteBuildDir = path.join(ROOT_DIR, 'node_modules', 'better-sqlite3', 'build');
  if (fs.existsSync(sqliteBuildDir)) {
    fs.rmSync(sqliteBuildDir, { recursive: true, force: true });
    console.log('  • تم تنظيف بقايا build/ المؤقتة داخل better-sqlite3 لضمان استخدام win32-x64.node.');
  }

  const tscBin = path.join(ROOT_DIR, 'node_modules', 'typescript', 'bin', 'tsc');
  const viteBin = path.join(ROOT_DIR, 'node_modules', 'vite', 'bin', 'vite.js');
  const builderBin = path.join(ROOT_DIR, 'node_modules', 'electron-builder', 'cli.js');

  if (!opts.skipLint) {
    logStep('2/6', 'التحقق من سلامة الأنواع (tsc --noEmit)...');
    runNodeScript(tscBin, ['--noEmit'], 'فحص TypeScript');
  } else {
    logStep('2/6', 'تم تخطي فحص TypeScript (--skip-lint).');
  }

  const releaseDir = path.join(ROOT_DIR, 'release');
  if (opts.clean && fs.existsSync(releaseDir)) {
    logStep('3/6', 'تنظيف مجلد المخرجات السابق (release/)...');
    fs.rmSync(releaseDir, { recursive: true, force: true });
  } else {
    logStep('3/6', 'الإبقاء على محتويات مجلد release/ الحالية.');
  }

  logStep('4/6', 'بناء حزمة الويب والإنتاج (vite build)...');
  runNodeScript(viteBin, ['build'], 'بناء Vite');

  const distIndexPath = path.join(ROOT_DIR, 'dist', 'index.html');
  if (!fs.existsSync(distIndexPath)) {
    throw new Error('لم يتم إنشاء dist/index.html بعد بناء Vite.');
  }
  const distHtml = fs.readFileSync(distIndexPath, 'utf8');
  if (!distHtml.includes('./assets/')) {
    throw new Error('مسارات الأصول في dist/index.html ليست نسبية (./assets/)؛ قد يتعذر تحميلها عبر file:// داخل Electron.');
  }

  let effectiveTarget = opts.target;
  const isWindowsHost = process.platform === 'win32';
  const hasWine = isWindowsHost || hasCommandOnPath('wine') || hasCommandOnPath('wine64');

  if (!isWindowsHost && !hasWine) {
    if (effectiveTarget === 'all') {
      console.log('\n  [تنبيه] بيئة التشغيل الحالية ليست Windows ولا تحتوي على Wine.');
      console.log('  • سيتم بناء حزمة الويندوز المضغوطة (zip) ومجلد التشغيل المباشر (win-unpacked).');
      console.log('  • لبناء المثبت التنفيذي Setup (.exe) و Portable (.exe)، نفّذ نفس السكربت على نظام Windows.');
      effectiveTarget = 'zip';
    } else if (effectiveTarget === 'nsis' || effectiveTarget === 'portable') {
      throw new Error(`بناء هدف "${effectiveTarget}" من خارج Windows يتطلب وجود Wine، أو نفّذ السكربت مباشرة على جهاز Windows.`);
    }
  }

  const builderArgs = ['--win'];
  if (effectiveTarget === 'dir') {
    builderArgs.push('--dir');
  } else if (effectiveTarget !== 'all') {
    builderArgs.push(effectiveTarget);
  }
  builderArgs.push('--x64', '--config.npmRebuild=false', '--publish', 'never');

  logStep('5/6', `تغليف تطبيق Electron للويندوز (${builderArgs.join(' ')})...`);
  runNodeScript(builderBin, builderArgs, 'تغليف electron-builder للويندوز');

  logStep('6/6', 'التحقق من الحزم الناتجة وإنشاء ملف البصمات (SHA256SUMS.txt)...');
  const winUnpackedDir = path.join(releaseDir, 'win-unpacked');
  const exeName = `${pkg.build?.executableName || pkg.name || 'app'}.exe`;
  const expectedFiles = [
    path.join(winUnpackedDir, exeName),
    path.join(winUnpackedDir, 'resources', 'app.asar'),
    path.join(winUnpackedDir, 'resources', 'app.asar.unpacked', 'node_modules', 'better-sqlite3', 'prebuilds', 'win32-x64.node'),
  ];

  for (const filePath of expectedFiles) {
    if (!fs.existsSync(filePath)) {
      throw new Error(`ملف أساسي مفقود من الحزمة الناتجة: ${path.relative(ROOT_DIR, filePath)}`);
    }
  }

  for (const entry of fs.readdirSync(releaseDir)) {
    if (entry.endsWith('.nsis.7z') || entry === 'builder-debug.yml') {
      fs.rmSync(path.join(releaseDir, entry), { force: true });
    }
  }

  const distributables = fs
    .readdirSync(releaseDir)
    .filter((name) => /\.(exe|zip|msi|blockmap)$/i.test(name) || name === 'latest.yml')
    .sort();

  const checksumLines = [];
  console.log('\nالحزم الجاهزة في release/:');
  console.log(`  • win-unpacked/ (${exeName} + app.asar + win32-x64.node)`);

  for (const fileName of distributables) {
    const fullPath = path.join(releaseDir, fileName);
    const stat = fs.statSync(fullPath);
    const digest = sha256File(fullPath);
    checksumLines.push(`${digest}  ${fileName}`);
    console.log(`  • ${fileName} (${formatSizeMB(stat.size)})`);
    console.log(`    SHA-256: ${digest}`);
  }

  if (checksumLines.length > 0) {
    fs.writeFileSync(path.join(releaseDir, 'SHA256SUMS.txt'), `${checksumLines.join('\n')}\n`, 'utf8');
  }

  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(`\nتم بناء وتجهيز حزم الويندوز للإصدار ${version} بنجاح خلال ${elapsedSec} ثانية.`);
}

try {
  main();
} catch (error) {
  console.error(`\n[فشل البناء] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
