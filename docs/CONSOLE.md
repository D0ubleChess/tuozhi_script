# 控制台形态（Console）设计

> 本文是 `console/` 的设计基线。**本文与实现冲突时以本文为准**：先改本文再改代码，不要反过来。
> 所有示例、截图、注释均已脱敏：不出现真实校名、真实学校子域、真实课程节点 ID。

---

## 1. 定位与范围

把一个 Tampermonkey 脚本升级成**桌面控制台**：

- **宿主**：内嵌真实网页，可登录、可交互，不是无头浏览器
- **看板**：跨账号、跨平台聚合学习进度
- **账号**：每账号独立登录态（独立 Cookie 分区），每账号独立功能开关
- **聚合**：平台以插件形式接入，新增平台不改控制台代码

**明确不做**：

- 无头运行、服务器托管、远程代挂（已废弃，`hosted/` 里的相关部分见 §7.2）
- 破解付费内容、绕过平台的付费/权限校验
- 云端同步账号或进度

---

## 2. 技术选型

**Electron。跨平台一致性优先于安装体积。**

| 方案 | WebView | 跨平台一致性 | 体积 |
|---|---|---|---|
| **Electron（选定）** | 自带 Chromium，三平台同内核 | **高** | ~90–130 MB |
| Tauri 2 | WKWebView / WebView2 / WebKitGTK | 中（三套引擎） | ~8–15 MB |
| Wails | 同上，系统 WebView | 中 | ~10 MB |

选 Electron 的理由不是性能，是**这个应用的形态**：宿主一个第三方页面，还要往里注入脚本、派发可信输入事件、读它的 DOM。Tauri 帮你省下 100 MB，代价是同一份驱动要在三个引擎上各调一遍，而 Linux 的 WebKitGTK 是其中最不可控的一环。

同时**不引入任何原生模块**（不用 `better-sqlite3`、`node-gyp` 相关）。这是为跨平台付的第二笔保险费：原生模块要为三个平台 × 每档 Electron ABI 各出一份预编译产物，是 CI 里最常见的打包失败源。存储改用追加式 JSON（§5.3），这个数据量完全够。

打包用 **electron-builder**：`dmg` / `nsis` / `AppImage` + `deb` 三类产物覆盖三平台，配置项比 forge 的 maker 体系直接。

---

## 3. 架构总览

单主进程 + 多视图。

```
┌──────────────────────────────────────────────────┐
│ Main（Node）                                      │
│                                                   │
│  AccountStore      PluginRegistry   MetricsStore  │
│       │                  │               │        │
│       └──────────┬───────┴───────┬───────┘        │
│                  ▼               ▼                 │
│            ToggleService     DashboardService     │
│                  │                                │
│         ┌────────┴────────┐                       │
│         ▼                 ▼                       │
│   BaseWindow + WebContentsView × N                │
│   ┌──────────┬──────────────────────────┐         │
│   │ Shell 页 │ 每账号一个视图            │         │
│   │ (看板/  │ partition: persist:acct-<id>│        │
│   │  开关)   │ 驱动经 Page.addScript 注入 │         │
│   └──────────┴──────────────────────────┘         │
└──────────────────────────────────────────────────┘
```

**为什么不用多个 `<webview>` 标签**：`WebContentsView` 是较新的官方 API，view 的 bounds 由主进程控制，不受页面 CSS 影响；`<webview>` 已进入维护状态且边界情况多。窗口内只有一个 `BaseWindow`，shell 的 UI 与账号视图是**平级**的两个 view，靠 `setBounds` 拼出「左侧导航 + 顶部标签 + 内容区」。

**每个账号一个 partition**：`persist:acct-<id>`。Cookie、localStorage、IndexedDB 全隔离，同一平台多账号互不顶号。

---

## 4. 插件体系（聚合的核心）

### 4.1 三档模型

平台接入分三档，**从下往上**逐级增强，不是互斥选项：

| 档 | 名称 | 产物 | 自动化能力 |
|---|---|---|---|
| 3 | **通用嵌入** | 只有 manifest，`driver: null` | 无。只做账号隔离 + 页面嵌入 + 被动嗅探 `<video>` 时长 |
| 2 | **实例型** | manifest + `extends` | 全自动，复用另一个插件的驱动 |
| 1 | **引擎型** | manifest + `driver.js` | 全自动：开播、跳章、上报、验证码 |

