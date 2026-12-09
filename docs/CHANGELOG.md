# 变更记录

本项目的版本历史。版本号同时体现在三处，由 `npm run check` 强制校验一致：

- `tuozhi-course-helper.user.js` 的 `// @version`
- 同文件内的 `const VERSION`
- `package.json` 的 `version`

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)；版本号遵循语义化版本。

---

## [Unreleased]

### 新增

- **新增同源白牌域名 `*.lingnankeji.com` 的适配**（v1.4.2）：用户脚本 `@match` 增加该域名；
  控制台新增实例型插件 `lingnan-course`（`extends: tuozhi-tuozhikj`，只写 `match` + `startUrl`，不复制驱动）；
  本地 OCR 的 Origin 白名单默认后缀同步增加 `lingnankeji.com`。
  说明：该租户**由使用者确认同属一套系统，尚未做静态资源哈希比对与真机实测**，详见 `docs/PLATFORM-DIFF.md` §0。
- **控制台新增独立前端插件 `haiqi-course`**：匹配 `https://*.haiqikeji.com/*`，手写 `driver.js`
  （不继承拓知驱动）。支持自动开播/静音、自动切下一节（跳过考试节点与已完成节点）、
  隐藏后恢复播放、课程与章节发现。站点自身用 `study_session_*` 上报学时，驱动不碰上报接口；
  播放器强制 1x，故不提供倍速。探测结论与未验证项见 `docs/PLATFORM-HAIQI.md`；
  已在登录后的真实 Chrome 页面注入驱动验证章节定位、手动/自动切节、自动开播与课程发现（见该文档 §8.1）。
- **控制台接线修复**：账号 `toggles` 现在会作为初始配置注入驱动（此前只注入 `engineStore`，插件声明的开关不生效）；
  账号视图增加 `backgroundThrottling: false`，避免看板隐藏视图时站点心跳/播放被浏览器节流。

### 工具链

- 新增 **Windows 一键环境脚本**：`tools/setup-env.ps1`（+ `.bat` 双击壳）、`tools/start-ocr.ps1`（+ `.bat`）。
  默认国内镜像 —— npm `registry.npmmirror.com`、pip 清华 TUNA、Electron `npmmirror.com/mirrors/electron/`，
  且**只写项目内的 `.npmrc` 与 `.venv\pip.ini`**，不改全局 npm / pip 配置；`-NoMirror` 可切回官方源，
  `-WithConsole` 连同控制台依赖一起装。macOS / Linux 继续用 `tools/setup-ocr.sh` / `start-ocr.sh`。
- `npm run check` 增加 `tools/check-windows-scripts.cjs`：校验 `.ps1` 的 UTF-8 BOM、`.bat` 不带 BOM、
  CRLF 换行、括号 / 引号 / here-string 平衡，以及默认镜像地址没有被改回官方源。

---

## [1.4.1]

### 修复

- **学习记录读取（同源白牌部署）**：新租户把记录表改成了 AJAX JSON
  （`GET /user/study_record.json?courseId=`），服务端直出的 `<table>` 只是空壳。
  旧实现只解析 HTML 表格，必然返回空 → 面板「查询」显示「读不到学习记录」、
  `command('discoverCourses')` 返回 `no-progress`。
  - 新增 JSON 优先路径，字段映射：`duration` = 已累计秒数、`videoDuration` = 视频总长（HH:MM:SS）、
    `state` 去掉 HTML 标签后判定「已学 / 未学完 / 未学」
  - 保留原 HTML 表格解析作为旧站兜底
- **OCR 服务 Origin 白名单**：默认后缀只含 `tuozhikj.com`，同源白牌域名请求返回 403。
  补上 `xinghanjjkj.com`（`TZH_OCR_ORIGIN_SUFFIXES` 仍可覆盖）

### 测试

- `test/e2e-xinghan.js` 扩到 21 项：新增 JSON 记录解析、剩余秒数计算、HTML 标签剥离、旧站空壳表格兜底
- `test/test_ocr_server.py` 增加新租户域名的正/负例

