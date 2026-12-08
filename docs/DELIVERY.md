# 拓知课堂 · 网课助手 — 交付文档

| 项目 | 内容 |
| --- | --- |
| 交付版本 | **1.2.0** |
| 交付形态 | Tampermonkey 用户脚本（单文件）+ 本地 OCR 服务 + 测试与评估工具 |
| 目标站点 | `*.tuozhikj.com` / `*.xinghanjjkj.com` / `*.lingnankeji.com`（同一套系统，子域因校而异，脚本用通配匹配） |
| 文档状态 | 与仓库当前代码一致，所有数字均可复现 |

> 本文档描述**实际交付的代码**，不是设计意图。凡标注「实测」的结论都由仓库内脚本复现；凡标注「推断」的都写明了依据与不确定性。

---

## 一、交付物清单

### 1.1 运行时必需

| 文件 | 大小 | 说明 |
| --- | --- | --- |
| `tuozhi-course-helper.user.js` | 98 KB | **唯一需要装进浏览器的文件**，安装产物 |
| `tools/ocr-server.py` | 13 KB | 本地 OCR 服务（基于 ddddocr），可选但强烈推荐 |
| `requirements.txt` | — | Python 依赖锁定 |
| `tools/setup-ocr.sh` | — | **一键安装**（macOS/Linux）：建 venv、装依赖、自检 |
| `tools/start-ocr.sh` | — | **一键启动**（macOS/Linux）：自动用 `.venv`，端口占用检测 |
| `tools/setup-env.ps1` / `.bat` | — | **一键安装**（Windows）：查 Node/Python、装依赖、自检，默认国内镜像 |
| `tools/start-ocr.ps1` / `.bat` | — | **一键启动**（Windows）：自动用 `.venv`，端口占用检测 |

### 1.2 开发与验收

| 文件 | 说明 |
| --- | --- |
| `README.md` | 面向使用者的安装与配置说明 |
| `package.json` / `package-lock.json` | Node 测试依赖与脚本入口，版本已锁定 |
| `test/e2e.js` | 浏览器端 mock 回归（73 项断言） |
| `test/security.test.cjs` | 配置隔离与凭据残留检查（6 项） |
| `test/test_ocr_server.py` | OCR 服务 HTTP 边界测试（16 项） |
| `test/live-smoke.js` | 真实站点只读冒烟（14 项，需自备网络） |
| `test/live-e2e.js` | 真实站点长跑（需自备会话 token） |
| `test/runtime.cjs` | 测试运行时解析（依赖路径可配置，不再硬编码） |
| `test/test-hooks.cjs` | 测试专用插桩，**不会进入安装产物** |
| `tools/check.cjs` | 语法 / 版本一致性 / 面板控件绑定 / 凭据残留静态检查 |
| `tools/eval-ocr.py` | OCR 准确率评估（可复现） |
| `tools/captcha-samples/` | 60 张真实验证码 + 人工标注 `labels.json` |
| `docs/DELIVERY.md` | 本文档 |
| `docs/OCR.md` | OCR 子系统专章 |
| `docs/CHANGELOG.md` | 版本历史 |
| `docs/panel-*.png` | 面板截图（由 Playwright 实跑生成） |

> `test/`、`tools/`、`docs/` 均**不参与运行**，删除它们不影响脚本工作。

---

## 二、运行环境

| 组件 | 要求 | 本次验收环境 |
| --- | --- | --- |
| 浏览器 | Chrome / Edge / Firefox 任一 + Tampermonkey | Chrome（Playwright Chromium 1228） |
| Node.js | ≥ 20（仅测试需要） | v24.14.1 |
| Python | ≥ 3.9（仅本地 OCR 需要） | 3.12.7 |

运行时**没有** Node/Python 依赖：脚本本身是纯浏览器 JS，OCR 服务不装也能用（走大模型通道）。

---

## 三、安装部署

### 3.1 安装脚本（必做）

