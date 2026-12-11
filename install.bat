@echo off
setlocal
title 午夜蘑菇 (midnight-radish) - Windows Setup
color 0b

echo ========================================================
echo   午夜蘑菇 (midnight-radish) - Windows Setup
echo ========================================================
echo.

set "SCRIPT_DIR=%~dp0"
set "APP_DIR=%SCRIPT_DIR%electron-app"
set "ELECTRON_EXE=%APP_DIR%\node_modules\electron\dist\electron.exe"
set "DESKTOP_DIR=%USERPROFILE%\Desktop"
set "SHORTCUT_BAT=%DESKTOP_DIR%\AntigravitySwitcher.bat"

if not exist "%ELECTRON_EXE%" (
  echo Installing Electron dependencies in "%APP_DIR%"...
  pushd "%APP_DIR%"
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    popd
    echo [ERROR] npm install failed. Check Node.js / network / proxy settings.
    pause
    exit /b 1
  )
  popd
)

echo Creating 1-click launcher on Desktop: %SHORTCUT_BAT%
(
echo @echo off
echo setlocal
echo chcp 65001 ^>nul
echo set "HTTP_PROXY=http://127.0.0.1:7890"
echo set "HTTPS_PROXY=http://127.0.0.1:7890"
echo set "http_proxy=http://127.0.0.1:7890"
echo set "https_proxy=http://127.0.0.1:7890"
echo set "ALL_PROXY="
echo set "all_proxy="
echo set "NO_PROXY=localhost,127.0.0.1,::1"
echo set "no_proxy=localhost,127.0.0.1,::1"
echo start "" /D "%APP_DIR%" "%ELECTRON_EXE%" .
echo endlocal
) > "%SHORTCUT_BAT%"

echo.
echo [SUCCESS] Desktop launcher created: %SHORTCUT_BAT%
echo Double-click AntigravitySwitcher.bat on your Desktop to launch 午夜蘑菇.
echo.
pause
endlocal
