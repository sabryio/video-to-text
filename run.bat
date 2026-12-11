@echo off
chcp 65001 >nul
cd /d "%~dp0"
uv run video-to-text
if errorlevel 1 pause
