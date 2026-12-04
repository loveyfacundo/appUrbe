const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const RESULTS_DIR = path.join(ROOT, 'reports');

const UNIT_TEST_FILES = [
  'scripts/preparar-entorno-local.test.js',
  'scripts/sast-scan.test.js',
  'servicios/configuracion/tests/entorno.test.js',
  'servicios/identidad/tests/identidad-flota.test.js',
  'servicios/viajes/tests/viaje.test.js',
  'servicios/viajes/tests/seguridad.test.js',
  'servicios/viajes/tests/casos-uso.test.js',
  'servicios/viajes/tests/http.test.js',
  'servicios/tarifas/tests/tarifas.test.js',
  'servicios/tarifas/tests/ruteador-osrm.test.js',
  'servicios/pagos/tests/pagos.test.js',
  'servicios/asignacion/tests/ofertas.test.js',
  'tests/observabilidad.test.js',
  'tests/performance/benchmark-flota-k6.test.js',
  'tests/performance/carga-y-estres.test.js'
];

const INTEGRATION_TEST_FILES = [
  'servicios/viajes/tests/repositorios-postgres.test.js',
  'servicios/viajes/tests/mensajeria-rabbitmq.test.js',
  'servicios/viajes/tests/migraciones.test.js',
  'servicios/viajes/tests/redis.test.js',
  'servicios/viajes/tests/outbox.test.js',
  'tests/concurrencia/postgres-asignacion.test.js',
  'tests/concurrencia/postgres-cancelacion.test.js',
  'tests/concurrencia/postgres-cancelacion-http.test.js'
];

function resolverNpmCli() {
  const candidatos = [
    process.env.npm_execpath,
    path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'),
    path.resolve(path.dirname(process.execPath), '../lib/node_modules/npm/bin/npm-cli.js')
  ].filter(Boolean);
  return candidatos.find((candidato) => fs.existsSync(candidato)) || null;
}

function ejecutarNode(args, extraEnv = {}) {
  const inicio = performance.now();
  const resultado = spawnSync(process.execPath, args, {
    cwd: ROOT,
    env: { ...process.env, ...extraEnv },
    encoding: 'utf8',
    maxBuffer: 25 * 1024 * 1024
  });
  return {
    statusCode: resultado.status ?? 1,
    durationMs: Number((performance.now() - inicio).toFixed(2)),
    stdout: resultado.stdout || '',
    stderr: resultado.stderr || '',
    error: resultado.error ? resultado.error.message : null
  };
}

function parsearTap(tapOutput) {
  const resumen = { total: 0, passed: 0, failed: 0, skipped: 0, failures: [] };
  const lineas = tapOutput.split(/\r?\n/);

  for (let i = 0; i < lineas.length; i += 1) {
    const linea = lineas[i];
    const matchMetric = /^# (tests|pass|fail|skipped)\s+(\d+)/.exec(linea.trim());
    if (matchMetric) {
      const [, clave, valor] = matchMetric;
      const n = Number(valor);
      if (clave === 'tests') resumen.total = n;
      else if (clave === 'pass') resumen.passed = n;
      else if (clave === 'fail') resumen.failed = n;
      else if (clave === 'skipped') resumen.skipped = n;
      continue;
    }

    const matchFail = /^not ok \d+ - (.+)$/.exec(linea);
    if (matchFail) {
      const falla = { name: matchFail[1].trim(), location: null, error: null };
      for (let j = i + 1; j < Math.min(i + 15, lineas.length); j += 1) {
        const sub = lineas[j].trim();
        if (sub === '...') break;
        const loc = /^location:\s*'?(.*?)'?$/.exec(sub);
        if (loc) falla.location = loc[1];
        const err = /^error:\s*'?(.*?)'?$/.exec(sub);
        if (err) {
          if (err[1] === '|-' || err[1] === '|') {
            falla.error = (lineas[j + 1] || '').trim();
          } else {
            falla.error = err[1];
          }
        }
      }
      resumen.failures.push(falla);
    }
  }

  return resumen;
}

function extraerPrimerJson(texto) {
  const inicio = texto.indexOf('{');
  const fin = texto.lastIndexOf('}');
  if (inicio === -1 || fin === -1 || fin <= inicio) return null;
  try {
    return JSON.parse(texto.slice(inicio, fin + 1));
  } catch {
    return null;
  }
}

