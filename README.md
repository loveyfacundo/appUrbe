# AppUrbe

AppUrbe es una plataforma backend de viajes desarrollada con Node.js 22 y
Express. Permite registrar pasajeros y choferes, calcular tarifas en el
servidor, solicitar y asignar viajes, seguirlos en tiempo real y aplicar reglas
de cancelación, penalidades y bloqueo por cancelaciones repetidas.

El proyecto usa PostgreSQL/PostGIS para persistencia y búsquedas geográficas,
Redis para bloqueos y límites de solicitudes, RabbitMQ para eventos y Docker
Compose para levantar los servicios auxiliares. Incluye una interfaz React
opcional para demostrar el recorrido completo.

## Integrantes y variante

- Comisión 2 (Turno siesta/tarde)
- Grupo 5: Lovey Facundo, Vernengo Hipólito 
- Variante obligatoria: cancelaciones y penalidades

## Requisitos

- Node.js 22 LTS
- npm
- Docker Desktop con Docker Compose
- PowerShell en Windows

La aplicación acepta CommonJS. Las versiones exactas quedan fijadas en
`package-lock.json`.

## Arranque desde cero

Desde la raíz del repositorio:

```powershell
npm run setup:local
docker compose --env-file .env up --build
```

`setup:local` crea `.env` a partir de `.env.example` si hace falta y genera
claves locales seguras cuando todavía tienen los valores de ejemplo. Conserva
las claves personalizadas existentes. No muestra ni sobrescribe sus valores.

La API y el frontend compilado quedan disponibles en:

- Aplicación y API: `http://localhost:3000`
- RabbitMQ Management: `http://localhost:15672`
- PostgreSQL: `127.0.0.1:55432`

PostgreSQL aplica las migraciones al iniciar un volumen nuevo y la aplicación
aplica las migraciones pendientes al arrancar. Redis y RabbitMQ se levantan
con el mismo comando.

Para ejecutar los contenedores en segundo plano:

```powershell
docker compose --env-file .env up --build -d
```

Para detener los contenedores conservando los datos:

```powershell
docker compose down
```

Para recrear el entorno y borrar sus datos locales:

```powershell
docker compose down -v
docker compose --env-file .env up --build
```

No usar `docker compose down -v` si se necesitan conservar usuarios, viajes o
resultados de pruebas locales.

## Desarrollo local

El frontend de desarrollo usa Vite en `http://localhost:5173` y reenvía `/api`
a `http://localhost:3000`. Elegí una sola forma de ejecutar esa API:

### API en Docker Compose (recomendado)

Desde la raíz, preparar `.env` y levantar Compose:

```powershell
npm run setup:local
docker compose --env-file .env up --build -d
```

En otra terminal, iniciar Vite:

```powershell
npm ci
npm run dev
```

Confirmá que `docker compose ps` muestre `app` como `healthy` y abrí
`http://localhost:5173`. Si la API no está disponible, revisá
`docker compose logs --tail 100 app`.

### API Node.js en el host

Si preferís ejecutar la API con `npm start`, levantá solo las dependencias en
Docker y ejecutá la API y Vite en terminales separadas:

```powershell
npm run setup:local
docker compose --env-file .env up -d postgres rabbitmq redis
npm start
```

En una tercera terminal, ejecutá `npm run dev`. Las URLs locales de PostgreSQL,
Redis y RabbitMQ están definidas en `.env`; no inicies también el servicio
`app` de Compose porque ambos modos usan el puerto `3000`.

Para compilar y ejecutar la versión de producción local:

```powershell
npm run build
npm start
```

## Variables de entorno

Copiar `.env.example` a `.env`. Las variables incluyen secretos de desarrollo,
conexiones de PostgreSQL, RabbitMQ y Redis, puertos, límites de cancelación y
configuración opcional de OpenTelemetry.

`npm run setup:local` genera automáticamente `IDENTITY_BOOTSTRAP_TOKEN` en
`.env`. Para usar el alta inicial del administrador, consultá ese valor local
en `.env` y envialo en el encabezado `X-Bootstrap-Token`. Si lo cambiás después
de iniciar la aplicación, reiniciá el servicio.

```env
IDENTITY_BOOTSTRAP_TOKEN=<valor-generado-localmente>
```

No subir `.env` ni secretos reales al repositorio.

## Usuarios y roles de prueba

Las cuentas de demostración se crean con `npm run setup`. El comando aplica las
migraciones pendientes y recrea los usuarios ficticios siguientes sin borrar
los viajes ni datos existentes:

| Cuenta | Contraseña | Rol |
|---|---|---|
| `pasajero.demo@appurbe.test` | `Demo1234` | Pasajero |
| `chofer.demo@appurbe.test` | `Demo1234` | Chofer habilitado y disponible |
| `operador.demo@appurbe.test` | `Demo1234` | Operador |
| `admin.demo@appurbe.test` | `Demo1234` | Administrador |

| Rol | Permisos principales |
|---|---|
| Pasajero | Solicita, consulta y cancela sus viajes; consulta su historial |
| Chofer | Configura su perfil y vehículo, informa disponibilidad y ubicación, acepta viajes |
| Operador | Consulta viajes en curso y ejecuta operaciones de soporte según permisos |
| Administrador | Configura parámetros y habilita perfiles de chofer |

