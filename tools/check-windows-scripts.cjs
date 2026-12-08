'use strict';
/* Windows 一键脚本的静态检查。
 *
 * 这些脚本只能在 Windows 上真跑，所以把「真跑之前就能静态发现的问题」挡在 CI 里：
 *   1. .ps1 必须是 UTF-8 with BOM —— PowerShell 5.1 按 ANSI 解码无 BOM 的文件，
 *      中文注释和提示会变成乱码，甚至整段语法报错。
 *   2. .bat 必须不带 BOM —— cmd.exe 会把 BOM 当命令的一部分，第一条命令直接失败。
 *   3. 括号 / 引号 / here-string 平衡 —— 没有 PowerShell 运行时也能发现大部分手误。
 *   4. 默认镜像地址必须真的写的是国内源（防止以后被改回官方源而没人发现）。
 */
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const PS_FILES = ['tools/setup-env.ps1', 'tools/start-ocr.ps1'];
const BAT_FILES = ['tools/setup-env.bat', 'tools/start-ocr.bat'];

const errors = [];
const fail = (msg) => errors.push(msg);

function readBuf(rel) {
  const abs = path.join(root, rel);
  if (!fs.existsSync(abs)) {
    fail(rel + '：文件不存在');
    return null;
  }
  return fs.readFileSync(abs);
}

function checkEncoding(rel, buf, wantBom) {
  const hasBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  if (wantBom && !hasBom) fail(rel + '：缺少 UTF-8 BOM（PowerShell 5.1 会把中文按 ANSI 解码，显示乱码）');
  if (!wantBom && hasBom) fail(rel + '：不应带 BOM（cmd.exe 会把 BOM 当成命令的一部分）');
  if (!buf.includes(Buffer.from('\r\n'))) fail(rel + '：应使用 CRLF 换行（Windows 记事本 / cmd 的兼容性）');
  if (buf.includes(Buffer.from([0x00]))) fail(rel + '：包含 NUL 字节，不是文本文件');
}

/* 逐字符扫描，跳过注释与字符串，返回未闭合的括号位置。
 * 支持 PowerShell 的：单引号（'' 转义）、双引号（` 转义、" 转义）、
 * # 行注释、<# #> 块注释、@' '@ / @" "@ here-string。 */
function scanBalance(rel, src) {
  const stack = [];
  const pairs = { '}': '{', ')': '(', ']': '[' };
  let i = 0;
  let line = 1;
  const n = src.length;

  while (i < n) {
    const c = src[i];

    if (src.startsWith('<#', i)) {
      const end = src.indexOf('#>', i + 2);
      if (end === -1) { fail(rel + '：块注释 <# 未闭合'); return; }
      for (let k = i; k < end; k++) if (src[k] === '\n') line += 1;
      i = end + 2;
      continue;
    }
    if (c === '#') {
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (src.startsWith('@"', i) || src.startsWith("@'", i)) {
      const quote = src[i + 1];
      const term = quote + '@';
      const startLine = line;
      i += 2;
      while (i < n && src[i] !== '\n') i++;
      let closed = false;
      while (i < n) {
        if (src[i] === '\n') {
          line += 1;
          const j = i + 1;
          if (src.startsWith(term, j)) { i = j + term.length; closed = true; break; }
        }
        i++;
      }
      if (!closed) { fail(rel + '：第 ' + startLine + ' 行的 here-string 未闭合'); return; }
      continue;
    }
    if (c === "'") {
      const startLine = line;
      i++;
      let closed = false;
      while (i < n) {
        if (src[i] === "'") {
          if (src[i + 1] === "'") { i += 2; continue; }
          i++;
          closed = true;
          break;
        }
        if (src[i] === '\n') line += 1;
        i++;
      }
      if (!closed) { fail(rel + '：第 ' + startLine + ' 行的单引号字符串未闭合'); return; }
      continue;
    }
    if (c === '"') {
      const startLine = line;
      i++;
      let closed = false;
      while (i < n) {
        if (src[i] === '`') { i += 2; continue; }
        if (src[i] === '"') {
          if (src[i + 1] === '"') { i += 2; continue; }
          i++;
          closed = true;
          break;
        }
        if (src[i] === '\n') line += 1;
        i++;
      }
      if (!closed) { fail(rel + '：第 ' + startLine + ' 行的双引号字符串未闭合'); return; }
      continue;
    }
    if (c === '{' || c === '(' || c === '[') {
      stack.push({ c, line });
    } else if (c === '}' || c === ')' || c === ']') {
      const top = stack.pop();
      if (!top || top.c !== pairs[c]) {
        fail(rel + '：第 ' + line + ' 行的 ' + c + ' 没有对应的开括号');
        return;
      }
    }
    if (c === '\n') line += 1;
    i++;
  }
  for (const open of stack) fail(rel + '：第 ' + open.line + ' 行的 ' + open.c + ' 未闭合');
}

for (const rel of PS_FILES) {
  const buf = readBuf(rel);
  if (!buf) continue;
  checkEncoding(rel, buf, true);
  const src = buf.toString('utf8').replace(/^\uFEFF/, '');
  if (!src.startsWith('#Requires -Version 5.1')) fail(rel + '：首行应为 #Requires -Version 5.1');
  if (!/^\s*param\s*\(/m.test(src)) fail(rel + '：缺少 param() 声明');
  scanBalance(rel, src);
  console.log('windows script OK:', rel);
}

for (const rel of BAT_FILES) {
  const buf = readBuf(rel);
  if (!buf) continue;
  checkEncoding(rel, buf, false);
  const src = buf.toString('utf8');
  if (!/chcp 65001/.test(src)) fail(rel + '：缺少 chcp 65001（否则中文提示是乱码）');
  if (!/exit \/b %RC%|exit \/b 0/.test(src)) fail(rel + '：缺少 exit /b 返回码，调用方拿不到失败状态');
  console.log('windows script OK:', rel);
}

// 默认必须是国内镜像源；只检查 setup-env.ps1。
const setupBuf = readBuf('tools/setup-env.ps1');
if (setupBuf) {
  const src = setupBuf.toString('utf8');
  const required = [
    "https://registry.npmmirror.com",
    "https://pypi.tuna.tsinghua.edu.cn/simple",
    "https://npmmirror.com/mirrors/electron/",
  ];
  for (const url of required) {
    if (!src.includes(url)) fail('tools/setup-env.ps1：缺少默认镜像地址 ' + url);
  }
  if (/-NoMirror/.test(src) === false) fail('tools/setup-env.ps1：缺少 -NoMirror 开关');
  // 镜像只能写项目内配置，不能改成全局配置。
  if (/npm\s+config\s+set/.test(src)) fail('tools/setup-env.ps1：不要修改全局 npm 配置，应写项目级 .npmrc');
  if (/pip\s+config\s+set/.test(src)) fail('tools/setup-env.ps1：不要修改全局 pip 配置，应写 .venv\\pip.ini');
}

if (errors.length) {
  for (const e of errors) console.error('FAIL ' + e);
  process.exit(1);
}
console.log('windows setup scripts OK (' + (PS_FILES.length + BAT_FILES.length) + ' files)');
