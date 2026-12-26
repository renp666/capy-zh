@echo off
chcp 65001 >nul
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-desktop.ps1" %*
if errorlevel 1 (
  echo.
  echo 安装失败，请查看上面的错误信息。
  pause
)