No hay que usar datos personales reales en la demostración. El correo puede ser
una dirección ficticia con formato válido, por ejemplo
`pasajero.demo@appurbe.test`.

## Recorrido de demostración

1. Levantar Docker Compose.
2. Crear una cuenta de pasajero.
3. Completar origen y destino eligiendo una sugerencia por dirección o nombre
   de lugar, y solicitar una estimación; no hace falta ingresar coordenadas.
4. Crear una cuenta de chofer y completar perfil y vehículo.
5. Crear el administrador inicial si todavía no existe.
6. El administrador consulta el ID del usuario chofer y habilita su perfil.
7. El chofer activa su disponibilidad.
8. El pasajero confirma el viaje; la oferta aparece automáticamente en el panel
   de un chofer disponible y este puede aceptarla sin ingresar un ID.
9. El mapa vectorial usa el estilo Positron de OpenFreeMap, con atribución
   visible a OpenMapTiles y OpenStreetMap; OSRM estima el recorrido vial,
   consultando el punto de recogida y el destino elegidos. El chofer inicia y
   finaliza las etapas o comparte su ubicación GPS. El pasajero y el chofer ven
   el punto de recogida y la ubicación del chofer; la ubicación actual del
   pasajero no se transmite en vivo. Si el pasajero elige su ubicación para
   subir, Nominatim la convierte una vez en una dirección legible para mostrar
   el punto elegido al chofer. El buscador permite localizar y elegir comercios
   o direcciones por nombre mediante Photon y datos de OpenStreetMap; expande
   acrónimos como «UTN», permite elegir entre las sedes encontradas y buscar
   categorías comunes como cafeterías, restaurantes y farmacias. La cobertura
   depende de los datos disponibles en OpenStreetMap.
10. Probar una cancelación desde el estado correspondiente para verificar la
    penalidad configurada.

## Preparación y tests

Levantar primero PostgreSQL, RabbitMQ y Redis:

```powershell
docker compose up -d postgres rabbitmq redis
```

Preparar el esquema y las cuentas de demostración:

```powershell
npm run setup
```

El setup requiere PostgreSQL disponible en el puerto publicado
`55432`, como quedó configurado en `.env.example`.

Validar el esquema de variables sin iniciar el servidor:

```powershell
npm run verify:config
```

Al arrancar con `npm start` o Docker Compose, el proceso rechaza configuración
inválida antes de abrir puertos o conexiones. Las variables requeridas y sus
rangos están centralizados en
`servicios/configuracion/entorno.js`.

Ejecutar la suite completa:

```powershell
npm test
```

El comando levanta las dependencias, configura las URLs de prueba y ejecuta
los tests unitarios, HTTP, integración, concurrencia, seguridad y persistencia.
Requiere Docker Desktop y termina con una sola salida.

Para probar la secuencia desde un clon remoto limpio:

```powershell
npm run verify:clone
```

El script clona el repositorio, crea `.env` desde `.env.example`, levanta
Docker Compose desde cero, espera `/health/ready`, ejecuta `npm ci`, `setup`,
`lint`, `build` y `test`, y finalmente detiene el entorno.

Ejecutar el test de Playwright:

```powershell
npm run test:e2e
```

## Mediciones de rendimiento

Crear la base PostgreSQL de prueba una vez:

```powershell
docker compose exec -T postgres createdb -U appurbe appurbe_test
$env:TEST_DATABASE_URL = "postgresql://appurbe:AppUrbe2026@127.0.0.1:55432/appurbe_test"
```

Comandos disponibles:

```powershell
npm run measure:assignment
npm run measure:locations
npm run measure:fleet
```

Los resultados y procedimientos están documentados en
[`docs/mediciones.md`](docs/mediciones.md).

## Estado de verificaciones pendientes

El repositorio ya dispone de tests y mediciones, pero todavía requiere completar
partes del proceso de entrega indicadas por el enunciado:

- README confirmado desde un clon limpio.
- Completar el ataque cruzado y las respuestas documentadas en `docs/ataque.md`.
- Tag `entrega-final`.

No cambiar el proyecto agregando funciones nuevas hasta probar que esta
secuencia arranca en otra máquina.

## Índice de documentación

- [ADR del sistema de módulos](docs/adr/001-SistemaModulos.md)
- [ADR de persistencia y acceso a datos](docs/adr/002-Persistencia-Acceso-Datos.md)
- [ADR de autenticación y autorización](docs/adr/003-AutenticacionAutorizacion.md)
- [ADR de la condición de carrera](docs/adr/004-Condicion-Carrera-Asignacion-Viaje.md)
- [ADR de la tarea pesada](docs/adr/005-Solucion-Tarea-Pesada.md)
- [ADR de cancelaciones y penalidades](docs/adr/006-Cancelaciones-Penalidades.md)
- [Modelo de dominio](docs/modelo.md)
- [API HTTP](docs/api.md)
- [Bitácora de ataque cruzado](docs/ataque.md)
- [Trazabilidad funcional](docs/matriz-de-trazabilidad.md)
- [Idempotencia y concurrencia](docs/idempotencia-y-concurrencia.md)
- [Tarifas](docs/tarifas.md)
- [Ofertas](docs/ofertas.md)
- [Propiedad y privacidad de datos](docs/propiedad-de-datos.md)
- [Mediciones](docs/mediciones.md)
- [Entorno Docker](infraestructura/docker/readmeDocker.md)
- [Frontend React](docs/frontend.md)
