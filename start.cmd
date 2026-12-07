@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"

set "APP_PORT=4780"
if not "%PORT%"=="" set "APP_PORT=%PORT%"
set "APP_URL=http://127.0.0.1:%APP_PORT%"

echo.
echo  Karuta Controller V0.2.1
echo  ---------------------------------
echo  URL: %APP_URL%
echo.

rem If the local server is already running, just open it.
curl.exe -s -f -o nul "%APP_URL%/api/health" >nul 2>nul
if not errorlevel 1 (
  echo  [karuta] Server is already running. Opening browser...
  start "" "%APP_URL%"
  echo.
  echo  Press any key to close this window.
  pause
  exit /b 0
)

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo  [karuta] Node.js was not found.
  echo  Install Node.js 20 or newer, then run this file again.
  echo.
  pause
  exit /b 1
)

echo  [karuta] Starting local server...
echo  [karuta] Keep this window open while playing.
echo.

start "" powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 2; Start-Process '%APP_URL%'"
node server.mjs

echo.
echo  [karuta] Server stopped.
pause