1. 浏览器安装 [Tampermonkey](https://www.tampermonkey.net/)。
2. Tampermonkey 图标 → **添加新脚本**。
3. 用 `tuozhi-course-helper.user.js` 的**全部内容**覆盖编辑器里的模板。
4. `Ctrl/Cmd + S` 保存。
5. 打开课程页，确认右下角出现「网课助手」面板。

> 脚本声明了 `@grant GM_xmlhttpRequest / GM_setValue / GM_getValue / GM_registerMenuCommand` 与 `@connect *`。后者用于调用任意大模型接口与本地 OCR 服务，属于功能性必需。

### 3.2 本地 OCR（推荐，可选）

```bash
# macOS / Linux —— 一键（推荐）：建 .venv + 装依赖 + 自检，实测约 65 秒
bash tools/setup-ocr.sh
bash tools/start-ocr.sh                     # 默认 8000，端口可传参

# Windows —— 双击也可以，等价于下面两行
tools\setup-env.bat
tools\start-ocr.bat                         # 默认 8000，端口可传参
```

Windows 脚本默认走国内镜像（npm `registry.npmmirror.com`、pip 清华 TUNA、Electron `npmmirror.com`），
只写项目内 `.npmrc` 与 `.venv\pip.ini`，不改全局配置；`-NoMirror` 可切回官方源，
`-WithConsole` 会连同控制台（Electron）依赖一起装。

或者手动：

```bash
python3 -m pip install -r requirements.txt   # 约 350 MB
python3 tools/ocr-server.py
```

> 安装体积无法压缩：`opencv`(~119 MB)、`onnxruntime`(~80 MB)、`ddddocr` 自带模型(~85 MB) 都是硬依赖。

启动成功会打印：

```
Local OCR ready: http://127.0.0.1:8000/ocr
Token protection: disabled (set TZH_OCR_TOKEN to enable)
Sample capture: <项目目录>/tools/captcha-samples/collected
```

可选环境变量：

| 变量 | 作用 | 默认 |
| --- | --- | --- |
| `TZH_OCR_TOKEN` | 开启本地鉴权，客户端需在面板填同一串 | 空（不鉴权） |
| `TZH_OCR_ORIGINS` | 追加允许的精确 Origin，逗号分隔 | 空 |
| `TZH_OCR_ORIGIN_SUFFIXES` | 追加允许的域后缀，逗号分隔 | `tuozhikj.com`、`xinghanjjkj.com`、`lingnankeji.com`（各放行其全部子域） |
| `TZH_SAMPLE_DIR` | 样本落盘目录 | `tools/captcha-samples/collected` |

服务只监听 `127.0.0.1`，校验 Host 头、限制请求体积与图片像素、拒绝未知 Origin。

---

## 四、配置项全表

面板 ⚙ 展开后可改。全部配置存放在 Tampermonkey 存储（键名 `tzh_cfg_v1`），换浏览器不保留，清扩展数据会丢。

### 4.1 播放控制

| 键 | 默认 | 含义 |
| --- | --- | --- |
| `active` | `false` | 总开关。面板「激活/停止」，翻页后保持 |
| `mute` | `true` | 静音播放 |
| `autoStart` | `true` | 进入播放页自动开播 |
| `keepPlaying` | `true` | 被暂停后自动恢复（**手动暂停也会被抢**，看 8.3） |
| `speed` | `1` | 播放倍速 0.25–16 |
| `fixStudyTime` | `true` | 纠正被浏览器节流的学时上报 |
| `fastMode` | `false` | 按视频进度上报（配合倍速；**有被判异常的风险**） |
| `autoNext` | `true` | 播完自动下一集 |
| `mouseForge` | `true` | 伪造人类鼠标轨迹（对抗 `/service/mouse_log`） |
| `autoEscape` | `true` | 点选验证码图片加载失败时自动跳过 |

### 4.2 验证码识别

| 键 | 默认 | 含义 |
| --- | --- | --- |
| `solveCaptcha` | `true` | 自动识别验证码总开关 |
| `ocrMode` | `llm` | `llm` 只用大模型 / `local` 只用本地 OCR / `auto` 本地优先回落 |
| `ocrLocalUrl` | `http://127.0.0.1:8000/ocr` | 本地 OCR 地址（`/samples` 由它推导） |
| `ocrLocalToken` | `''` | 与 `TZH_OCR_TOKEN` 对应 |
| `ocrStyle` | `chat` | `chat` = `/v1/chat/completions`；`responses` = `/v1/responses` |
| `ocrBase` | `https://api.openai.com/v1` | 接口 Base URL |
| `ocrKey` | `''` | API Key |
| `ocrModel` | `gpt-4o-mini` | 必须支持图片输入 |
| `ocrPrompt` | `''` | 自定义提示词，留空用内置纯 OCR 表述 |
| `ocrTimeout` | `30000` | 单次请求超时（毫秒），上限 180000 |
| `ocrScale` | `5` | 送模型前放大倍数 1–10 |
| `ocrCharsetFix` | `true` | `0/O → Q` 字符集修正 |

### 4.3 登录与调试

| 键 | 默认 | 含义 |
| --- | --- | --- |
| `loginAutoSubmit` | `true` | 填完验证码后自动提交登录 |
| `ocrSampleLog` | `false` | **采集验证码样本**（开发调试，见 OCR.md 第六节） |
| `secOpen` | `{}` | 面板折叠状态（UI 偏好） |

> 脚本**不保存**任何账号密码。登录页的账号密码完全依赖站点自己的「保持登录状态」回填。

---

## 五、使用流程

```
打开课程视频页  →  点右下角「激活」  →  走人
```

脚本接管后依次发生：

1. 静音播放；切后台不暂停（补丁：`visibilitychange`/`freeze` 监听不被丢弃，`document.hidden` 恒 false）
2. 按真实播放时长纠正学时上报值（只纠正、不虚报）
3. 遇到 `need_code=1` → 自动识别 → 填入 → 点「开始播放」
4. 视频放完 → 轮询服务端 `#study-state`，**确认判定「学完」才跳下一节**（服务端有串行解锁校验）
5. 掉登录态 → 登录页自动填验证码 → 有凭据就自动提交 → 回到中断的视频页

面板实时显示：节点号、视频进度、本会话已播秒数、验证码识别结果、下一集跳转。

---

## 六、架构与数据流

### 6.1 脚本模块划分

单文件按注释分区，逻辑上等价于以下模块：

| 分区 | 职责 |
| --- | --- |
| 0 基础环境 | `GM_*` 包装、配置读写、版本号 |
| 1 反节流 / 反作弊 | 可见性伪装、焦点伪装、localStorage 互斥屏蔽、可逆恢复 |
| 2 学时统计 | 真实播放秒数、XHR/beacon 出口纠正、响应监控 |
| 2b 鼠标埋点 | 合成人类轨迹、补齐过短轨迹 |
| 3 识别 | 图片转 dataURL、本地 OCR、大模型调用、提示词策略、字符集归一化 |
| 3b 样本采集 | 采集 / 标记误识别 / 落盘或内存缓冲 / 导出 |
| 4 面板 UI | Shadow DOM（closed）、折叠分组、日志、进度查询 |
| 5 播放页 | 下一节查找、学完判定、验证码处理、点选验证码解算 |
| 6 登录页 | 验证码填充与提交解耦、登录后回跳 |
| 7 启动 | 路由判断、菜单命令、只读诊断接口 |

### 6.2 关键数据流

```
学时上报：  页面计时器 ──► XHR.send / sendBeacon 拦截 ──► 改写 studyTime ──► /user/node/study
                                                              │
                                                              └──► 响应监控 ──► 被拒告警 / 样本标记

验证码：    <img /service/code> ──► canvas 取图（绝不重新请求，避免刷新会话验证码）
                                  ├──► 本地 OCR /ocr
                                  └──► 大模型 chat|responses
                                        │
                                        ▼
                                 归一化 → 填值 → 派发 mousedown（真人标记）→ 点「开始播放」
                                        │
                                        ▼
                                 图片已被刷新？→ 丢弃结果（stale guard）
```

### 6.3 并发与竞态处理

所有异步识别结果在**落地前**都会二次校验：

- 图片 `src` / `currentSrc` / `naturalWidth` / `naturalHeight` 未变
- 图片 `MutationObserver` 修订号未变
- 目标输入框未被用户手工修改
- 控制代际（`controlEpoch`）未因「停止 / 改配置 / 页面卸载」而递增

任一不满足即抛 `STALE_RESULT` 并丢弃，不写入、不提交。

---

## 七、接口契约

### 7.1 站点侧（脚本消费）

| 接口 | 方法 | 说明 |
| --- | --- | --- |
| `/user/node?nodeId=X` | GET | 播放页 |
| `/user/node/study` | POST | 学时上报，`{nodeId, studyId, studyTime, code?, close?}` |
| `/service/code` | GET | 验证码图片（**会话绑定，必须用页面已加载的那张**） |
| `/service/mouse_log` | POST | 鼠标埋点（前端调用已被注释，后端存在但表未建） |
| `/user/study_record?courseId=X` | GET | 学习记录页，用于解析进度 |
| `/mo_course/chapter/{courseId}` | GET | 章节列表，用于兜底找下一节 |

`/user/node/study` 成功返回：

```json
{"state":0,"studyId":59398910,"status":true,"msg":"提交学时成功!"}
```

被拒时可能带 `need_code`（1 = 图片验证码，2 = 第三方点选）或 `refresh_code`。

### 7.2 本地 OCR 服务侧（脚本调用）

| 端点 | 方法 | 请求 | 响应 |
| --- | --- | --- | --- |
| `/health` | GET | — | `{"ok":true,"engine":"ddddocr"}` |
| `/ocr` | POST | `{"image":"data:image/png;base64,..."}` 或原始图片字节 | `{"text":"AB12"}` |
| `/samples` | POST | 样本记录（见 OCR.md 第六节） | `{"ok":true,"id":...,"dir":...,"total":N}` |

鉴权：设了 `TZH_OCR_TOKEN` 时需请求头 `X-OCR-Token`，否则 401。

错误码：`400` 参数错误 / `401` 缺 token / `403` Host 或 Origin 非法 / `404` 路由不存在 / `408` 读体超时 / `413` 超限 / `415` 类型不支持 / `429` 引擎忙 / `500` 推理失败（不回传内部细节）。

---

## 八、测试与验收

### 8.1 一键验收（离线，无需账号）

```bash
npm ci
npm run check                                                  # 静态检查
npm run test:offline                                           # 6 项安全隔离
npm run test:browser                                           # 73 项浏览器 mock
python3 -m unittest discover -s test -p 'test_*.py'            # 16 项 OCR 服务
```

本次交付实测结果：

| 套件 | 结果 |
| --- | --- |
| `tools/check.cjs` | 7 个 JS 文件语法 OK；面板绑定 22 个控件全部存在；无脚本存储凭据；版本三方一致 |
| `test/security.test.cjs` | **6 passed, 0 failed** |
| `test/e2e.js` | **73 passed, 0 failed** |
| `test/test_ocr_server.py` | **16 tests OK** |

### 8.2 依赖解析（换机器时）

```bash
PLAYWRIGHT_MODULE=/path/to/playwright-core \
CHROMIUM_PATH="/path/to/chrome" npm run test:browser
```

### 8.3 真机测试（需要你自己提供环境）

```bash
TZH_BASE=https://<学校子域>.tuozhikj.com npm run test:live:smoke   # 只读，14 项
TZH_BASE=https://<学校子域>.tuozhikj.com \
TZH_TOKEN=<浏览器里的 token cookie> npm run test:live:e2e  # 长跑，会真实播放
```

> **本次交付未执行真机长跑**（无可用会话）。真机行为结论来自历史实测日志，已在 README 中标注。

### 8.4 验收判定标准

- [x] `npm run check` 全绿
- [x] 三套离线测试全绿
- [x] 安装产物不含 `__testTzh` 等测试插桩
- [x] 安装产物不含硬编码会话 token
- [x] 面板所有绑定控件在 DOM 中真实存在
- [x] 脚本与 `package.json` 版本号一致
- [ ] 真机连续跑完 2 节课程（需由使用方在有会话的环境执行）

---

## 九、已知限制与风险

### 9.1 功能性限制

1. **点选验证码（`need_code=2`）的上游服务已下线**
   `shixun.kaikangxinxi.com` 的机器已不存在（多地域 TCP 443 全超时）。脚本实现了完整解算（读图标名 → 大模型给坐标 → 在 `.xcaptcha_imgbox` 派发 click），但图片永远加载不出来，实际走「8 秒后自动跳过」。该 widget 的成功回调**只恢复本地播放，不回传站点**。

2. **自动下一集依赖页面结构**
   依次尝试：`.detmain-navs` 当前项的下一个兄弟 → 「下一节」按钮 → 本页 nodeId 链接 → 章节页 → 本地缓存。站点改版需要跟进。

3. **登录完全依赖站点回填凭据**
   站点只从 `localStorage.userName/passWord` 回填（需勾过「保持登录状态」）。脚本不保存、也不应保存账号密码。

### 9.2 识别准确率

本地 OCR 在 **60 张自有样本**上：原始 80.0% → 2 倍放大 85.0% → 加字符集修正 **93.3%**（逐字符 95.8%）。

**必须说清**：字符修正规则是在同一批样本里发现的，**没有独立验证集**；Wilson 95% 区间约 84%–97%；「重试后成功率」假设每次失败独立。这些数字用于判断量级，不构成长期保证。详见 `docs/OCR.md`。

### 9.3 行为与合规风险

1. `keepPlaying` 会与手动暂停抢控制权。想停下来看别的，请取消勾选该项或点「停止」。
2. `fastMode` 会在断点续播时把上次进度再报一次，服务端累计快于真实播放，属于与站点统计模型不一致的行为，**更容易被规则命中**。默认关闭。
3. 脚本修改了页面可见性、焦点、鼠标轨迹与 `localStorage` 返回值。这些属于**对抗站点反作弊**的行为，可能违反学校课程考核规定，后果自行承担。
4. 不建议多账号、多标签并发。

---

## 十、排错手册

| 现象 | 排查方向 |
| --- | --- |
| 面板没出现 | Tampermonkey 脚本是否启用；`@match` 是否覆盖当前域名 |
| 视频不自动播放 | 浏览器要求用户手势，先点一下页面；或点「激活」 |
| 验证码不识别 | 看日志具体报错；检查 `ocrMode` 与对应通道配置；本地服务是否在跑（`curl 127.0.0.1:8000/health`） |
| 登录页卡在「正在识别」 | 大模型超时。日志每 10 秒打心跳；调大「超时(毫秒)」或换更快的模型 |
| 学时不涨 | 日志出现「学时被拒」说明服务端未接受；确认 `fixStudyTime` 开启；确认不是多标签 |
| 不跳下一集 | 日志会写明「没有下一集：<原因>」，据此判断是目录解析还是服务端未判定学完 |
| 想调试 | 控制台 `__tzh.state()` 看状态，`__tzh.diag()` 导出完整诊断 |

**诊断接口只读**：`__tzh` 上仅暴露 `version / state / diag / logs / config`，均为冻结对象，不含 key、密码或发起特权请求的能力。

---

## 十一、变更记录

完整版本历史见 [`CHANGELOG.md`](CHANGELOG.md)。本节只保留当前版本要点。

**1.2.0（交付版）**

- 新增验证码样本采集（默认关闭），被服务端判错的样本单独标记为 `rejected`
- 本地 OCR 服务新增 `/samples` 落盘端点、可选 token、Host/Origin 校验、体积与像素限制
- 移除脚本内置的账号密码配置，并自动清理旧版本残留字段
- 页面调试接口收敛为只读快照，不再暴露配置引用
- 面板改用 closed Shadow DOM
- 异步识别结果增加图片版本 / 输入框 / 控制代际三重校验
- 面板新增「开发调试」分组

## 十二、交付确认

| 项 | 状态 |
| --- | --- |
| 安装产物可独立运行（不依赖 `test/`、`tools/`） | ✅ |
| 一键安装脚本实测跑通 | ✅ 65 秒（macOS / Python 3.12） |
| 一键启动脚本实测跑通 | ✅ `/health` 与真实识别均正常 |
| 面板可显示本地服务在线/离线状态 | ✅ |
| 离线测试全绿 | ✅ |
| 文档与代码一致 | ✅ |
| 已知限制已如实记录 | ✅ |
| 真机长跑 | ⬜ 待使用方执行 |
| 许可证 | ✅ PolyForm Strict 1.0.0 |

**接手方最小验证路径**：装脚本 → 打开一节视频 → 点「激活」 → 看面板日志是否出现「播放页就绪」与学时上报，即可确认基础链路正常。
