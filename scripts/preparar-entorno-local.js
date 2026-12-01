const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const valoresDeEjemplo = {
  JWT_SECRET: 'appurbe-local-development-secret-change-before-use',
  IDENTITY_BOOTSTRAP_TOKEN: 'appurbe-bootstrap-local-change-before-use'
};

function asegurarClave(contenido, clave) {
  const patron = new RegExp(`^[ \\t]*${clave}[ \\t]*=([^\\r\\n]*)$`, 'm');
  const coincidencia = contenido.match(patron);
  const valorActual = coincidencia?.[1].trim().replace(/^["']|["']$/g, '');
  if (valorActual && valorActual !== valoresDeEjemplo[clave]) {
    return { contenido, generada: false };
  }

  const valor = crypto.randomBytes(32).toString('hex');
  if (coincidencia) {
    return {
      contenido: contenido.replace(patron, `${clave}=${valor}`),
      generada: true
    };
  }

  const separador = contenido && !contenido.endsWith('\n') ? '\n' : '';
  return {
    contenido: `${contenido}${separador}${clave}=${valor}\n`,
    generada: true
  };
}

function prepararEntorno(directorio = process.cwd()) {
  const archivoEntorno = path.join(directorio, '.env');
  const archivoEjemplo = path.resolve(__dirname, '..', '.env.example');
  if (!fs.existsSync(archivoEjemplo)) {
    throw new Error('No se encontró .env.example para crear la configuración local');
  }
  if (!fs.existsSync(archivoEntorno)) {
    fs.copyFileSync(archivoEjemplo, archivoEntorno);
  }

  let contenido = fs.readFileSync(archivoEntorno, 'utf8').replace(/\r\n?/g, '\n');
  const clavesExistentes = new Set(
    contenido.split(/\r?\n/)
      .map((linea) => linea.match(/^[ \t]*([A-Za-z_][A-Za-z0-9_]*)[ \t]*=/)?.[1])
      .filter(Boolean)
  );
  const faltantes = fs.readFileSync(archivoEjemplo, 'utf8')
    .split(/\r?\n/)
    .filter((linea) => {
      const clave = linea.match(/^[ \t]*([A-Za-z_][A-Za-z0-9_]*)[ \t]*=/)?.[1];
      if (!clave || clavesExistentes.has(clave)) return false;
      clavesExistentes.add(clave);
      return true;
    });
  if (faltantes.length) {
    const salto = contenido.includes('\r\n') ? '\r\n' : '\n';
    const separador = contenido && !contenido.endsWith('\n') ? salto : '';
    contenido = `${contenido}${separador}${faltantes.join(salto)}${salto}`;
  }

  const generadas = [];
  for (const clave of Object.keys(valoresDeEjemplo)) {
    const resultado = asegurarClave(contenido, clave);
    contenido = resultado.contenido;
    if (resultado.generada) generadas.push(clave);
  }

  fs.writeFileSync(archivoEntorno, contenido);
  return generadas;
}

if (require.main === module) {
  try {
    const generadas = prepararEntorno();
    console.log(generadas.length
      ? `Configuración local preparada. Se generaron: ${generadas.join(', ')}.`
      : 'Configuración local preparada; las claves existentes se conservaron.');
  } catch (error) {
    console.error(`No se pudo preparar el entorno local: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { prepararEntorno };
