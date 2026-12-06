#!/usr/bin/env pwsh
# ============================================================================
# سكريبت تشغيل بيئة الإنتاج - نظام إدارة المخازن والمحاسبة
# يدعم تشغيل التطبيق محلياً مع HTTPS عبر Nginx أو عبر Docker Compose
# ============================================================================

param(
    [Parameter(Mandatory=$false)]
    [string]$Mode = "docker",

    [Parameter(Mandatory=$false)]
    [string]$EnvFile = ".env.production",

    [Parameter(Mandatory=$false)]
    [string]$Domain = "",

    [Parameter(Mandatory=$false)]
    [string]$Email = ""
)

$ErrorActionPreference = "Stop"
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Definition
$ProjectRoot = Split-Path -Parent $ScriptDir

Write-Host "============================================================" -ForegroundColor Cyan
Write-Host "  تشغيل نظام إدارة المخازن والمحاسبة - بيئة الإنتاج" -ForegroundColor Cyan
Write-Host "============================================================" -ForegroundColor Cyan

function Show-Help {
    Write-Host @"
الاستخدام:
    ./scripts/start-production.ps1 -Mode docker
    ./scripts/start-production.ps1 -Mode local

المتغيرات:
    -Mode       وضع التشغيل: docker (افتراضي) أو local
    -EnvFile    مسار ملف متغيرات البيئة (الافتراضي: .env.production)
"@ -ForegroundColor Gray
}

function Test-EnvFile {
    param([string]$Path)
    $fullPath = Join-Path $ProjectRoot $Path
    if (-not (Test-Path $fullPath)) {
        Write-Host "خطأ: ملف البيئة غير موجود: $fullPath" -ForegroundColor Red
        Write-Host "يرجى نسخ .env.example إلى .env.production وتعديل القيم." -ForegroundColor Yellow
        exit 1
    }
    Write-Host "تم العثور على ملف البيئة: $fullPath" -ForegroundColor Green
    return $fullPath
}

function Get-EnvValue {
    param([string]$Path, [string]$Name)
    $line = Get-Content $Path | Where-Object { $_ -match "^\s*$Name\s*=" } | Select-Object -First 1
    if (-not $line) { return "" }
    return (($line -split "=", 2)[1]).Trim().Trim('"').Trim("'")
}

function Invoke-Compose {
    param([string[]]$Arguments)
    & docker compose @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "Docker Compose command failed with exit code $LASTEXITCODE."
    }
}

function New-SelfSignedCert {
    param([string]$Domain = "localhost")
    $CertDir = Join-Path $ProjectRoot "certbot\conf"
    $WebDir = Join-Path $ProjectRoot "certbot\www"
    New-Item -ItemType Directory -Path $CertDir -Force | Out-Null
    New-Item -ItemType Directory -Path $WebDir -Force | Out-Null

    Write-Host "إنشاء شهادة موقعة ذاتياً لـ $Domain..." -ForegroundColor Yellow
    $certPath = Join-Path $CertDir "$Domain.crt"
    $keyPath = Join-Path $CertDir "$Domain.key"

    & openssl req -x509 -nodes -days 365 -newkey rsa:2048 `
        -keyout $keyPath `
        -out $certPath `
        -subj "/CN=$Domain/O=ERP Warehouse/C=EG" `
        -addext "subjectAltName=DNS:$Domain,DNS:localhost,IP:127.0.0.1" 2>$null

    if ($LASTEXITCODE -ne 0) {
        Write-Host "تحذير: تعذر إنشاء الشهادة عبر OpenSSL. تأكد من تثبيته." -ForegroundColor Yellow
    } else {
        Write-Host "تم إنشاء الشهادة: $certPath" -ForegroundColor Green
        Write-Host "مفتاح المفتاح: $keyPath" -ForegroundColor Green
    }
}