第 3 档是这套设计真正的价值所在：**任何平台都能立刻用上控制台的核心价值**（账号隔离、页面嵌入、看板），自动化则是按平台渐进增强的。用户新装一个平台，不会因为"还没有驱动"就什么都得不到。

第 2 档解决的是最常见的膨胀点：国内网课平台大量是**同一厂商的白牌实例**。同一套前端、不同学校域名 —— 这类只需一份 JSON，写清 `match` 和默认开关值，共享同一份驱动，不复制代码。

**已落地实例**：`xinghan-course` 继承 `tuozhi-tuozhikj`。判定依据不是"看起来像"，而是
`/static/user/js/video.js`、`/static/user/css/style.css`、`/static/home/js/video.js`
三份文件在两个租户上**字节级同哈希**。完整探测报告见 [PLATFORM-DIFF.md](PLATFORM-DIFF.md)。

`lingnan-course` 同样继承 `tuozhi-tuozhikj`，匹配 `https://*.lingnankeji.com/*`。
这一条**由使用者确认同属一套系统，尚未做哈希比对与真机实测** —— 定位是"先能跑起来"，不是"已验证"。
首次使用请先人工看一节：播放页出现 `#videoContent video`、`#study-state`、`.detmain-navs` 即与父级一致。

`haiqi-course` 是**另一套独立前端**（Vue 3 SPA），不是拓知系的白牌实例，不能 `extends`；
它自带手写 `driver.js`，匹配 `https://*.haiqikeji.com/*`。探测结论、接口形状和未验证项
见 [PLATFORM-HAIQI.md](PLATFORM-HAIQI.md)。

继承有一个必须守住的细节：**驱动/引擎文件属于声明它的那个插件**。内部保存 `{ file, dir }`
引用而不是裸文件名 —— 否则子插件会到自己的目录里去找父插件的文件，必然 ENOENT。
同理，驱动不能写死 `id`，身份由注入方通过 `window.__cphPlugin` 传入，否则子插件会在事件与日志里冒充父插件。

### 4.2 目录布局

```
console/plugins/
  manifest.schema.json        契约本身
  tuozhi-tuozhikj/            引擎型（档 1）
    manifest.json
    driver.js
  generic-video/              通用兜底（档 3）
    manifest.json
  xinghan-course/             实例型（档 2）：已验证的同源白牌
  lingnan-course/             实例型（档 2）：同源白牌，未实测
  haiqi-course/               引擎型（档 1）：独立前端（Vue 3 SPA），手写驱动
  <school-b-instance>/        实例型（档 2），示例：
    manifest.json             { "extends": "tuozhi-tuozhikj", "match": [...] }
```

插件只从本地目录加载。**不做远程插件市场**，v1 不支持从网络拉取插件代码 —— 那会凭空多出一条供应链攻击面，而这个应用能读的恰好是用户的学校账号。

### 4.3 契约：页面侧全局

驱动注入页面主世界（MAIN world），必须暴露一个**冻结**的全局对象：

```js
window.__cph = Object.freeze({
  apiVersion: 1,
  id: 'tuozhi-tuozhikj',
  version: '1.0.0',

  getState(): State,                      // 同步，只读，无凭据
  applyConfig(patch: object): Applied,    // 白名单内的键才生效
  command(name: string, args?): Promise   // 异步动作
})
```

`State` 形状（所有字段必须有，无值填 `null`/`false`，不允许 `undefined`）：

```js
{
  loggedIn:  boolean,
  playing:   boolean,
  speed:     number,
  course:    { id, title } | null,
  lesson:    { id, title, index, total } | null,
  progress:  { watchedSec, totalSec, percent, serverAckAt } | null,
  captcha:   { kind, busy, lastResult } | null,
  stats:     { attempts, rejects, lastOkAgoSec }
}
```

**硬约束**：`getState()` 不得返回任何凭据。Token、API Key、Cookie 一律不进 `State`，只允许返回 `ocrKeySet: true` 这类布尔位（现有 `__tzh.config()` 已经是这个约定，直接沿用）。

`command` 的公共集（所有驱动都该实现，做不到就返回 `{ ok: false, reason: 'unsupported' }`）：

