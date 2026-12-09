# 平台差异探测：同源白牌部署 vs 拓知

> 结论先行：**这两个站点是同一套系统的两个租户部署**。播放器、样式表、学时上报、
> 反作弊逻辑**逐字节相同**；差异只在**门户模板**（首页/课程列表/课程详情/登录页）
> 和**租户域名**。因此适配方式是「新增一份 manifest + 继承现有驱动」，不复制任何代码。
>
> 本文所有主机名均已脱敏为 `<tenant>` 形式，不含真实学校子域、真实学号、真实节点 ID。

## 0. 后续新增的租户（未在本报告中实测）

| 租户域名 | 接入方式 | 依据 | 验证状态 |
|---|---|---|---|
| `*.lingnankeji.com` | `console/plugins/lingnan-course`，继承 `tuozhi-tuozhikj`；用户脚本 `@match` 同步增加 | **使用者确认**与拓知同属一套系统、可直接复用 | ⚠️ 未做静态资源哈希比对，未真机实测 |

> 与 §1 的哈希结论不同：上表这一条是**使用者口述的判断**，不是本文测出来的。若要升级为「已验证」，
> 按 §1 的方法抓三份同名资源比对 SHA-256 即可。在此之前按"能跑但未验证"对待。

> 另有一套**不同源**的独立前端 `*.haiqikeji.com`（Vue 3 SPA），不属于本文讨论的白牌实例，
> 其探测与适配见 [PLATFORM-HAIQI.md](PLATFORM-HAIQI.md)。

---

## 1. 证据：静态资源哈希对比

用同一份 `curl`（带 `Accept-Encoding: gzip`，解压后）分别抓取两个租户的同名资源：

| 资源 | 用途 | 大小 | SHA-256 前 16 位 | 是否相同 |
|---|---|---|---|---|
| `/static/user/js/video.js` | **学时播放器**（上报、验证码、反作弊） | 14181 B | `3d1291acaf79f924` | ✅ 相同 |
| `/static/user/css/style.css` | 播放页样式（含 `.detmain-navs`） | 90334 B | `e61199f38d9a9639` | ✅ 相同 |
| `/static/home/js/video.js` | 公开课播放器（**无学时上报**） | 855 B | `ca7e237a5da92e80` | ✅ 相同 |

三份文件在两个租户上**字节级完全一致**。这不是「相似」，是同一份发布产物。

判定依据：`/static/user/js/video.js` 里包含全部上报与反作弊逻辑（见 §4）；
`/static/home/js/video.js` 只有 ckplayer 封装和一个 `localStorage` 断点续播，**没有任何学时上报**。

---

## 2. 门户层：不同的模板

| 维度 | 拓知 | 同源白牌 |
|---|---|---|
| 门户模板目录 | `/static/user/` | `/static/school/<theme>/`（按学校主题分目录） |
| 首页 HTML | 88527 B，类名 `incourse` / `navs_default` / `menubtn` | 29430 B，类名 `in-course-slide` / `menu-btn` |
| 登录页 | 5462 B，有 `#login-title` | 6094 B，多 `apple-mobile-web-app-*` / `viewport`，无 `#login-title` |
| 课程详情 | 无 `/course/detail/<id>`（返回错误页） | 有，且直接给出 `nodeId` 链接 |
| 公开课路由 | — | `/node?courseId=&nodeId=` |

**登录表单字段完全一致**（这是自动登录能继续用的前提）：

```
#loginForm  #username  #password  #remember  #redirect
```

差异只在移动端 meta 与一个标题元素 —— 模板升级，不是接口变更。

---

## 3. 路由：学时播放页仍是同一个

| 路由 | 拓知 | 同源白牌 | 说明 |
|---|---|---|---|
| `/user/login` | 200 | 200 | 登录页 |
| `/user/index` | 302 → 登录 | 302 → 登录 | 我的课程（存在，需登录） |
| `/user/node?nodeId=` | 302 → 登录 | 302 → 登录 | **学时播放页**（存在，需登录） |
| `/user/study_record?courseId=` | 302 → 登录 | 302 → 登录 | 学习记录（存在，需登录） |
| `/user/course?courseId=` | — | 200（需登录） | **新增**：已选课程详情页 |
| `/user/course/chapter?courseId=` | — | 200（需登录） | **新增**：课程目录页 |
| `/node?courseId=&nodeId=` | 200（错误页） | 200（公开课/试看） | **不产生学时** |
| `/node?courseId=&nodeId=&click=1` | — | 200，7456 B | 仍只加载 `/static/home/js/video.js`，**仍无学时** |

