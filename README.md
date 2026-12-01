# AppUrbe

AppUrbe es una plataforma backend de viajes desarrollada en Node.js 22, Express 5 y CommonJS.
Permite registrar y autenticar pasajeros, choferes, operadores y administradores con JWT y Argon2id.
Calcula tarifas en el servidor y despacha viajes cercanos usando PostgreSQL/PostGIS, Redis y RabbitMQ.
Controla concurrencia, idempotencia y vencimiento de ofertas en servidor, con seguimiento en tiempo real vía SSE.
Implementa la variante de cancelaciones y penalidades configurables con bloqueo temporal ante reincidencia.

## Integrantes y alcance

- **Comisión 2 — Grupo 5:** Lovey Facundo, Vernengo Hipólito
- **Proyecto:** Plataforma de viajes — **Variante E:** Cancelaciones y penalidades
- **Alcance:** Entregamos el alcance completo, sin aplicar la exención de ningún requisito de 6.4 ni 6.5.
- **Requisitos previos:** Node.js 22 LTS, npm, Docker Desktop (Docker Compose) y PowerShell en Windows (o `pwsh`).

---

## Arranque y verificación desde un clon limpio

Secuencia exacta para ejecutar en una máquina limpia desde PowerShell (sin intervención manual adicional):

```powershell
git clone https://github.com/loveyfacundo/appUrbe.git
Set-Location appUrbe
```

### 1. Copiar `.env.example` a `.env`

```powershell
Copy-Item .env.example .env
```

> `.env.example` ya incluye valores funcionales para entorno local (PostgreSQL en puerto `55432`, Redis en `6379`, RabbitMQ en `5672` y secretos de desarrollo). No hace falta modificar nada para levantar y probar.

### 2. Levantar los servicios con `docker compose up`

```powershell
docker compose --env-file .env up --build -d
```

Esperar hasta que la API y las dependencias (`postgres`, `redis`, `rabbitmq`) respondan `ok` en `/health/ready`:

```powershell
do {
  Start-Sleep -Seconds 2
  try { $r = Invoke-RestMethod http://localhost:3000/health/ready } catch { $r = $null }
} until ($r -and $r.status -eq 'ok')
$r
```

### 3. Instalar dependencias y preparar el esquema y datos de prueba

```powershell
npm ci
npm run setup
```

`npm run setup` aplica las migraciones pendientes en PostgreSQL y crea/actualiza las cuentas de demostración sin borrar viajes previos.

### 4. Ejecutar todos los tests con un único comando

```powershell
npm test
```

Ejecuta la suite completa (unitarios de dominio sin DB/HTTP, integración contra PostgreSQL/Redis/RabbitMQ, HTTP, seguridad y concurrencia).

### 5. Levantar el servidor y ejecutar la colección de requests de la demo

El servidor ya queda levantado por Docker Compose en `http://localhost:3000` (si se prefiere correrlo localmente fuera del contenedor app, detener el servicio `app` con `docker compose stop app` y ejecutar `npm start`).

Para correr la demo de API:

- **Opción automatizada (sin IDE):**

```powershell
npm run verify:demo
```

- **Opción interactiva (VS Code):** abrir [`requests/demo.http`](requests/demo.http) con la extensión **REST Client** y ejecutar las solicitudes en orden de arriba hacia abajo.
  - *Nota:* la ubicación vigente del chofer expira a los **15 segundos** (`RETENCION_UBICACION_MS`), por lo que conviene ejecutar *"Informar ubicación del chofer"* inmediatamente antes de *"Solicitar el viaje"*.
- **Interfaz web opcional:** disponible en `http://localhost:3000`.

### Comandos adicionales útiles

- **Verificar todo el flujo en un clon temporal automático:** `npm run verify:clone`
- **Validar esquema de variables de entorno:** `npm run verify:config`
- **Linter:** `npm run lint`
- **Auditoría de dependencias (`npm audit`):** ejecutado el `2026-12-01` sobre `package-lock.json` con **0 vulnerabilidades**.
- **Detener entorno:** `docker compose down` (usar `docker compose down -v` solo si se desea borrar los volúmenes locales).

---

## Roles y usuarios de prueba

Cuentas creadas automáticamente por `npm run setup`:

| Cuenta | Contraseña | Rol | Estado inicial | ID fijo |
|---|---|---|---|---|
| `pasajero.demo@appurbe.test` | `Demo1234` | `pasajero` | Activo | `11111111-1111-4111-8111-111111111111` |
| `chofer.demo@appurbe.test` | `Demo1234` | `chofer` | Perfil, vehículo (`APP-500`), habilitado y disponible | `22222222-2222-4222-8222-222222222222` |
| `operador.demo@appurbe.test` | `Demo1234` | `operador` | Soporte (`trips:support`) | `33333333-3333-4333-8333-333333333333` |
| `admin.demo@appurbe.test` | `Demo1234` | `administrador` | Activo (`drivers:enable`, `config:manage`) | `44444444-4444-4444-8444-444444444444` |

Permisos por rol:

| Rol | Permisos principales |
|---|---|
| `pasajero` | Cotiza, solicita, consulta, sigue por SSE y cancela sus propios viajes; consulta su historial |
| `chofer` | Registra perfil y vehículo, actualiza disponibilidad y ubicación, recibe/responde ofertas, avanza estados y cancela viajes asignados |
| `operador` | Consulta viajes en curso y cualquier viaje por ID; cancela viajes en curso si posee el permiso `trips:cancel` (sin sumar al límite) |
| `administrador` | Habilita/deshabilita perfiles de chofer, consulta flota cercana y crea usuarios (incluidos operadores con `trips:cancel`) |

---

## Índice de documentación (`docs/`)

### Documentación obligatoria y evaluación
- [Guía completa de pruebas y evaluación para la cátedra](docs/guia-pruebas-profesor.md)
- [Modelo de dominio, entidades, estados e invariantes](docs/modelo.md)
- [Documentación de la API HTTP y códigos de respuesta](docs/api.md)
- [Especificación OpenAPI](contratos/openapi/openapi.yaml)
- [Informe de mediciones de rendimiento y carga](docs/mediciones.md)

### Registros de decisión de arquitectura (ADR)
- [ADR 001 — Sistema de módulos (CommonJS)](docs/adr/001-SistemaModulos.md)
- [ADR 002 — Persistencia y acceso a datos (PostgreSQL + SQL parametrizado)](docs/adr/002-Persistencia-Acceso-Datos.md)
- [ADR 003 — Autenticación y autorización (JWT y verificación por recurso)](docs/adr/003-AutenticacionAutorizacion.md)
- [ADR 004 — Condición de carrera en asignación de viaje y orden de bloqueos](docs/adr/004-Condicion-Carrera-Asignacion-Viaje.md)
- [ADR 005 — Solución de tarea pesada (PostGIS con índice GiST)](docs/adr/005-Solucion-Tarea-Pesada.md)
- [ADR 006 — Cancelaciones y penalidades](docs/adr/006-Cancelaciones-Penalidades.md)

### Documentación complementaria
- [Trazabilidad funcional](docs/matriz-de-trazabilidad.md)
- [Idempotencia y concurrencia](docs/idempotencia-y-concurrencia.md)
- [Reglas de tarifas](docs/tarifas.md)
- [Gestión de ofertas de asignación](docs/ofertas.md)
- [Propiedad y privacidad de datos](docs/propiedad-de-datos.md)
- [Observabilidad con OpenTelemetry y Grafana](docs/observabilidad-grafana-cloud.md)
- [Entorno Docker](infraestructura/docker/readmeDocker.md)