---

## [1.4.0]

### 新增

- **控制台接口**（`__tzh.applyConfig` / `__tzh.command`）
  - `applyConfig(patch)`：白名单键、逐键类型校验、写入 `CFG` 后调 `saveCfg()` + `onCfgChange()`
  - `command('next' | 'discoverCourses' | 'solveCaptcha')`：受控动作，不接受任意表达式
  - 这两个钩子解决了一个既有缺陷：`CFG` 是启动时的闭包副本，往存储写配置**不会**影响运行中的实例

### 变更

- 播放页 URL 改为按当前路由推导（`playerUrl()`），不再硬编码 `/user/node?nodeId=`
  - 已选课程仍是 `/user/node`；同源白牌部署若把播放页挂在别的路径下可自动跟随
- `@match` 增加 `https://*.xinghanjjkj.com/*`，覆盖同源白牌部署
- `findNextNode()` 的章节页兜底增加 `/user/course/chapter?courseId=` 路由

### 修复

- `nodeIdFromUrl()` 现在只在学时播放页解析 `nodeId`
  - 同源白牌部署另有公开课 `/node?courseId=&nodeId=`，同样带 `nodeId` 但**不产生任何学时**；
    此前会被当成可记录章节显示在面板上

### 测试

- 新增 `test/e2e-xinghan.js`（13 项）：按新租户真实 DOM 结构验证
  `courseIdOf()` 的 `input[name=courseId]` 兜底、`findNextNode()` 的 `.detmain-navlist > .item` 兄弟路径、
  最后一节判定、公开课路由不被误判为学时页

### 说明

- 反作弊相关的 `code + tw` 标记（真人鼠标按下才发送 `_` 后缀）**无需改动**：
  现有实现在填值前已派发 `mousedown`，jQuery 的 `mousedown` 处理器不检查 `isTrusted`
- 隐蔽的诱饵输入框（`display:none`）未被写入，不存在 honeypot 触发风险

---

## [1.3.0]

### 新增

- **胶囊 / 卡片双形态面板**
  - 收起为单行胶囊：状态点、播放时间、进度条、停止/激活、展开按钮
  - 展开为毛玻璃卡片：开关式控件、大圆角、更宽松的行距
  - 收起状态持久化（`uiCollapsed`，默认收起）
- 胶囊与卡片头部均可拖动（避开其中的按钮）

### 变更

- 面板视觉全面重做：开关替代复选框，输入框/下拉/日志区改为半透明样式
- `refreshUI()` 新增胶囊的时间、进度条与按钮文案同步

### 修复

- 拖拽逻辑依赖的 `#bar` 在改版中被移除，导致 `buildUI()` 抛异常、脚本启动中断

---

## [1.2.0] — 交付版

### 新增

- **验证码样本采集**（面板「开发调试」→「采集验证码样本」，默认关闭）
  - 每张验证码连同原始分辨率图片、识别结果、来源通道（`local`/`llm`）、节点与页面一起留存
  - 被服务端二次索要验证码（`need_code`）的那张自动标记为 `rejected`，用于定位误识别
  - 优先落盘到本地 OCR 服务的 `/samples`，服务未启动时退回内存缓冲（≤60 张）并可导出 JSON
- 本地 OCR 服务新增 `POST /samples` 端点：写 `<id>.png` + 追加 `index.jsonl`，自动保留最新 500 张
- 本地 OCR 服务新增可选 `X-OCR-Token` 鉴权
- 面板新增「开发调试」折叠分组
- `docs/DELIVERY.md`、`docs/OCR.md` 两份交付文档
- `tools/check.cjs` 静态检查、`test/security.test.cjs` 安全隔离测试、`test/test_ocr_server.py` 服务边界测试

### 变更