关键判断：**已选课程的学时播放页仍是 `/user/node?nodeId=`**，没有变。
`/node?courseId=&nodeId=` 是公开课/试看，加载 `/static/home/js/video.js`，**不上报任何学时**，
不能当作可刷课程。

已验证：即使带上 `click=1`（"开始学习"按钮的跳转参数），`/node` 页面仍然只加载公开课播放器
（7456 B，有 `#video-file`，没有 `#video-nodeId` / `#study-state` / `#sign`）。
所以「开始学习」按钮在公开课上并不等于「进入可计学时的播放页」。

---

## 4. 反作弊机制逐条分析

以下全部来自 `/static/user/js/video.js`（两租户同一份）。**这段是唯一的行为真相，
不要凭猜测改适配层。**

### 4.1 `/service/sign`：服务端签名握手

页面由服务端渲染 4 个隐藏字段，播放器启动时立刻回传：

```js
var appId = $('#appId').val(), nonce = $('#nonce').val(),
    timestamp = $('#timestamp').val(), sign = $('#sign').val();

$.ajax({ url: '/service/sign',
  headers: { 'Authorization': sign },
  type: 'POST', timeout: 3000,
  data: { appId, nonce, timestamp, nodeId, userId, studyId, studyTime } });
```

- `sign` 走 **Authorization 头**，其余走表单体。
- 响应只 `console.log`，客户端不做任何判定 → **校验完全在服务端**。
- 含义：服务端要确认「这次上报来自它自己下发的页面」。客户端无法伪造，也不需要伪造 —— 字段本来就在页面里。

**对适配的影响**：不要碰这 4 个字段，也不要重放旧页面的 sign。刷新页面会让 nonce/timestamp 变化。

### 4.2 `studyTime`：客户端秒表

```js
setInterval(function () {
    ...
    if (playState == 'playing') { totalTime++; }
}, 1000);

var data = { nodeId: nodeId, studyId: studyId, studyTime: totalTime };
$.post('/user/node/study', data, ...);
```

- `totalTime` 是**客户端**每秒自增的计数器，只在播放状态自增。
- 上报字段名就是 `studyTime`，**没有 `playbackTime`**。全站检索 `playbackTime` 零命中。
- 服务端按会话累计（历史实测：服务端取各会话最大值累加）。
- 因此「学时准不准」取决于客户端计时是否真实 —— 这正是插件要修正的部分（浏览器后台节流会让
  `setInterval` 降到 1 次/分钟，导致少报；脚本用 `Date.now()` 计算真实播放时长来纠正，只补不虚报）。

### 4.3 `code + tw`：验证码里的「真人鼠标」标记

```js
var tw = '';
yzmBox.on('mousedown', function (e) { tw = '_'; });   // 仅真实按下才置位

// 提交时
data.code = code + tw;      // 真人 → "AB12_"；直接填 → "AB12"
```

同时页面里有一个**诱饵输入框**：

```html
<input id="yzCode" type="text" style="display:none" ...>   <!-- 隐藏 -->
<input type="text" ... placeholder="请输入验证码">          <!-- 可见 -->
```

```js
if ((yzmBox1.val() || '') == '') {   // 隐藏框为空 → 用可见框（正常路径）
    yzCode = yzmBox.val();
} else {                             // 隐藏框被填了 → 用隐藏框的值，且清空 tw
    yzCode = yzmBox1.val();
    tw = '';
}
```

- 隐藏框是 **honeypot**：正常用户看不到，也不会填。自动化脚本若「填满所有输入框」就会踩中。
- `tw` 是**鼠标交互证据**：`_` 表示用户在验证码框上真实按下过鼠标。

**对适配的影响（重要）**：现有脚本第 1708 行已经先派发 `mousedown` 再填值：

```js
shown.dispatchEvent(new W.MouseEvent('mousedown', { bubbles: true }));
```

jQuery 的 `.on('mousedown')` 不检查 `isTrusted`，所以 `tw='_'` 会被正确置位。
**这条无需改动**。同时 `findCaptchaInputs()` 只写 `shown`，不碰隐藏框 —— honeypot 也没踩。

### 4.4 `/service/mouse_log`：鼠标轨迹埋点（前端已注释）