function ejecutarEtapas() {
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const stages = [];

  // 1. ESLint (incluye reglas estáticas de seguridad)
  const lintRun = ejecutarNode([
    path.join(ROOT, 'node_modules/eslint/bin/eslint.js'),
    'index.js',
    'scripts',
    'infraestructura',
    'observabilidad',
    'servicios',
    'tests'
  ]);
  stages.push({
    name: 'lint',
    label: 'ESLint y reglas estáticas de seguridad',
    passed: lintRun.statusCode === 0,
    exitCode: lintRun.statusCode,
    durationMs: lintRun.durationMs,
    details: lintRun.statusCode === 0 ? { errors: 0 } : { output: (lintRun.stdout + lintRun.stderr).trim().slice(0, 1000) }
  });

  // 2. Verificación de variables de configuración
  const configRun = ejecutarNode([path.join(ROOT, 'scripts/verify-config.js')]);
  const configJson = extraerPrimerJson(configRun.stdout);
  stages.push({
    name: 'config',
    label: 'Validación de configuración segura',
    passed: configRun.statusCode === 0 && configJson?.event === 'configuration_validation_ok',
    exitCode: configRun.statusCode,
    durationMs: configRun.durationMs,
    details: configJson || { output: configRun.stderr.trim().slice(0, 500) }
  });

  // 3. Análisis estático de seguridad (SAST + SARIF 2.1.0)
  const sarifRel = 'reports/sast.sarif';
  const sastRun = ejecutarNode([path.join(ROOT, 'scripts/sast-scan.js'), `--sarif=${sarifRel}`]);
  const sastJson = extraerPrimerJson(sastRun.stdout);
  stages.push({
    name: 'sast',
    label: 'Análisis estático de seguridad (SAST CWE + SARIF 2.1.0)',
    passed: sastRun.statusCode === 0 && sastJson?.passed === true,
    exitCode: sastRun.statusCode,
    durationMs: sastRun.durationMs,
    details: {
      sarifPath: sarifRel,
      summary: sastJson?.summary || null,
      findings: sastJson?.findings || []
    }
  });

  // 4. Auditoría de dependencias de producción
  const npmCli = resolverNpmCli();
  if (!npmCli) {
    stages.push({
      name: 'audit',
      label: 'Auditoría de dependencias (npm audit)',
      passed: false,
      exitCode: 1,
      durationMs: 0,
      details: { error: 'No se encontró npm-cli.js' }
    });
  } else {
    const auditRun = ejecutarNode([npmCli, 'audit', '--omit=dev', '--audit-level=high', '--json']);
    const auditJson = extraerPrimerJson(auditRun.stdout);
    const offline = Boolean(auditJson?.error?.code === 'ENOTFOUND' || /ENOTFOUND|EAI_AGAIN/i.test(auditRun.stderr + auditRun.stdout));
    const vulns = auditJson?.metadata?.vulnerabilities || null;
    const criticasOAltas = vulns ? (vulns.high || 0) + (vulns.critical || 0) : null;
    stages.push({
      name: 'audit',
      label: 'Auditoría de dependencias (npm audit --omit=dev --audit-level=high)',
      passed: offline ? true : auditRun.statusCode === 0 && criticasOAltas === 0,
      skippedOffline: offline,
      exitCode: auditRun.statusCode,
      durationMs: auditRun.durationMs,
      details: offline
        ? { status: 'skipped_offline', reason: 'Sin conectividad con registry.npmjs.org' }
        : { vulnerabilities: vulns, totalDependencies: auditJson?.metadata?.dependencies?.total ?? null }
    });
  }

  // 5. Pruebas Unitarias y HTTP en memoria (o completas si existen variables de infra)
  const unitRun = ejecutarNode(['--test', '--test-reporter=tap', ...UNIT_TEST_FILES]);
  const unitResumen = parsearTap(unitRun.stdout);
  stages.push({
    name: 'unit',
    label: 'Pruebas unitarias y HTTP',
    passed: unitRun.statusCode === 0 && unitResumen.failed === 0,
    exitCode: unitRun.statusCode,
    durationMs: unitRun.durationMs,
    details: {
      filesCount: UNIT_TEST_FILES.length,
      ...unitResumen
    }
  });

  // 6. Pruebas de integración y concurrencia (PostgreSQL, Redis, RabbitMQ) cuando están configuradas
  const hasInfraEnv = Boolean(
    process.env.TEST_DATABASE_URL &&
    process.env.TEST_REDIS_URL &&
    process.env.TEST_RABBITMQ_URL
  );
  if (hasInfraEnv) {
    const intRun = ejecutarNode(['--test', '--test-reporter=tap', ...INTEGRATION_TEST_FILES]);
    const intResumen = parsearTap(intRun.stdout);
    stages.push({
      name: 'integration',
      label: 'Pruebas de integración y concurrencia (PostgreSQL, Redis, RabbitMQ)',
      passed: intRun.statusCode === 0 && intResumen.failed === 0,
      exitCode: intRun.statusCode,
      durationMs: intRun.durationMs,
      details: {
        filesCount: INTEGRATION_TEST_FILES.length,
        ...intResumen
      }
    });
  } else {
    stages.push({
      name: 'integration',
      label: 'Pruebas de integración y concurrencia (PostgreSQL, Redis, RabbitMQ)',
      passed: true,
      skippedNoInfra: true,
      exitCode: 0,
      durationMs: 0,
      details: {
        status: 'skipped_no_infra',
        reason: 'Definir TEST_DATABASE_URL, TEST_REDIS_URL y TEST_RABBITMQ_URL para ejecutar integración contra servicios reales'
      }
    });
  }

  // 7. Build de producción del frontend (requerido antes de E2E)
  const buildRun = ejecutarNode([path.join(ROOT, 'node_modules/vite/bin/vite.js'), 'build', '--config', 'frontend/vite.config.js']);
  stages.push({
    name: 'build',
    label: 'Compilación de producción frontend (Vite)',
    passed: buildRun.statusCode === 0,
    exitCode: buildRun.statusCode,
    durationMs: buildRun.durationMs,
    details: buildRun.statusCode === 0 ? { distDir: 'frontend/dist' } : { output: (buildRun.stdout + buildRun.stderr).trim().slice(0, 1000) }
  });

  // 8. Pruebas E2E con Playwright Chromium
  const e2eJsonPath = path.join(RESULTS_DIR, 'e2e-results.json');
  const e2eRun = ejecutarNode(
    [path.join(ROOT, 'node_modules/@playwright/test/cli.js'), 'test', '--reporter=json'],
    { PLAYWRIGHT_JSON_OUTPUT_NAME: e2eJsonPath }
  );
  let e2eStats = null;
  let e2eSpecs = [];
  if (fs.existsSync(e2eJsonPath)) {
    try {
      const e2eParsed = JSON.parse(fs.readFileSync(e2eJsonPath, 'utf8'));
      e2eStats = e2eParsed.stats || null;
      const recorrerSuites = (suites = []) => {
        for (const suite of suites) {
          for (const spec of suite.specs || []) {
            const resultados = spec.tests?.flatMap((t) => t.results || []) || [];
            const estado = spec.ok
              ? (resultados.some((r) => r.status === 'skipped') ? 'skipped' : 'passed')
              : 'failed';
            e2eSpecs.push({
              file: spec.file,
              title: spec.title,
              status: resultados[0]?.status || estado,
              durationMs: resultados.reduce((acc, r) => acc + (r.duration || 0), 0)
            });
          }
          recorrerSuites(suite.suites);
        }
      };
      recorrerSuites(e2eParsed.suites);
    } catch {
      e2eStats = null;
    }
  }
  stages.push({
    name: 'e2e',
    label: 'Pruebas End-to-End (Playwright Chromium)',
    passed: e2eRun.statusCode === 0 && (e2eStats ? e2eStats.unexpected === 0 : true),
    exitCode: e2eRun.statusCode,
    durationMs: e2eRun.durationMs,
    details: {
      reportPath: 'reports/e2e-results.json',
      stats: e2eStats,
      specs: e2eSpecs,
      stderr: e2eRun.statusCode !== 0 ? e2eRun.stderr.trim().slice(0, 800) : undefined
    }
  });

  const passed = stages.every((s) => s.passed);
  const report = {
    pipeline: 'appurbe-ci',
    timestamp: new Date().toISOString(),
    nodeVersion: process.version,
    passed,
    summary: {
      stagesTotal: stages.length,
      stagesPassed: stages.filter((s) => s.passed).length,
      stagesFailed: stages.filter((s) => !s.passed).length
    },
    artifacts: {
      ciReport: 'reports/ci-report.json',
      sastSarif: 'reports/sast.sarif',
      e2eJson: 'reports/e2e-results.json'
    },
    stages
  };

  const reportPath = path.join(RESULTS_DIR, 'ci-report.json');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
  if (!passed) process.exitCode = 1;
}

ejecutarEtapas();
