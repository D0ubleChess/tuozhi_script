/**
 * 插件加载与匹配。
 *
 * 只读本地目录，不做远程加载 —— 驱动能读该账号的页面与 Cookie，
 * 远程插件市场等于凭空多一条供应链攻击面。
 *
 * 继承（extends）的关键点：驱动/引擎文件属于**声明它的那个插件**，
 * 不是继承者。所以内部保存的是 { file, dir } 引用，而不是裸文件名 ——
 * 否则子插件会到自己的目录里去找父插件的文件，必然找不到。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { orderPlugins, resolvePlugin, isFallback } = require('./match.js');

class PluginRegistry {
    /** @param {string} pluginsDir 绝对路径 */
    constructor(pluginsDir) {
        this.dir = pluginsDir;
        this.plugins = new Map();       // id -> manifest（已做基础规整）
        this.errors = [];               // 加载期的可见错误，不静默吞
        this.ordered = [];
    }

    load() {
        this.plugins.clear();
        this.errors = [];
        this.ordered = [];
        if (!fs.existsSync(this.dir)) {
            this.errors.push({ id: '(registry)', message: `插件目录不存在：${this.dir}` });
            return this;
        }
        const dirs = fs.readdirSync(this.dir, { withFileTypes: true })
            .filter(d => d.isDirectory()).map(d => d.name).sort();

        for (const dir of dirs) {
            const file = path.join(this.dir, dir, 'manifest.json');
            if (!fs.existsSync(file)) continue;
            let m;
            try { m = JSON.parse(fs.readFileSync(file, 'utf8')); }
            catch (e) { this.errors.push({ id: dir, message: '清单 JSON 解析失败：' + e.message }); continue; }

            const problem = this._basicCheck(m, dir);
            if (problem) { this.errors.push({ id: dir, message: problem }); continue; }
            this.plugins.set(m.id, Object.assign({ _dir: path.join(this.dir, dir) }, m));
        }

        // 继承链解析失败的插件必须**从可用列表里移除**，
        // 否则它会以「没有驱动」的样子留在列表里，用户选到之后什么都不会发生。
        //
        // 分两阶段：先全部判定、再统一删除。边判边删会让环上的第二个插件
        // 报成「父插件不存在」——因为它的父插件刚被前一轮删掉了，诊断信息会误导人。
        const failures = [];
        for (const id of [...this.plugins.keys()]) {
            try {
                const chain = this._resolveChain(id, []);
                const m = this.plugins.get(id);
                m._driverRef = chain.driver;
                m._engineRef = chain.engine;
                m._capabilities = chain.capabilities;
                m._toggles = chain.toggles;
                m._resolvedFrom = chain.lineage;
            } catch (e) {
                failures.push({ id, message: e.message });
            }
        }
        for (const f of failures) {
            this.errors.push(f);
            this.plugins.delete(f.id);
        }

        this.ordered = orderPlugins([...this.plugins.values()]);
        return this;
    }

    _basicCheck(m, dir) {
        if (!m || typeof m !== 'object') return '清单不是对象';
        if (m.apiVersion !== 1) return `不支持的 apiVersion：${m.apiVersion}（本版只认 1）`;
        if (typeof m.id !== 'string' || m.id !== dir) return `id 与目录名不一致：${m.id} vs ${dir}`;
        if (!Array.isArray(m.match) || !m.match.length) return 'match 为空';
        return null;
    }

    /**
     * 递归解析继承链，返回该插件最终用到的文件引用与合并后的能力/开关。
     * @param {string} id
     * @param {string[]} stack 已经过的 id，用于发现环
     */
    _resolveChain(id, stack) {
        const m = this.plugins.get(id);
        if (!m) throw new Error(`extends 指向不存在的插件：${id}`);
        if (stack.includes(id)) throw new Error(`extends 出现循环：${[...stack, id].join(' → ')}`);

        const lineage = [...stack, id];
        const own = {
            driver: typeof m.driver === 'string' && m.driver ? { file: m.driver, dir: m._dir } : null,
            engine: typeof m.engine === 'string' && m.engine ? { file: m.engine, dir: m._dir } : null
        };

        if (!m.extends) {
            return {
                driver: own.driver,
                engine: own.engine,
                capabilities: m.capabilities || {},
                toggles: Array.isArray(m.toggles) ? m.toggles : [],
                lineage
            };
        }

        const parent = this._resolveChain(m.extends, lineage);
        return {
            // 自己声明了就用自己的（文件在自己目录），否则沿用父插件的引用（含父目录）
            driver: own.driver || parent.driver,
            engine: own.engine || parent.engine,
            capabilities: Object.assign({}, parent.capabilities, m.capabilities),
            // toggles 是「全量替换」而不是合并：子插件要么完全沿用，要么整份重写
            toggles: (Array.isArray(m.toggles) && m.toggles.length) ? m.toggles : parent.toggles,
            // 用父级返回的完整链，不要用本层局部变量 —— 否则上层链路会被截断
            lineage: parent.lineage
        };
    }

    list() {
        return this.ordered.map(m => ({
            id: m.id, name: m.name, version: m.version, description: m.description || '',
            match: m.match, capabilities: m._capabilities, toggles: m._toggles,
            isFallback: isFallback(m), hasDriver: !!m._driverRef,
            extends: m.extends || null, resolvedFrom: m._resolvedFrom || null
        }));
    }

    get(id) { return this.plugins.get(id) || null; }

    /** 给定 URL 选插件。返回 resolvePlugin 的结果，外加解析好的文件路径。 */
    resolve(url) {
        const r = resolvePlugin(url, [...this.plugins.values()]);
        if (!r.plugin) return r;
        return Object.assign({}, r, {
            driverPath: r.plugin._driverRef ? path.join(r.plugin._driverRef.dir, r.plugin._driverRef.file) : null,
            enginePath: r.plugin._engineRef ? path.join(r.plugin._engineRef.dir, r.plugin._engineRef.file) : null
        });
    }

    /** 校验路径确实落在插件目录内 —— 清单可以被改写，路径不能逃出根目录。 */
    static assertInside(root, target) {
        const rel = path.relative(root, target);
        return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
    }
}

module.exports = { PluginRegistry };
