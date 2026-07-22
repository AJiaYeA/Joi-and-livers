@echo off
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0"

:detect_node
set "NODE_EXE="
for /f "delims=" %%I in ('where node.exe 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%I"
if not defined NODE_EXE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_EXE if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles(x86)%\nodejs\node.exe"
if not defined NODE_EXE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE_EXE=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not defined NODE_EXE goto install_node

"%NODE_EXE%" -e "process.exit(Number(process.versions.node.split('.')[0]) >= 18 ? 0 : 1)"
if errorlevel 1 goto upgrade_node
goto start_server

:install_node
echo Node.js 18 or newer is required but was not found.
where winget.exe >nul 2>nul || goto manual_install
choice /C YN /N /M "Install Node.js LTS now with winget? [Y/N] "
if errorlevel 2 goto manual_install
winget install --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements
if errorlevel 1 goto install_failed
goto detect_node

:upgrade_node
echo The installed Node.js version is too old. Version 18 or newer is required.
where winget.exe >nul 2>nul || goto manual_install
choice /C YN /N /M "Upgrade Node.js to the current LTS now? [Y/N] "
if errorlevel 2 goto manual_install
winget upgrade --id OpenJS.NodeJS.LTS -e --accept-package-agreements --accept-source-agreements
if errorlevel 1 goto install_failed
goto detect_node

:manual_install
echo Please install the Node.js LTS release, then run this file again:
echo https://nodejs.org/en/download
start "" "https://nodejs.org/en/download"
pause
exit /b 1

:install_failed
echo Node.js installation or upgrade failed. Please install it manually:
echo https://nodejs.org/en/download
pause
exit /b 1

:start_server
set "APP_URL="
call :find_running_app
if defined APP_URL goto open_app

start "Joi and Livers Server" /min "%NODE_EXE%" "%~dp0server.js"
echo Starting the local server...
for /L %%T in (1,1,45) do (
  call :find_running_app
  if defined APP_URL goto open_app
  timeout /t 1 /nobreak >nul
)

echo The server did not become ready within 45 seconds.
echo Run the following command to see the detailed error:
echo "%NODE_EXE%" "%~dp0server.js"
pause
exit /b 1

:open_app
echo Opening !APP_URL!
start "" "!APP_URL!"
exit /b 0

:find_running_app
for /f "delims=" %%U in ('powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$ProgressPreference='SilentlyContinue'; foreach($p in 8767..8799){try{$r=Invoke-RestMethod ('http://127.0.0.1:'+$p+'/api/health') -TimeoutSec 1;if($r.app -eq 'joi-and-livers'){Write-Output ('http://127.0.0.1:'+$p+'/index.html');break}}catch{}}" 2^>nul') do set "APP_URL=%%U"
exit /b 0
