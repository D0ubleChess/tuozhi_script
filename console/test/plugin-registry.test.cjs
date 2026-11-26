'use strict';
/**
 * 插件继承（extends）的回归测试。
 *
 * 这里守的是一个已经踩过的坑：子插件只继承「文件名」，却到自己的目录去找文件，
 * 结果必然 ENOENT。继承来的驱动必须带着**声明它的那个插件**的目录。
 */
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { PluginRegistry } = require('../src/main/plugin-registry.js');

/** 建一个临时插件根目录，返回 { root, write, cleanup }。 */
function tempRoot() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cph-plugins-'));
    return {
        root,
        write(id, manifest, files = {}) {
            const dir = path.join(root, id);
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
            for (const [name, body] of Object.entries(files)) {
                fs.writeFileSync(path.join(dir, name), body, 'utf8');
            }
        },
        cleanup() { fs.rmSync(root, { recursive: true, force: true }); }
    };
}

const FALLBACK = {
    apiVersion: 1, id: 'generic-video', name: '通用', version: '1.0.0',
    match: ['https://*/*', 'http://*/*'], driver: null
};

test('子插件继承父插件的驱动，路径必须指向父插件目录', () => {
    const t = tempRoot();
    try {
        t.write('parent-plugin', {
            apiVersion: 1, id: 'parent-plugin', name: '父', version: '1.0.0',
            match: ['https://*.parent.example/*'], driver: 'driver.js', engine: 'engine.js'
        }, { 'driver.js': '/* parent driver */', 'engine.js': '/* parent engine */' });
        t.write('child-plugin', {
            apiVersion: 1, id: 'child-plugin', name: '子', version: '1.0.0',
            match: ['https://*.child.example/*'], extends: 'parent-plugin'
        });
        t.write('generic-video', FALLBACK);

        const reg = new PluginRegistry(t.root).load();
        assert.deepEqual(reg.errors, [], JSON.stringify(reg.errors));

        const child = reg.get('child-plugin');
        assert.ok(child, '子插件应被加载');
        assert.equal(child._driverRef.file, 'driver.js');
        assert.equal(child._driverRef.dir, path.join(t.root, 'parent-plugin'), '驱动目录必须是父插件的');
        assert.equal(child._engineRef.dir, path.join(t.root, 'parent-plugin'));

        // resolve() 也要给出可用的绝对路径
        const r = reg.resolve('https://a.child.example/x');
        assert.equal(r.plugin.id, 'child-plugin');
        assert.equal(r.driverPath, path.join(t.root, 'parent-plugin', 'driver.js'));
        assert.ok(fs.existsSync(r.driverPath), '解析出的驱动路径必须真实存在');
    } finally { t.cleanup(); }
});

test('子插件自己声明 driver 时用自己的目录', () => {
    const t = tempRoot();
    try {
        t.write('parent-plugin', {
            apiVersion: 1, id: 'parent-plugin', name: '父', version: '1.0.0',
            match: ['https://*.parent.example/*'], driver: 'driver.js'
        }, { 'driver.js': '/* parent */' });
        t.write('child-plugin', {
            apiVersion: 1, id: 'child-plugin', name: '子', version: '1.0.0',
            match: ['https://*.child.example/*'], extends: 'parent-plugin', driver: 'own.js'
        }, { 'own.js': '/* own */' });
        t.write('generic-video', FALLBACK);

        const reg = new PluginRegistry(t.root).load();
        const child = reg.get('child-plugin');
        assert.equal(child._driverRef.dir, path.join(t.root, 'child-plugin'));
        assert.equal(child._driverRef.file, 'own.js');
    } finally { t.cleanup(); }
});

test('capabilities 合并，toggles 默认继承、显式声明则整份替换', () => {
    const t = tempRoot();
    try {
        t.write('parent-plugin', {
            apiVersion: 1, id: 'parent-plugin', name: '父', version: '1.0.0',
            match: ['https://*.parent.example/*'], driver: 'driver.js',
            capabilities: { autoPlay: true, autoNext: true, captcha: ['image'] },
            toggles: [{ key: 'a', type: 'boolean', label: 'A', default: true }]
        }, { 'driver.js': '/* p */' });
        t.write('inherit-all', {
            apiVersion: 1, id: 'inherit-all', name: '全继承', version: '1.0.0',
            match: ['https://*.x.example/*'], extends: 'parent-plugin'
        });
        t.write('override', {
            apiVersion: 1, id: 'override', name: '覆盖', version: '1.0.0',
            match: ['https://*.y.example/*'], extends: 'parent-plugin',
            capabilities: { autoNext: false },
            toggles: [{ key: 'b', type: 'number', label: 'B', default: 1, minimum: 0, maximum: 5 }]
        });
        t.write('generic-video', FALLBACK);

        const reg = new PluginRegistry(t.root).load();
        const all = reg.get('inherit-all');
        assert.equal(all._capabilities.autoPlay, true, '未覆盖的能力位应继承');
        assert.deepEqual(all._toggles.map(x => x.key), ['a']);

        const ov = reg.get('override');
        assert.equal(ov._capabilities.autoPlay, true, '未覆盖的能力位仍继承');
        assert.equal(ov._capabilities.autoNext, false, '显式声明的能力位覆盖父级');
        assert.deepEqual(ov._toggles.map(x => x.key), ['b'], 'toggles 是整份替换而不是合并');
    } finally { t.cleanup(); }
});

