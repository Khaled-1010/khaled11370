[CmdletBinding()]
param(
    [ValidateSet('all', 'nsis', 'portable', 'zip', 'dir')]
    [string]$Target = 'all',
    [switch]$SkipLint,
    [switch]$NoClean,
    [switch]$OpenRelease
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
Push-Location $ScriptDir

try {
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
        throw 'لم يتم العثور على Node.js. يرجى تثبيت Node.js 22 أو أحدث.'
    }

    if (-not (Test-Path (Join-Path $ScriptDir 'node_modules\electron-builder\cli.js'))) {
        Write-Host '[تجهيز] تثبيت الحزم الاعتمادية من القفل (npm ci)...' -ForegroundColor Yellow
        & npm ci
        if ($LASTEXITCODE -ne 0) {
            throw 'فشل تثبيت الحزم الاعتمادية عبر npm ci.'
        }
    }

    $nodeArgs = @(
        (Join-Path $ScriptDir 'scripts\build-windows.mjs'),
        "--target=$Target"
    )
    if ($SkipLint) { $nodeArgs += '--skip-lint' }
    if ($NoClean) { $nodeArgs += '--no-clean' }

    & node @nodeArgs
    if ($LASTEXITCODE -ne 0) {
        exit $LASTEXITCODE
    }

    $releasePath = Join-Path $ScriptDir 'release'
    if ($OpenRelease -and (Test-Path $releasePath) -and $env:OS -eq 'Windows_NT') {
        Start-Process explorer.exe $releasePath
    }
}
finally {
    Pop-Location
}
