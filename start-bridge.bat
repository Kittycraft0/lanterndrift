@echo off
title Lanterndrift bridge
cd /d "%~dp0bridge"
if not exist node_modules (
  echo Installing, this happens once...
  call npm install --no-fund --no-audit
)
node src/index.js
pause
