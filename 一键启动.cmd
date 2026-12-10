@echo off
setlocal
title TeamSpeak Web
cd /d "%~dp0"

set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
set "START_LOG=%~dp0startup-launch.log"
> "%START_LOG%" echo TeamSpeak Web startup check at %DATE% %TIME%

if not exist "%NODE_EXE%" (
  echo ERROR: Node.js 18.20.8 was not found.
  echo Run the deployment script first.
  >> "%START_LOG%" echo ERROR: Node.js was not found at "%NODE_EXE%".
  echo.
  pause >nul
  exit /b 1
)

if not exist ".env" (
  echo ERROR: The .env configuration file was not found.
  echo Run the deployment script first.
  >> "%START_LOG%" echo ERROR: .env was not found.
  echo.
  pause >nul
  exit /b 2
)

if not exist "node_modules\express\package.json" (
  echo ERROR: Runtime dependencies are not installed.
  echo Run the deployment script first.
  >> "%START_LOG%" echo ERROR: node_modules is incomplete.
  echo.
  pause >nul
  exit /b 3
)

if not exist "bin\teamspeak-web-native-bridge.exe" (
  echo ERROR: bin\teamspeak-web-native-bridge.exe is missing.
  echo Extract the complete deployment package again.
  >> "%START_LOG%" echo ERROR: Native bridge executable is missing.
  echo.
  pause >nul
  exit /b 4
)

set "NODE_ENV=production"
echo Starting TeamSpeak Web...
echo Closing this window will stop the web service and voice bridges.
echo.

"%NODE_EXE%" "src\server.js"
set "START_EXIT=%ERRORLEVEL%"

echo.
echo TeamSpeak Web stopped with exit code %START_EXIT%.
if not "%START_EXIT%"=="0" echo Crash details are in logs\crashes.
>> "%START_LOG%" echo Node process exit code: %START_EXIT%
pause >nul
exit /b %START_EXIT%