- 页面调试接口 `__tzh` 收敛为**只读快照**：仅 `version`/`state`/`diag`/`logs`/`config`，均为冻结对象，不再暴露配置引用与可发起特权请求的方法
- 面板 Shadow DOM 由 `open` 改为 `closed`，页面脚本无法再取得面板根节点
- 日志与诊断输出统一脱敏（API Key、本地 token、Bearer 头）
- 播放页与登录页的识别结果在落地前增加**图片版本 / 输入框 / 控制代际**三重校验
- 测试依赖改为通过 `package.json` + `package-lock.json` 解析，不再硬编码本机路径
- 测试插桩移入 `test/test-hooks.cjs`，安装产物不含任何测试钩子

### 安全

- **移除脚本内置的账号密码配置项**，并在启动时自动清理旧版本写入 Tampermonkey 的 `loginUser`/`loginPass`/`loginAutofill`
- GM 存储不可用时改为内存兜底，**不再回退写入页面 `localStorage`**
- OCR 服务：强制绑定 `127.0.0.1`、校验 `Host`（防 DNS rebinding）、`Origin` 白名单、请求体 ≤2 MiB、图片 ≤1 MiB、像素 ≤2M、`Image.verify()` 校验、500 响应不回传内部细节、推理单并发锁

### 修复

- `bind()` 在面板控件缺失时会静默把 `undefined` 写回配置，现改为记录日志并跳过
- 学时接口返回非 JSON 时**一律**判为登录态失效，现改为仅在确认为登录页 HTML 时才判定
- 停止脚本或修改配置后，仍在途的 OCR 请求不再把过期结果写入页面（`STALE_RESULT`）

### 移除

- `loginUser` / `loginPass` / `loginAutofill` 三个配置项及其面板控件
- `gotoNextLegacyRemoved()` 空壳函数

---

## [1.1.0]

### 新增

- 面板分组折叠：`验证码识别`、`登录页自动登录` 各占一行，右侧显示当前状态；折叠状态持久化
- 「识别方式」切换（`llm` / `local` / `auto`），并按选择动态显隐对应字段组
- 本地 OCR 优先、失败回落大模型的识别模式
- 登录页验证码**填充与提交解耦**，解决 Bitwarden 后填凭据时永不提交的问题
- 识别超时/拒答不占用登录页 5 次提交额度

### 修复

- 登录页长时间卡在「正在识别验证码」：超时可配置，每 10 秒输出心跳
- 识别期间验证码图片被刷新时，丢弃过期结果而非提交错误答案
- 合成鼠标轨迹坐标可能落在视口外，改为按 `#videoContent` 相对边界钳制

---

## [1.0.0]

首版。

### 新增

- 无感后台播放：静音、切后台不暂停、被暂停后自动恢复
- 学时纠正：按真实播放时长修正被浏览器节流的上报值（只纠正、不虚报）
- 自动切换下一集：等服务端 `#study-state=2` 判定学完后再跳；已学完的直接跳过
- 图片验证码自动识别与填入（登录页 + 播放中 `need_code=1`）
- 点选验证码解算与逃生舱（第三方服务已下线时的自动跳过）
- 学时被拒检测与告警
- 单标签互斥屏蔽、可见性/焦点伪装、鼠标埋点补全
- Shadow DOM 设置面板与日志

---

## 待定事项

| 项 | 状态 |
| --- | --- |
| 许可证 | 未决定，暂不添加 `LICENSE` |
| 真机长跑验收 | 待使用方在有会话的环境执行（见 `docs/DELIVERY.md` 8.3） |
| `need_code=2` 上游服务 | 已下线；若恢复，现有解算逻辑会自动接管，无需改代码 |

---

## 版本对照

| 版本 | 主要焦点 |
| --- | --- |
| 1.3.0 | 交互：胶囊 / 卡片双形态面板 |
| 1.2.0 | 隔离与可观测性：凭据清理、只读诊断、过期结果防护、样本采集 |
| 1.1.0 | 可用性：面板折叠、本地 OCR 通道、登录自动化稳定性 |
| 1.0.0 | 核心自动化链路打通 |