| 命令 | 作用 |
|---|---|
| `play` / `pause` | 控制当前播放 |
| `next` | 切下一节（驱动内部负责等服务端解锁） |
| `refresh` | 重新读取页面状态，不重新加载 |
| `discoverCourses` | 枚举课程与章节，供看板按课程聚合 |
| `solveCaptcha` | 主动触发一次识别 |

### 4.4 契约：驱动 → 控制台（事件）

命令是控制台问驱动，事件是驱动主动说。事件经 preload 的 `contextBridge` 上报：

```js
window.__cphHost.emit({ type, ...payload })
```

| type | 关键字段 | 用途 |
|---|---|---|
| `status` | `loggedIn, playing, speed` | 标签小圆点颜色 |
| `lesson` | `course, lesson` | 顶部当前章节、看板明细 |
| `progress` | `courseId, lessonId, watchedSec, totalSec, percent` | 写指标库，看板的原料 |
| `captcha` | `kind, solved, attempts` | 计数与告警 |
| `error` | `code, message, recoverable` | 需要人介入时点亮账号红点 |

**为什么是推而不是拉**：拉取要么轮询（浪费、延迟），要么每帧问一次（更糟）。进度事件的天然频率就是驱动的上报节奏，直接推最省。控制台仍保留一个低频 `getState()` 兜底轮询（15 s），用于校正事件丢失和驱动未加载的情况。

### 4.5 开关链路

开关只允许**白名单**键生效，这是防止一次误操作把应用配置写坏的关键：

```
看板开关 UI
  → IPC    toggle:set { accountId, key, value }
  → ToggleService（唯一真源，先落盘）
  → 校验：key 必须在 manifest.toggles 里声明过
  → executeJavaScript(`__cph.applyConfig({ [key]: value })`)
  → 驱动侧 APPLICABLE 白名单二次校验
  → 写 CFG + 调 onCfgChange()
```

两层校验都要有。控制台侧防"UI 传错键"，驱动侧防"控制台被改坏/插件版本不匹配"。

**已知坑**：现有脚本的 `CFG` 是启动时的闭包副本，运行时改存储**不会生效**。所以 `applyConfig` 不是可选优化，是这条链路能成立的前提 —— 必须在驱动里实现。

**重放**：页面发生 `did-navigate`（含跨域跳转）后驱动重新加载，控制台要重新推一次全量开关。否则跳章之后开关悄悄复位，用户会以为是 bug。

### 4.6 注入方式（顺序是硬约束，实测得来）

用调试协议保证 document-start 语义，但**顺序必须是「先落文档 → 再挂 CDP」**：

```
1. 若 webContents.getURL() 为空 → loadURL('about:blank') 并等 did-finish-load
2. debugger.attach('1.3')
3. Page.enable
4. Page.addScriptToEvaluateOnNewDocument（store / engine / driver 各一段）
5. 导航到真实地址
```

第 1 步不能省。新建的 `WebContentsView` 在首次导航前**没有渲染目标**，此时 CDP 的
`Page.enable` 不是报错而是**永不返回**（实测 10 s 无响应），后面所有注册都会静默丢失。
先落一个 `about:blank` 把目标实体化，之后注册的脚本对**下一次**导航仍然生效 ——
已用真实 Electron 冒烟验证：引擎看到的 `document.readyState === 'loading'`。

**每条 CDP 命令都要加超时。** 挂死比失败难查一个数量级，`injector.js` 里
`_command()` 统一封了 10 s 上限。

**注入前必须校验 URL**：逐条比对 manifest 的 `match`，不匹配就不注入。这条是安全边界，不是优化。
而且校验必须**在注入源内部每次导航重做一遍** —— `addScriptToEvaluateOnNewDocument`
对该 webContents 的后续所有文档生效，包括跳到别的站点。`buildGuard()` 负责这件事。

**配置快照同样受守卫管辖。** 快照里可能含 `ocrKey` / `ocrLocalToken`，如果只守卫引擎而放过快照，
用户从学习页点一个外链跳走，凭据就会落到那个站点上。

**代价**：调试协议被占用时手动开 DevTools 会冲突。用 `--debug-plugin` 启动参数切到
「不注入调试协议、仅 `dom-ready` 后 `executeJavaScript`」的降级模式，专供开发排查
（该模式**没有** document-start 保证）。

### 4.7 内容区矩形的上报时机

