# 平台探测：haiqikeji 独立前端（Vue 3 SPA）

> 结论：`*.haiqikeji.com` **不是**拓知/星瀚/岭南那套 jQuery 服务端渲染的白牌实例。
> 它是另一套独立前端（Vue 3 + webpack 打包的 SPA），页面结构、路由、接口、播放器实现
> 都与拓知系不同源，不能通过 `extends` 复用驱动，必须单独写驱动。
>
> 本文所有主机名、账号 ID、课程 ID、节点 ID、标题均为占位或示例值；
> 真实学校子域、真实学号、真实课程与节点 ID 不进入仓库。

## 1. 判据：为什么不能继承拓知驱动

| 维度 | 拓知 / 星瀚 / 岭南 | haiqikeji |
|---|---|---|
| 前端形态 | jQuery 服务端渲染 + `/static/user/js/video.js` | Vue 3 SPA，`chunk-vendors` + `app.js` + 按路由异步 chunk |
| 页面路由 | `/user/node?nodeId=` | `/student/course-study?id=<courseId>`（切换章节不更新 URL） |
| 播放页 DOM | `#videoContent video`、`.detmain-navs`、`#study-state` | `.course-chapters .section-item`、`<video class="video-player">` |
| 章节数据 | 服务端直出目录 HTML | `GET /api/user/yee_node_select` 返回章 → children 树 |
| 学时上报 | 页面内 `setInterval` + `POST /user/node/study` | `study_session_start` / `study_session_heartbeat` / `study_session_end` |
| 验证码 | `need_code=1` 图片码 / `need_code=2` 点选 | 登录页有图片验证码；学习播放流程未观察到验证码 |

因此新插件是 **档 1 引擎型**（`manifest.json` + 手写 `driver.js`），不声明 `extends`、不复制其它平台的引擎。

## 2. 路由

| 路由 | 用途 |
|---|---|
| `/student/home` | 学生首页 |
| `/student/course-detail/:id` | 课程详情 |
| `/student/course-study?id=<courseId>` | **课程学习页**（播放器） |
| `/student/course-study-record` | 学习记录 |
| `/student/my-courses` | 我的课程 |
| `/student/login` | 登录页 |
| `/course`、`/course/:id`、`/course/play/:id` | 公开课/门户课程页 |

学习页的 URL **只有课程 ID**：切换章节时不写 `nodeId`，当前节点只能从 DOM 的
`.section-item.active` 和章节接口的扁平顺序推断。

## 3. 前端资源指纹（用于判断租户是否同版本）

| 资源 | 大小 | SHA-256 |
|---|---|---|
| `/static/js/app.32e99189.js` | 119154 B | `bdd6369d1651cbd7f36b245eee0898a46f7e74b1ba00b7e5ef3aee794ef4c41f` |
| `/static/js/3495.d14beafe.js`（课程学习页 chunk） | 27233 B | `6c23fe5c30ab614c28e72346fb5249bc5e855276334d2ca4130eb47dd388d816` |

> 这两个哈希只对应本次探测的发布版本；前端发版后哈希会变，不能当作长期白名单。
> 判断是否仍兼容，优先看下文的接口形状与 DOM 选择器是否还成立。

## 4. 鉴权与账号信息

- 登录成功后 `localStorage.student_token` 保存 token，`localStorage.userInfo` 保存用户对象
  （至少包含 `id`、`number`、`schoolId`）。
- 业务接口的请求头是 **`Authorization: <student_token 原值>`**，没有 `Bearer ` 前缀。
  实测不带该头访问 `/api/user/yee_node_select` 返回 `401 {"code":401,"msg":"缺少Authorization"}`。
- `GET /api/course/selectdomain?domain=<hostname>` 取当前学校；`GET /api/captcha` 取登录图片码，
  `POST /api/verify` 校验；`GET /api/user/login?number&password&schoolId` 登录。
