@echo off
setlocal
title TeamSpeak Web Deployment
cd /d "%~dp0"

set "TS_WEB_DEPLOY_SCRIPT=%~f0"
set "TS_WEB_DEPLOY_LOG=%~dp0deployment-launch.log"
set "TS_WEB_DEPLOY_HELPER=%~dp0scripts\deploy-windows.ps1"

> "%TS_WEB_DEPLOY_LOG%" echo TeamSpeak Web deployment launcher started.

if not exist "%TS_WEB_DEPLOY_HELPER%" (
  echo ERROR: scripts\deploy-windows.ps1 is missing.
  echo Extract the complete deployment package again.
  >> "%TS_WEB_DEPLOY_LOG%" echo ERROR: Deployment helper is missing.
  echo.
  pause >nul
  exit /b 10
)

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%TS_WEB_DEPLOY_HELPER%" >> "%TS_WEB_DEPLOY_LOG%" 2>&1
set "DEPLOY_EXIT=%ERRORLEVEL%"

if not "%DEPLOY_EXIT%"=="0" (
  echo.
  echo Deployment failed. Exit code: %DEPLOY_EXIT%
  echo Log: "%TS_WEB_DEPLOY_LOG%"
  echo.
  type "%TS_WEB_DEPLOY_LOG%"
  echo.
  pause >nul
)

exit /b %DEPLOY_EXIT%
