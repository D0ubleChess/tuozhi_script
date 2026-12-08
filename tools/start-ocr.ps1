#Requires -Version 5.1
<#
.SYNOPSIS
    启动本地 OCR 服务（使用 tools\setup-env.ps1 建好的 .venv）
.PARAMETER Port
    监听端口，默认 8000
.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File tools\start-ocr.ps1
.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File tools\start-ocr.ps1 8010
#>
[CmdletBinding()]
param([int]$Port = 8000)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

if ($env:OS -ne 'Windows_NT') {
    Write-Host '此脚本面向 Windows。macOS / Linux 请改用 tools/start-ocr.sh' -ForegroundColor Red
    exit 1
}

$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

$venvPy = Join-Path (Join-Path (Join-Path $Root '.venv') 'Scripts') 'python.exe'
if (-not (Test-Path $venvPy)) {
    Write-Host '未找到 .venv\Scripts\python.exe' -ForegroundColor Red
    Write-Host '请先执行一次： tools\setup-env.bat' -ForegroundColor Yellow
    exit 1
}

$busy = $false
try {
    $busy = [bool](Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
} catch {
    $busy = [bool](netstat -ano | Select-String -Pattern ":$Port\s+.*LISTENING")
}
if ($busy) {
    Write-Host "端口 $Port 已被占用（本地 OCR 可能已经在跑）：" -ForegroundColor Red
    Write-Host "  http://127.0.0.1:$Port/health" -ForegroundColor Yellow
    exit 1
}

$serverPy = Join-Path (Join-Path $Root 'tools') 'ocr-server.py'
Write-Host "启动本地 OCR：http://127.0.0.1:$Port/ocr" -ForegroundColor Green
Write-Host '保持此窗口开启；Ctrl+C 停止。' -ForegroundColor DarkGray
& $venvPy $serverPy $Port
