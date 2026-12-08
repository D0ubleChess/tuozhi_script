@echo off
chcp 65001 >nul
setlocal
set "PS1=%~dp0setup-env.ps1"
powershell -NoProfile -ExecutionPolicy Bypass -File "%PS1%" %*
set "RC=%ERRORLEVEL%"
echo.
if not "%RC%"=="0" echo [失败] 退出码 %RC%
echo 按任意键关闭此窗口...
pause >nul
exit /b %RC%
