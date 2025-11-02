@echo off
title Microbots-Full v24.0
setlocal ENABLEDELAYEDEXPANSION

echo Iniciando Microbots-Full v24.0...

echo Iniciando backend...
start "Backend – Microbots-Full" cmd /k "cd /d %~dp0backend && if not exist node_modules npm install && npm run start"

echo Aguardando backend inicializar...
:waitbackend
powershell -Command "try { $resp = Invoke-WebRequest -Uri http://localhost:3001/api/status -UseBasicParsing -TimeoutSec 3 } catch { exit 1 }"
if errorlevel 1 (
  timeout /t 2 >nul
  goto waitbackend
)

echo Backend pronto. Iniciando frontend...
start "Frontend – Microbots-Full" cmd /k "cd /d %~dp0frontend && if not exist node_modules npm install && npm run dev -- --host"

echo Aguardando Vite iniciar...
:waitvite
powershell -Command "try { $resp = Invoke-WebRequest -Uri http://localhost:5173 -UseBasicParsing -TimeoutSec 3 } catch { exit 1 }"
if errorlevel 1 (
  timeout /t 2 >nul
  goto waitvite
)

echo Abrindo navegador em http://localhost:5173 ...
start "" "http://localhost:5173"

echo Sistema inicializado. As janelas do backend e frontend permanecerao abertas.
endlocal
