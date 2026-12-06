$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$envPath = Join-Path $projectRoot '.env'
if (Test-Path -LiteralPath $envPath) {
    throw '.env already exists. It was not changed; keep its session secret stable.'
}

$randomBytes = New-Object byte[] 32
$random = [System.Security.Cryptography.RandomNumberGenerator]::Create()
try {
    $random.GetBytes($randomBytes)
} finally {
    $random.Dispose()
}

$sessionSecret = -join ($randomBytes | ForEach-Object { $_.ToString('x2') })
$postgresPassword = -join ($randomBytes | ForEach-Object { $_.ToString('x2') })
$contents = "SESSION_SECRET=$sessionSecret`r`nPOSTGRES_PASSWORD=$postgresPassword`r`nERP_PORT=3000`r`n"
[System.IO.File]::WriteAllText($envPath, $contents, [System.Text.Encoding]::ASCII)
Write-Output 'Created .env with a fresh session secret and PostgreSQL password. Keep this file private and preserve it across restarts.'
