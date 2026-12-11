@echo off
setlocal
chcp 65001 >nul

REM Proxy settings (aligned with Desktop\antigravity.bat)
set "HTTP_PROXY=http://127.0.0.1:7890"
set "HTTPS_PROXY=http://127.0.0.1:7890"
set "http_proxy=http://127.0.0.1:7890"
set "https_proxy=http://127.0.0.1:7890"
set "ALL_PROXY="
set "all_proxy="
set "NO_PROXY=localhost,127.0.0.1,::1"
set "no_proxy=localhost,127.0.0.1,::1"

set "SCRIPT_DIR=%~dp0"
set "APP_DIR=%SCRIPT_DIR%electron-app"
set "ELECTRON_EXE=%APP_DIR%\node_modules\electron\dist\electron.exe"

if not exist "%ELECTRON_EXE%" (
  echo [ERROR] Electron runtime not found. Please run install.bat first.
  pause
  exit /b 1
)

start "" /D "%APP_DIR%" "%ELECTRON_EXE%" .
endlocal