账号视图的位置来自 shell 实测的 `getBoundingClientRect()`，但**首帧不能只靠 `requestAnimationFrame`**：
窗口被隐藏或完全遮挡时浏览器不产帧，rAF 永不回调（实测确认），账号视图会一直停在 0×0，
用户看到的是一片空白且毫无线索。

所以 shell 在启动时**同步**上报一次（`getBoundingClientRect` 是按需强制布局，不依赖绘制），
rAF 与 `ResizeObserver` 只作为后续校正。

---

### 4.8 引擎适配：既有用户脚本怎么变成 `engine.js`

不重写引擎。`engine.js` 是构建产物（`npm run build:engine`），由 `tuozhi-course-helper.user.js` 剥掉元数据头 + 补一段 `GM_*` 垫片生成，保证**引擎只有一份源码**，Tampermonkey 那 88 条 e2e 断言继续覆盖它。

已经确认的事实：脚本只用到 4 个 GM API（`GM_getValue` / `GM_setValue` / `GM_registerMenuCommand` / `GM_xmlhttpRequest`），且 `gmGet`/`gmSet` 本身已经写成 `typeof GM_getValue === 'function'` 的守卫形式并带内存兜底 —— 耦合比预想的浅。

三个必须处理的问题：

**(1) 同步存储。** `CFG` 在脚本最顶部同步读取：`Object.assign({}, DEFAULTS, gmGet(LS_KEY, {}))`。垫片不能是异步的。做法是主进程在注入前把该账号的配置**烘焙**进注入源码：

```js
window.__cphStore = { /* 该账号的配置快照 */ };
```

垫片从快照同步读，写入则异步回传主进程（write-through）。这样读是同步的、写是持久的。

**(2) `GM_xmlhttpRequest` 不映射成 `fetch`。** 页面源的 `fetch` 到 `127.0.0.1:8000` 会撞 CORS，而且会把 OCR 的 API Key 放进页面上下文。改为经桥接走**主进程**发请求：无 CORS、Key 只存在于主进程内存、请求日志也在主进程。代价是 `GM_xmlhttpRequest` 的返回值要包一层句柄对象（只为提供 `abort()`），不能直接透传。

**(3) `unsafeWindow` 消失。** 脚本已写成 `const W = (typeof unsafeWindow !== 'undefined' && unsafeWindow) ? unsafeWindow : window`，在 Electron 主世界里 `unsafeWindow` 为 `undefined`，自动落到 `window`。不需要改动。

**未解决的**：`applyConfig` 钩子引擎还没有。当前 `driver.js` 会如实返回 `engine-has-no-applyConfig`，界面需要据此显示「需升级驱动」而不是假装成功。补这个钩子是步骤 8 的前置。

---

## 5. 账号、存储、密钥

### 5.1 分区命名

`persist:acct-<uuid4>`。用 uuid 而不是用户名/手机号，避免把身份信息写进 Electron 的分区目录名。

### 5.2 配置位置

```
macOS   ~/Library/Application Support/<app>/
Windows %APPDATA%\<app>\
Linux   ~/.config/<app>/
```

仓库只放 `accounts.example.json`。首次启动复制一份到 `app.getPath('userData')` 作为初始配置。**这同时解决了"配置不入库"和"脱敏"两件事**。

### 5.3 指标存储：追加式 JSON，不用数据库

```
<userData>/metrics/2026-08.jsonl     每行一条 progress 事件
<userData>/metrics/index.json        课程/账号维度的累计快照
```

理由：零原生依赖（见 §2），跨平台零成本，人眼可查，出错只需删一行。体量估算：单账号单日百来条，一年十万条量级，JSON Lines 读起来仍是毫秒级。超过这个量级再考虑迁 SQLite。

启动时把当日文件读进内存，按月滚动；`index.json` 每次写做原子替换（写临时文件 → `rename`）。

### 5.4 密钥

`type: "secret"` 的开关走 Electron `safeStorage`：

| 平台 | 后端 |
|---|---|
| macOS | Keychain |
| Windows | DPAPI |
| Linux | libsecret / kwallet |

**Linux 有坑**：无桌面密钥环时 `safeStorage.isEncryptionAvailable()` 返回 `false`。此时**不静默降级成明文**，而是在开关旁显示"本机无可用密钥环，该值将以明文保存"，把选择权交给用户。

---

## 6. 看板

