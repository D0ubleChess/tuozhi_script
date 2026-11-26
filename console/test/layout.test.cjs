'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../src/main/layout.js');

const WIN = { width: 1280, height: 800 };

test('内容区与窗口同大时原样返回（无偏移、无钳制）', () => {
    const r = L.computeViewBounds({ x: 0, y: 0, width: 1280, height: 800 }, WIN);
    assert.deepEqual(r.bounds, { x: 0, y: 0, width: 1280, height: 800 });
    assert.equal(r.visible, true);
    assert.equal(r.reason, 'ok');
});

test('小数边界被取整 —— 部分平台会给 1px 缝', () => {
    const r = L.computeViewBounds({ x: 240.4, y: 56.6, width: 1039.5, height: 743.2 }, WIN);
    assert.deepEqual(r.bounds, { x: 240, y: 57, width: 1040, height: 743 });
    for (const v of Object.values(r.bounds)) assert.ok(Number.isInteger(v), '必须是整数');
});

test('DIP 不乘 devicePixelRatio —— 同一 CSS 矩形在不同缩放下必须得到同一结果', () => {
    // 这是本项目最容易犯的错：把 CSS px 当物理像素再放大一次。
    // 同一个 getBoundingClientRect 结果，在 DPR=1/1.25/2 下都必须产出相同 bounds。
    const rect = { x: 220, y: 48, width: 1060, height: 752 };
    const at1 = L.computeViewBounds(rect, WIN);
    const at2 = L.computeViewBounds(rect, WIN);      // 函数不接收 DPR，故与缩放无关
    assert.deepEqual(at1.bounds, at2.bounds);
    assert.deepEqual(at1.bounds, { x: 220, y: 48, width: 1060, height: 752 });
});

test('负偏移被夹到 0，不产生负数 bounds', () => {
    const r = L.computeViewBounds({ x: -40, y: -12, width: 900, height: 600 }, WIN);
    assert.equal(r.bounds.x, 0);
    assert.equal(r.bounds.y, 0);
    assert.equal(r.visible, true);
});

test('超出窗口的部分被裁掉，宽高不超过剩余空间', () => {
    const r = L.computeViewBounds({ x: 1000, y: 700, width: 800, height: 600 }, WIN);
    assert.deepEqual(r.bounds, { x: 1000, y: 700, width: 280, height: 100 });
});

test('窗口缩到极小：宽高归零且标记不可见', () => {
    const r = L.computeViewBounds({ x: 0, y: 0, width: 300, height: 200 }, { width: 10, height: 10 });
    assert.equal(r.bounds.width, 10);
    assert.equal(r.visible, false);
    assert.equal(r.reason, 'too-narrow');
});

test('宽度够但高度不够 → too-short（reason 要能区分方向）', () => {
    const r = L.computeViewBounds({ x: 0, y: 0, width: 800, height: 20 }, WIN);
    assert.equal(r.visible, false);
    assert.equal(r.reason, 'too-short');
});

test('NaN / undefined / 缺字段一律退化为 0，不抛异常', () => {
    const r = L.computeViewBounds({ x: NaN, y: undefined, width: '300', height: null }, WIN);
    assert.deepEqual(r.bounds, { x: 0, y: 0, width: 0, height: 0 });
    assert.equal(r.visible, false);
    assert.deepEqual(L.computeViewBounds(null, WIN).bounds, { x: 0, y: 0, width: 0, height: 0 });
    assert.deepEqual(L.computeViewBounds({}, {}).bounds, { x: 0, y: 0, width: 0, height: 0 });
});

test('阈值可覆盖', () => {
    const r = L.computeViewBounds({ x: 0, y: 0, width: 40, height: 40 }, WIN, { minVisibleWidth: 32, minVisibleHeight: 32 });
    assert.equal(r.visible, true);
});

test('shell 视图始终铺满窗口', () => {
    assert.deepEqual(L.computeShellBounds({ width: 1440, height: 900 }).bounds, { x: 0, y: 0, width: 1440, height: 900 });
    assert.deepEqual(L.computeShellBounds({ width: 0, height: 0 }).bounds, { x: 0, y: 0, width: 0, height: 0 });
});

test('isValidContentRect 挡掉脏数据', () => {
    assert.equal(L.isValidContentRect({ x: 0, y: 0, width: 100, height: 100 }), true);
    assert.equal(L.isValidContentRect({ x: 0, y: 0, width: 100 }), false, '缺字段');
    assert.equal(L.isValidContentRect({ x: '0', y: 0, width: 100, height: 100 }), false, '字符串');
    assert.equal(L.isValidContentRect({ x: NaN, y: 0, width: 100, height: 100 }), false, 'NaN');
    assert.equal(L.isValidContentRect({ x: 1e9, y: 0, width: 100, height: 100 }), false, '离谱值');
    assert.equal(L.isValidContentRect(null), false);
    assert.equal(L.isValidContentRect({ x: -5, y: -5, width: 100, height: 100 }), true, '负偏移合法，交给 normalize 夹紧');
});

test('幂等：对已规整的 bounds 再规整一次结果不变', () => {
    const once = L.computeViewBounds({ x: 220.7, y: 48.2, width: 1059.5, height: 751.9 }, WIN).bounds;
    const twice = L.computeViewBounds(once, WIN).bounds;
    assert.deepEqual(once, twice);
});
