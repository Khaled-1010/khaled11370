#!/usr/bin/env node
'use strict';

import readline from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

function readHiddenPassword() {
  if (!stdin.isTTY || typeof stdin.setRawMode !== 'function') {
    throw new Error('Run interactively with: docker compose exec app node scripts/docker-setup-admin.mjs');
  }

  return new Promise((resolve, reject) => {
    let password = '';
    const wasRaw = stdin.isRaw;
    stdout.write('كلمة مرور المدير (12 حرفًا على الأقل، الإدخال مخفي): ');
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    const cleanup = () => {
      stdin.off('data', onData);
      stdin.setRawMode(Boolean(wasRaw));
      stdin.pause();
      stdout.write('\n');
    };

    const onData = (chunk) => {
      for (const character of chunk) {
        if (character === '\u0003') {
          cleanup();
          reject(new Error('تم إلغاء إعداد المدير.'));
          return;
        }
        if (character === '\r' || character === '\n') {
          cleanup();
          resolve(password);
          return;
        }
        if (character === '\u007f' || character === '\b') {
          password = Array.from(password).slice(0, -1).join('');
          continue;
        }
        if (character >= ' ') password += character;
      }
    };

    stdin.on('data', onData);
  });
}

async function main() {
  const prompt = readline.createInterface({ input: stdin, output: stdout });
  let name;
  let username;
  try {
    name = await prompt.question('اسم مدير النظام: ');
    username = await prompt.question('اسم المستخدم (3-64 حرفًا إنجليزيًا): ');
  } finally {
    prompt.close();
  }

  const password = await readHiddenPassword();
  if (name.trim().length < 2 || name.trim().length > 100) {
    throw new Error('اسم المدير يجب أن يكون بين حرفين و100 حرف.');
  }
  if (!/^[a-zA-Z0-9._-]{3,64}$/.test(username.trim())) {
    throw new Error('صيغة اسم المستخدم غير صالحة.');
  }
  if (password.length < 12 || password.length > 256) {
    throw new Error('كلمة المرور يجب أن تكون بين 12 و256 حرفًا.');
  }

  const response = await fetch('http://127.0.0.1:3000/api/auth/setup', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'ERP-Storage-Bridge',
    },
    body: JSON.stringify({ name: name.trim(), username: username.trim(), password }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(result.error || `تعذر إنشاء المدير (HTTP ${response.status}).`);
  }
  stdout.write('تم إنشاء حساب المدير. سجّل الدخول من المتصفح على جهاز العميل.\n');
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
