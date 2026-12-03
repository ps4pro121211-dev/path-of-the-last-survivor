@echo off
chcp 65001 >nul
rem Temporary public link for testing (changes every time).
where cloudflared >nul 2>&1
if errorlevel 1 (
  echo  - ติดตั้ง cloudflared
  winget install --id Cloudflare.cloudflared -e --accept-source-agreements --accept-package-agreements
  echo  ติดตั้งแล้ว — ปิดหน้าต่างนี้แล้วดับเบิลคลิกไฟล์นี้อีกครั้ง
  pause
  exit /b 0
)
echo.
echo  รอสักครู่ แล้วมองหาบรรทัดที่มีลิงก์ https://....trycloudflare.com
echo  เปิดลิงก์นั้นจากมือถือได้เลย (ปิดหน้าต่างนี้ = ปิดลิงก์)
echo.
cd /d "%~dp0"
for /f %%p in ('node port.js get') do set "PORT=%%p"
cloudflared tunnel --url http://localhost:%PORT%
pause