# -----------------------------------------------------------
# الوضع 1: تشغيل عبر Docker Compose (موصى به للإنتاج)
# -----------------------------------------------------------
if ($Mode -eq "docker") {
    Write-Host "`n[1/4] التحقق من متطلبات Docker..." -ForegroundColor Cyan

    if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
        Write-Host "خطأ: Docker غير مثبت أو غير متوفر في PATH." -ForegroundColor Red
        exit 1
    }

    & docker compose version
    if ($LASTEXITCODE -ne 0) { throw "Docker Compose v2 is required." }

    $envFile = Test-EnvFile $EnvFile
    if (-not $Domain) { $Domain = Get-EnvValue $envFile "ERP_DOMAIN" }
    if (-not $Email) { $Email = Get-EnvValue $envFile "CERTBOT_EMAIL" }
    $sessionSecret = Get-EnvValue $envFile "SESSION_SECRET"
    if ($sessionSecret.Length -lt 32 -or $sessionSecret.StartsWith("replace_with_")) {
        throw "SESSION_SECRET must be a non-placeholder value of at least 32 characters."
    }
    $dbBackend = Get-EnvValue $envFile "ERP_DB_BACKEND"
    if ($dbBackend -ne "sqlite" -and $dbBackend -ne "sqlite3") {
        $postgresPassword = Get-EnvValue $envFile "POSTGRES_PASSWORD"
        if ($postgresPassword.Length -lt 16 -or $postgresPassword.StartsWith("replace_with_")) {
            throw "POSTGRES_PASSWORD must be a non-placeholder value of at least 16 characters (or set ERP_DB_BACKEND=sqlite to use SQLite)."
        }
    }
    if ($Domain -notmatch '^[A-Za-z0-9.-]+$' -or $Domain.Contains("..") -or $Domain -match '\.example\.com$') {
        throw "Set a real ERP_DOMAIN in .env.production or pass -Domain."
    }
    $env:ERP_DOMAIN = $Domain

    $prodCompose = Join-Path $ProjectRoot "docker-compose.prod.yml"
    $bootstrapCompose = Join-Path $ProjectRoot "docker-compose.acme-bootstrap.yml"
    $certificate = Join-Path $ProjectRoot "certbot\conf\live\$Domain\fullchain.pem"
    $commonArgs = @("--file", $prodCompose, "--env-file", $envFile)

    Write-Host "`n[2/4] بناء صورة Docker..." -ForegroundColor Cyan
    Invoke-Compose ($commonArgs + @("build", "app"))

    if (-not (Test-Path $certificate)) {
        if ($Email -notmatch '^\S+@\S+\.\S+$') {
            throw "A valid CERTBOT_EMAIL is required before requesting the initial TLS certificate."
        }
        Write-Host "`n[3/4] تشغيل وضع HTTP المؤقت لإصدار شهادة TLS..." -ForegroundColor Cyan
        $bootstrapArgs = @("--file", $prodCompose, "--file", $bootstrapCompose, "--env-file", $envFile)
        Invoke-Compose ($bootstrapArgs + @("up", "-d", "app", "nginx"))
        Invoke-Compose ($commonArgs + @(
            "run", "--rm", "--entrypoint", "certbot", "certbot",
            "certonly", "--webroot", "--webroot-path=/var/www/certbot",
            "--email", $Email, "--agree-tos", "--no-eff-email", "-d", $Domain
        ))
    } else {
        Write-Host "`n[3/4] تم العثور على شهادة TLS قائمة." -ForegroundColor Green
    }

    Write-Host "`n[4/4] تشغيل إعداد TLS والتحقق من الحاويات..." -ForegroundColor Cyan
    Invoke-Compose ($commonArgs + @("up", "-d", "app", "nginx"))
    Invoke-Compose ($commonArgs + @("ps"))

    Write-Host "`n============================================================" -ForegroundColor Green
    Write-Host "  تم تشغيل التطبيق بنجاح عبر Docker!" -ForegroundColor Green
    Write-Host "  الواجهة: https://$Domain" -ForegroundColor Green
    Write-Host "  API: http://localhost:3000 (داخلي عبر Docker network)" -ForegroundColor Green
    Write-Host "============================================================" -ForegroundColor Green

    Write-Host @"
أوامر مفيدة:
    docker compose -f docker-compose.prod.yml --env-file .env.production logs -f app
    docker compose -f docker-compose.prod.yml --env-file .env.production logs -f nginx
    docker compose -f docker-compose.prod.yml --env-file .env.production down
    docker compose -f docker-compose.prod.yml --env-file .env.production restart
    .\scripts\renew-production-cert.ps1
"@ -ForegroundColor Gray
}

# -----------------------------------------------------------
# الوضع 2: تشغيل مباشر على Node.js (للتطوير/الاختبار)
# -----------------------------------------------------------
elseif ($Mode -eq "local") {
    Write-Host "`n[1/4] التحقق من متطلبات Node.js..." -ForegroundColor Cyan

    $node = Get-Command node -ErrorAction SilentlyContinue
    if (-not $node) {
        Write-Host "خطأ: Node.js غير مثبت." -ForegroundColor Red
        exit 1
    }

    $envFile = Test-EnvFile $EnvFile

    Write-Host "`n[2/4] تحميل متغيرات البيئة..." -ForegroundColor Cyan
    $envContent = Get-Content $envFile -Raw
    foreach ($line in $envContent -split "`n") {
        $line = $line.Trim()
        if ($line -and -not $line.StartsWith("#")) {
            $parts = $line -split "=", 2
            if ($parts.Length -eq 2) {
                $envVar = $parts[0].Trim()
                $envVal = $parts[1].Trim()
                [System.Environment]::SetEnvironmentVariable($envVar, $envVal, [System.EnvironmentVariableTarget]::Process)
            }
        }
    }
    Write-Host "تم تحميل متغيرات البيئة." -ForegroundColor Green

    Write-Host "`n[3/4] إعداد الشهادة المحلية..." -ForegroundColor Cyan
    New-SelfSignedCert -Domain "localhost"

    Write-Host "`n[4/4] بناء الواجهة الأمامية للإنتاج..." -ForegroundColor Cyan
    npm run build

    Write-Host "`n============================================================" -ForegroundColor Green
    Write-Host "  تم بناء التطبيق بنجاح!" -ForegroundColor Green
    Write-Host "  لتشغيل الخادم: NODE_ENV=production node server.ts" -ForegroundColor Green
    Write-Host "  للوصول: https://localhost:3000 (شهادة موقعة ذاتياً)" -ForegroundColor Green
    Write-Host "============================================================" -ForegroundColor Green
}
else {
    Write-Host "خطأ: وضع غير مدعوم '$Mode'. استخدم 'docker' أو 'local'." -ForegroundColor Red
    Show-Help
    exit 1
}