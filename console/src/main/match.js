/**
 * URL ↔ 插件匹配。纯函数，不 require electron —— 这样它能被 `node --test` 直接覆盖，
 * 也让清单校验工具（console/tools/validate-plugins.cjs）复用同一套匹配语义。
 *
 * 语义只有两条，必须记牢：
 *   1. `*` 不跨 `/`。host 里的 * 只匹配一段主机名，path 里的 * 只匹配一段路径。
 *   2. 以 `/*` 结尾的模式允许空路径（`https://a.com` 和 `https://a.com/x` 都算命中）。
 */
'use strict';

/** 把一条 match 模式编译成正则。非法模式会抛错，调用方负责转成可见错误。 */
function matchToRegExp(pattern) {
    if (typeof pattern !== 'string' || !pattern.trim()) throw new Error('match 模式为空');
    let p = pattern.trim();
    // 尾部 /* 单独处理：允许路径为空，否则 https://a.com 会被判不命中
    const anyPath = p.endsWith('/*');
    if (anyPath) p = p.slice(0, -2);
    const escaped = p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*');
    return new RegExp('^' + escaped + (anyPath ? '(?:/.*)?' : '') + '/?$');
}

/** 该 URL 是否命中任意一条模式。非法模式跳过而不是整条崩掉。 */
function matchUrl(url, patterns) {
    if (typeof url !== 'string' || !url) return false;
    for (const p of patterns || []) {
        try { if (matchToRegExp(p).test(url)) return true; } catch (_) { /* 忽略非法模式 */ }
    }
    return false;
}

/**
 * 模式的"具体度"：字面字符越多越具体。
 * 用来在多个插件同时命中时挑最贴合的那个，而不是依赖目录读取顺序。
 */
function patternSpecificity(pattern) {
    let n = 0;
    for (const ch of String(pattern)) if (ch !== '*') n++;
    return n;
}

function bestSpecificity(patterns) {
    let best = -1;
    for (const p of patterns || []) {
        try { matchToRegExp(p); } catch (_) { continue; }
        const s = patternSpecificity(p);
        if (s > best) best = s;
    }
    return best;
}

/** 兜底档：driver 为 null 且 match 覆盖全部 http(s)。 */
function isFallback(manifest) {
    return !!manifest && !manifest.driver && !manifest.extends
        && Array.isArray(manifest.match)
        && manifest.match.includes('https://*/*') && manifest.match.includes('http://*/*');
}

/** 排序：具体插件在前，兜底永远最后。同分按 id 字典序，保证结果跨机器一致。 */
function orderPlugins(plugins) {
    return [...(plugins || [])].sort((a, b) => {
        const fa = isFallback(a) ? 1 : 0;
        const fb = isFallback(b) ? 1 : 0;
        if (fa !== fb) return fa - fb;
        const sa = bestSpecificity(a.match);
        const sb = bestSpecificity(b.match);
        if (sa !== sb) return sb - sa;
        return String(a.id).localeCompare(String(b.id));
    });
}

/**
 * 给定 URL，挑出该用哪个插件。
 * @returns {{ plugin, reason, specificity } | { plugin: null, reason, specificity: -1 }}
 */
function resolvePlugin(url, plugins) {
    const ordered = orderPlugins(plugins);
    let winner = null;
    let winnerScore = -1;
    for (const m of ordered) {
        if (isFallback(m)) continue;              // 兜底不参与竞争，只在没人命中时接手
        if (!matchUrl(url, m.match)) continue;
        const score = bestSpecificity(m.match);
        if (score > winnerScore) { winner = m; winnerScore = score; }
    }
    if (winner) return { plugin: winner, reason: 'matched', specificity: winnerScore };

    const fallback = ordered.find(isFallback);
    if (fallback) return { plugin: fallback, reason: 'fallback', specificity: 0 };
    return { plugin: null, reason: 'no-plugin', specificity: -1 };
}

module.exports = { matchToRegExp, matchUrl, patternSpecificity, bestSpecificity, isFallback, orderPlugins, resolvePlugin };
