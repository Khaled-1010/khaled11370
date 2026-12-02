[CmdletBinding()]
param(
    [ValidateSet('auto', 'web', 'dev', 'desktop', 'packaged')]
    [string]$Mode = 'auto',
    [string]$Port = '',
    [switch]$Rebuild,
    [switch]$NoOpen,
    [switch]$DevDesktop
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Push-Location $ScriptDir

try {
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
        throw 'لم يتم العثور على Node.js. يرجى تثبيت Node.js 22 أو أحدث.'
    }

    if (-not (Test-Path (Join-Path $ScriptDir 'node_modules\better-sqlite3\package.json'))) {
        Write-Host '[تجهيز] تثبيت الحزم الاعتمادية من القفل (npm ci)...' -ForegroundColor Yellow
        & npm ci
        if ($LASTEXITCODE -ne 0) {
            throw 'فشل تثبيت الحزم الاعتمادية عبر npm ci.'
        }
    }

    $nodeArgs = @(
        (Join-Path $ScriptDir 'scripts\boot-app.mjs'),
        "--mode=$Mode"
    )
    if ($Port -ne '') { $nodeArgs += "--port=$Port" }
    if ($Rebuild) { $nodeArgs += '--rebuild' }
    if ($NoOpen) { $nodeArgs += '--no-open' }
    if ($DevDesktop) { $nodeArgs += '--dev-desktop' }

    & node @nodeArgs
    exit $LASTEXITCODE
}
finally {
    Pop-Location
}
