@echo off
setlocal
call "%~dp0start.bat" %* -WithModels
exit /b %ERRORLEVEL%
