param(
    [Parameter(Mandatory = $false)]
    [string]$EnvFile = ".env.production"
)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Definition)
$envFilePath = Join-Path $ProjectRoot $EnvFile
$composeFile = Join-Path $ProjectRoot "docker-compose.prod.yml"

if (-not (Test-Path $envFilePath)) {
    throw "Production environment file not found: $envFilePath"
}
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    throw "Docker is not installed or is unavailable in PATH."
}

$composeArgs = @("-f", $composeFile, "--env-file", $envFilePath)
& docker compose @composeArgs run --rm --entrypoint certbot certbot renew
if ($LASTEXITCODE -ne 0) {
    throw "Certbot renewal failed with exit code $LASTEXITCODE."
}

& docker compose @composeArgs exec -T nginx nginx -s reload
if ($LASTEXITCODE -ne 0) {
    throw "The certificate renewal command succeeded, but Nginx could not reload."
}
