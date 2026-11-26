#!/usr/bin/env node
/**
 * 插件清单校验（零依赖）。
 *
 * 为什么不用 ajv：这条校验要能在 CI 的三平台里直接 node 跑，不引入额外依赖，
 * 而 manifest 的结构简单到不值得为此装一个 JSON Schema 引擎。
 * manifest.schema.json 是给人读的契约文档，本文件是机器执行的那一份 ——
 * 两者冲突时以本文件为准，并同步修正 schema。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PLUGINS = path.join(ROOT, 'plugins');
const API_VERSION = 1;

const TOGGLE_TYPES = new Set(['boolean', 'number', 'string', 'enum', 'secret']);
const CAPS = new Set(['image', 'click', 'slider']);
const RISKS = new Set(['none', 'low', 'high']);
const ID_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;
const KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,47}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+$/;

const errors = [];
const warnings = [];
const err = (where, msg) => errors.push(`${where}: ${msg}`);
const warn = (where, msg) => warnings.push(`${where}: ${msg}`);

function readJson(file, where) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
        err(where, `无法解析 JSON — ${e.message}`);
        return null;
    }
}

/** 匹配语义与主进程共用同一份实现，避免校验通过但运行时匹配不上。
 *  这条不是洁癖：两处各写一遍正则，改了其中一处就会让清单"看着合规、跑起来不命中"。 */
const { matchToRegExp, isFallback } = require('../src/main/match.js');

