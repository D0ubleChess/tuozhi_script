#Requires -Version 5.1
<#
.SYNOPSIS
    Windows 一键配置环境：Node.js + Python + 本地 OCR + 可选控制台依赖。

.DESCRIPTION
    1) 检查 Node.js (>=20) 与 Python (>=3.9)，缺失时可用 winget 自动安装
    2) 配置国内镜像（npm / pip / Electron），默认即启用
    3) 安装 npm 依赖
    4) 创建 .venv 并安装 OCR 依赖（约 350 MB，opencv/onnxruntime 是 ddddocr 的传递依赖）
    5) 自检并打印下一步

    镜像只写入项目内的 .npmrc 与 .venv\pip.ini，不改动你的全局 npm / pip 配置。

.PARAMETER NoMirror
    改用官方源（registry.npmjs.org / pypi.org）

.PARAMETER WithConsole
    同时安装 console/（Electron 控制台）的依赖；会自动设置 ELECTRON_MIRROR

.PARAMETER Yes
    不再询问，直接安装缺失的运行时

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File tools\setup-env.ps1

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File tools\setup-env.ps1 -WithConsole -Yes
#>
[CmdletBinding()]
param(
    [switch]$NoMirror,
    [switch]$WithConsole,
    [switch]$Yes
)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

function Say  ([string]$m) { Write-Host "[setup] $m" -ForegroundColor Cyan }
function Warn ([string]$m) { Write-Host "[warn ] $m" -ForegroundColor Yellow }
function Die  ([string]$m) { Write-Host "[error] $m" -ForegroundColor Red; exit 1 }
function Step ([int]$n, [string]$m) { Write-Host ''; Write-Host "[$n/6] $m" -ForegroundColor Cyan }

# ---------------- 镜像 ----------------
$NpmRegistry    = 'https://registry.npmmirror.com'
$PipIndex       = 'https://pypi.tuna.tsinghua.edu.cn/simple'
$PipHost        = 'pypi.tuna.tsinghua.edu.cn'
$ElectronMirror = 'https://npmmirror.com/mirrors/electron/'

if ($NoMirror) {
    $NpmRegistry = ''
    $PipIndex = ''
    Write-Host '[setup] 已指定 -NoMirror，使用官方源' -ForegroundColor Yellow
    $existingNpmrc = Join-Path $Root '.npmrc'
    if (Test-Path $existingNpmrc) {
        Warn '检测到已有 .npmrc（可能是上次镜像配置留下的），它仍会生效；如需官方源请手动删除'
    }
} else {
    Write-Host '[setup] 使用国内镜像：npm=npmmirror  pip=清华 TUNA' -ForegroundColor Yellow
}

if ($env:OS -ne 'Windows_NT') {
    Die '此脚本面向 Windows。macOS / Linux 请改用 tools/setup-ocr.sh'
}

# ---------------- 工具函数 ----------------
function Update-PathFromRegistry {
    $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $user    = [Environment]::GetEnvironmentVariable('Path', 'User')
    $env:Path = (@($machine, $user) | Where-Object { $_ }) -join ';'
}

function Confirm-Install ([string]$what) {
    if ($Yes) { return $true }
    $ans = Read-Host "$what 未安装，是否用 winget 自动安装？(y/N)"
    return ($ans -match '^(y|Y)')
}

function Install-WithWinget ([string]$id, [string]$what) {
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
        Warn '未找到 winget，无法自动安装'
        return $false
    }
    if (-not (Confirm-Install $what)) { return $false }
    Say "winget install $id ..."
    & winget install --id $id -e --accept-source-agreements --accept-package-agreements --silent
    if ($LASTEXITCODE -ne 0) {
        Warn "winget 安装 $id 失败（退出码 $LASTEXITCODE）"
        return $false
    }
    Update-PathFromRegistry
    return $true
}

function Get-NodeMajor {
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) { return $null }
    try {
        $v = & node -v 2>$null
        if ($v -match '^v(\d+)\.') { return [int]$Matches[1] }
    } catch { }
    return $null
}

function Resolve-Python {
    $candidates = @(
        @{ Exe = 'py';     Args = @('-3') },
        @{ Exe = 'python'; Args = @() },
        @{ Exe = 'python3'; Args = @() }
    )
    foreach ($c in $candidates) {
        if (-not (Get-Command $c.Exe -ErrorAction SilentlyContinue)) { continue }
        try {
            $exe = $c.Exe
            $argList = @($c.Args)
            if ($argList.Count -gt 0) {
                $out = & $exe $argList[0] -c "import sys;print('%d.%d'%sys.version_info[:2])" 2>$null
            } else {
                $out = & $exe -c "import sys;print('%d.%d'%sys.version_info[:2])" 2>$null
            }
            $line = (@($out) | Select-Object -Last 1)
            if ($LASTEXITCODE -eq 0 -and $line -match '^3\.(\d+)$') {
                if ([int]$Matches[1] -ge 9) {
                    return @{ Exe = $c.Exe; Args = $c.Args; Version = $line }
                }
            }
        } catch { }
    }
    return $null
}

