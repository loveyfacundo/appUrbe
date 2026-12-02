const { randomUUID } = require('node:crypto');

const baseUrl = process.env.APP_URL || 'http://localhost:3000';
const passengerEmail = process.env.DEMO_PASSENGER_EMAIL || 'pasajero.demo@appurbe.test';
const passengerPassword = process.env.DEMO_PASSENGER_PASSWORD || 'Demo1234';
const origin = {
  latitude: -27.451,
  longitude: -58.986,
  address: 'Plaza 25 de Mayo, Resistencia, Chaco'
};
const destination = {
  latitude: -27.438,
  longitude: -58.968,
  address: 'Parque 2 de Febrero, Resistencia, Chaco'
};
const conductorId = '22222222-2222-4222-8222-222222222222';

const esperar = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function request(path, { method = 'GET', token, body, idempotencyKey } = {}) {
  const headers = {
    'X-Correlation-Id': randomUUID()
  };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;

  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const responseText = await response.text();
  let responseBody;
  try {
    responseBody = responseText ? JSON.parse(responseText) : null;
  } catch {
    throw new Error(`${method} ${path} devolvió una respuesta que no es JSON`);
  }
  if (!response.ok) {
    throw new Error(
      `${method} ${path} respondió ${response.status}: ${responseBody?.message || responseText}`
    );
  }
  return responseBody;
}

async function esperarOferta(tripId, token) {
  const limite = Date.now() + 10_000;
  while (Date.now() < limite) {
    const actual = await request('/api/v1/viajes/ofertas/actual', { token });
    if (actual.offer && actual.trip?.id === tripId) return actual;
    await esperar(250);
  }
  throw new Error(`El chofer no recibió una oferta para el viaje ${tripId}`);
}

async function main() {
  const driverSession = await request('/api/v1/identidad/login', {
    method: 'POST',
    body: {
      email: 'chofer.demo@appurbe.test',
      password: 'Demo1234'
    }
  });
  if (!driverSession.accessToken) throw new Error('El login del chofer no devolvió accessToken');

  const session = await request('/api/v1/identidad/login', {
    method: 'POST',
    body: {
      email: passengerEmail,
      password: passengerPassword
    }
  });
  if (!session.accessToken) throw new Error('El login no devolvió accessToken');

  const route = { origin, destination };
  const quote = await request('/api/v1/tarifas/estimacion', {
    method: 'POST',
    token: session.accessToken,
    body: route
  });
  if (!Number.isFinite(quote.amount) || quote.amount <= 0) {
    throw new Error('La cotización no devolvió un monto positivo');
  }

  await request(`/api/v1/conductores/${conductorId}/disponibilidad`, {
    method: 'PATCH',
    token: driverSession.accessToken,
    body: { available: true }
  });
  await request(`/api/v1/flota/${conductorId}/ubicacion`, {
    method: 'POST',
    token: driverSession.accessToken,
    idempotencyKey: randomUUID(),
    body: {
      latitude: origin.latitude,
      longitude: origin.longitude,
      accuracyMeters: 10
    }
  });

  const trip = await request('/api/v1/viajes', {
    method: 'POST',
    token: session.accessToken,
    idempotencyKey: randomUUID(),
    body: { ...route, scheduledAt: null }
  });
  if (!trip.id) throw new Error('La solicitud no devolvió el ID del viaje');
  if (trip.estimatedAmount !== quote.amount || trip.currency !== quote.currency) {
    throw new Error('El viaje no conservó la cotización calculada');
  }

  await esperarOferta(trip.id, driverSession.accessToken);
  const assignedTrip = await request(`/api/v1/viajes/${trip.id}/oferta`, {
    method: 'POST',
    token: driverSession.accessToken,
    idempotencyKey: randomUUID(),
    body: { accept: true }
  });
  if (assignedTrip.trip?.status !== 'ASSIGNED') {
    throw new Error('El chofer no pudo aceptar la oferta del viaje');
  }

  const fetchedTrip = await request(`/api/v1/viajes/${trip.id}`, {
    token: session.accessToken
  });
  if (fetchedTrip.id !== trip.id) {
    throw new Error('La consulta no devolvió el viaje solicitado');
  }

  const cancelledTrip = await request(`/api/v1/viajes/${trip.id}/cancelacion`, {
    method: 'POST',
    token: session.accessToken,
    idempotencyKey: randomUUID(),
    body: { reason: 'Prueba de la colección de API' }
  });
  if (cancelledTrip.id !== trip.id || cancelledTrip.status !== 'CANCELLED_BY_PASSENGER') {
    throw new Error('La cancelación no devolvió el viaje cancelado esperado');
  }

  console.log('Demo HTTP verificada: login, cotización, disponibilidad, despacho, aceptación, consulta y cancelación por pasajero.');
}

main().catch((error) => {
  console.error(`Falló la demo HTTP: ${error.message}`);
  process.exitCode = 1;
});
