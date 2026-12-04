const test = require('node:test');
const assert = require('node:assert/strict');
const { analizarCodigo, escanearProyecto, generarSarif } = require('./sast-scan');

test('SAST detecta vulnerabilidades reales (XSS, SQLi, eval, exec, prototipos, crypto débil)', () => {
  const codigoInseguro = [
    'const x = eval("1+1");',
    'const fn = new Function("return 1");',
    'child_process.exec("ls " + userInput);',
    'el.innerHTML = payload;',
    'await pool.query(`SELECT * FROM usuarios WHERE email = ${email}`);',
    'const h = crypto.createHash("md5").update("abc").digest("hex");',
    'const tok = Math.random().toString(36);',
    'obj.__proto__.admin = true;',
    'const endpoint = "http://api.insegura.com/datos";'
  ].join('\n');

  const hallazgos = analizarCodigo(codigoInseguro, 'servicios/demo/inseguro.js');
  const reglasDetectadas = new Set(hallazgos.map((h) => h.ruleId));

  assert.ok(reglasDetectadas.has('SAST-CWE-95'));
  assert.ok(reglasDetectadas.has('SAST-CWE-78'));
  assert.ok(reglasDetectadas.has('SAST-CWE-79'));
  assert.ok(reglasDetectadas.has('SAST-CWE-89'));
  assert.ok(reglasDetectadas.has('SAST-CWE-327'));
  assert.ok(reglasDetectadas.has('SAST-CWE-338'));
  assert.ok(reglasDetectadas.has('SAST-CWE-1321'));
  assert.ok(reglasDetectadas.has('SAST-CWE-319'));

  const sarif = generarSarif(hallazgos);
  assert.equal(sarif.version, '2.1.0');
  assert.equal(sarif.runs[0].results.length, hallazgos.length);
});

test('SAST aprueba código parametrizado y seguro y el repositorio completo pasa con 0 hallazgos', () => {
  const codigoSeguro = [
    'await pool.query("SELECT id FROM usuarios WHERE email = $1", [email]);',
    'const token = crypto.randomBytes(32).toString("hex");',
    'const url = "http://localhost:3000/health";'
  ].join('\n');

  assert.deepEqual(analizarCodigo(codigoSeguro, 'servicios/demo/seguro.js'), []);

  const reporte = escanearProyecto();
  assert.equal(reporte.passed, true, JSON.stringify(reporte.findings, null, 2));
  assert.ok(reporte.summary.filesScanned >= 30);
});