- 控制台当前没有凭据存储，所以本插件 **不声明 `autoLogin`**；登录由用户在嵌入页里手动完成。

## 5. 关键接口（均以 `/api` 为前缀）

### 5.1 课程列表

`GET /user/yee_my_course_list?schoolId&studentId&type=0&pageNum=1&pageSize=100`

返回 `{ code: 200, data: [{ id, courseName, credit, ... }] }`（也可能把列表包在 `list` / `records` / `rows` 里，
驱动对四种形状都做了兜底）。

### 5.2 课程详情

`GET /user/yee_my_course_detail?schoolId&courseId&studentId`

返回 `{ code: 200, data: { course: { id, name, credit, ... }, teacher: {...} } }`。
驱动只取 `data.course.name` 作为看板里的课程标题。

### 5.3 章节树

`GET /user/yee_node_select?courseId&schoolId&studentId`

返回 `{ code: 200, data: [ { id, name, sort, children: [ ... ] } ] }`。

节点字段：`id`、`name`、`sort`、`tabVideo`、`tabWork`、`tabExam`、`tabFile`、`tabVote`、`localFile`、`videoDuration`。

- `tabVideo === 1` 且 `tabExam !== 1` → 视频节点。
- `tabExam === 1` → 考试节点（如「期末考试」），不能当视频切。
- `localFile` 是 mp4 直链，带 CDN 签名，过期时间由服务端控制。
- **实测该接口扁平后的节点顺序与页面 `.section-item` 的 DOM 顺序逐项一致**；驱动依赖这个对应关系，
  不依赖标题匹配（标题可能重复）。

### 5.4 学习进度

`GET /user/get_study_progress?schoolId&userId&courseId`

返回 `{ code: 200, data: { summary: {...}, nodeProgressList: [...] } }`。

`nodeProgressList[]` 关键字段：`nodeId`、`nodeName`、`chapterName`、`progressPercent`、
`progressRatio`、`state`、`statusText`、`videoDuration`、`watchDuration`、`watchCount`、
`startTime`、`completeTime`。

驱动只用 `nodeId` + `progressPercent`（`100` 视为已完成）做「跳过已完成」判断，不修改任何进度。

## 6. 播放器与学时上报

`VideoPlayer` 组件渲染原生 `<video class="video-player" controls referrerpolicy="no-referrer">`，
`src` 来自节点的 `localFile` 直链。

播放时站点自己会：

1. `POST /user/study_session_start { schoolId, userId, nodeId, courseId, terminal: "web" }` 取 `sessionId`；
2. 每 30 秒 `POST /user/study_session_heartbeat { sessionId, progress: String(floor(currentTime / duration * 100)) }`；
3. 结束时发 `progress=100` 的心跳到 `study_session_end`；
4. 切换节点时对旧 session 先发心跳再 end。

**驱动不调用、不伪造、不重放这些接口**。学时是否记录由站点自己的播放器决定；驱动只保证
`<video>` 在播放、结束后切到下一节。

反作弊行为：

- `onTimeupdate`：若 `currentTime - 上次记录 > 2`，强制拉回上次位置 → **禁止拖拽进度条**。
- `onRatechange`：强制 `playbackRate = 1` → **不能倍速**，因此本插件不提供 `speed` 开关。
- `onPause` 为空 —— 站点不会自动恢复播放，隐藏窗口时由驱动按 `keepPlaying` 尝试恢复。

## 7. 控制台适配

新增插件：`console/plugins/haiqi-course/`

```
manifest.json      # match: https://*.haiqikeji.com/*
driver.js          # 手写 __cph 适配层
```

`startUrl` 使用 `https://{{school}}.haiqikeji.com/student/home`，由账号配置填 `school` 占位符。

驱动实现：

