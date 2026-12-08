@echo off
chcp 65001 >nul
cd /d "%~dp0"
title แก้ปัญหาเครื่องอื่นเข้าระบบไม่ได้
net session >nul 2>&1
if errorlevel 1 (
  echo.
  echo  [!] กรุณาคลิกขวาที่ไฟล์นี้ แล้วเลือก "Run as administrator"
  echo.
  pause
  exit /b 1
)
set "NODE=node"
where node >nul 2>&1 || set "NODE=%ProgramFiles%\nodejs\node.exe"
"%NODE%" netfix.js
pause
