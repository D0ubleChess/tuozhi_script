# 多账号托管（实验分支）

> 本目录属于 `feat/headless-multi-account` 分支，**未合并到 main**，也不在交付范围内。

## 为什么不走「patch 无头浏览器」

本机实测（Chrome 155 / macOS / ANGLE Metal），四种启动方式的指纹对照：

| 方式 | `navigator.webdriver` | UA 含 `HeadlessChrome` | WebGL |
| --- | --- | --- | --- |
| 裸跑 + `--headless=new` | `false` | **❌ 有** | 真 GPU |
| Playwright + Chromium for Testing | `true` | ❌ 有 | 真 GPU |
| Playwright + `channel: chrome` | `true` | ❌ 有 | 真 GPU |
| 手动启动 Chrome + CDP attach | `false` | ❌ 有 | 真 GPU |

**结论：`--headless` 会把 `HeadlessChrome` 写进 UA，这条一旦暴露，所有 JS 层 patch 都白做。**

再对照 headed：

| 方式 | `webdriver` | UA 含 `HeadlessChrome` |
| --- | --- | --- |
| `--headless=new` | `false` | **❌ 有** |
| headed（窗口移出屏幕） | `false` | **✅ 无** |

所以本目录的策略是：**headed + 窗口移出屏幕**，而不是设法 patch 掉 headless 痕迹。

## 三种模式

| mode | 说明 | 隐蔽性 | 适用 |
| --- | --- | --- | --- |
| `attach` | 连你**自己已在用**的 Chrome（`--remote-debugging-port=9222`） | 最高：真实 profile、真实登录态、无需自动化登录 | 单账号、长期挂机 |
| `headed` | 独立 profile，headed 但窗口在屏幕外 | 高 | 多账号 |
| `headless` | 仅调试 | 低 | 本地跑测试 |

## 用法

```bash
# 单账号，连接你自己启动的 Chrome（先在 Chrome 里登录一次）
#   "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
#     --remote-debugging-port=9222 --user-data-dir=$HOME/.tzh/profiles/main
PLAYWRIGHT_MODULE=<playwright-core 路径> node hosted/run.js --config accounts.json --only alice

# 多账号顺序跑，每个账号 5 分钟
PLAYWRIGHT_MODULE=... node hosted/run.js --config accounts.json --minutes 5

# 只验证配置，不启动浏览器
node hosted/run.js --config accounts.json --dry
```

配置格式见 `accounts.example.json`。

## 关键设计

1. **一账号一 profile**：cookie / localStorage 天然隔离，且能持久化登录态
2. **顺序执行（并发 1）**：同时开多个浏览器自身就是异常特征
3. **空闲漂移**：复用 `../headless/human.js` 的 `startIdleDrift()`，真人不会 20 分钟零交互
4. **userscript 原样注入**：不重写业务逻辑，只提供 `GM_*` 垫片

## 已知未完成

- [ ] `GM_xmlhttpRequest` 走页面内 XHR，受 CORS 限制；需改为 Node 侧 `fetch` 代理
- [ ] 账号级日志落盘（当前只打 stdout）
- [ ] 失败重试与断点续跑（需要把节点进度持久化）
- [ ] 登录态失效的通知渠道
- [ ] 多账号并发上限（当前硬编码 1）