| 能力 | 实现 |
|---|---|
| `getState()` | 从 `localStorage.userInfo` / `student_token` 读账号；从 URL 取 `courseId`；从 `.section-item.active` + 章节接口取当前节点；从 `<video>` 取 `watchedSec/totalSec/percent` |
| `applyConfig()` | 白名单：`autoStart`、`mute`、`autoNext`、`skipCompleted`、`keepPlaying`、`nextDelay` |
| `command('play' / 'pause' / 'next' / 'refresh' / 'discoverCourses')` | 直接操作 `<video>`、点击下一个 `.section-item`、重新拉章节/进度、枚举课程 |
| 自动开播 | `autoStart` 为真且视频 ready 时 `muted=true; play()` |
| 自动下一节 | 监听 `ended`，等 `nextDelay` 秒后按章节顺序找下一个视频节点；跳过 `tabExam` 节点和已完成节点 |
| 后台恢复 | `visibilitychange` 到 hidden 时若视频被暂停，尝试 `play()` |
| 事件 | 每秒采样差量，按 `status` / `lesson` / `progress` / `error` / `log` 上报 |

站点自身负责的 `progressReport` 能力为真：驱动上报的是页面内 `<video>` 的真实进度，不是服务端学时。

## 8. 未验证 / 风险

- 登录流程未做自动化：控制台没有凭据存储，登录验证码也没有接入；用户需在嵌入页手动登录。
- 已在单个租户、单个课程上做真实 Chrome 注入验证（见 §8.1）；**没有跨租户哈希比对**，也没有长时间连续播放验证。
- 前端发版可能改 chunk 名、接口字段或 DOM 类名；驱动对接口失败有降级（DOM 顺序切节），但无法保证长期兼容。
- 章节接口返回的 `localFile` 是带签名的 CDN 直链，过期/换签由站点控制，驱动不缓存、不重写。
- 公开课 `/course/play/:id` 与学习页不是同一套播放器，本插件不承诺公开课能计入任何进度。
- 考试/作业节点只做跳过，不自动作答 —— 本工具不涉及考试内容。

### 8.1 真实浏览器验证（2026-12-09）

在登录后的真实页面（`/student/course-study?id=<示例课程ID>`）注入 `driver.js` 进行验证，
使用临时 `__cphHost` 收集事件，验证后刷新页面清除注入。结果：

| 项目 | 结果 |
|---|---|
| 脚本注入 / `__cph` 契约 | 成功，`Object.isFrozen(__cph) === true`，`getState()` 不含 token |
| 章节接口 | 65 个节点（64 个视频 + 1 个期末考试），`catalogSize=65` |
| 课程标题 | 从 `yee_my_course_detail` 读到示例课程名，不依赖 `.course-title`（后者是当前课时标题） |
| 当前课时 | 能按 `.section-item.active` + 章节扁平顺序定位到视频节点与 `index/total` |
| `command('next')` | 成功切到下一个视频节点，DOM 仅一个 `.active`；测试后已点回原节点 |
| `ended` 事件路径 | 合成 `ended` 事件后按 `nextDelay` 自动切节，路径正常 |
| `autoStart` | 在已完成节点上短时验证：`muted=true` 后 `play()`，`playing` 变为 `true`；`command('pause')` 后恢复 `false` |
| `discoverCourses` | 返回 2 门课程（示例课程 A/B），带 `Authorization` 头 |
| 事件 | 仅 `status` / `lesson` / `log`，无 `error` |

未验证：登录页自动登录、跨租户、真实视频从 0 到结束的长跑、公开课。测试账号的既有进度未被覆盖；
`autoStart` 测试选的是服务端已标记 100% 的节点。

## 9. 脱敏约定

- 仓库中只出现运营方域名 `haiqikeji.com` 与通配 `*.haiqikeji.com`；
  真实学校子域一律写成 `<school>`。
- 文档中的课程名、章节名、账号 ID、课程 ID、节点 ID 全部为示例占位，不是真实数据。
- `console/plugins/haiqi-course/manifest.json` 的 `notes` 也只保留平台能力与反作弊结论，不含真实标识。
