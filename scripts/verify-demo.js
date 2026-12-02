const { randomUUID } = require('node:crypto');

const baseUrl = 'http://localhost:3000';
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

async function main() {
  const driverSession = await request('/api/v1/identidad/login', {
    method: 'POST',
    body: {
      email: 'chofer.demo@appurbe.test',
      password: 'Demo1234'
    }
  });
  if (!driverSession.accessToken) throw new Error('El login del chofer no devolvió accessToken');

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

  const session = await request('/api/v1/identidad/login', {
    method: 'POST',
    body: {
      email: 'pasajero.demo@appurbe.test',
      password: 'Demo1234'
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

  console.log('Demo HTTP verificada: login, cotización, solicitud, consulta y cancelación.');
}

main().catch((error) => {
  console.error(`Falló la demo HTTP: ${error.message}`);
  process.exitCode = 1;
});