### 6.1 卡片

| 卡片 | 内容 |
|---|---|
| 今日 | 今日新增学时、完成章节数、活跃账号数 |
| 账号 | 每账号一行：平台、登录态、当前章节、今日时长、异常标记 |
| 进度 | 按平台的完成度环 / 条 |

### 6.2 三个补充维度

按需求补进来的三项：

**按课程维度** —— 课程卡片显示 `已完成章节 / 总章节` 与累计时长。依赖驱动的 `courseDiscovery` 能力；未声明该能力的插件（如通用档）不显示此卡，而不是显示空壳。

**按天趋势** —— 近 30 天学时柱状图，按平台分色。数据源是 §5.3 的 JSONL，按 `date` 聚合即可，不需要预计算。

**导出** —— CSV，列为 `date, platform, account, course, lesson, watchedSec, percent`。导出走主进程写文件，不给渲染进程文件系统权限。

### 6.3 平台维度

加入聚合后，所有指标都多一个 `platform` 维度。看板顶部加平台筛选器，默认全选。

---

## 7. 目录与文件清单

### 7.1 新增

```
console/
  package.json
  electron-builder.yml                        三平台打包
  src/
    main/
      index.js                                入口、窗口、生命周期
      window-manager.js                       BaseWindow + WebContentsView 布局与 relayout
      account-store.js                        账号 CRUD、partition 分配
      plugin-registry.js                      加载/校验/匹配插件
      injector.js                             调试协议注入 + URL 校验
      toggle-service.js                       开关真源与下发
      metrics-store.js                        JSONL 写入、按天/课程聚合
      dashboard-service.js                    看板数据组装
      ipc.js                                  IPC 通道与入参校验
    shell/                                    shell 页（看板 UI）
      index.html
      app.js
      styles.css
    platform/
      index.js                                唯一的平台分支点
      menu.js  tray.js  paths.js  dpi.js
  plugins/
    manifest.schema.json                        契约文档
    tuozhi-tuozhikj/
      manifest.json                             引擎型
      driver.js                                 手写，__cph 适配层
      engine.js                                 构建产物，由用户脚本生成
    xinghan-course/manifest.json                实例型：同源白牌，只写 match + extends
    lingnan-course/manifest.json                实例型：同源白牌（未实测），只写 match + extends
    haiqi-course/                               独立前端（Vue 3 SPA），手写驱动
      manifest.json
      driver.js
    generic-video/manifest.json                 兜底档
  tools/
    validate-plugins.cjs                        清单契约校验（零依赖）
    build-engine.cjs                            engine.js 生成
  test/
    match.test.cjs                              匹配与兜底优先级
    layout.test.cjs                             边界取整/夹紧/DPI 不放大
    net-policy.test.cjs                         出站策略
    inject-guard.test.cjs                       注入守卫（vm 里真跑）
    haiqi-driver.test.cjs                       独立前端驱动契约（vm 里真跑）
    engine-build.test.cjs                       构建产物与垫片
    smoke-electron.cjs                          真实 Electron 注入冒烟（11 项）
    probe-electron.cjs                          最小探针，排障用
  accounts.example.json
.github/workflows/build.yml                   三平台 CI 矩阵
```

已落地（步骤 1–6）：`manifest.schema.json`、各插件的 `manifest.json`、`tuozhi-tuozhikj/driver.js`、
`tools/{validate,build}-*.cjs`、`src/main/{index,window-manager,layout,plugin-registry,match,injector,net-policy}.js`、
`src/preload/{shell,account}.js`、`src/shell/{index.html,app.js,styles.css}`，
并全部接入 `npm run verify`。`engine.js` 由 `prestart` 自动生成，不入库。

### 7.2 对早期 `hosted/` 实验的处置

> `hosted/` 只存在于 `feat/headless-multi-account` 分支，未合入主线。下表记录的是当时的取舍，供追溯。

