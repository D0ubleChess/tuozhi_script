@echo off
chcp 65001 >nul
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-ocr.ps1" %*
set "RC=%ERRORLEVEL%"
echo.
echo 服务已停止，按任意键关闭...
pause >nul
exit /b %RC%
