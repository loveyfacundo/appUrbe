const { cargarArchivoEntorno, validarEntorno } = require('./servicios/configuracion/entorno');
const { logger } = require('./observabilidad/logger-json');

cargarArchivoEntorno();
try {
    validarEntorno();
} catch (error) {
    logger.error('environment.validation.failed', error);
    process.exit(1);
}

const { iniciarTelemetria } = require('./observabilidad/opentelemetry');
const cerrarTelemetria = iniciarTelemetria();
const express = require('express');
const path = require('node:path');
const { crearComposicionServidor } = require('./servicios/viajes/src/composicion');
const { crearServidor } = require('./servicios/viajes/src/servidor');
const {
    RETENCION_UBICACION_MS
} = require('./servicios/conductores/src/politica-ubicaciones');
const composicion = crearComposicionServidor();
const app = crearServidor({ composicion });
app.use(express.static(path.join(__dirname, 'frontend', 'dist')));

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const TIEMPO_MAXIMO_CIERRE_MS = 10_000;

app.get('/', (req, res) => res.status(503).send('El frontend no está compilado. Ejecutá npm run build.'));

let servidor;
let limpiezaUbicaciones;
let cierreEnCurso = false;

async function iniciar() {
    await app.locals.modulo?.iniciar?.();
    await app.locals.gestorOfertas?.iniciarProcesador?.();
    limpiezaUbicaciones = setInterval(() => {
        app.locals.servicioFlota.limpiarUbicacionesVencidas().catch((error) => {
            logger.error('fleet.location.cleanup.failed', error);
        });
    }, Math.min(5000, RETENCION_UBICACION_MS));
    limpiezaUbicaciones.unref();
    servidor = app.listen(PORT, HOST, () => {
        logger.info('server.started', { host: HOST, port: PORT });
    });
}

async function cerrarGracefully(signal) {
    if (cierreEnCurso) return;
    cierreEnCurso = true;
    logger.info('server.shutdown.started', { signal });
    if (limpiezaUbicaciones) clearInterval(limpiezaUbicaciones);

    const temporizadorCierre = setTimeout(() => {
        logger.error('server.shutdown.timeout', undefined, {
            timeoutMs: TIEMPO_MAXIMO_CIERRE_MS
        });
        process.exit(1);
    }, TIEMPO_MAXIMO_CIERRE_MS);

    async function cerrarRecurso(nombre, cerrar) {
        try {
            await cerrar();
        } catch (error) {
            logger.error('server.shutdown.resource.failed', error, { resource: nombre });
            process.exitCode = 1;
        }
    }

    if (servidor) {
        await cerrarRecurso('el servidor HTTP', () => new Promise((resolve, reject) => {
            servidor.close((error) => error ? reject(error) : resolve());
        }));
    }
    await cerrarRecurso('el gestor de ofertas', () => app.locals.gestorOfertas?.cerrar?.());
    await cerrarRecurso('el módulo de la aplicación', () => app.locals.modulo?.cerrar?.());
    if (app.locals.verificadorPostgres?.pool !== app.locals.modulo?.pool) {
        await cerrarRecurso('el verificador PostgreSQL', () => app.locals.verificadorPostgres?.cerrar?.());
    }
    await cerrarRecurso('OpenTelemetry', () => cerrarTelemetria());

    clearTimeout(temporizadorCierre);
    process.exit(process.exitCode || 0);
}

process.once('SIGTERM', () => cerrarGracefully('SIGTERM'));
process.once('SIGINT', () => cerrarGracefully('SIGINT'));

iniciar().catch(async (error) => {
    logger.error('server.start.failed', error);
    process.exitCode = 1;
    if (limpiezaUbicaciones) clearInterval(limpiezaUbicaciones);
    try {
        app.locals.gestorOfertas?.cerrar?.();
    } catch (closeError) {
        logger.error('server.start.cleanup.failed', closeError, { resource: 'offer manager' });
    }
    try {
        await app.locals.modulo?.cerrar?.();
    } catch (closeError) {
        logger.error('server.start.cleanup.failed', closeError, { resource: 'application' });
    }
    try {
        await cerrarTelemetria();
    } catch (closeError) {
        logger.error('server.start.cleanup.failed', closeError, { resource: 'OpenTelemetry' });
    }
});
