@echo off
setlocal
powershell.exe -NoLogo -NoProfile -STA -ExecutionPolicy Bypass -File "%~dp0Setup_DirtyBirds.ps1"
set "setup_exit=%ERRORLEVEL%"
echo.
pause
exit /b %setup_exit%