| 文件 | 处置 | 理由 |
|---|---|---|
| `hosted/browser.js` 的 `attach` | **保留**，降级为 `--debug-plugin` 调试通道 | 手工挂 Chrome 排障仍然有用 |
| `hosted/browser.js` 的 `headed` / `headless` | **废弃** | 由 `WebContentsView` 取代 |
| `hosted/browser.js` 的 `findChrome()` | **保留** | attach 模式仍需要找本机 Chrome |
| `hosted/run.js` | **改写**为 `console/src/main/page-host.js` 的启动逻辑 | 账号循环、page 生命周期可复用 |
| `hosted/accounts.example.json` | **扩展**：加 `id` / `partition` / `pluginId` / `toggles` | 从"启动参数"变成"账号档案" |
| `headless/human.js` | **保留**曲线算法，改用 `sendInputEvent` 派发 | 贝塞尔轨迹与停顿分布是纯数学，与平台无关 |
| `headless/stealth.js` | **废弃** | 无头指纹对抗在真实 Chromium 里没有意义 |
| `headless/{fp-check,cdp-canary,ua-check}.js` | **保留** | 仍是注入是否生效的验证工具 |

---

## 8. 实施步骤

| # | 步骤 | 验收 | 状态 |
|---|---|---|---|
| 1 | 骨架：`BaseWindow` + shell view + 账号 view | 窗口能开，两块区域位置正确 | ✅ 已自检 |
| 2 | `window-manager.relayout()`：resize / 跨屏 / DPI | 拖到不同缩放比例的显示器不错位（§9.2） | ✅ 逻辑已测；跨屏需人工验 |
| 3 | 标签切换（多账号 view 显示/隐藏） | 切换不重载、登录态保持 | ✅ 已自检 |
| 4 | `plugin-registry` + 匹配 + URL 校验 | 匹配的注入、不匹配的拒绝 | ✅ 已自检 |
| 5 | `injector`：调试协议 document-start 注入 | 驱动在 `document-start` 就已存在 | ✅ 真实 Electron 验证 |
| 6 | 驱动适配：`__tzh` → `__cph` 契约 | `getState()` 返回完整形状 | ✅ 引擎已补 `applyConfig`/`command` |
| 7 | `toggle-service` + 开关表单由 manifest 渲染 | 改开关后驱动 `CFG` 立即变化 | ⬜ 待做 |
| 8 | `applyConfig` + `onCfgChange` 白名单 | 白名单外的键被拒绝且有可见反馈 | ✅ 引擎侧完成；控制台表单待接 |
| 9 | `metrics-store` + `progress` 事件落盘 | 重启后数据仍在 | ⬜ 待做 |
| 10 | 看板三卡 + 三个补充维度 | 空数据/单账号/多账号/多平台都不崩 | ⬜ 待做 |
| 11 | 导出 CSV | 列齐全，中文不乱码（UTF-8 BOM） | ⬜ 待做 |
| 12 | `platform/` 收口 + 托盘 | 三平台菜单行为差异不外溢 | ⬜ 待做 |
| 13 | 三平台本地打包 | 各自安装启动、能登录、能播 | ⬜ 待做 |
| 14 | CI 矩阵 | 三 OS 各出 artifact | ⬜ 待做 |

1–6 是可行性风险最高的部分（视图布局 + 注入时机），先做完再往上叠功能。

### 8.1 已验证的事实（不要凭直觉推翻）

这几条都是实际跑出来的，写在这里是为了避免后来者"按常识改回去"：

| 事实 | 怎么验的 |
|---|---|
| 无文档时 `Page.enable` **挂死**而非报错 | `test/probe-electron.cjs` 逐步计时 |
| 先落 `about:blank` 再注册，脚本对下次导航仍生效 | 同上，引擎看到 `readyState === 'loading'` |
| 隐藏窗口下 `requestAnimationFrame` 不回调 | `--smoke` 自检里内容区矩形始终为 0 |
| 配置快照若不守卫会落到外链站点 | 冒烟用例「配置快照不落到不匹配的站点上」 |
| 调试协议在 DSH 沙箱内无法嵌套 | 需 `--no-sandbox --disable-gpu`，仅测试环境 |

自检入口：

```bash
npm run check:plugins     # 清单契约
npm test                  # 61 项纯逻辑单测
npm run smoke:inject      # 11 项真实 Electron 注入验证
npm run smoke:app         # 13 项整机启动自检
npm run shoot:ui          # 出界面截图（见下）
```

`shoot:ui` 用本机 Chromium 渲染 `src/shell/index.html` 出图，因为 `--disable-gpu` 环境下
Electron 的 `capturePage` 取不到合成帧。**渲染的是真的 HTML/CSS/JS，数据是桩数据** ——
`docs/ui-preview/console-dashboard.png` 仅用于评审界面，不作为功能验收证据。