```js
//记录鼠标行为轨迹,用于分析作弊,已完成的不在记录
var loged = (studyState == 2);
var sentLog = function () { if (loged) return; loged = true;
    //$.post('/service/mouse_log', {g: JSON.stringify(xlogs), nodeId: nodeId});   ← 注释掉了
};
document.body.addEventListener('mousemove', ...);   // 采集 x/y/t 三元组，上限 1500 组
```

- 采集逻辑在跑（`xlogs` 数组持续累积），但**上报那行是注释掉的**。
- 后端接口存在但历史上报错「表 yee_mouse_log 不存在」。
- 结论：**当前不构成实际风控**，但服务端随时可以打开。脚本的 `mouseForge` 选项保留为预防措施。

### 4.5 `need_code`：验证码分级

| 值 | 形态 | 处理 |
|---|---|---|
| `1` | 图片验证码（`/service/code` 会话绑定） | 可 OCR |
| `2` | 第三方点选 widget（`.xcaptcha_alert`） | 历史实测从未触发，保留逃生舱 |

两租户共用同一份 `video.js`，所以分级逻辑完全一致。

### 4.6 关闭页面的最后一次上报

```js
window.addEventListener('unload', function () {
    window.navigator.sendBeacon(studyUrl, form);   // { nodeId, studyId, studyTime, close: 1 }
});
```

`close: 1` 是「本次会话结束」标记。注意 `sendBeacon` 只发一次，且不受页面卸载影响。

---

## 5. 差异汇总（只看这张表就够）

| 层面 | 是否相同 | 说明 |
|---|---|---|
| 播放器脚本 | **相同**（同哈希） | 所有上报与反作弊逻辑一致 |
| 播放页样式 | **相同**（同哈希） | `.detmain-navs` 等选择器可用 |
| 学时接口 | **相同** | `POST /user/node/study` |
| 上报字段 | **相同** | `nodeId, studyId, studyTime, code?, close?` |
| `playbackTime` | **不存在** | 全站零命中，不要假设有这个字段 |
| 签名握手 | **相同** | `/service/sign` + `Authorization` 头 |
| 验证码 `tw` 标记 | **相同** | 现有脚本已正确处理 |
| 鼠标埋点 | **相同** | 前端仍注释掉 |
| 门户模板 | **不同** | 新版移动优先，`/static/school/<theme>/` |
| 登录表单字段 | **相同** | `loginForm/username/password/remember/redirect` |
| 学时播放路由 | **相同** | `/user/node?nodeId=` |
| 公开课路由 | 新增 | `/node?courseId=&nodeId=`，**无学时** |

---

## 5.1 运行时 DOM 核对（登录后实测）

登录后进入已选课程《示例课程》（`/user/course?courseId=<id>`）→「继续学习」跳
`/user/node?nodeId=<id>`，在真实页面执行只读探测，结果：

| 检查项 | 结果 | 对适配的意义 |
|---|---|---|
| 加载的播放器 | `/static/user/js/video.js?v=...` | 与拓知同一份脚本 |
| `#study-state` | 存在，值 `1` | `currentStudyState()` / `isNodeComplete()` 可用 |
| `#sign` | 存在，32 字符 | `/service/sign` 握手字段齐全 |
| `#appId` / `#nonce` / `#timestamp` | 16 / 32 / 10 字符 | 同上 |
| `#video-nodeId` | 存在 | `nodeIdFromUrl()` 的兜底可用 |
| `#video-file` | 存在且为 http 直链 | 原生 `<video>` 播放 |
| `#videoContent video` | 存在，时长 365.12 s | `currentVideo()` 的 `#videoContent video` 选择器命中 |
| `.detmain-navs a[href*=nodeId]` | 17 个 | 章节列表可枚举 |
| `.detmain-navs a.on` | 1 个，指向当前节 | `findNextNode()` 策略 0 命中 |
| 单标签锁 `localStorage` 键 | 1 个 | 与拓知相同的互斥机制 |
| 学习记录表（HTML） | 7 列，但**每行都是空占位** | 旧表格解析拿不到数据 |
| 学习记录数据源 | `GET /user/study_record.json?courseId=` | **新增 JSON 接口**，见 §5.2 |

**结论：学时播放页的 DOM 结构与拓知一致。**
唯一的实质性差异在「学习记录」：新租户不再服务端直出表格。
唯一的页面级差异是门户模板（首页/课程列表/登录页）和两个新增路由。

注意 `<video>` 元素的 `id` 是随机串（本次为随机 16 位），但引擎用的是
`#videoContent video` 与 `document.querySelector('video')`，不依赖 id，因此不受影响。

