@echo off
rem ======================================================================
rem  OpenCode Integrated installer
rem
rem  Double-click (no arguments)  -> setup window (enter the API key there)
rem  With arguments               -> passed to install.ps1, e.g.
rem    install.bat -NoUI                    (console, hidden key prompt)
rem    install.bat -NoUI -Model medium
rem    install.bat -Vsix D:\pkg\opencode-integrated-0.5.4-win32-x64.vsix
rem    install.bat -NoUI -SkipExtension     (key and opencode.json only)
rem ======================================================================
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -STA -File "%~dp0install.ps1" %*
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" (
  echo.
  echo Installation FAILED. See messages above.
  if not defined OPENCODE_INSTALL_NOPAUSE pause
)
exit /b %RC%
