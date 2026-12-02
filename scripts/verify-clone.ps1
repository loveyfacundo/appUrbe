param(
  [string]$RepositoryUrl = "",
  [string]$CloneDirectory = ""
)

$ErrorActionPreference = 'Stop'

function Invoke-CheckedCommand {
  param(
    [string]$Command,
    [string[]]$Arguments
  )

  & $Command @Arguments
  if ($LASTEXITCODE -ne 0) {
    throw "$Command $($Arguments -join ' ') terminó con código $LASTEXITCODE."
  }
}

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
Invoke-CheckedCommand 'git' @('clone', '--quiet', $RepositoryUrl, $CloneDirectory)
Set-Location $CloneDirectory

try {
  Invoke-CheckedCommand 'npm' @('run', 'setup:local')

  Invoke-CheckedCommand 'docker' @('compose', '--env-file', '.env', 'down', '-v')
  Invoke-CheckedCommand 'docker' @('compose', '--env-file', '.env', 'up', '--build', '-d')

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

  Invoke-CheckedCommand 'npm' @('ci')
  Invoke-CheckedCommand 'npm' @('run', 'setup')
  Invoke-CheckedCommand 'npm' @('run', 'lint')
  Invoke-CheckedCommand 'npm' @('run', 'build')
  Invoke-CheckedCommand 'npm' @('test')
  Invoke-CheckedCommand 'npm' @('run', 'setup')
  Invoke-CheckedCommand 'npm' @('run', 'verify:demo')

  Write-Host "Verificación de clon limpio y demo HTTP completada."
} finally {
  try {
    Invoke-CheckedCommand 'docker' @('compose', '--env-file', '.env', 'down')
  } finally {
    Set-Location $env:SystemDrive\
  }
}