# ---------------- 1. Node.js ----------------
Step 1 '检查 Node.js'
$nodeMajor = Get-NodeMajor
if ($null -eq $nodeMajor -or $nodeMajor -lt 20) {
    if ($null -ne $nodeMajor) { Warn "Node.js 版本过低（v$nodeMajor），需要 >= 20" }
    if (Install-WithWinget 'OpenJS.NodeJS.LTS' 'Node.js') {
        $nodeMajor = Get-NodeMajor
    }
}
if ($null -eq $nodeMajor -or $nodeMajor -lt 20) {
    Die @'
Node.js >= 20 不可用。

  推荐：winget install OpenJS.NodeJS.LTS
  国内镜像下载：https://npmmirror.com/mirrors/node/
  安装后重开一个新终端，再运行本脚本。
'@
}
$nodeVer = (& node -v) -replace '^v', ''
$npmVer = & npm -v
Say "Node.js v$nodeVer   npm $npmVer"

# ---------------- 2. Python ----------------
Step 2 '检查 Python'
$py = Resolve-Python
if ($null -eq $py) {
    if (Install-WithWinget 'Python.Python.3.12' 'Python 3.12') {
        $py = Resolve-Python
    }
}
if ($null -eq $py) {
    Die @'
Python >= 3.9 不可用。

  推荐：winget install Python.Python.3.12
  国内镜像：https://mirrors.huaweicloud.com/python/
  安装时务必勾选 "Add python.exe to PATH"，装完重开终端再运行本脚本。
'@
}
Say "Python $($py.Version)  ($($py.Exe) $($py.Args -join ' '))"

# ---------------- 3. npm 依赖 ----------------
Step 3 '安装 npm 依赖'
if ($NpmRegistry) {
    $npmrc = Join-Path $Root '.npmrc'
    "registry=$NpmRegistry" | Set-Content -Path $npmrc -Encoding ASCII
    $env:npm_config_registry = $NpmRegistry
    Say "已写入项目级 .npmrc → $NpmRegistry"
}
& npm install --no-audit --no-fund
if ($LASTEXITCODE -ne 0) { Die 'npm install 失败' }

# ---------------- 4. Python venv ----------------
Step 4 '创建 Python 虚拟环境'
$venv = Join-Path $Root '.venv'
$venvPy = Join-Path (Join-Path $venv 'Scripts') 'python.exe'
if (-not (Test-Path $venvPy)) {
    Say '创建 .venv ...'
    $pyExe = $py.Exe
    $pyArgList = @($py.Args)
    if ($pyArgList.Count -gt 0) {
        & $pyExe $pyArgList[0] -m venv $venv
    } else {
        & $pyExe -m venv $venv
    }
    if ($LASTEXITCODE -ne 0) { Die '创建虚拟环境失败' }
} else {
    Say '复用已有 .venv'
}

if ($PipIndex) {
    $pipIni = Join-Path $venv 'pip.ini'
    $iniText = @"
[global]
index-url = $PipIndex
trusted-host = $PipHost
"@
    Set-Content -Path $pipIni -Value $iniText -Encoding ASCII
    Say "已写入 .venv\pip.ini → $PipIndex"
}

# ---------------- 5. OCR 依赖 ----------------
Step 5 '安装 OCR 依赖（约 350 MB，请耐心等待）'
& $venvPy -m pip install --upgrade pip --quiet
if ($PipIndex) {
    & $venvPy -m pip install -r requirements.txt -i $PipIndex --trusted-host $PipHost
} else {
    & $venvPy -m pip install -r requirements.txt
}
if ($LASTEXITCODE -ne 0) { Die 'pip install 失败' }

# ---------------- 6. 自检 ----------------
Step 6 '自检'
& $venvPy -c "import ddddocr,sys;print('  OK ddddocr', getattr(ddddocr,'__version__',''))"
if ($LASTEXITCODE -ne 0) { Die 'ddddocr 导入失败' }
& node -e "const s=require('fs').readFileSync('package.json','utf8');const p=JSON.parse(s);console.log('  OK package.json v'+p.version)"
if ($LASTEXITCODE -ne 0) { Die 'package.json 读取失败' }

# ---------------- 可选：控制台 ----------------
if ($WithConsole) {
    Write-Host ''
    Write-Host '[额外] 安装控制台依赖（Electron）' -ForegroundColor Cyan
    if ($ElectronMirror -and -not $NoMirror) {
        $env:ELECTRON_MIRROR = $ElectronMirror
        $env:ELECTRON_BUILDER_BINARIES_MIRROR = 'https://npmmirror.com/mirrors/electron-builder-binaries/'
        Say "ELECTRON_MIRROR → $ElectronMirror"
    }
    Push-Location (Join-Path $Root 'console')
    try {
        & npm install --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { Die 'console npm install 失败' }
    } finally {
        Pop-Location
    }
}

Write-Host ''
Write-Host '──────────────────────────────────────────────' -ForegroundColor Green
Write-Host ' 环境就绪' -ForegroundColor Green
Write-Host ''
Write-Host ' 启动本地 OCR（保持窗口开着）：'
Write-Host '   tools\start-ocr.bat'
Write-Host ''
Write-Host ' 脚本面板 ⚙ →「验证码识别」：'
Write-Host '   识别方式      = 本地优先 → 回落大模型'
Write-Host '   本地 OCR 地址 = http://127.0.0.1:8000/ocr'
Write-Host ''
Write-Host ' 运行测试：'
Write-Host '   npm test'
Write-Host '──────────────────────────────────────────────' -ForegroundColor Green
if ($WithConsole) {
    Write-Host ' 控制台：cd console; npm start' -ForegroundColor Green
}
