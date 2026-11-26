'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const B = require('../tools/build-engine.cjs');

test('生成的引擎不含元数据头，且版本号与源文件一致', () => {
    const { out, meta } = B.build();
    assert.equal(out.includes('// ==UserScript=='), false);
    assert.equal(out.includes('// ==/UserScript=='), false);
    assert.ok(out.includes(`@source-version ${meta.version}`));
    assert.ok(out.includes(`const VERSION = '${meta.version}'`), 'runtime VERSION 必须与 @version 一致');
});

test('四个 GM_* 垫片齐全', () => {
    const { out } = B.build();
    for (const gm of B.REQUIRED_GM) {
        assert.ok(out.includes(`W.${gm} =`), `缺少垫片 ${gm}`);
        assert.ok(out.includes(`W.${gm} =`), gm);
    }
});

test('构建是确定性的 —— 同一源文件两次输出逐字节相同', () => {
    const a = B.build().out;
    const b = B.build().out;
    assert.equal(a, b, '非确定性会让"产物漂移"的检查失效');
});

test('引擎主体保留原有运行时逻辑', () => {
    const { out } = B.build();
    // 抽查几个源文件里的关键标识，确认主体没被截断
    for (const token of ['LS_KEY', 'function gmGet', 'function publicState', '__tzh']) {
        assert.ok(out.includes(token), `生成物丢失了源文件里的 ${token}`);
    }
    assert.ok(Buffer.byteLength(out, 'utf8') > 100000, '体积明显小于预期，可能主体被截断');
});

test('缺元数据头时报错而不是静默产出半个文件', () => {
    assert.throws(() => B.stripHeader('console.log(1)'), /缺少 ==UserScript==/);
    assert.throws(() => B.stripHeader('// ==UserScript==\n// @version 1\n'), /没有闭合/);
});

test('readMeta 抽出 @version / @match / @run-at / @grant', () => {
    const header = [
        '// ==UserScript==',
        '// @version      9.9.9',
        '// @match        https://a.example.com/*',
        '// @match        https://b.example.com/*',
        '// @run-at       document-start',
        '// @grant        GM_getValue',
        '// @grant        GM_setValue',
        '// ==/UserScript=='
    ].join('\n');
    const m = B.readMeta(header);
    assert.equal(m.version, '9.9.9');
    assert.deepEqual(m.match, ['https://a.example.com/*', 'https://b.example.com/*']);
    assert.equal(m.runAt, 'document-start');
    assert.deepEqual(m.grants, ['GM_getValue', 'GM_setValue']);
});

/**
 * 下面几条真正执行垫片。这是本次改动里最容易出静默错误的地方：
 * 读必须是同步的（脚本顶部就在读配置），写必须同步可见 + 异步回传。
 */
function makeSandbox(extra) {
    const sandbox = Object.assign(Object.create(null), extra || {});
    sandbox.window = sandbox;
    sandbox.console = { log() { }, warn() { }, error() { } };
    sandbox.setTimeout = setTimeout;
    return { sandbox, ctx: vm.createContext(sandbox) };
}

test('GM_getValue 同步读到预先烘焙的配置快照', () => {
    const baked = { tzh_cfg_v1: { mute: false, speed: 2 } };
    const { sandbox, ctx } = makeSandbox({ __cphStore: baked });
    vm.runInContext(B.PRELUDE, ctx);
    assert.deepEqual(sandbox.GM_getValue('tzh_cfg_v1', {}), { mute: false, speed: 2 });
    assert.equal(sandbox.GM_getValue('missing', 'dflt'), 'dflt');
    assert.equal(sandbox.GM_getValue('missing'), undefined);
});

test('GM_setValue 同步可见，并异步回传主进程', () => {
    const calls = [];
    const { sandbox, ctx } = makeSandbox({ __cphHost: { store: { set: (k, v) => calls.push([k, v]) } } });
    vm.runInContext(B.PRELUDE, ctx);
    sandbox.GM_setValue('speed', 3);
    assert.equal(sandbox.__cphStore.speed, 3, '读回必须同步');
    assert.deepEqual(calls, [['speed', 3]]);
});

