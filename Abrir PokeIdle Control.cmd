@echo off
rem Abre o PokeIdle Control sem deixar janela de console aberta.
cd /d "%~dp0"
if not exist "node_modules\electron\dist\electron.exe" (
  echo Instalando o Electron pela primeira vez...
  call npm install --no-audit --no-fund
)
start "" "node_modules\electron\dist\electron.exe" "%~dp0."
