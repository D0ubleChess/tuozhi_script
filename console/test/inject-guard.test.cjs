'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { buildGuard, wrapGuard } = require('../src/main/injector.js');

const TZH = ['https://*.tuozhikj.com/*'];

/** 在假的浏览器环境里跑一段注入源，返回它有没有真的执行到主体。 */
function run(source, href, extra) {
    const sandbox = Object.assign({ location: { href }, console: { error() { } } }, extra || {});
    sandbox.window = sandbox;
    const ctx = vm.createContext(sandbox);
    vm.runInContext(source, ctx);
    return sandbox;
}

test('URL 命中时才执行主体', () => {
    const body = 'window.__ran = true;';
    const src = wrapGuard(body, TZH);
    assert.equal(run(src, 'https://abc.tuozhikj.com/user/node').__ran, true);
    assert.equal(run(src, 'https://abc.tuozhikj.com/user/study_record?courseId=1').__ran, true);
});

test('URL 不命中时主体完全不执行 —— 这是防"跳走之后还在别的站点上跑"的那道闸', () => {
    const body = 'window.__ran = true;';
    const src = wrapGuard(body, TZH);
    for (const href of [
        'https://bank.example.com/login',
        'https://tuozhikj.com.evil.test/x',
        'https://evil.test/a.tuozhikj.com/x',
        'about:blank'
    ]) {
        assert.notEqual(run(src, href).__ran, true, href + ' 不该执行');
    }
});

test('主体抛异常不会逃出去，也不会影响宿主页面', () => {
    const src = wrapGuard('throw new Error("boom");', TZH);
    assert.doesNotThrow(() => run(src, 'https://a.tuozhikj.com/x'));
});

test('主体抛异常时会打一条带前缀的 error，便于排障', () => {
    const seen = [];
    const src = wrapGuard('throw new Error("boom");', TZH);
    run(src, 'https://a.tuozhikj.com/x', { console: { error: (...a) => seen.push(a.join(' ')) } });
    assert.equal(seen.length, 1);
    assert.match(seen[0], /\[console\] 注入脚本异常/);
    assert.match(seen[0], /boom/);
});

test('多组模式：任一命中即可执行', () => {
    const src = wrapGuard('window.__ran = true;', ['https://*.tuozhikj.com/*', 'https://b.example.edu.cn/*']);
    assert.equal(run(src, 'https://a.tuozhikj.com/x').__ran, true);
    assert.equal(run(src, 'https://b.example.edu.cn/course/1').__ran, true);
    assert.notEqual(run(src, 'https://c.example.edu.cn/x').__ran, true);
});

test('空模式或非法模式：不放行任何页面（默认拒绝）', () => {
    const src = wrapGuard('window.__ran = true;', []);
    assert.notEqual(run(src, 'https://a.tuozhikj.com/x').__ran, true);
    const bad = wrapGuard('window.__ran = true;', ['', null, 42]);
    assert.notEqual(run(bad, 'https://a.tuozhikj.com/x').__ran, true);
});

test('守卫里的正则与主进程 match.js 同源，不是另写一套', () => {
    // 直接对拍：matchToRegExp 的 source 应该出现在生成的守卫里
    const { matchToRegExp } = require('../src/main/match.js');
    const expected = matchToRegExp(TZH[0]).source;
    assert.ok(buildGuard(TZH).includes(JSON.stringify([expected])), '守卫应内嵌同一份正则源码');
});

test('守卫里不会出现未经转义的模式原文', () => {
    const guard = buildGuard(['https://a.com/x?y=1']);
    assert.equal(guard.includes('a.com/x?y=1'), false, '问号必须被转义后再落地');
});
