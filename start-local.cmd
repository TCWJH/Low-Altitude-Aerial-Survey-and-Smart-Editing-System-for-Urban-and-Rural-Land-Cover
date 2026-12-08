@echo off
setlocal
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-local.ps1" %*
set "launch_exit=%ERRORLEVEL%"
if not "%launch_exit%"=="0" if /i not "%~1"=="-NoOpen" pause
exit /b %launch_exit%
