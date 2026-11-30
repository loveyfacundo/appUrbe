param(
  [string]$RepositoryUrl = "",
  [string]$CloneDirectory = ""
)

$ErrorActionPreference = 'Stop'

if (-not $CloneDirectory) {
  $CloneDirectory = Join-Path ([System.IO.Path]::GetTempPath()) ("appurbe-clone-" + [guid]::NewGuid().ToString("N"))
}

if (-not $RepositoryUrl) {
  $RepositoryUrl = (& git config --get remote.origin.url)
}
if (-not $RepositoryUrl) {
  throw "No se pudo obtener la URL del repositorio. Pasá -RepositoryUrl."
}

Write-Host "Clonando $RepositoryUrl en $CloneDirectory"
git clone --quiet $RepositoryUrl $CloneDirectory
Set-Location $CloneDirectory

try {
  Copy-Item .env.example .env

  docker compose --env-file .env down -v
  docker compose --env-file .env up --build -d

  $listo = $false
  for ($i = 0; $i -lt 60; $i++) {
    try {
      $health = Invoke-RestMethod -Uri "http://127.0.0.1:3000/health/ready" -TimeoutSec 5
      if ($health.status -eq 'ok') {
        $listo = $true
        break
      }
    } catch {}
    Start-Sleep -Seconds 1
  }
  if (-not $listo) {
    throw "El servicio no quedó listo en 60 segundos."
  }

  npm ci
  npm run setup
  npm run lint
  npm run build
  npm test

  Write-Host "Verificación de clon limpio completada."
} finally {
  docker compose --env-file .env down
  Set-Location $env:SystemDrive\
}
