const test = require('node:test');
const assert = require('node:assert/strict');
const { GestorOfertas } = require('../src/gestionar-ofertas');
const { RepositorioOfertasMemoria } = require('../src/repositorio-ofertas-memoria');
const { RepositorioOfertasPostgres } = require('../src/repositorio-ofertas-postgres');
const { RepositorioViajesMemoria } = require('../../viajes/src/infra/memoria/repositorio-viajes-memoria');
const { Viaje } = require('../../viajes/src/dominio/entidades/viaje');
const crypto = require('node:crypto');

function crearViaje() {
  return new Viaje({
    identificador: crypto.randomUUID(),
    pasajeroId: crypto.randomUUID(),
    origen: { latitud: -34, longitud: -58, direccion: 'Origen' },
    destino: { latitud: -35, longitud: -59, direccion: 'Destino' }
  });
}

test('mantiene visibles las ofertas Postgres con el estado del viaje', async () => {
  const identificadorViaje = crypto.randomUUID();
  const conductorId = crypto.randomUUID();
  let ofertaCancelada = false;
  const pool = {
    query: async (sql, parametros) => {
      assert.match(sql, /v\.estado AS estado_viaje/);
      assert.deepEqual(parametros, [conductorId]);
      return {
        rows: [{
          viaje_id: identificadorViaje,
          candidatos: [{ id: conductorId, distanceMeters: 120 }],
          indice: 0,
          restante_ms: 15000,
          estado: 'ACTIVE',
          origen: { latitud: -34, longitud: -58, direccion: 'Origen' },
          destino: { latitud: -35, longitud: -59, direccion: 'Destino' },
          estado_viaje: 'DISPATCHING'
        }]
      };
    },
    connect: async () => {
      throw new Error('No se esperaba una conexión transaccional');
    }
  };
  const repositorioOfertas = new RepositorioOfertasPostgres({ pool });
  repositorioOfertas.procesarVencidas = async () => [];
  repositorioOfertas.listarAgotadas = async () => [];
  repositorioOfertas.listarActivas = async () => [];
  repositorioOfertas.cancelar = async () => {
    ofertaCancelada = true;
  };
  const gestor = new GestorOfertas({
    repositorioViajes: {
      buscarPorId: async () => {
        throw new Error('El estado debe venir con la oferta Postgres');
      }
    },
    repositorioOfertas
  });

  const ofertas = await gestor.listarParaConductor(conductorId);

  assert.equal(ofertas.length, 1);
  assert.equal(ofertas[0].tripId, identificadorViaje);
  assert.equal(ofertaCancelada, false);
});

test('vence una oferta y pasa al siguiente candidato', async () => {
  const repositorio = new RepositorioViajesMemoria();
  const viaje = crearViaje();
  await repositorio.guardar(viaje);
  let ahora = 1000;
  const repositorioOfertas = new RepositorioOfertasMemoria({
    reloj: () => ahora
  });
  const callbacks = [];
  const gestor = new GestorOfertas({
    repositorioViajes: repositorio,
    repositorioOfertas,
    ttlMs: 20000,
    temporizador: (callback, delay) => {
      const temporizador = { callback, delay };
      callbacks.push(temporizador);
      return temporizador;
    },
    cancelarTemporizador: () => {},
    reloj: () => ahora
  });
  const conductores = [{ id: crypto.randomUUID() }, { id: crypto.randomUUID() }];
  const primero = await gestor.iniciar({
    identificadorViaje: viaje.identificador,
    candidatos: conductores
  });
  assert.equal(primero.offer.ttlSeconds, 20);
  assert.equal(callbacks[0].delay, 20000);

  ahora = 21000;
  await callbacks.shift().callback();

  const segundo = await repositorioOfertas.obtener(viaje.identificador);
  assert.ok(segundo);
  assert.equal(segundo.indice, 1);
  assert.equal(segundo.candidatos[1].id, conductores[1].id);
});

test('sin candidatos deja el viaje en NO_DRIVERS_AVAILABLE', async () => {
  const repositorio = new RepositorioViajesMemoria();
  const viaje = crearViaje();
  await repositorio.guardar(viaje);
  const gestor = new GestorOfertas({
    repositorioViajes: repositorio,
    buscadorConductores: async () => []
  });
  const resultado = await gestor.iniciar({ identificadorViaje: viaje.identificador });
  assert.equal(resultado.status, 'NO_DRIVERS_AVAILABLE');
  assert.equal((await repositorio.buscarPorId(viaje.identificador)).estado, 'NO_DRIVERS_AVAILABLE');
});

