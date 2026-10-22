'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const root = path.resolve(__dirname, '..');
const files = ['tuozhi-course-helper.user.js', 'test/e2e.js', 'test/live-smoke.js', 'test/live-e2e.js',
  'test/runtime.cjs', 'test/test-hooks.cjs', 'test/security.test.cjs'];
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', path.join(root, file)], { stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status || 1);
  console.log('syntax OK:', file);
}
for (const sh of ['tools/setup-ocr.sh', 'tools/start-ocr.sh', 'tools/fetch-license.sh']) {
  const result = spawnSync('bash', ['-n', path.join(root, sh)], { stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status || 1);
  console.log('shell syntax OK:', sh);
}
const source = fs.readFileSync(path.join(root, files[0]), 'utf8');
const version = require('../package.json').version;
if (!source.includes('// @version      ' + version) || !source.includes("const VERSION = '" + version + "'")) {
  throw new Error('Userscript metadata/runtime/package versions disagree');
}
if (source.includes('__testTzh')) throw new Error('Test-only hooks found in installed artifact');

// Every bind() must point at a control that actually exists in the panel markup.
const bound = [...source.matchAll(/bind\('([^']+)'/g)].map(m => m[1]);
const missing = bound.filter(id => !source.includes('id="' + id + '"'));
if (missing.length) throw new Error('bind() references missing panel controls: ' + missing.join(', '));
console.log('panel bindings OK (' + bound.length + ' controls)');

// The userscript must not store credentials of its own.
if (/id="c_l(user|pass|auto)"/.test(source)) throw new Error('Legacy credential controls must not exist');
for (const key of ['loginUser', 'loginPass', 'loginAutofill']) {
  if (new RegExp("CFG\\." + key + "\\b").test(source)) throw new Error('Credential field still referenced: ' + key);
}
console.log('no script-stored credentials OK');
console.log('release metadata and test-hook separation OK');
