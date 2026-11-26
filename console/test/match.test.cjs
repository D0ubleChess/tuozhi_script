'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../src/main/match.js');

const TZH = { id: 'tuozhi-tuozhikj', match: ['https://*.tuozhikj.com/*'], driver: 'driver.js' };
const INSTANCE = { id: 'school-b-instance', match: ['https://b.example.edu.cn/*'], extends: 'tuozhi-tuozhikj' };
const FALLBACK = { id: 'generic-video', match: ['https://*/*', 'http://*/*'], driver: null };

test('子域通配命中', () => {
    assert.equal(M.matchUrl('https://abc.tuozhikj.com/user/node?nodeId=1', TZH.match), true);
    assert.equal(M.matchUrl('https://a.b.tuozhikj.com/x', TZH.match), true);
});

test('通配不跨 / ，也不会命中无关域名', () => {
    assert.equal(M.matchUrl('https://tuozhikj.com.evil.test/x', TZH.match), false, '被拼接的假域名不算命中');
    assert.equal(M.matchUrl('https://example.com/abc/tuozhikj.com/x', TZH.match), false, '路径里出现也不算');
    assert.equal(M.matchUrl('https://abc.other.com/x', TZH.match), false);
});

test('尾部的 /* 允许空路径', () => {
    assert.equal(M.matchUrl('https://a.tuozhikj.com', TZH.match), true);
    assert.equal(M.matchUrl('https://a.tuozhikj.com/', TZH.match), true);
    assert.equal(M.matchUrl('https://a.tuozhikj.com/x/y/z', TZH.match), true);
});

test('裸 * 不跨 / ', () => {
    const re = M.matchToRegExp('https://a.com/*/b');
    assert.equal(re.test('https://a.com/x/b'), true);
    assert.equal(re.test('https://a.com/x/y/b'), false, '* 不得跨路径分隔符');
});

test('非法模式被跳过而不是整条崩掉', () => {
    assert.equal(M.matchUrl('https://a.com/x', ['', '   ', null, 42]), false);
    assert.equal(M.matchUrl('https://a.com/x', ['https://a.com/*', '']), true, '前面有合法模式即可命中');
    assert.throws(() => M.matchToRegExp(''), /为空/);
});

test('空 URL 不命中', () => {
    for (const u of ['', null, undefined, 0]) assert.equal(M.matchUrl(u, ['https://*/*']), false);
});

test('兜底档的判定', () => {
    assert.equal(M.isFallback(FALLBACK), true);
    assert.equal(M.isFallback(TZH), false, '有 driver 的不算兜底');
    assert.equal(M.isFallback(INSTANCE), false, 'extends 的也不算兜底');
});

test('具体插件优先于兜底', () => {
    const r = M.resolvePlugin('https://abc.tuozhikj.com/user/node?nodeId=1', [FALLBACK, TZH]);
    assert.equal(r.plugin.id, 'tuozhi-tuozhikj');
    assert.equal(r.reason, 'matched');
});

test('没有任何具体插件命中时才落到兜底', () => {
    const r = M.resolvePlugin('https://unknown-site.test/lesson/1', [TZH, FALLBACK]);
    assert.equal(r.plugin.id, 'generic-video');
    assert.equal(r.reason, 'fallback');
});

test('多个具体插件同时命中时取最贴合的那条', () => {
    const broad = { id: 'aaa-broad', match: ['https://*.tuozhikj.com/*'], driver: 'd.js' };
    const narrow = { id: 'zzz-narrow', match: ['https://abc.tuozhikj.com/user/*'], driver: 'd.js' };
    // 宽的那条 id 排序靠前，但具体度低，必须输
    const r = M.resolvePlugin('https://abc.tuozhikj.com/user/node', [broad, narrow, FALLBACK]);
    assert.equal(r.plugin.id, 'zzz-narrow');
});

test('同分时按 id 字典序，结果与数组顺序无关', () => {
    const a = { id: 'aaa', match: ['https://x.com/*'], driver: 'd.js' };
    const b = { id: 'bbb', match: ['https://x.com/*'], driver: 'd.js' };
    assert.equal(M.resolvePlugin('https://x.com/p', [a, b]).plugin.id, 'aaa');
    assert.equal(M.resolvePlugin('https://x.com/p', [b, a]).plugin.id, 'aaa');
});

test('实例型（extends）与引擎型同样参与竞争', () => {
    const r = M.resolvePlugin('https://b.example.edu.cn/course/1', [TZH, INSTANCE, FALLBACK]);
    assert.equal(r.plugin.id, 'school-b-instance');
});

test('没有兜底且有具体插件时，未命中的 URL 返回 no-plugin', () => {
    const r = M.resolvePlugin('https://nope.test/x', [TZH]);
    assert.equal(r.plugin, null);
    assert.equal(r.reason, 'no-plugin');
});

test('orderPlugins 把兜底稳定压到末位', () => {
    const ordered = M.orderPlugins([FALLBACK, TZH, INSTANCE]);
    assert.deepEqual(ordered.map(p => p.id), ['school-b-instance', 'tuozhi-tuozhikj', 'generic-video']);
});

test('orderPlugins 不改动入参', () => {
    const input = [FALLBACK, TZH];
    const copy = [...input];
    M.orderPlugins(input);
    assert.deepEqual(input, copy);
});
