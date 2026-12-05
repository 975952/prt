@echo off
setlocal
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "build-setup.ps1"
if errorlevel 1 exit /b 1
echo Installer ready in dist\prt-setup.exe
exit /b 0
