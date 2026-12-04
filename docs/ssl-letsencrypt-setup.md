# دليل إعداد شهادة SSL مع Let's Encrypt عبر Certbot

هذا الدليل يشرح كيفية الحصول على شهادة SSL/TLS مجانية وتكوين Nginx لاستخدامها مع نظام إدارة المخازن والمحاسبة.

---

## المتطلبات الأساسية

قبل البدء، تأكد من توفر ما يلي:

| المتطلب | التفاصيل |
|---------|----------|
| نطاق Domain خاص بك | مثال: `erp.shirkat.com` |
| DNS نطاق موجه للخادم | سجل A يشير إلى IP الخادم |
| منفذ 80 مفتوح | للتحقق من ملكية النطاق عبر HTTP challenge |
| منفذ 443 مفتوح | لحركة المرور الآمنة HTTPS |
| sudo/مسؤول على الخادم | لتثبيت وتشغيل Certbot |

---

## الطريقة أ: باستخدام Docker Compose (موصى به)

إذا كنت تستخدم `docker-compose.prod.yml` الذي تم توفيره، فإن حاوية Certbot مضمّنة بالفعل.

### الخطوة 1: إعداد البيئة والنطاق

انسخ ملف البيئة، ثم عيّن نطاقاً حقيقياً وبريداً صالحاً، وأنشئ `SESSION_SECRET` عشوائياً بطول 32 بايت على الأقل:

```powershell
Copy-Item .env.production.example .env.production
# عدّل ERP_DOMAIN و CERTBOT_EMAIL و SESSION_SECRET داخل .env.production
```

لا يلزم تعديل Nginx يدوياً؛ يضبط Compose اسم النطاق تلقائياً من `ERP_DOMAIN`.

### الخطوة 2: إصدار الشهادة وتشغيل HTTPS

```powershell
.\scripts\start-production.ps1 -Mode docker
```

إذا لم توجد شهادة، يشغّل السكريبت إعداد HTTP مؤقتاً لإتمام ACME challenge، يطلب الشهادة، ثم يعيد إنشاء Nginx بإعداد HTTPS. يلزم أن يشير DNS إلى الخادم وأن يكون المنفذ 80 متاحاً من الإنترنت.

### الخطوة 3: التجديد الدوري وإعادة تحميل Nginx

جدول المهمة التالية في Windows Task Scheduler (مثلاً يومياً):

```text
powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\path\to\project\scripts\renew-production-cert.ps1
```

يشغّل السكريبت `certbot renew` ثم يعيد تحميل Nginx كي يستخدم الشهادة المجددة. ويمكن التحقق يدوياً:

```powershell
docker compose -f docker-compose.prod.yml --env-file .env.production run --rm --entrypoint certbot certbot renew --dry-run
```

### الخطوة 4: التحقق من عمل HTTPS

افتح المتصفح على: `https://erp.shirkat.com`

يجب أن يظهر القفل 🔐 في شريط العنوان ولا توجد تحذيرات أمان.

---

## الطريقة ب: التثبيت المباشر على Windows (إذا لم تستخدم Docker)

### الخطوة 1: تثبيت Certbot لـ Windows

```powershell
# تنزيل وتثبيت Certbot لـ Windows من الرابط الرسمي
# أو استخدام Chocolatey:
choco install certbot
```

### الخطوة 2: طلب الشهادة

```powershell
certbot certonly --webroot -w C:\inetpub\wwwroot -d erp.shirkat.com --email admin@shirkat.com --agree-tos --no-eff-email
```

### الخطوة 3: تكوين Nginx لاستخدام الشهادة

انسخ الشهادات المولدة إلى مجلد Nginx وعدل `erp-nginx.conf` للإشارة إلى مسارات الشهادات الفعلية.

---

## الخطوة 6: تجديد الشهادة تلقائياً

شهادات Let's Encrypt صالحة لمدة 90 يوماً فقط. يجب تجديدها تلقائياً.

### فحص التجديد يدوياً:

```powershell
docker compose -f docker-compose.prod.yml --env-file .env.production run --rm --entrypoint certbot certbot renew --dry-run
```

---

## استكشاف الأخطاء الشائعة

| المشكلة | الحل |
|---------|------|
| فشل التحقق من النطاق | تأكد من أن نطاقك يشير إلى IP الخادم وأن منفذ 80 مفتوح |
| خطأ في الشهادة | تأكد من أن مسارات الشهادات في Nginx صحيحة وأن الملفات موجودة |
| الشهادة منتهية الصلاحية | شغّل `certbot renew` يدوياً أو أعد تشغيل حاوية Certbot |
| تحذير متصفح غير موثوق | تأكد من استخدام نطاق حقيقي وليس localhost أو IP مباشر |

---

## مراجع خارجية

- [Certbot documentation](https://certbot.eff.org/docs/)
- [Let's Encrypt rate limits](https://letsencrypt.org/docs/rate-limits/)
- [SSL Labs SSL Test](https://www.ssllabs.com/ssltest/) - لفحص تكوين SSL