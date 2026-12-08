@echo off
setlocal
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-compose.ps1" %*
set "result=%ERRORLEVEL%"
if not "%result%"=="0" if /i not "%~1"=="-NoOpen" pause
exit /b %result%
