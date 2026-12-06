@echo off
chcp 65001 >nul
title prt
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   [x] Node.js not found. Install it first: https://nodejs.org
  echo.
  pause
  exit /b 1
)

echo.
if not exist "desktop\target\release\prt_verre_host.dll" (
  powershell -NoProfile -ExecutionPolicy Bypass -File "tools\build-verre-panel.ps1" -NodeHost
  if errorlevel 1 exit /b 1
)
echo   Starting prt...
node server.js

echo.
echo   Server stopped.
pause