功能验收以 `smoke:*` 的输出为准。

---

## 9. 跨平台适配

`console/src/platform/` 是**唯一的** `process.platform` 分支点，业务代码里不允许出现。

### 9.1 差异清单

| 项 | macOS | Windows | Linux |
|---|---|---|---|
| 菜单栏 | 系统顶栏 | 窗口内 | 窗口内 |
| 关闭窗口 | 默认驻留 | 默认退出 | 默认退出 |
| 托盘 | 状态栏图标 | 通知区 | 需 `libappindicator3`，缺失则降级为无托盘 |
| 安装包 | `dmg` | `nsis` | `AppImage` + `deb` |

### 9.2 DPI 与布局

`setBounds` 收的是 **DIP**。Windows 上 125%/150% 缩放很常见，macOS 有 Retina。窗口 resize、跨显示器拖动、系统缩放变化都要重算：

```
resize / did-move / display-metrics-changed
        → windowManager.relayout()
        → 扣掉标签栏高度，对每个 view setBounds
```

### 9.3 Linux 沙箱

部分发行版（Ubuntu 24.04+ 的 AppArmor 策略）会让 Electron 的 `chrome-sandbox` 起不来。README 里给出 `--no-sandbox` 兜底说明与触发条件，**不默认关闭沙箱**。

### 9.4 macOS 分发

未签名 + 未公证的 `.app` 在别人机器上会提示"已损坏"。要正常分发需 Apple Developer 账号（$99/年）。加载外部页面还需在 entitlements 声明 `com.apple.security.network.client`。

**没有开发者账号时**：macOS 侧仅自用（本地可跑），对外只发 Windows / Linux。

---

## 10. 风险与限制

| 风险 | 说明 | 应对 |
|---|---|---|
| 标签页内存 | 每账号一个 view，10 个账号可能 2–4 GB | 非活动 view 用 `webContents.setBackgroundThrottling` + 空闲休眠（通用档已有 `idleTimeout` 开关） |
| 调试协议冲突 | 注入占用 `debugger`，与 DevTools 冲突 | `--debug-plugin` 降级模式 |
| 平台改版 | 驱动的选择器失效 | 驱动版本与插件版本绑定；失败时点红点而非静默 |
| Linux 沙箱 | 见 §9.3 | 兜底参数 + 文档 |
| 高 DPI 错位 | 见 §9.2 | 列为验收项 |
| 插件滥用 | 驱动能读该账号的页面与 Cookie | 仅本地加载、URL 白名单、manifest 校验 |
| 学时上报口径 | `fastMode` 让服务端累计快于真实值，更易被规则命中 | 默认关闭，标记 `risk: high`，首次开启二次确认 |
| 多账号并发播放 | 同源白牌租户播放页**明文禁止**「多窗口并行播放刷课，发现一次取消学时，再次取消课时成绩」，说明服务端有会话级检测 | 同一平台同一时间只跑一个账号；并发开关默认关闭 |

---

## 11. 待补充（未定，不要替我假设）

1. **`build:engine` 的转换规则要不要进 CI 断言**：目前确认转换只需三件事（剥头、补 `GM_*` 垫片、烘焙配置快照）。但"引擎只有一份源码"这个约束靠的是构建脚本，一旦有人手改 `engine.js` 就会静默漂移。倾向加一条 CI 检查：重新生成后与仓库内产物比对，不一致就失败。
2. **`generic-video` 的被动嗅探精度**：靠 `<video>` 的 `timeupdate` 累计能拿到多少，遇到 DRM（EME）或 canvas 播放器时是否完全失效 —— 需实测至少两个非本平台站点。
3. ~~**多账号并发播放**~~ —— 已有明文证据：同源白牌租户播放页禁止多窗口并行刷课，服务端有会话级检测。**默认按「单平台单账号串行」实现**，并发需另行评估。
4. **`metrics-store` 的保留策略**：JSONL 永久累积还是按月裁剪，未定。
5. **插件签名**：本地加载是否需要清单哈希校验，v1 暂不做。
6. **`engine.js` 的 `.gitignore` 取舍**：作为构建产物不入库，但这样克隆后必须先构建才能跑控制台。对贡献者是摩擦，对"产物不漂移"是保障。