function validateManifest(m, where) {
    if (!m || typeof m !== 'object' || Array.isArray(m)) { err(where, '清单必须是对象'); return null; }

    if (m.apiVersion !== API_VERSION) err(where, `apiVersion 必须是 ${API_VERSION}，实际 ${JSON.stringify(m.apiVersion)}`);
    if (!ID_RE.test(String(m.id || ''))) err(where, `id 不合法：${JSON.stringify(m.id)}`);
    if (!String(m.name || '').trim()) err(where, 'name 不能为空');
    if (!SEMVER_RE.test(String(m.version || ''))) err(where, `version 必须是 x.y.z，实际 ${JSON.stringify(m.version)}`);
    if (m.description !== undefined && String(m.description).length > 280) err(where, 'description 超过 280 字符');

    if (!Array.isArray(m.match) || m.match.length === 0) {
        err(where, 'match 必须是非空数组');
    } else {
        for (const p of m.match) {
            if (typeof p !== 'string' || !p.trim()) { err(where, 'match 中存在空模式'); continue; }
            if (!/^https?:\/\//.test(p)) err(where, `match 模式必须以 http(s):// 开头：${p}`);
            if (/\/\*$/.test(p) === false && !p.endsWith('/')) warn(where, `match 模式建议以 /* 或 / 结尾：${p}`);
        }
    }

    // driver：null 表示通用档；否则必须是插件目录内的 .js
    if (m.driver !== null && m.driver !== undefined) {
        if (typeof m.driver !== 'string' || !m.driver.endsWith('.js')) {
            err(where, 'driver 必须是 .js 文件名或 null');
        } else if (m.driver.includes('/') || m.driver.includes('\\') || m.driver === '..') {
            err(where, 'driver 不得包含路径分隔符（必须与本清单同目录）');
        } else if (!fs.existsSync(path.join(PLUGINS, m.id, m.driver))) {
            err(where, `driver 指向的文件不存在：plugins/${m.id}/${m.driver}`);
        }
    }

    if (m.extends !== null && m.extends !== undefined && !ID_RE.test(String(m.extends))) {
        err(where, `extends 不合法：${JSON.stringify(m.extends)}`);
    }
    if (m.extends && m.driver) err(where, 'extends 与 driver 不能同时声明（继承已包含驱动）');

    // engine：构建产物，不要求已生成；但命名必须合法且不得逃出插件目录
    if (m.engine !== null && m.engine !== undefined) {
        if (typeof m.engine !== 'string' || !m.engine.endsWith('.js')) {
            err(where, 'engine 必须是 .js 文件名或 null');
        } else if (m.engine.includes('/') || m.engine.includes('\\') || m.engine === '..') {
            err(where, 'engine 不得包含路径分隔符');
        } else if (m.engine === m.driver) {
            err(where, 'engine 与 driver 不能是同一个文件');
        } else if (!fs.existsSync(path.join(PLUGINS, m.id, m.engine))) {
            warn(where, `engine 尚未生成：plugins/${m.id}/${m.engine}（需先跑 npm run build:engine）`);
        }
        if (!m.driver) err(where, '声明了 engine 就必须同时声明 driver 作为适配层');
    }

    if (m.capabilities !== undefined) {
        const c = m.capabilities;
        if (typeof c !== 'object' || c === null || Array.isArray(c)) {
            err(where, 'capabilities 必须是对象');
        } else {
            const known = new Set(['autoPlay', 'autoNext', 'progressReport', 'autoLogin', 'captcha', 'courseDiscovery']);
            for (const k of Object.keys(c)) {
                if (!known.has(k)) err(where, `capabilities 未知键：${k}`);
            }
            for (const k of ['autoPlay', 'autoNext', 'progressReport', 'autoLogin', 'courseDiscovery']) {
                if (c[k] !== undefined && typeof c[k] !== 'boolean') err(where, `capabilities.${k} 必须是布尔`);
            }
            if (c.captcha !== undefined) {
                if (!Array.isArray(c.captcha)) err(where, 'capabilities.captcha 必须是数组');
                else for (const v of c.captcha) if (!CAPS.has(v)) err(where, `capabilities.captcha 未知值：${v}`);
            }
        }
    }

    const seen = new Set();
    if (m.toggles !== undefined) {
        if (!Array.isArray(m.toggles)) { err(where, 'toggles 必须是数组'); return m; }
        for (const [i, t] of m.toggles.entries()) {
            const at = `${where} toggles[${i}]`;
            if (!t || typeof t !== 'object') { err(at, '必须是对象'); continue; }
            if (!KEY_RE.test(String(t.key || ''))) err(at, `key 不合法：${JSON.stringify(t.key)}`);
            else if (seen.has(t.key)) err(at, `key 重复：${t.key}`);
            else seen.add(t.key);

            if (!TOGGLE_TYPES.has(t.type)) err(at, `type 必须是 ${[...TOGGLE_TYPES].join('|')}`);
            if (!String(t.label || '').trim()) err(at, 'label 不能为空');
            else if (String(t.label).length > 40) err(at, 'label 超过 40 字符');
            if (t.help !== undefined && String(t.help).length > 200) err(at, 'help 超过 200 字符');
            if (t.risk !== undefined && !RISKS.has(t.risk)) err(at, `risk 必须是 ${[...RISKS].join('|')}`);
            if (t.group !== undefined && String(t.group).length > 24) err(at, 'group 超过 24 字符');

            if (t.type === 'enum') {
                if (!Array.isArray(t.options) || t.options.length === 0) err(at, 'type=enum 必须提供 options');
                else {
                    for (const o of t.options) {
                        if (!o || typeof o !== 'object') err(at, 'options 项必须是对象');
                        else if (o.value === undefined || !String(o.label || '').trim()) err(at, 'options 项需要 value 与 label');
                    }
                    if (t.default !== undefined && !t.options.some(o => o && o.value === t.default)) {
                        err(at, `default=${JSON.stringify(t.default)} 不在 options 里`);
                    }
                }
            }

            if (t.type === 'number') {
                if (typeof t.default !== 'number') err(at, 'type=number 的 default 必须是数字');
                if (typeof t.minimum !== 'number' || typeof t.maximum !== 'number') err(at, 'type=number 必须给 minimum 与 maximum');
                else {
                    if (t.minimum > t.maximum) err(at, 'minimum 大于 maximum');
                    if (typeof t.default === 'number' && (t.default < t.minimum || t.default > t.maximum)) {
                        err(at, `default=${t.default} 超出 [${t.minimum}, ${t.maximum}]`);
                    }
                }
                if (t.step !== undefined && !(typeof t.step === 'number' && t.step > 0)) err(at, 'step 必须是正数');
            }

            if (t.type === 'secret' && t.secret !== true) warn(at, 'type=secret 建议同时写 secret:true，便于渲染层统一处理');
            if (t.type === 'boolean' && typeof t.default !== 'boolean') err(at, 'type=boolean 的 default 必须是布尔');
        }
    }
    return m;
}

function main() {
    if (!fs.existsSync(PLUGINS)) {
        console.error(`找不到插件目录：${PLUGINS}`);
        process.exit(1);
    }
    const dirs = fs.readdirSync(PLUGINS, { withFileTypes: true })
        .filter(d => d.isDirectory())
        .map(d => d.name)
        .sort();

    if (dirs.length === 0) err('plugins', '没有任何插件');

    const manifests = new Map();
    for (const dir of dirs) {
        const where = `plugins/${dir}`;
        const file = path.join(PLUGINS, dir, 'manifest.json');
        if (!fs.existsSync(file)) { err(where, '缺少 manifest.json'); continue; }
        const m = readJson(file, where);
        if (!m) continue;
        if (m.id !== dir) err(where, `id (${m.id}) 必须与目录名一致`);
        const v = validateManifest(m, where);
        if (v) manifests.set(v.id, v);
    }

    // 交叉校验：extends 必须指向存在且非自身的插件，且链路不能成环。
    // 这里要与 src/main/plugin-registry.js 的解析结果一致 —— 校验通过但运行时加载失败，
    // 是最难排查的一类不一致。
    const resolveChain = (id, stack = []) => {
        const m = manifests.get(id);
        if (!m) throw new Error(`extends 指向不存在的插件：${id}`);
        if (stack.includes(id)) throw new Error(`extends 出现循环：${[...stack, id].join(' → ')}`);
        const lineage = [...stack, id];
        if (!m.extends) {
            return { driver: m.driver || null, toggles: m.toggles || [], lineage };
        }
        const parent = resolveChain(m.extends, lineage);
        return {
            driver: m.driver || parent.driver,
            toggles: (Array.isArray(m.toggles) && m.toggles.length) ? m.toggles : parent.toggles,
            lineage: parent.lineage
        };
    };
    for (const [id, m] of manifests) {
        if (!m.extends) continue;
        try {
            const chain = resolveChain(id);
            m._resolvedToggles = chain.toggles;
            if (!chain.driver) warn(`plugins/${id}`, `继承链上没有驱动（${chain.lineage.join(' → ')}），拿不到自动化能力`);
        } catch (e) {
            err(`plugins/${id}`, e.message);
        }
    }

    const fallbacks = [...manifests.values()].filter(isFallback);
    if (fallbacks.length === 0) err('plugins', '缺少兜底插件（driver 为 null 且 match 覆盖全部 http(s)）');
    else if (fallbacks.length > 1) err('plugins', `兜底插件必须唯一，实际 ${fallbacks.length} 个：${fallbacks.map(m => m.id).join(', ')}`);

    // match 模式必须能编译
    for (const [id, m] of manifests) {
        for (const p of (m.match || [])) {
            try { matchToRegExp(p); } catch (e) { err(`plugins/${id}`, `match 无法编译为匹配规则：${p}`); }
        }
    }

    const total = manifests.size;
    for (const w of warnings) console.warn(`  warn  ${w}`);
    if (errors.length) {
        for (const e of errors) console.error(`  error ${e}`);
        console.error(`\n插件校验失败：${errors.length} 项错误 / ${total} 个插件`);
        process.exit(1);
    }
    console.log(`插件校验通过：${total} 个插件，${warnings.length} 项提示`);
    for (const [id, m] of manifests) {
        const tier = m.driver ? '引擎型' : (m.extends ? '实例型' : '通用档');
        const toggleCount = (m._resolvedToggles || m.toggles || []).length;
        const inherited = m.extends ? `  ← ${m.extends}` : '';
        console.log(`  ${id.padEnd(24)} ${tier.padEnd(4)} v${m.version}  match=${m.match.length}  toggles=${toggleCount}${inherited}`);
    }
}

main();