test('extends 指向不存在的插件：该插件被移除并报错，不能悄悄留在列表里', () => {
    const t = tempRoot();
    try {
        t.write('orphan', {
            apiVersion: 1, id: 'orphan', name: '孤儿', version: '1.0.0',
            match: ['https://*.orphan.example/*'], extends: 'does-not-exist'
        });
        t.write('generic-video', FALLBACK);

        const reg = new PluginRegistry(t.root).load();
        assert.equal(reg.get('orphan'), null, '解析不出驱动的插件不该可选');
        assert.equal(reg.list().some(p => p.id === 'orphan'), false);
        assert.ok(reg.errors.some(e => e.id === 'orphan' && /不存在/.test(e.message)), JSON.stringify(reg.errors));
    } finally { t.cleanup(); }
});

test('extends 成环：两个插件都被移除并明确报出循环链', () => {
    const t = tempRoot();
    try {
        t.write('a-plugin', {
            apiVersion: 1, id: 'a-plugin', name: 'A', version: '1.0.0',
            match: ['https://*.a.example/*'], extends: 'b-plugin'
        });
        t.write('b-plugin', {
            apiVersion: 1, id: 'b-plugin', name: 'B', version: '1.0.0',
            match: ['https://*.b.example/*'], extends: 'a-plugin'
        });
        t.write('generic-video', FALLBACK);

        const reg = new PluginRegistry(t.root).load();
        assert.equal(reg.get('a-plugin'), null);
        assert.equal(reg.get('b-plugin'), null);
        const cycleErrors = reg.errors.filter(e => /循环/.test(e.message));
        assert.equal(cycleErrors.length, 2, JSON.stringify(reg.errors));
        assert.match(cycleErrors[0].message, /→/, '错误里要能看出成环路径');
    } finally { t.cleanup(); }
});

test('extends 自己：拒绝并移除', () => {
    const t = tempRoot();
    try {
        t.write('selfish', {
            apiVersion: 1, id: 'selfish', name: '自恋', version: '1.0.0',
            match: ['https://*.s.example/*'], extends: 'selfish'
        });
        t.write('generic-video', FALLBACK);
        const reg = new PluginRegistry(t.root).load();
        assert.equal(reg.get('selfish'), null);
        assert.ok(reg.errors.some(e => /循环/.test(e.message)));
    } finally { t.cleanup(); }
});

test('三层继承也能正确找到最上层声明的驱动', () => {
    const t = tempRoot();
    try {
        t.write('l1', {
            apiVersion: 1, id: 'l1', name: 'L1', version: '1.0.0',
            match: ['https://*.l1.example/*'], driver: 'd.js'
        }, { 'd.js': '/* l1 */' });
        t.write('l2', {
            apiVersion: 1, id: 'l2', name: 'L2', version: '1.0.0',
            match: ['https://*.l2.example/*'], extends: 'l1'
        });
        t.write('l3', {
            apiVersion: 1, id: 'l3', name: 'L3', version: '1.0.0',
            match: ['https://*.l3.example/*'], extends: 'l2'
        });
        t.write('generic-video', FALLBACK);

        const reg = new PluginRegistry(t.root).load();
        assert.deepEqual(reg.errors, []);
        assert.equal(reg.get('l3')._driverRef.dir, path.join(t.root, 'l1'));
        assert.deepEqual(reg.get('l3')._resolvedFrom, ['l3', 'l2', 'l1']);
    } finally { t.cleanup(); }
});

test('断言路径逃逸会被挡下', () => {
    assert.equal(PluginRegistry.assertInside('/a/b', '/a/b/c.js'), true);
    assert.equal(PluginRegistry.assertInside('/a/b', '/a/b/../c.js'), false);
    assert.equal(PluginRegistry.assertInside('/a/b', '/etc/passwd'), false);
    assert.equal(PluginRegistry.assertInside('/a/b', '/a/b'), false, '同级目录本身不算"内部文件"');
});

test('真实插件目录：星瀚插件继承拓知的驱动且路径可达', () => {
    const realRoot = path.join(__dirname, '..', 'plugins');
    const reg = new PluginRegistry(realRoot).load();
    assert.deepEqual(reg.errors, [], JSON.stringify(reg.errors));
    const x = reg.get('xinghan-course');
    assert.ok(x, '星瀚插件应被加载');
    assert.equal(x._driverRef.dir, path.join(realRoot, 'tuozhi-tuozhikj'), '必须共用拓知目录下的驱动');
    assert.ok(fs.existsSync(path.join(x._driverRef.dir, x._driverRef.file)));
    assert.equal(x._toggles.length, 19, '19 个开关应整套继承');
    assert.equal(x._capabilities.autoNext, true);
});
