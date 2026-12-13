@echo off
chcp 65001 >nul
cd /d "%~dp0"
where hutch >nul 2>nul
if errorlevel 1 (
  echo hutch is not on PATH. Install it once in PowerShell:
  echo   ^& ^([scriptblock]^::Create^((irm https://hutch.blackboard.sh/hutch/install.ps1)^)^)
  pause
  exit /b 1
)
if not exist node_modules hutch run install
hutch run start
if errorlevel 1 pause