test('aceptar la oferta asigna al conductor y cancela el vencimiento', async () => {
  const repositorio = new RepositorioViajesMemoria();
  const viaje = crearViaje();
  await repositorio.guardar(viaje);
  const conductor = { id: crypto.randomUUID() };
  const repositorioOfertas = new RepositorioOfertasMemoria();
  let temporizadorCancelado = false;
  const gestor = new GestorOfertas({
    repositorioViajes: repositorio,
    repositorioOfertas,
    ttlMs: 15000,
    temporizador: () => ({ id: 'timeout' }),
    cancelarTemporizador: () => { temporizadorCancelado = true; }
  });
  await gestor.iniciar({ identificadorViaje: viaje.identificador, candidatos: [conductor] });

  const resultado = await gestor.responder({
    identificadorViaje: viaje.identificador,
    conductorId: conductor.id,
    aceptar: true
  });

  assert.equal(resultado.status, 'ASSIGNED');
  assert.equal(resultado.driverId, conductor.id);
  assert.equal((await repositorio.buscarPorId(viaje.identificador)).conductorId, conductor.id);
  assert.equal((await repositorioOfertas.obtener(viaje.identificador)).estado, 'ACCEPTED');
  assert.equal(temporizadorCancelado, true);
});

test('acepta ofertas mediante el caso de uso de asignación configurado', async () => {
  const repositorio = new RepositorioViajesMemoria();
  const viaje = crearViaje();
  await repositorio.guardar(viaje);
  const conductor = { id: crypto.randomUUID() };
  let respuestaAsignacion;
  const gestor = new GestorOfertas({
    repositorioViajes: repositorio,
    aceptarAsignacion: async (respuesta) => {
      respuestaAsignacion = respuesta;
      return { identificador: viaje.identificador, estado: 'ASSIGNED' };
    },
    temporizador: () => ({ id: 'timeout' }),
    cancelarTemporizador: () => {}
  });
  await gestor.iniciar({ identificadorViaje: viaje.identificador, candidatos: [conductor] });

  const resultado = await gestor.responder({
    identificadorViaje: viaje.identificador,
    conductorId: conductor.id,
    aceptar: true,
    idCorrelacion: 'correlacion'
  });

  assert.deepEqual(respuestaAsignacion, {
    identificadorViaje: viaje.identificador,
    conductorId: conductor.id,
    idCorrelacion: 'correlacion'
  });
  assert.equal(resultado.status, 'ASSIGNED');
  assert.equal(gestor.tieneOferta(viaje.identificador), false);
});

test('el vencimiento agota candidatos sin respuesta del cliente', async () => {
  const repositorio = new RepositorioViajesMemoria();
  const viaje = crearViaje();
  await repositorio.guardar(viaje);
  let ahora = 0;
  const repositorioOfertas = new RepositorioOfertasMemoria({
    reloj: () => ahora
  });
  const temporizadores = [];
  const gestor = new GestorOfertas({
    repositorioViajes: repositorio,
    repositorioOfertas,
    ttlMs: 15000,
    temporizador: (callback) => {
      temporizadores.push(callback);
      return callback;
    },
    cancelarTemporizador: () => {},
    reloj: () => ahora
  });
  const resultado = await gestor.iniciar({
    identificadorViaje: viaje.identificador,
    candidatos: [{ id: crypto.randomUUID() }]
  });
  assert.equal(resultado.offer.ttlSeconds, 15);

  ahora = 15000;
  await temporizadores[0]();

  assert.equal((await repositorioOfertas.obtener(viaje.identificador)).estado, 'EXHAUSTED');
  assert.equal((await repositorio.buscarPorId(viaje.identificador)).estado, 'NO_DRIVERS_AVAILABLE');
});

test('recuperar una oferta agotada completa el estado del viaje', async () => {
  const repositorioViajes = new RepositorioViajesMemoria();
  const viaje = crearViaje();
  await repositorioViajes.guardar(viaje);
  const repositorioOfertas = new RepositorioOfertasMemoria();
  const conductor = { id: crypto.randomUUID() };
  await repositorioOfertas.crear({
    identificadorViaje: viaje.identificador,
    candidatos: [conductor],
    ttlMs: 15000
  });
  await repositorioViajes.iniciarDespacho(viaje.identificador);
  await repositorioOfertas.rechazar({
    identificadorViaje: viaje.identificador,
    conductorId: conductor.id,
    ttlMs: 15000
  });

  const gestor = new GestorOfertas({
    repositorioViajes,
    repositorioOfertas
  });
  await gestor.iniciarProcesador();

  assert.equal((await repositorioViajes.buscarPorId(viaje.identificador)).estado, 'NO_DRIVERS_AVAILABLE');
});

test('rechaza plazos de oferta fuera del rango configurado', () => {
  assert.throws(() => new GestorOfertas({
    repositorioViajes: new RepositorioViajesMemoria(),
    ttlMs: 14999
  }), RangeError);
  assert.throws(() => new GestorOfertas({
    repositorioViajes: new RepositorioViajesMemoria(),
    ttlMs: 30001
  }), RangeError);
});
