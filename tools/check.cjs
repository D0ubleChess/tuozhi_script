'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const root = path.resolve(__dirname, '..');
const files = ['tuozhi-course-helper.user.js', 'test/e2e.js', 'test/live-smoke.js', 'test/live-e2e.js',
  'test/runtime.cjs', 'test/test-hooks.cjs', 'test/security.test.cjs',
  'test/console-hooks.test.cjs', 'test/e2e-xinghan.js'];
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', path.join(root, file)], { stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status || 1);
  console.log('syntax OK:', file);
}
for (const sh of ['tools/setup-ocr.sh', 'tools/start-ocr.sh']) {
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

/* 控制台插件：清单契约 + 驱动语法。放在这里而不是单独的 CI 步骤，
 * 是因为插件清单一旦不合契约，控制台要到启动时才失败，代价比构建时报错高得多。 */
const pluginsDir = path.join(root, 'console', 'plugins');
if (fs.existsSync(pluginsDir)) {
  const drivers = [];
  for (const dir of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const manifestPath = path.join(pluginsDir, dir.name, 'manifest.json');
    if (!fs.existsSync(manifestPath)) continue;
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (typeof manifest.driver === 'string') drivers.push(path.join(pluginsDir, dir.name, manifest.driver));
  }
  for (const file of drivers) {
    const result = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' });
    if (result.status !== 0) process.exit(result.status || 1);
    console.log('syntax OK:', path.relative(root, file));
  }
  const result = spawnSync(process.execPath, [path.join(root, 'console', 'tools', 'validate-plugins.cjs')], { stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status || 1);
}

/* Windows 一键脚本：BOM / CRLF / 括号平衡 / 默认镜像地址。见 tools/check-windows-scripts.cjs。 */
{
  const result = spawnSync(process.execPath, [path.join(root, 'tools', 'check-windows-scripts.cjs')], { stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status || 1);
}