## 5.2 学习记录改成 AJAX JSON（实测）

新租户的 `/user/study_record?courseId=` 返回的 HTML 里，表格是**空壳**：

```html
<tr><td>视频章节名称</td>…<td>状态</td></tr>
<tr><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr>
```

真实数据由页面加载后发起的 XHR 拉取：

```
GET /user/study_record.json?courseId=<id>&_=<ts>
→ { status, list: [...], pageInfo: { recordsCount, pageCount, ... } }
```

`list[]` 每条的关键字段（注意命名容易误解）：

| 字段 | 含义 | 示例（示意值） |
|---|---|---|
| `id` | 章节节点号 | `"<节点号>"` |
| `name` | 章节名 | `"<示例章节>"` |
| `duration` | **已累计观看秒数**（不是视频总长） | `"<已看秒>"` |
| `videoDuration` | **视频总长**，格式 `HH:MM:SS` | `"00:00:00"` |
| `progress` | 进度 0–1 | `"0.00"` |
| `state` | 状态，**含 HTML 标签** | `"<span style=\"color:#2bbc66\">已学</span>"` |
| `viewCount` | 观看次数 | `"<次数>"` |
| `finalTime` | 最后观看时间 | `"<时间>"` |

三处容易踩的坑：

1. **`duration` 是已看秒数，不是视频长度** —— 未开始的章节 `duration` 为 `"0"`，
   总长要从 `videoDuration` 单独解析。
2. **`state` 带 HTML** —— 必须先剥标签再判断 `已学 / 未学完 / 未学`。
3. **未开始的章节 `videoDuration` 有值但 `duration` 是 0** —— 不能拿 `duration` 当分母。

`fetchProgress()` 现在优先走这个接口，解析失败才回退旧站的 HTML 表格。

## 6. 适配方式

新增 `console/plugins/xinghan-course/manifest.json`：

```json
{
  "id": "xinghan-course",
  "match": ["https://*.xinghanjjkj.com/*"],
  "extends": "tuozhi-tuozhikj"
}
```

只写 match 与 extends，**不复制驱动**。能力位与 19 个开关整套继承。

为此修掉了一个真实缺陷：继承只传了文件名，却到子插件目录里找文件，必然 ENOENT。
现在内部保存的是 `{ file, dir }` 引用，`dir` 指向**声明该文件的插件**。

同时驱动不再写死 `id`/`version`，改由注入方通过 `window.__cphPlugin` 传入 ——
否则同一份驱动被两个租户共用时，子插件会在事件与日志里冒充父插件。

---

## 7. 尚未验证的部分（不要当成已完成）

| 项 | 状态 | 证据 |
|---|---|---|
| 登录后播放页的真实 DOM | ✅ 已验证 | 见 §5.1 |
| `/service/sign` 是否真的校验 | ✅ 已观察 | 每次页面加载 POST 一次，返回**滚动的新 nonce/sign** + `status:true` |
| 学时上报是否被接受 | ✅ 已验证 | `POST /user/node/study` → `{"status":true,"studyId":121788,"msg":"提交学时成功!"}`，`studyRejects=0` |
| 是否真的换来学分 | ✅ 已验证 | 首节 `#study-state` 由 1 → **2**；记录 JSON 显示 `progress` 接近 1 且状态为「已学」；课程页显示已学习 1 个视频 |
| `need_code=1` 是否会被触发 | ⚠️ 未触发 | 连续播放约 13 分钟、跨 2 个章节，**一次未出现**；每个页面加载只有 2 张预加载验证码图 |
| 公开课是否真的不计学时 | ⚠️ 未实测 | 脚本层确认 `/static/home/js/video.js` 无任何上报；未实际播完 |
| 多窗口并行是否会触发风控 | ⚠️ 页面有明文警告，未实测 | **不要试**；按提示单标签串行播放 |

前两项决定「能不能自动刷」，后两项决定「会不会白刷」。**在补完之前不要批量跑。**

### 7.1 页面上的明文警告

新租户播放页顶部写着：

> 注意：请不要使用任何方式包括多窗口打开并行播放进行刷课，发现一次将会取消学时，再次发现会取消课时成绩。

这不是装饰性文案 —— 它说明服务端**有会话级检测**。所以：

- 不要同时开多个账号窗口刷同一门课
- 控制台的「多账号并发播放」在实现前必须先评估这条（`docs/CONSOLE.md` §10 已列为风险）
- 单账号内也应保持单标签串行，这与现有引擎的 `localStorage` 互斥机制一致