test('桥接断开时写入仍成功，不抛给页面', () => {
    const { sandbox, ctx } = makeSandbox({ __cphHost: { store: { set() { throw new Error('boom'); } } } });
    vm.runInContext(B.PRELUDE, ctx);
    assert.doesNotThrow(() => sandbox.GM_setValue('k', 1));
    assert.equal(sandbox.__cphStore.k, 1);
});

test('GM_registerMenuCommand 是空操作', () => {
    const { sandbox, ctx } = makeSandbox();
    vm.runInContext(B.PRELUDE, ctx);
    assert.doesNotThrow(() => sandbox.GM_registerMenuCommand('x', () => { }));
});

test('GM_xmlhttpRequest 同步返回可 abort 的句柄，成功时回调 onload', async () => {
    const seen = [];
    const { sandbox, ctx } = makeSandbox({
        __cphHost: {
            httpRequest: (req) => { seen.push(req); return Promise.resolve({ status: 200, body: '{"text":"AB12"}' }); }
        }
    });
    vm.runInContext(B.PRELUDE, ctx);

    const loaded = [];
    const handle = sandbox.GM_xmlhttpRequest({
        method: 'POST', url: 'http://127.0.0.1:8000/ocr', headers: { 'Content-Type': 'application/json' },
        data: '{}', timeout: 5000, onload: r => loaded.push(r)
    });
    assert.equal(typeof handle.abort, 'function', '必须在同步阶段就返回句柄');
    await new Promise(r => setTimeout(r, 0));
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].status, 200);
    assert.equal(loaded[0].responseText, '{"text":"AB12"}', '引擎读的是 responseText，不能只给 body');
    assert.equal(seen[0].method, 'POST');
    assert.equal(seen[0].url, 'http://127.0.0.1:8000/ocr');
});

test('GM_xmlhttpRequest 的 abort 之后不再回调', async () => {
    let resolve;
    const { sandbox, ctx } = makeSandbox({
        __cphHost: { httpRequest: () => new Promise(r => { resolve = r; }) }
    });
    vm.runInContext(B.PRELUDE, ctx);
    const loaded = [];
    const handle = sandbox.GM_xmlhttpRequest({ url: 'http://x/', onload: r => loaded.push(r) });
    handle.abort();
    resolve({ status: 200, body: 'late' });
    await new Promise(r => setTimeout(r, 0));
    assert.deepEqual(loaded, [], 'abort 之后不该再触发 onload');
});

test('超时走 ontimeout 而不是 onerror', async () => {
    const { sandbox, ctx } = makeSandbox({
        __cphHost: { httpRequest: () => Promise.reject({ timeoutFlag: true }) }
    });
    vm.runInContext(B.PRELUDE, ctx);
    const hits = [];
    sandbox.GM_xmlhttpRequest({ url: 'http://x/', ontimeout: () => hits.push('timeout'), onerror: () => hits.push('error') });
    await new Promise(r => setTimeout(r, 0));
    assert.deepEqual(hits, ['timeout']);
});

test('没有桥接时 GM_xmlhttpRequest 走 onerror，不静默丢弃', async () => {
    const { sandbox, ctx } = makeSandbox();
    vm.runInContext(B.PRELUDE, ctx);
    const hits = [];
    sandbox.GM_xmlhttpRequest({ url: 'http://x/', onerror: e => hits.push(e) });
    await new Promise(r => setTimeout(r, 0));
    assert.equal(hits.length, 1);
    assert.match(String(hits[0] && hits[0].message), /bridge-unavailable/);
});

test('仓库里的 engine.js 与源码同步（不一致说明有人手改了产物）', () => {
    if (!fs.existsSync(B.OUT)) return;   // 尚未构建时跳过，CI 里由 prestart 保证
    const onDisk = fs.readFileSync(B.OUT, 'utf8');
    assert.equal(onDisk, B.build().out, 'engine.js 与源文件不同步，请重跑 npm run build:engine');
});
