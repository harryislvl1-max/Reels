@echo off
title DaFeiYu
chcp 65001 >nul
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 goto nonode
if exist node_modules\.package-lock.json goto run

echo First start: getting two small libraries. This takes about a minute.
call npm ci --omit=dev --no-audit --no-fund
if errorlevel 1 goto failed

:run
node wechat\main.js
echo.
pause
exit /b

:nonode
echo This needs Node.js. Its download page is opening now.
echo Install it, then double-click this file again.
start "" https://nodejs.org/en/download
pause
exit /b

:failed
echo.
echo The libraries could not be downloaded. Check the internet connection and try again.
pause
exit /b
