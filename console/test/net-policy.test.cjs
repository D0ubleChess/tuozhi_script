'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const N = require('../src/main/net-policy.js');

const POLICY = {
    suffixes: ['.tuozhikj.com'],
    origins: ['https://api.example-llm.com'],
    allowLoopback: true
};

test('环回地址放行（本地 OCR 服务）', () => {
    for (const u of ['http://127.0.0.1:8000/ocr', 'http://localhost:8000/ocr', 'http://[::1]:8000/ocr']) {
        assert.equal(N.checkRequest(u, POLICY).allowed, true, u);
    }
});

test('指定源放行', () => {
    assert.equal(N.checkRequest('https://api.example-llm.com/v1/chat/completions', POLICY).allowed, true);
    assert.equal(N.checkRequest('https://api.example-llm.com:8443/v1', POLICY).allowed, false, '端口不同即不同源');
    assert.equal(N.checkRequest('http://api.example-llm.com/v1', POLICY).allowed, false, '协议不同即不同源');
});

test('域名后缀放行其子域，但不放行拼接域名', () => {
    assert.equal(N.checkRequest('https://a.tuozhikj.com/user/node', POLICY).allowed, true);
    assert.equal(N.checkRequest('https://tuozhikj.com/x', POLICY).allowed, true, '后缀条目同时放行裸域');
    assert.equal(N.checkRequest('https://evil.test/a.tuozhikj.com/x', POLICY).allowed, false);
    assert.equal(N.checkRequest('https://tuozhikj.com.evil.test/x', POLICY).allowed, false);
});

test('未列出的目标一律拒绝', () => {
    assert.deepEqual(N.checkRequest('https://bank.example/x', POLICY), { allowed: false, reason: 'not-allowed' });
    assert.deepEqual(N.checkRequest('http://192.168.1.1/x', POLICY), { allowed: false, reason: 'not-allowed' });
});

test('非 http(s) 协议拒绝', () => {
    for (const u of ['file:///etc/passwd', 'data:text/html,<script>1</script>', 'ftp://a.com/x', 'ws://a.com/x']) {
        assert.equal(N.checkRequest(u, POLICY).allowed, false, u);
    }
});

test('URL 里带凭据直接拒绝', () => {
    assert.deepEqual(N.checkRequest('http://user:pass@127.0.0.1:8000/ocr', POLICY), { allowed: false, reason: 'credentials-in-url' });
});

test('非法 URL 不抛异常', () => {
    for (const u of ['', null, undefined, 'not a url', '://x']) {
        const r = N.checkRequest(u, POLICY);
        assert.equal(r.allowed, false);
        assert.equal(r.reason, 'bad-url');
    }
});

test('可关闭环回放行', () => {
    assert.equal(N.checkRequest('http://127.0.0.1:8000/ocr', { allowLoopback: false }).allowed, false);
});

test('空策略等于全拒（默认应当是拒绝）', () => {
    assert.equal(N.checkRequest('https://a.tuozhikj.com/x', {}).allowed, false);
    assert.equal(N.checkRequest('https://a.tuozhikj.com/x', undefined).allowed, false);
});

test('从 match 模式推导域名后缀', () => {
    assert.deepEqual(N.suffixesFromPatterns(['https://*.tuozhikj.com/*']), ['.tuozhikj.com']);
    assert.deepEqual(N.suffixesFromPatterns(['https://b.example.edu.cn/*']), ['.example.edu.cn']);
    assert.deepEqual(N.suffixesFromPatterns(['https://*/*', 'http://*/*']), [], '全通配不产生后缀，否则等于放行一切');
});

test('hostAllowed 边界', () => {
    assert.equal(N.hostAllowed('a.b.com', ['.b.com']), true);
    assert.equal(N.hostAllowed('b.com', ['.b.com']), true);
    assert.equal(N.hostAllowed('c.com', ['.b.com']), false);
    assert.equal(N.hostAllowed('', ['.b.com']), false);
    assert.equal(N.hostAllowed('b.com', []), false);
});
