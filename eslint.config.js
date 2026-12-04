const nodeGlobals = {
  Buffer: 'readonly',
  __dirname: 'readonly',
  __filename: 'readonly',
  module: 'readonly',
  require: 'readonly',
  console: 'readonly',
  crypto: 'readonly',
  process: 'readonly',
  URL: 'readonly',
  AbortSignal: 'readonly',
  AbortController: 'readonly',
  performance: 'readonly',
  structuredClone: 'readonly',
  TextDecoder: 'readonly',
  fetch: 'readonly',
  setImmediate: 'readonly',
  setTimeout: 'readonly',
  clearTimeout: 'readonly',
  setInterval: 'readonly',
  clearInterval: 'readonly'
};

module.exports = [
  {
    ignores: [
      'node_modules/**',
      'frontend/dist/**',
      'frontend/node_modules/**',
      'coverage/**',
      'test-results/**',
      'playwright-report/**',
      'tests/performance/k6/**'
    ]
  },
  {
    files: [
      'index.js',
      'scripts/**/*.js',
      'servicios/**/*.js',
      'infraestructura/**/*.js',
      'tests/**/*.js',
      'observabilidad/**/*.js',
      'contratos/**/*.js'
    ],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'commonjs',
      globals: nodeGlobals
    },
    rules: {
      'no-undef': 'error',
      'no-unreachable': 'error',
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      'no-script-url': 'error',
      'no-proto': 'error',
      'no-extend-native': 'error',
      'no-obj-calls': 'error',
      'no-unsafe-negation': 'error',
      'no-caller': 'error'
    }
  }
];
