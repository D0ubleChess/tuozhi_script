'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '..', 'tuozhi-course-helper.user.js'), 'utf8');

function fixture({ active = false, gm = true } = {}) {
  class Storage {
    constructor() { this.values = new Map(); this.writes = 0; }
    getItem(key) { return this.values.get(key) ?? null; }
    setItem(key, value) { this.writes++; this.values.set(key, String(value)); }
    get length() { return this.values.size; }
    key(index) { return [...this.values.keys()][index] ?? null; }
  }
  class Document extends EventTarget {
    constructor() { super(); this.readyState = 'loading'; this.title = 'fixture'; }
    hasFocus() { return false; }
    get hidden() { return true; }
    get visibilityState() { return 'hidden'; }
    getElementById() { return null; }
    querySelector() { return null; }
    querySelectorAll() { return []; }
  }
  class XHR extends EventTarget { open() {} send() {} }
  class Page extends EventTarget {}
  const document = new Document();
  const localStorage = new Storage();
  const cfg = { active, ocrKey: 'secret-api-value', loginPass: 'secret-password', loginUser: 'secret-user',
    ocrLocalToken: 'secret-local-token', ocrBase: 'https://username:password@example.com/v1?token=secret' };
  const values = new Map([['tzh_cfg_v1', cfg]]);
  const page = new Page();
  Object.assign(page, {
    Document, Storage, EventTarget, XMLHttpRequest: XHR, FormData,
    document, localStorage, navigator: { userAgent: 'fixture', sendBeacon() { return true; } },
    location: { href: 'https://example.com/fixture', pathname: '/fixture', search: '' },
    console: { log() {} }, setTimeout, clearTimeout, setInterval, clearInterval,
    URL, Event, Map, Set, WeakMap,
  });
  page.window = page;
  page.unsafeWindow = page;
  if (gm) {
    page.GM_getValue = (key, fallback) => values.has(key) ? values.get(key) : fallback;
    page.GM_setValue = (key, value) => values.set(key, value);
  }
  const nativeAdd = EventTarget.prototype.addEventListener;
  vm.createContext(page);
  vm.runInContext(source, page, { filename: 'tuozhi-course-helper.user.js' });
  return { page, document, localStorage, values, nativeAdd };
}

test('public diagnostic surface is frozen and contains no credential references', () => {
  const { page } = fixture();
  assert(Object.isFrozen(page.__tzh));
  assert.equal(page.__tzh.cfg, undefined);
  for (const key of ['loginTick', 'setActive', 'forceResume', 'copyLogs']) assert.equal(page.__tzh[key], undefined);
  const config = page.__tzh.config();
  assert(Object.isFrozen(config));
  const text = JSON.stringify(config) + page.__tzh.diag();
  for (const secret of ['secret-api-value', 'secret-password', 'secret-user', 'secret-local-token', 'username:password', '?token=secret']) {
    assert(!text.includes(secret), secret);
  }
  assert.equal(config.ocrBase, 'https://example.com/v1');
  assert.equal(config.ocrKeySet, true);
});

test('missing GM storage does not write configuration into origin localStorage', () => {
  const { page, localStorage } = fixture({ gm: false });
  assert.equal(localStorage.writes, 0);
  assert.equal(page.__tzh.config().storagePersistent, false);
});

test('native focus remains observable and page listeners are not discarded', () => {
  const { page, document, nativeAdd } = fixture({ active: true });
  assert.equal(document.hasFocus(), true);
  assert.equal(page.__tzh.state().nativeFocus, false);
  assert.equal(EventTarget.prototype.addEventListener, nativeAdd);
  let fired = 0;
  document.addEventListener('visibilitychange', () => fired++);
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(fired, 1);
});

test('installable artifact has no test-only hooks or hard-coded session token', () => {
  assert(!source.includes('__testTzh'));
  assert(!/sid\.[A-Za-z0-9]{15,}/.test(source));
  assert(!source.includes("attachShadow({ mode: 'open' })"));
});

test('legacy credential fields are purged from stored configuration', () => {
  const { page, values } = fixture();
  const stored = values.get('tzh_cfg_v1');
  for (const key of ['loginUser', 'loginPass', 'loginAutofill']) assert.equal(stored[key], undefined, key);
  assert.equal(page.__tzh.config().ocrKeySet, true);
});

test('panel markup exposes no credential inputs', () => {
  assert(!/id="c_l(user|pass|auto)"/.test(source));
  assert(!/bind\('c_l(user|pass|auto)'/.test(source));
});
