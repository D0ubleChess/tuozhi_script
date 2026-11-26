'use strict';
/**
 * 驱动身份的回归测试。
 *
 * 同一份 driver.js 会被多个租户插件通过 extends 共用。
 * 如果驱动里写死 id，子插件在事件、日志、看板里都会冒充父插件 ——
 * 这种错误不会报错，只会让排障时看到错误的名字。
 */
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const plain = v => JSON.parse(JSON.stringify(v));

const DRIVER = fs.readFileSync(
    path.join(__dirname, '..', 'plugins', 'tuozhi-tuozhikj', 'driver.js'), 'utf8'
);

function run({ pluginMeta, href = 'https://tenant.example.invalid/user/node?nodeId=1' } = {}) {
    const sandbox = {
        location: { href, pathname: '/user/node', search: '?nodeId=1' },
        document: {
            querySelector: () => null,
            querySelectorAll: () => [],
            getElementById: () => null
        },
        console: { error() { }, log() { } },
        setInterval: () => ({ unref() { } }),
        clearInterval() { },
        Date, Object, JSON, Math, String, Number, Array, Set, Promise, Error
    };
    sandbox.window = sandbox;
    if (pluginMeta) sandbox.__cphPlugin = pluginMeta;
    vm.createContext(sandbox);
    vm.runInContext(DRIVER, sandbox);
    return sandbox;
}

test('有 __cphPlugin 时用注入方给的身份，不写死父插件 id', () => {
    const w = run({ pluginMeta: { id: 'child-tenant', version: '2.3.4' } });
    assert.ok(w.__cph, '驱动应注册 __cph');
    assert.equal(w.__cph.id, 'child-tenant');
    assert.equal(w.__cph.version, '2.3.4');
});

test('没有 __cphPlugin 时回退到父插件身份（单跑本文件也不至于崩）', () => {
    const w = run();
    assert.equal(w.__cph.id, 'tuozhi-tuozhikj');
    assert.equal(w.__cph.version, '1.0.0');
});

test('__cphPlugin 字段类型异常时也能安全回退', () => {
    for (const bad of [{ id: 42 }, { id: null }, {}, 'x', 0]) {
        const w = run({ pluginMeta: bad });
        assert.equal(typeof w.__cph.id, 'string');
        assert.ok(w.__cph.id.length > 0);
    }
});

test('__cph 契约完整：三个必需方法 + 版本号', () => {
    const w = run({ pluginMeta: { id: 'child-tenant', version: '1.0.0' } });
    for (const k of ['getState', 'applyConfig', 'command']) {
        assert.equal(typeof w.__cph[k], 'function', k);
    }
    assert.equal(w.__cph.apiVersion, 1);
});

test('引擎缺失时 getState 返回形状完整的空态，而不是抛异常', () => {
    const w = run({ pluginMeta: { id: 'x', version: '1' } });
    const s = w.__cph.getState();
    for (const k of ['loggedIn', 'playing', 'speed', 'course', 'lesson', 'progress', 'captcha', 'stats']) {
        assert.ok(k in s, '缺少字段 ' + k);
    }
    assert.equal(s.engineReady, false);
});

test('引擎缺失时 applyConfig 如实拒绝，不假装成功', () => {
    const w = run({ pluginMeta: { id: 'x', version: '1' } });
    const r = w.__cph.applyConfig({ mute: false });
    assert.deepEqual(plain(r.applied), []);
    assert.equal(r.rejected[0].reason, 'engine-has-no-applyConfig');
});

test('applyConfig 对非白名单键先于引擎判定就拒绝', () => {
    const w = run({ pluginMeta: { id: 'x', version: '1' } });
    const r = w.__cph.applyConfig({ definitelyNotAKey: 1 });
    assert.equal(r.rejected[0].reason, 'not-whitelisted');
});
