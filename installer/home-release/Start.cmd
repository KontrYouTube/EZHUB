@echo off
setlocal
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0Install.ps1"
if errorlevel 1 (
  echo Installation did not complete. See the message above. Do not reboot until resolved.
  pause
)
