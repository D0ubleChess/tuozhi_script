/**
 * 视图边界计算。纯函数，不 require electron。
 *
 * 单位约定（这是本节唯一重要的事）：
 *   Electron `view.setBounds()` 收的是 **DIP**；
 *   渲染进程 `el.getBoundingClientRect()` 返回的 CSS px 在 Electron 里**就等于 DIP**。
 *
 * 所以两端本来就同一量纲，**不要再乘 devicePixelRatio**。乘一次就等于放大两次，
 * 这是内嵌视图错位最常见的成因，且在 100% 缩放的机器上永远复现不出来
 * —— 只在 Windows 125%/150% 或 mac Retina 上炸。
 *
 * 真正要处理的是另外三件事：
 *   1. 小数边界：部分平台会给 1px 缝，一律取整
 *   2. 越界与负数：窗口缩到比内容区还小时，视图会超出窗口
 *   3. 退化尺寸：宽或高小于阈值时不该显示，而不是塞一个 0 尺寸视图
 */
'use strict';

const DEFAULTS = {
    minVisibleWidth: 64,   // 小于这个宽度就不显示，避免 0 尺寸视图的渲染毛刺
    minVisibleHeight: 48
};

function finite(n, fallback) {
    return (typeof n === 'number' && Number.isFinite(n)) ? n : fallback;
}

/** 把任意 rect 规整成窗口内合法的整数 bounds。 */
function normalizeBounds(rect, windowSize, options) {
    const opts = Object.assign({}, DEFAULTS, options || {});
    const ww = Math.max(0, finite(windowSize && windowSize.width, 0));
    const wh = Math.max(0, finite(windowSize && windowSize.height, 0));

    const rawX = finite(rect && rect.x, 0);
    const rawY = finite(rect && rect.y, 0);
    const rawW = Math.max(0, finite(rect && rect.width, 0));
    const rawH = Math.max(0, finite(rect && rect.height, 0));

    // 先取整再夹紧：先夹紧后取整可能因四舍五入又溢出 1px
    const x = Math.min(Math.max(0, Math.round(rawX)), ww);
    const y = Math.min(Math.max(0, Math.round(rawY)), wh);
    const width = Math.min(Math.max(0, Math.round(rawW)), ww - x);
    const height = Math.min(Math.max(0, Math.round(rawH)), wh - y);

    const visible = width >= opts.minVisibleWidth && height >= opts.minVisibleHeight;
    return {
        bounds: { x, y, width, height },
        visible,
        reason: visible ? 'ok' : (width < opts.minVisibleWidth ? 'too-narrow' : 'too-short')
    };
}

/** shell 页始终铺满整个窗口内容区。 */
function computeShellBounds(windowSize) {
    return normalizeBounds(
        { x: 0, y: 0, width: finite(windowSize && windowSize.width, 0), height: finite(windowSize && windowSize.height, 0) },
        windowSize
    );
}

/**
 * 内容区矩形变化时，算出账号视图该摆在哪。
 * contentRect 由 shell 页用 getBoundingClientRect() 实测后经 IPC 上报，
 * 主进程不复制任何 CSS 常量 —— 布局改动只发生在 CSS 一处。
 */
function computeViewBounds(contentRect, windowSize, options) {
    return normalizeBounds(contentRect, windowSize, options);
}

/** 校验渲染进程上报的矩形，挡掉结构不对或明显离谱的值。 */
function isValidContentRect(rect) {
    if (!rect || typeof rect !== 'object') return false;
    for (const k of ['x', 'y', 'width', 'height']) {
        const v = rect[k];
        if (typeof v !== 'number' || !Number.isFinite(v)) return false;
        if (v < -10000 || v > 100000) return false;   // 远离任何真实屏幕尺寸，视为脏数据
    }
    return true;
}

module.exports = { normalizeBounds, computeShellBounds, computeViewBounds, isValidContentRect, DEFAULTS };
