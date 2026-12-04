# AppUrbe

AppUrbe es una plataforma backend de viajes desarrollada en Node.js 22, Express 5 y CommonJS.
Permite registrar y autenticar pasajeros, choferes, operadores y administradores con JWT y Argon2id.
Calcula tarifas en el servidor y despacha viajes cercanos usando PostgreSQL/PostGIS, Redis y RabbitMQ.
Controla concurrencia, idempotencia y vencimiento de ofertas en servidor, con seguimiento en tiempo real vía SSE.
Implementa la variante de cancelaciones y penalidades configurables con bloqueo temporal ante reincidencia.

**Comisión 2 (Siesta) — Grupo 5:** Lovey Facundo, Vernengo Hipólito  
**Variante E:** Cancelaciones y penalidades (alcance completo, sin exenciones de 6.4 ni 6.5).  
**Requisitos:** Git, Node.js 22 LTS, npm, Docker Desktop instalado y abierto (Docker Compose) y PowerShell en Windows (o `pwsh`).

**¿Usás Linux o macOS?** [Ir a la instalación de requisitos](#linux-y-macos-instalar-requisitos).

---

## Arranque desde un clon limpio

Secuencia exacta para levantar, preparar, testear y probar la aplicación en una máquina limpia desde PowerShell:

```powershell
git clone https://github.com/loveyfacundo/appUrbe.git
Set-Location appUrbe
```

1. **Copiar `.env.example` a `.env`** (ya trae valores válidos de ejemplo para entorno local; opcionalmente puede usarse `npm run setup:local` para regenerar claves aleatorias locales):

```powershell
Copy-Item .env.example .env
```

2. **Levantar los servicios con `docker compose up`** y esperar a que `/health/ready` responda `ok`:

```powershell
docker compose --env-file .env up --build -d
do { Start-Sleep -Seconds 2; try { $r = Invoke-RestMethod http://localhost:3000/health/ready } catch { $r = $null } } until ($r -and $r.status -eq 'ok')
```

En la configuración demo (`.env.example`), el login permite 5 solicitudes por ventana de 2 minutos (`LOGIN_RATE_LIMIT_WINDOW_MS=120000`). El valor se puede cambiar en `.env`; si se omite, el servidor usa 15 minutos.

3. **Instalar dependencias y ejecutar el comando de preparación** (aplica migraciones y carga los usuarios de prueba):

```powershell
npm ci
npm run setup
```

4. **Ejecutar el pipeline completo con un comando único** (lint, configuración, SAST, auditoría, unitarios, integración cuando hay servicios configurados, build y E2E):

```powershell
npm run test:ci
```

`npm test` ejecuta el mismo pipeline. Para correr una sola suite, están disponibles `npm run test:unit`, `npm run test:e2e` y `npm run test:integrations`.

5. **Ejecutar la colección de requests de la demo** (el servidor ya queda arriba con Docker Compose en `http://localhost:3000`; si se prefiere correrlo fuera del contenedor, detenerlo con `docker compose stop app` y usar `npm start`):

* **Vía VS Code (REST Client):** abrir [`requests/demo.http`](requests/demo.http) y ejecutar las solicitudes en orden (la ubicación del chofer expira a los 15 s, por lo que conviene enviar la ubicación justo antes de solicitar el viaje).
* **Vía consola (sin extensiones):**

```powershell
npm run verify:demo
```

* **Paso a paso desde la terminal:** seguir la [guía con comandos copiables para Windows, macOS y Linux](docs/demo-paso-a-paso.md).

* **Verificación integral automática en clon temporal:** `npm run verify:clone`
* **Linter, validación de entorno y auditoría:** `npm run lint`, `npm run verify:config`, `npm audit` (ejecutado el `2026-12-01` con **0 vulnerabilidades**).
* **Interfaz web opcional:** `http://localhost:3000` (desarrollo con `npm run dev` en `http://localhost:5173`).

---

## Roles y usuarios de prueba

Cuentas creadas automáticamente por `npm run setup`:

| Cuenta | Contraseña | Rol | Estado inicial | ID fijo |
|---|---|---|---|---|
| `pasajero.demo@appurbe.test` | `Demo1234` | `pasajero` | Activo | `11111111-1111-4111-8111-111111111111` |
| `chofer.demo@appurbe.test` | `Demo1234` | `chofer` | Perfil, vehículo (`APP-500`), habilitado y disponible | `22222222-2222-4222-8222-222222222222` |
| `operador.demo@appurbe.test` | `Demo1234` | `operador` | Soporte (`trips:support`) | `33333333-3333-4333-8333-333333333333` |
| `admin.demo@appurbe.test` | `Demo1234` | `administrador` | Activo (`drivers:enable`, `config:manage`) | `44444444-4444-4444-8444-444444444444` |

| Rol | Permisos principales |
|---|---|
| `pasajero` | Cotiza, solicita, consulta, sigue por SSE y cancela sus propios viajes; consulta su historial |
| `chofer` | Registra perfil y vehículo, informa disponibilidad y ubicación, responde ofertas, avanza estados y cancela viajes asignados |
| `operador` | Consulta viajes en curso (`GET /api/v1/viajes/operador/en-curso`) y viajes por ID; cancela si tiene permiso `trips:cancel` (creado vía `POST /api/v1/identidad/usuarios`) |
| `administrador` | Habilita choferes, consulta flota cercana (`GET /api/v1/flota/disponibles/cercanos`) y crea usuarios con cualquier rol |

---

## Índice de documentos (`docs/`)

* [Modelo de dominio (entidades, invariantes, estados y diagrama)](docs/modelo.md)
* [Documentación de la API HTTP y códigos de respuesta](docs/api.md)
* [Especificación OpenAPI](contratos/openapi/openapi.yaml)
* [Informe de mediciones de rendimiento y carga](docs/mediciones.md)
* [ADR 001 — Sistema de módulos (CommonJS)](docs/adr/001-SistemaModulos.md)
* [ADR 002 — Persistencia y acceso a datos (PostgreSQL + SQL parametrizado)](docs/adr/002-Persistencia-Acceso-Datos.md)
* [ADR 003 — Autenticación y autorización (JWT y acceso por recurso)](docs/adr/003-AutenticacionAutorizacion.md)
* [ADR 004 — Condición de carrera en asignación y orden de bloqueos](docs/adr/004-Condicion-Carrera-Asignacion-Viaje.md)
* [ADR 005 — Solución de tarea pesada (PostGIS con índice GiST)](docs/adr/005-Solucion-Tarea-Pesada.md)
* [ADR 006 — Cancelaciones y penalidades](docs/adr/006-Cancelaciones-Penalidades.md)
* [Trazabilidad funcional](docs/matriz-de-trazabilidad.md)
* [Idempotencia y concurrencia](docs/idempotencia-y-concurrencia.md)
* [Reglas de tarifas](docs/tarifas.md)
* [Gestión de ofertas de asignación](docs/ofertas.md)
* [Propiedad y privacidad de datos](docs/propiedad-de-datos.md)
* [Observabilidad con OpenTelemetry y Grafana](docs/observabilidad-grafana-cloud.md)
* [Entorno Docker](infraestructura/docker/readmeDocker.md)

---

## Verificación por requisito (comandos por bloque)

Además de la suite unificada `npm test` y la demo, cada bloque del enunciado se puede comprobar de forma aislada así:

| Bloque / Requisito | Cómo verificarlo |
|---|---|
| **Bloque 2 — Hexagonal** | `node --test servicios/viajes/tests/viaje.test.js servicios/viajes/tests/casos-uso.test.js servicios/tarifas/tests/tarifas.test.js servicios/asignacion/tests/ofertas.test.js` (corre sin DB ni HTTP; composición en [`composicion.js`](servicios/viajes/src/composicion.js)) |
| **Bloque 3 — Entorno, `/health` vs `/ready`, `SIGTERM`** | `npm run verify:config`; parar Redis (`docker compose stop redis`) → `/health` da `200` y `/health/ready` da `503`; parar app (`docker compose stop app`) → ver `server.shutdown.started` en `docker compose logs app` |
| **Bloque 4 — Logs JSON y `correlationId`** | Enviar `X-Correlation-Id` en cualquier petición con error (ej. viaje inexistente) y buscar ese UUID en `docker compose logs app` (`AsyncLocalStorage` en [`logger-json.js`](observabilidad/logger-json.js)) |
| **Bloque 5 — Seguridad** | Cubierto en [`http.test.js`](servicios/viajes/tests/http.test.js) e [`identidad-flota.test.js`](servicios/identidad/tests/identidad-flota.test.js): `401`/`403` por rol y recurso, Ajv `additionalProperties: false` (`422`), `__proto__`/`constructor.prototype`, SQLi, Helmet/CORS, rate limit de login `5/2 min` en Docker Compose y `429`, y Argon2id con costo declarado (`65536/3/4`) |
| **Bloque 6 y Variante E — Concurrencia e idempotencia** | Con Docker arriba: `$env:TEST_DATABASE_URL='postgresql://appurbe:AppUrbe2026@127.0.0.1:55432/appurbe'; node --test tests/concurrencia/postgres-asignacion.test.js tests/concurrencia/postgres-cancelacion.test.js tests/concurrencia/postgres-cancelacion-http.test.js` (50 peticiones simultáneas + penalidad `DRIVER_ARRIVED` + límite/bloqueo) |
| **Bloque 7 y 6.6 — 500 choferes y lag** | Crear `appurbe_test` (`docker compose exec -T postgres createdb -U appurbe appurbe_test`), setear `$env:TEST_DATABASE_URL='postgresql://appurbe:AppUrbe2026@127.0.0.1:55432/appurbe_test'` y ejecutar `npm run measure:fleet` y `node tests/performance/benchmark-cancelaciones.js` |
| **Tiempo real (SSE) y ofertas** | Conectar a `GET /api/v1/viajes/:tripId/seguimiento/eventos` (`snapshot` + `update` + reconexión) y consultar [`docs/ofertas.md`](docs/ofertas.md) (vencimiento 15–30 s en servidor y persistencia en `ofertas_asignacion`) |

---

## Linux y macOS: instalar requisitos

Estos comandos instalan Git, Node.js 22 con npm y Docker Compose para ejecutar la aplicación y la demo. Los comandos de Linux están pensados para Ubuntu o Debian; para otras distribuciones, consulta las [instrucciones oficiales de Docker](https://docs.docker.com/engine/install/) y Node.js.

### macOS

Instala Homebrew si todavía no está instalado. El instalador puede pedir las herramientas de línea de comandos de Xcode y mostrar instrucciones adicionales para configurar `brew` en el `PATH`; sigue esas instrucciones antes de continuar.

```bash
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
brew install git node@22 jq
echo "export PATH=\"$(brew --prefix node@22)/bin:\$PATH\"" >> ~/.zshrc
source ~/.zshrc
brew install --cask docker-desktop
open -a Docker
```

Docker Desktop debe quedar iniciado antes de ejecutar `docker compose`. Verifica las instalaciones:

```bash
git --version
node --version
npm --version
docker compose version
```

Para instalar PowerShell 7 (`pwsh`), que es opcional para iniciar la aplicación y probar la demo:

```bash
brew install powershell
```

### Linux (Ubuntu o Debian)

Instala Git y Node.js 22 con npm:

```bash
sudo apt update
sudo apt install -y ca-certificates curl git jq
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
```

Instala Docker Engine y el plugin de Docker Compose desde el repositorio oficial. El bloque detecta si el sistema es Ubuntu o Debian:

```bash
. /etc/os-release
case "$ID" in
  ubuntu|debian)
    docker_distro="$ID"
    sudo install -m 0755 -d /etc/apt/keyrings
    sudo curl -fsSL "https://download.docker.com/linux/$docker_distro/gpg" -o /etc/apt/keyrings/docker.asc
    sudo chmod a+r /etc/apt/keyrings/docker.asc
    sudo tee /etc/apt/sources.list.d/docker.sources > /dev/null <<EOF
Types: deb
URIs: https://download.docker.com/linux/$docker_distro
Suites: ${UBUNTU_CODENAME:-$VERSION_CODENAME}
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF

    sudo apt update
    sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
    sudo systemctl enable --now docker
    ;;
  *)
    echo "Esta sección solo cubre Ubuntu y Debian; consulta la documentación oficial de Docker."
    ;;
esac
```

Para ejecutar Docker sin anteponer `sudo` a cada comando, agrega tu usuario al grupo `docker` y vuelve a iniciar sesión (o ejecuta `newgrp docker`):

```bash
sudo usermod -aG docker "$USER"
newgrp docker
```

Ten en cuenta que pertenecer al grupo `docker` concede privilegios equivalentes a los de `root`. Verifica las instalaciones:

```bash
git --version
node --version
npm --version
docker compose version
docker run --rm hello-world
```

PowerShell 7 es opcional para iniciar la aplicación y probar la demo. Si también quieres ejecutar directamente scripts `.ps1`, instala `pwsh` desde el repositorio de Microsoft:

```bash
sudo apt-get update
sudo apt-get install -y wget
. /etc/os-release
wget -q "https://packages.microsoft.com/config/$ID/$VERSION_ID/packages-microsoft-prod.deb"
sudo dpkg -i packages-microsoft-prod.deb
rm packages-microsoft-prod.deb
sudo apt-get update
sudo apt-get install -y powershell
```

Consulta las [instrucciones oficiales de PowerShell para Linux](https://learn.microsoft.com/powershell/scripting/install/installing-powershell-on-linux) si tu versión de Ubuntu o Debian no está soportada por ese repositorio.

> **Nota sobre macOS y Linux:** si no instalaste `pwsh`, en Bash/Zsh los pasos 1 y 2 del arranque equivalen a `cp .env.example .env` y `until curl -sf http://localhost:3000/health/ready >/dev/null; do sleep 2; done`. Además, los scripts `npm test`, `npm run test:integrations` y `npm run verify:clone` invocan el ejecutable `powershell` (nombre usado por Windows PowerShell), por lo que instalar `pwsh` no hace que esos comandos de npm funcionen en macOS/Linux. Para ejecutar la suite de integración manualmente con PowerShell 7, usa `pwsh -NoProfile -File scripts/test-integrations.ps1`. `npm run verify:demo`, en cambio, usa Node.js y sirve para probar la demo sin PowerShell.

[Volver a «Arranque desde un clon limpio»](#arranque-desde-un-clon-limpio)
