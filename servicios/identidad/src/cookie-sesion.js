const NOMBRE_COOKIE_SESION = 'appurbe_session';

/**
 * Parsea la cabecera Cookie en un diccionario clave-valor sin lanzar errores ante cookies malformadas.
 */
function parsearCookies(headerCookie) {
  if (typeof headerCookie !== 'string' || !headerCookie.trim()) return {};
  const resultado = {};
  for (const fragmento of headerCookie.split(';')) {
    const separador = fragmento.indexOf('=');
    if (separador < 1) continue;
    const clave = fragmento.slice(0, separador).trim();
    const valorBruto = fragmento.slice(separador + 1).trim();
    try {
      resultado[clave] = decodeURIComponent(valorBruto);
    } catch {
      resultado[clave] = valorBruto;
    }
  }
  return resultado;
}

function extraerTokenCookie(req) {
  return parsearCookies(req?.headers?.cookie)[NOMBRE_COOKIE_SESION] || null;
}

function esPeticionSegura(req) {
  if (process.env.COOKIE_SECURE === 'true') return true;
  if (process.env.COOKIE_SECURE === 'false') return false;
  const protoReenviado = req?.get?.('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  return Boolean(req?.secure || protoReenviado === 'https');
}

function opcionesCookieBase(req) {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: esPeticionSegura(req),
    path: '/'
  };
}

function establecerCookieSesion(res, req, token, { maxAgeSegundos = 3600 } = {}) {
  res.cookie(NOMBRE_COOKIE_SESION, token, {
    ...opcionesCookieBase(req),
    maxAge: maxAgeSegundos * 1000
  });
}

function limpiarCookieSesion(res, req) {
  res.clearCookie(NOMBRE_COOKIE_SESION, opcionesCookieBase(req));
}

module.exports = {
  NOMBRE_COOKIE_SESION,
  establecerCookieSesion,
  extraerTokenCookie,
  limpiarCookieSesion,
  parsearCookies
};
