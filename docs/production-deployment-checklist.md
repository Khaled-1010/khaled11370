# قائمة التحقق من النشر الإنتاجي - نظام إدارة المخازن والمحاسبة

هذه القائمة توضح جميع الخطوات المطلوبة قبل نشر التطبيق في بيئة إنتاج حقيقية.

---

## المرحلة الأولى: المتطلبات الأساسية (必須)

### 1. شهادة توقيع الكود (Authenticode) - إلزامي للتوزيع العام
- [ ] شراء شهادة توقيع كود من جهة معتمدة (DigiCert, Sectigo, أو equivalente)
- [ ] اختيار وضع التحديث: GitHub/HTTPS مجانياً عبر SHA-512؛ لا يلزم Authenticode لهذا الوضع.
- [ ] التأكد أن `app-update.yml` يشير إلى المستودع العام الصحيح
- [ ] إبقاء `win.verifyUpdateCodeSignature: false` لوضع التحديث المجاني عبر GitHub، مع تحقق `latest.yml` SHA-512
- [ ] اختبار الترقية على نظام Windows نظيف مع بقاء بيانات المستخدم

### 2. تشفير الاتصال (HTTPS/TLS) - إلزامي
- [ ] الحصول على شهادة SSL/TLS صالحة للنطاق الإنتاجي (Let's Encrypt عبر Certbot، أو شهادة تجارية)
- [ ] تكوين Nginx كـ Reverse Proxy مع終端 SSL (راجع `nginx/erp-nginx.conf`)
- [ ] إعادة توجيه جميع حركة HTTP إلى HTTPS (الرقم 301)
- [ ] تفعيل رؤوس الأمان: HSTS, CSP, X-Frame-Options, X-Content-Type-Options, Referrer-Policy
- [ ] اختبار الشهادة عبر SSL Labs أو أداة مماثلة للتأكد من ترتيب A+

### 3. مفتاح الجلسة (SESSION_SECRET) - إلزامي
- [ ] توليد مفتاح جلسة عشوائي ثابت (32 بايت على الأقل):
  ```powershell
  node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
  ```
- [ ] حفظ القيمة في متغير البيئة `SESSION_SECRET` على جهاز الخادم
- [ ] التأكد من استمرار نفس القيمة عبر إعادة تشغيل الخادم (ضروري لحفظ الجلسات)
- [ ] عدم رفع الملف الذي يحتوي على السر إلى مستودع Git (مستبعد بالفعل عبر `.gitignore`)

---

## المرحلة الثانية: إعداد الخادم

### 4. متغيرات البيئة (`.env.production`)
- [ ] نسخ `.env.production.example` إلى `.env.production`
- [ ] تعبئة جميع القيم الحقيقية (ليس القيم التجريبية)
- [ ] ضبط `NODE_ENV=production`
- [ ] ضبط `PORT=3000` و `HOST=0.0.0.0` (للاستماع على جميع الواجهات)
- [ ] ضبط `POSTGRES_PASSWORD` بقيمة قوية، و`POSTGRES_USER`/`POSTGRES_DB` عند الحاجة
- [ ] ضبط `DATABASE_URL` ومتغير `DATABASE_SSL` حسب الخادم
- [ ] ضبط `DATABASE_URL` أو متغيرات `POSTGRES_*` للوصول إلى قاعدة PostgreSQL
- [ ] ضبط `SETTINGS_ENCRYPTION_KEY` **بنفس القيمة السابقة** قبل ترحيل أي أسرار مشفرة
- [ ] ضبط إعدادات SMTP إذا كانت التنبيهات البريدية مطلوبة
- [ ] ضبط `GEMINI_API_KEY` إذا كان التحليل الذكي مطلوباً (اختياري)
- [ ] ضبط `ERP_BACKUP_INTERVAL_HOURS` و`ERP_BACKUP_RETENTION` حسب سياسة الاحتفاظ
- [ ] ضبط `ERP_BACKUP_REMOTE_PATH` إلى قرص خارجي/NAS/مجلد سحابي (نسخة خارج الجهاز)
- [ ] ضبط `TRUST_PROXY=1` فقط عند التشغيل خلف Nginx في `docker-compose.prod.yml` (لا تفعّله عند الكشف المباشر)
- [ ] ضبط `METRICS_TOKEN` إذا كانت لوحة المراقبة ستسحب `/metrics`
- [ ] إضافة `.env.production` إلى `.gitignore` (مفعل بالفعل)
- [ ] ملاحظة: `.env.production.example` أصبح متتبعاً في Git (لا يحتوي أسراراً)

### 5. قاعدة البيانات (PostgreSQL)
- [ ] التحقق من أن خدمة `postgres` صحية (`docker compose ps` تظهر `healthy`) وأن volume `erp_pgdata` موجود
- [ ] عدم نشر منفذ 5432 على المضيف؛ الوصول من شبكة Compose الداخلية فقط
- [ ] التحقق من إعداد `DATABASE_URL` وأنه يشير إلى قاعدة PostgreSQL الصحيحة
- [ ] التأكد من وجود مجلد البيانات مع صلاحيات قراءة/كتابة للمستخدم الذي يشغل التطبيق
- [ ] المجدول المدمج ينشئ نسخة JSON كل 24 ساعة افتراضياً، مع بصمة SHA-256 واحتفاظ 30 نسخة
- [ ] التأكد من أن النسخة الخارجية (`ERP_BACKUP_REMOTE_PATH`) على وسيط مختلف فعلاً عن قرص الخادم
- [ ] على Linux: منح مستخدم التطبيق داخل الحاوية (UID 1000) صلاحية الكتابة على مجلد النسخ الخارجي، مثال: `sudo mkdir -p backups/remote && sudo chown 1000:1000 backups/remote`
- [ ] التحقق من سجل الخادم بعد أول تشغيل لظهور `[db] backend=postgres` و`backup.completed` وليس `backup.failed`
- [ ] اختبار استعادة النسخة الاحتياطية على نظام منفصل
- [ ] للتحقق اليدوي/الجدولة الخارجية: `node scripts/backup-now.mjs` أو `npm run backup:now`

### 6. جدران الحماية والشبكة
- [ ] فتح منافذ TCP 80 و 443 فقط على جدار حماية الخادم
- [ ] عدم فتح منفذ 3000 للإنترنت العام (يستخدم داخلياً عبر Docker network أو Nginx فقط)
- [ ] إذا كان وضع LAN، تخصيص الشبكة الموثوقة فقط وحظر الوصول من شبكات غير موثوقة
- [ ] تقييد الوصول إلى واجهة الإدارة (شاشة المستخدمين) عناوين IP موثوقة إذا أمكن

---

## المرحلة الثالثة: الاختبار قبل النشر

### 7. اختبارات الوظائف الأساسية
- [ ] تسجيل الدخول وخروج بنجاح
- [ ] إنشاء حساب مدير أولي: داخل Docker استخدم `docker compose exec app node scripts/docker-setup-admin.mjs` (لا تعتمد على `/api/auth/setup` خلف Nginx لأنه محصور بـ loopback)
- [ ] إنشاء وتعديل وحذف الأصناف، الفواتير، السندات، القيود اليومية
- [ ] التحقق من توازن القيود المحاسبية (لا تُقبل قيود غير متوازنة)
- [ ] التحقق من رفض الخادم لمخزون سالب أو تجاوز حد الائتمان (422 مع رمز الخطأ)
- [ ] اختبار النسخ الاحتياطي والاستعادة
- [ ] اختبار تصدير Excel/PDF
- [ ] اختبار الطباعة (الفواتير والسندات)

### 8. اختبارات الأمان
- [ ] محاولة دخول ببيانات خاطئة متكررة → حساب مقفل لمدة 30 دقيقة (منفذ في الكود)
- [ ] محاولة الوصول لشاشة بدون صلاحية → رفض بـ 403
- [ ] محاولة الوصول لـ API بدون جلسة صالحة → رفض بـ 401
- [ ] التحقق من إخفاء `passwordHash` من استجابات API
- [ ] التحقق من إخفاء `purchasePrice` عن المستخدمين غير المخولين بعرض التكاليف
- [ ] التحقق من حماية CSRF على جميع عمليات التعديل
- [ ] التحقق من عدم إظهار بيانات الدخول في سجلات المتصفح (HttpOnly cookie)

### 9. اختبارات الأداء والتحمل
- [ ] تشغيل التطبيق تحت حمل متزامن متعدد المستخدمين (10+ مستخدم)
- [ ] مراقبة استخدام الذاكرة والوحدة المعالجة
- [ ] اختبار استجابة واجهة المستخدم على أجهزة بمواصفات متوسطة
- [ ] اختبار طباعة فواتير كبيرة (عدة صفحات)

---

## المرحلة الرابعة: النشر والتشغيل

### 10. تشغيل التطبيق
اختر أحد الأسلوبين:

**الأسلوب أ: Docker Compose (موصى به للإنتاج):**
```powershell
Copy-Item .env.production.example .env.production
# اضبط ERP_DOMAIN و CERTBOT_EMAIL و SESSION_SECRET و POSTGRES_PASSWORD بقيم إنتاجية
# تأكد من وجود نسخة احتياطية صالحة لقاعدة PostgreSQL قبل النشر
.\scripts\start-production.ps1 -Mode docker
```

**الأسلوب ب: تشغيل مباشر على Node.js:**
```powershell
Copy-Item .env.production.example .env.production
# تعديل .env.production بالقيم الحقيقية
$env:DATABASE_URL = 'postgresql://erp:password@localhost:5432/erp'
.\scripts\start-production.ps1 -Mode local
$env:NODE_ENV = "production"
node server.ts
```

### 11. المراقبة والصيانة المستمرة
- [ ] إعداد مراقبة توفر الخادم عبر `GET /health` (يعيد 503 عند تعذر قاعدة البيانات)
- [ ] سحب المقاييس من `GET /metrics` مع ترويسة `Authorization: Bearer $METRICS_TOKEN`
- [ ] مراجعة سجل التدقيق الخادمي `erp_audit.log` (دخول/فشل/تغيير بيانات/تصدير/استعادة)
- [ ] إعداد سجلات الأخطاء (error logging) ومراجعتها دورياً
- [ ] التحقق من نجاح النسخ الاحتياطي المجدول يومياً ومن وجود نسخة خارج الجهاز
- [ ] جدولة نسخ احتياطي يومي إضافي عبر `node scripts/backup-now.mjs` (cron/Task Scheduler) إذا لزم
- [ ] خطة استعادة من الكوارث ( disaster recovery plan ) مع تجربة استعادة شهرية موثقة
- [ ] تحديث اعتمادات npm بانتظام وفحص الثغرات (`npm audit`)
- [ ] مراقبة استهلاك القرص: حجم PostgreSQL (`erp_pgdata`) ومجلد النسخ الاحتياطية

---

## قائمة التحقق النهائية (Go/No-Go)

| البند | الحالة | ملاحظات |
|-------|--------|---------|
| شهادة توقيع الكود مفعّلة | ☐ | إلزامي للتوزيع العام |
| HTTPS نشط وشهادة SSL صالحة | ☐ | إلزامي للإنتاج |
| `SESSION_SECRET` ثابت وموجّه | ☐ | إلزامي للإنتاج |
| جميع الاختبارات التلقائية ناجحة (59/59) | ✅ | تم التحقق |
| فحص TypeScript ناجح بدون أخطاء | ✅ | تم التحقق |
| نسخة احتياطية للقاعدة جاهزة | ☐ | مطلوب قبل النشر |
| اتصال PostgreSQL والنسخ الاحتياطي والاستعادة مُختبرة | ☐ | مطلوب قبل النشر |
| جدار الحماية مضبوط (منافذ 80/443 فقط) | ☐ | مطلوب للإنتاج |
| خطة استعادة من الكوارث موثقة | ☐ | موصى به |

---

## أوامر الصيانة الشائعة

```powershell
# عرض سجلات التطبيق (Docker)
docker compose -f docker-compose.prod.yml --env-file .env.production logs -f app

# عرض سجلات Nginx (Docker)
docker compose -f docker-compose.prod.yml --env-file .env.production logs -f nginx

# إيقاف الحاويات
docker compose -f docker-compose.prod.yml --env-file .env.production down

# إعادة التشغيل
docker compose -f docker-compose.prod.yml --env-file .env.production restart

# تحديث الصورة وإعادة البناء
docker compose -f docker-compose.prod.yml --env-file .env.production build --no-cache
docker compose -f docker-compose.prod.yml --env-file .env.production up -d
.\scripts\renew-production-cert.ps1
```

---

## ملخص حالة التنفيذ

| المكون | الحالة | التنفيذ |
|--------|--------|----------|
| قفل الحساب بعد محاولات فاشلة | ✅ مكتمل | `types.ts`, `server.ts`, `electron/main.cjs` |
| إنفاذ قواعد العمل على الخادم (مخزون/ائتمان/فواتير) | ✅ مكتمل | `utils/businessRules.cjs`, `db/postgresEngine.cjs` |
| محرك PostgreSQL | ✅ مكتمل | `db/postgresEngine.cjs`, `db/storageEngine.cjs` |
| نسخ احتياطي مجدول + خارج الجهاز + بصمة SHA-256 | ✅ مكتمل | `utils/backupScheduler.cjs`, `scripts/backup-now.mjs` |
| سجل تدقيق خادمي append-only مع تدوير | ✅ مكتمل | `utils/serverAuditLog.cjs`, `server.ts` |
| مراقبة `/health` و`/metrics` | ✅ مكتمل | `server.ts` |
| تقوية Docker (read-only, cap_drop, حدود موارد, تدوير سجلات) | ✅ مكتمل | `docker-compose.prod.yml`, `compose.yaml`, `Dockerfile` |
| ErrorBoundary وحماية CSP للواجهة | ✅ مكتمل | `components/ErrorBoundary.tsx`, `nginx/erp-nginx.conf` |
| إعدادات Nginx مع HTTPS وACME | ✅ مهيأة | `nginx/erp-nginx.conf`؛ يلزم تحقق Docker على خادم النشر |
| Docker Compose للإنتاج | ✅ مهيأ | `docker-compose.prod.yml`؛ Docker غير متاح في بيئة التطوير الحالية |
| متغيرات البيئة للإنتاج | ✅ مهيأة | `.env.production.example` (متتبع في Git الآن) |
| تشغيل وتجديد شهادة الإنتاج | ✅ مهيأ | `scripts/start-production.ps1`, `scripts/renew-production-cert.ps1` |
| إنشاء شهادة اختبار | ✅ مكتمل | `scripts/generate-self-signed-cert.ps1` |
| تحقُّق SESSION_SECRET للإنتاج | ✅ مكتمل | `server.ts` |
| قائمة التحقق من النشر | ✅ مكتمل | `docs/production-deployment-checklist.md` |
| شهادة Authenticode فعلية | ⏳ معلق | يتطلب شراء شهادة خارجية |
| شهادة SSL فعلية للنطاق | ⏳ معلق | يتطلب نطاقاً حقيقياً وCertbot |
| مراجعة أمان مستقلة | ⏳ معلق | يتطلب مختبر أمن خارجي |
| اختبار الترقية على Windows نظيف | ⏳ معلق | يتطلب بيئة اختبار منفصلة |

---

> **تنبيه مهم:** لا يُنصح بنشر هذا التطبيق للإنترنت العام أو توزيعه على العملاء قبل إكمال البنود المعلّقة (⏳)، خاصة **شهادة توقيع الكود** و **HTTPS بشهادة SSL صالحة**. للاستخدام الداخلي على شبكة محلية موثوقة، يمكن النشر بعد إكمال البنود الإلزامية (✅).