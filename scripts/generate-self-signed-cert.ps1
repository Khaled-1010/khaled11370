#!/usr/bin/env pwsh
# ============================================================================
# سكريبت إنشاء شهادة SSL موقعة ذاتياً للاختبار المحلي
# نظام إدارة المخازن والمحاسبة - بيئة تطوير/اختبار فقط
# ⚠️ لا تستخدم هذه الشهادات في بيئة إنتاج حقيقية!
# ============================================================================

param(
    [Parameter(Mandatory=$false)]
    [string]$Domain = "localhost",
    
    [Parameter(Mandatory=$false)]
    [string]$OutputDir = "certbot\conf"
)

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Definition
$ProjectRoot = Split-Path -Parent $ScriptDir
$CertDir = Join-Path $ProjectRoot $OutputDir
$WebDir = Join-Path $ProjectRoot "certbot\www"

Write-Host "============================================================" -ForegroundColor Yellow
Write-Host "  إنشاء شهادة SSL موقعة ذاتياً - للاختبار فقط" -ForegroundColor Yellow
Write-Host "  ⚠️  لا تستخدم في إنتاج حقيقي!" -ForegroundColor Yellow
Write-Host "============================================================" -ForegroundColor Yellow

# إنشاء المجلدات
New-Item -ItemType Directory -Path $CertDir -Force | Out-Null
New-Item -ItemType Directory -Path $WebDir -Force | Out-Null

$certPath = Join-Path $CertDir "$Domain.crt"
$keyPath = Join-Path $CertDir "$Domain.key"

# التحقق من توفر OpenSSL
$openssl = Get-Command openssl -ErrorAction SilentlyContinue
if (-not $openssl) {
    Write-Host "خطأ: OpenSSL غير مثبت. يرجى تثبيته لإنشاء الشهادات." -ForegroundColor Red
    exit 1
}

# إنشاء المفتاح الخاص والشهادة
Write-Host "`nإنشاء الشهادة لـ $Domain..." -ForegroundColor Cyan
& openssl req -x509 -nodes -days 365 -newkey rsa:2048 `
    -keyout $keyPath `
    -out $certPath `
    -subj "/CN=$Domain/O=ERP Warehouse/C=EG" `
    -addext "subjectAltName=DNS:$Domain,DNS:localhost,IP:127.0.0.1"

if ($LASTEXITCODE -eq 0) {
    Write-Host "`n✅ تم إنشاء الشهادة بنجاح!" -ForegroundColor Green
    Write-Host "الشهادة: $certPath" -ForegroundColor Gray
    Write-Host "المفتاح: $keyPath" -ForegroundColor Gray
    Write-Host @"
ملاحظات:
- هذه الشهادة موقعة ذاتياً وسيظهر تحذير في المتصفح عند الاستخدام الأول.
- للإنتاج الحقيقي، استخدم شهادات Let's Encrypt عبر Certbot أو شهادة تجارية.
- أضف证书 إلى "الموثوق الجذر" في Windows لتجنب التحذير.
"@ -ForegroundColor Gray
} else {
    Write-Host "خطأ في إنشاء الشهادة." -ForegroundColor Red
    exit 1
}