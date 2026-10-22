// 最小化反检测补丁。
//
// 设计原则：**只修确实不一致的项**。
// 本机实测（headless Chrome 1228 / macOS / ANGLE Metal）：
//   plugins=5、hardwareConcurrency=8、deviceMemory=16、WebGL 走真 GPU、UA 与 headed 相同
//   —— 这些本来就和真实 Chrome 一致，patch 反而制造新矛盾。
//
// 真正需要处理的只有 `navigator.webdriver`（Playwright 默认置 true）。
// 注意正确值是 **false**，不是 undefined —— 删除该属性可被 `'webdriver' in navigator` 识破。
(() => {
  const NATIVE = new WeakMap();
  const nativeToString = Function.prototype.toString;

  Function.prototype.toString = function toString() {
    const fake = NATIVE.get(this);
    return fake !== undefined ? fake : nativeToString.call(this);
  };

  const fakeGetter = () => false;
  NATIVE.set(fakeGetter, 'function get webdriver() { [native code] }');

  try {
    Object.defineProperty(Navigator.prototype, 'webdriver', {
      get: fakeGetter, configurable: true, enumerable: true,
    });
  } catch (_) { }

  // 可选：某些站点会摸 window.chrome.runtime（headless 下缺失）
  try {
    if (!window.chrome) {
      Object.defineProperty(window, 'chrome', {
        value: { runtime: {}, loadTimes() { }, csi() { }, app: { isInstalled: false } },
        writable: true, configurable: true,
      });
    }
  } catch (_) { }
})();
