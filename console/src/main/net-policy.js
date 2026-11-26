/**
 * 桥接请求的出站策略。
 *
 * 引擎通过 GM_xmlhttpRequest → __cphHost.httpRequest → 主进程发请求。
 * 这条链路绕过了浏览器的同源限制，**所以主进程必须自己把它补回来**，
 * 否则页面里任何一段脚本（包括平台自己的第三方 SDK）都能借这个通道打任意地址。
 *
 * 允许的范围只有两类：
 *   1. 环回地址（本地 OCR 服务）
 *   2. 显式列出的源或域名后缀（该账号所在平台 + 用户配置的模型接口）
 */
'use strict';

const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost', '0.0.0.0']);

/** WHATWG URL 把 IPv6 主机保留成 [::1]，环回判定必须去掉方括号。 */
function bareHost(hostname) {
    const h = String(hostname || '').toLowerCase();
    return h.startsWith('[') && h.endsWith(']') ? h.slice(1, -1) : h;
}

function parseTarget(rawUrl) {
    let u;
    try { u = new URL(String(rawUrl)); } catch (_) { return null; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    u.__host = bareHost(u.hostname);
    return u;
}

/** 后缀条目以 . 开头，表示"该域及其所有子域"；否则要求完全相等。 */
function hostAllowed(hostname, suffixes) {
    const host = String(hostname || '').toLowerCase();
    if (!host) return false;
    for (const raw of suffixes || []) {
        const s = String(raw || '').toLowerCase().trim();
        if (!s) continue;
        if (s.startsWith('.')) { if (host.endsWith(s) || host === s.slice(1)) return true; }
        else if (host === s) return true;
    }
    return false;
}

function originAllowed(u, origins) {
    const target = u.origin;
    for (const raw of origins || []) {
        let o;
        try { o = new URL(String(raw)); } catch (_) { continue; }
        if (o.origin === target) return true;
    }
    return false;
}

/**
 * @param {string} rawUrl
 * @param {{ suffixes?: string[], origins?: string[], allowLoopback?: boolean }} policy
 * @returns {{ allowed: boolean, reason: string }}
 */
function checkRequest(rawUrl, policy) {
    const p = policy || {};
    const u = parseTarget(rawUrl);
    if (!u) return { allowed: false, reason: 'bad-url' };
    if (u.username || u.password) return { allowed: false, reason: 'credentials-in-url' };
    if (p.allowLoopback !== false && LOOPBACK.has(u.__host)) return { allowed: true, reason: 'loopback' };
    if (originAllowed(u, p.origins)) return { allowed: true, reason: 'origin' };
    if (hostAllowed(u.__host, p.suffixes)) return { allowed: true, reason: 'suffix' };
    return { allowed: false, reason: 'not-allowed' };
}

/**
 * 从 match 模式里抽出域名后缀，供出站策略直接使用。
 *
 * 关键取舍：主机部分去掉 * 之后如果没有点（例如全通配 https://*\/\* ），**什么都不产出**。
 * 否则 https://* 会被推成"放行名为 x 的主机"，而 http://* 这类模式一旦被误转成
 * 通用后缀，等于把桥接通道打开到任何地址。
 */
function suffixesFromPatterns(patterns) {
    const out = new Set();
    for (const p of patterns || []) {
        const s = String(p || '').trim();
        const sep = s.indexOf('://');
        if (sep < 0) continue;
        const hostPattern = s.slice(sep + 3).split('/')[0];
        if (!hostPattern) continue;
        const literal = hostPattern.replace(/\*/g, '');
        if (!literal.includes('.')) continue;          // 通配到只剩单标签，视为无约束，跳过
        const host = hostPattern.replace(/\*/g, 'x').toLowerCase();
        const parts = host.split('.');
        out.add(parts.length >= 3 ? '.' + parts.slice(1).join('.') : host);
    }
    return [...out];
}

module.exports = { checkRequest, suffixesFromPatterns, hostAllowed, LOOPBACK };
