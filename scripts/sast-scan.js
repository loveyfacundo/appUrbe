const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

const DIRECTORIOS_ORIGEN = [
  'index.js',
  'scripts',
  'servicios',
  'infraestructura',
  'observabilidad',
  'frontend/src'
];

const EXTENSIONES_VALIDAS = new Set(['.js', '.mjs', '.cjs', '.jsx']);

function extraerConstantesString(contenido) {
  const constantes = new Set();
  const patron = /\bconst\s+([A-Z][A-Z0-9_]*)\s*=\s*(['"])(?:(?!\2)[\s\S])*\2\s*;/g;
  let coincidencia;
  while ((coincidencia = patron.exec(contenido)) !== null) {
    constantes.add(coincidencia[1]);
  }
  return constantes;
}

const REGLAS_SAST = [
  {
    id: 'SAST-CWE-95',
    cwe: 'CWE-95',
    severity: 'critical',
    title: 'Ejecución dinámica de código (eval / new Function)',
    regex: /(?<![.\w$])eval\s*\(|\bnew\s+Function\s*\(/g
  },
  {
    id: 'SAST-CWE-78',
    cwe: 'CWE-78',
    severity: 'critical',
    title: 'Posible inyección de comandos mediante shell o exec',
    regex: /\bchild_process\.(?:exec|execSync)\s*\(|(?<![.\w$])(?:exec|execSync)\s*\(|\bshell\s*:\s*true\b/g
  },
  {
    id: 'SAST-CWE-79',
    cwe: 'CWE-79',
    severity: 'high',
    title: 'Asignación DOM insegura o posible XSS',
    regex: /\bdangerouslySetInnerHTML\b|\.\s*(?:innerHTML|outerHTML)\s*=|\bdocument\.write\s*\(/g
  },
  {
    id: 'SAST-CWE-89',
    cwe: 'CWE-89',
    severity: 'critical',
    title: 'Posible inyección SQL por interpolación o concatenación en query()',
    detect(limpio) {
      const constantes = extraerConstantesString(limpio);
      const resultados = [];
      const patron = /\.query\s*\(\s*(?:(`[^`]*\$\{[^}]+\}[^`]*`)|(['"][^'"]*['"]\s*\+))/g;
      let coincidencia;
      while ((coincidencia = patron.exec(limpio)) !== null) {
        if (coincidencia[1]) {
          const interpolaciones = [...coincidencia[1].matchAll(/\$\{([^}]+)\}/g)]
            .map((m) => m[1].trim());
          if (interpolaciones.every((expr) => constantes.has(expr))) {
            continue;
          }
        }
        resultados.push(coincidencia.index);
      }
      return resultados;
    }
  },
  {
    id: 'SAST-CWE-798',
    cwe: 'CWE-798',
    severity: 'high',
    title: 'Posible secreto o clave privada embebida en código fuente',
    regex: /(?:-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|['"](?:sk_live|ghp_|xoxb-|AIza)[A-Za-z0-9_-]{12,}['"])/g
  },
  {
    id: 'SAST-CWE-327',
    cwe: 'CWE-327',
    severity: 'medium',
    title: 'Algoritmo criptográfico débil (MD5 / SHA1)',
    regex: /createHash\s*\(\s*['"](?:md5|sha1)['"]\s*\)/gi
  },
  {
    id: 'SAST-CWE-338',
    cwe: 'CWE-338',
    severity: 'medium',
    title: 'Uso de Math.random() en módulo de servidor o seguridad',
    appliesTo: (archivo) => !archivo.startsWith('frontend/'),
    regex: /\bMath\.random\s*\(/g
  },
  {
    id: 'SAST-CWE-1321',
    cwe: 'CWE-1321',
    severity: 'high',
    title: 'Manipulación directa de prototipo (__proto__ / constructor.prototype)',
    regex: /\b__proto__\b|\bconstructor\s*\.\s*prototype\b/g
  },
  {
    id: 'SAST-CWE-319',
    cwe: 'CWE-319',
    severity: 'medium',
    title: 'URL externa en HTTP sin cifrar fuera de localhost',
    regex: /['"`]http:\/\/(?!localhost\b|127\.0\.0\.1\b|host\.docker\.internal\b|0\.0\.0\.0\b|[^'"`]*\.test\b|[^'"`]*\.local\b)[a-z0-9.-]+\.[a-z]{2,}/gi
  }
];

function esArchivoDePrueba(rutaRelativa) {
  const normalizada = rutaRelativa.replace(/\\/g, '/');
  return (
    normalizada.includes('/tests/') ||
    normalizada.startsWith('tests/') ||
    normalizada.endsWith('.test.js') ||
    normalizada.endsWith('.spec.js')
  );
}

function recolectarArchivos(raiz = ROOT) {
  const archivos = [];
  const visitar = (rutaAbsoluta) => {
    if (!fs.existsSync(rutaAbsoluta)) return;
    const stats = fs.statSync(rutaAbsoluta);
    if (stats.isDirectory()) {
      const nombre = path.basename(rutaAbsoluta);
      if (['node_modules', 'dist', '.git', 'test-results', 'playwright-report'].includes(nombre)) {
        return;
      }
      for (const entrada of fs.readdirSync(rutaAbsoluta)) {
        visitar(path.join(rutaAbsoluta, entrada));
      }
      return;
    }
    const ext = path.extname(rutaAbsoluta);
    if (!EXTENSIONES_VALIDAS.has(ext)) return;
    const relativa = path.relative(raiz, rutaAbsoluta).replace(/\\/g, '/');
    if (esArchivoDePrueba(relativa)) return;
    archivos.push({ absoluta: rutaAbsoluta, relativa });
  };

  for (const entrada of DIRECTORIOS_ORIGEN) {
    visitar(path.join(raiz, entrada));
  }
  return archivos.sort((a, b) => a.relativa.localeCompare(b.relativa));
}

function numeroDeLinea(contenido, indice) {
  let linea = 1;
  for (let i = 0; i < indice; i += 1) {
    if (contenido.charCodeAt(i) === 10) linea += 1;
  }
  return linea;
}

function eliminarComentarios(contenido) {
  return contenido
    .replace(/\/\*[\s\S]*?\*\//g, (coincidencia) => coincidencia.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:\\])\/\/[^\n]*/g, (coincidencia, prefijo) => `${prefijo}${' '.repeat(coincidencia.length - prefijo.length)}`);
}

/**
 * Analiza un fragmento de código contra todas las reglas SAST configuradas.
 */
function analizarCodigo(contenido, rutaRelativa = 'archivo.js') {
  const normalizada = rutaRelativa.replace(/\\/g, '/');
  if (normalizada === 'scripts/sast-scan.js') return [];

  const limpio = eliminarComentarios(contenido);
  const hallazgos = [];

  for (const regla of REGLAS_SAST) {
    if (regla.appliesTo && !regla.appliesTo(normalizada)) continue;
    const indices = typeof regla.detect === 'function'
      ? regla.detect(limpio)
      : (() => {
        const encontrados = [];
        const patron = new RegExp(regla.regex.source, regla.regex.flags);
        let coincidencia;
        while ((coincidencia = patron.exec(limpio)) !== null) {
          encontrados.push(coincidencia.index);
        }
        return encontrados;
      })();

    for (const indice of indices) {
      const line = numeroDeLinea(limpio, indice);
      const snippet = contenido.split(/\r?\n/)[line - 1]?.trim().slice(0, 140) || '';
      hallazgos.push({
        ruleId: regla.id,
        cwe: regla.cwe,
        severity: regla.severity,
        title: regla.title,
        file: normalizada,
        line,
        snippet
      });
    }
  }
  return hallazgos;
}

/**
 * Convierte el reporte SAST al estándar SARIF 2.1.0 compatible con CI/GitHub Code Scanning.
 */
function generarSarif(hallazgos) {
  const nivelSarif = (severidad) => ({
    critical: 'error',
    high: 'error',
    medium: 'warning'
  })[severidad] || 'note';

  return {
    version: '2.1.0',
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    runs: [{
      tool: {
        driver: {
          name: 'appurbe-sast',
          version: '1.0.0',
          rules: REGLAS_SAST.map((regla) => ({
            id: regla.id,
            name: regla.title,
            shortDescription: { text: regla.title },
            properties: { tags: ['security', regla.cwe] }
          }))
        }
      },
      results: hallazgos.map((h) => ({
        ruleId: h.ruleId,
        level: nivelSarif(h.severity),
        message: { text: `${h.title} (${h.cwe})` },
        locations: [{
          physicalLocation: {
            artifactLocation: { uri: h.file },
            region: { startLine: h.line }
          }
        }]
      }))
    }]
  };
}

/**
 * Ejecuta el escaneo SAST sobre todos los archivos de producción del repositorio.
 */
function escanearProyecto(raiz = ROOT) {
  const archivos = recolectarArchivos(raiz);
  const findings = [];
  for (const archivo of archivos) {
    const contenido = fs.readFileSync(archivo.absoluta, 'utf8');
    findings.push(...analizarCodigo(contenido, archivo.relativa));
  }

  const summary = {
    filesScanned: archivos.length,
    rulesEvaluated: REGLAS_SAST.length,
    totalFindings: findings.length,
    bySeverity: {
      critical: findings.filter((f) => f.severity === 'critical').length,
      high: findings.filter((f) => f.severity === 'high').length,
      medium: findings.filter((f) => f.severity === 'medium').length
    }
  };

  return {
    tool: 'appurbe-sast',
    timestamp: new Date().toISOString(),
    passed: findings.length === 0,
    summary,
    findings
  };
}

function main() {
  const sarifArg = process.argv.find((arg) => arg.startsWith('--sarif='));
  const reporte = escanearProyecto();

  if (sarifArg) {
    const rutaSarif = path.resolve(ROOT, sarifArg.split('=')[1]);
    fs.mkdirSync(path.dirname(rutaSarif), { recursive: true });
    fs.writeFileSync(rutaSarif, JSON.stringify(generarSarif(reporte.findings), null, 2));
  }

  console.log(JSON.stringify(reporte, null, 2));
  if (!reporte.passed) process.exitCode = 1;
}

if (require.main === module) {
  main();
}

module.exports = {
  REGLAS_SAST,
  analizarCodigo,
  escanearProyecto,
  generarSarif
};
