@echo off
setlocal
pushd "%~dp0" || exit /b 1
title QR Doorbell Security
set "WRANGLER_SEND_METRICS=false"
set "WRANGLER_HIDE_BANNER=true"
where node >nul 2>&1
if errorlevel 1 goto node
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=19)?0:1)"
if errorlevel 1 goto node
if not exist "node_modules\wrangler\bin\wrangler.js" goto install
if exist "node_modules\miniflare\package.json" goto run
:install
echo Installing the project's locked packages...
call npm.cmd ci --no-fund --no-audit
if errorlevel 1 goto error
:run
echo Local demonstration only. No real phone will ring.
call npm.cmd run demo
if errorlevel 1 goto error
goto done
:node
echo Install the current Node.js LTS from https://nodejs.org/ then reopen this file.
goto done
:error
echo Check the error above and the instructions in START-HERE.html.
:done
popd
pause
