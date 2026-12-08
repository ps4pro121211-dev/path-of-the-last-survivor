@echo off
chcp 65001 >nul
cd /d "%~dp0"
net session >nul 2>&1
if errorlevel 1 (
  echo  [!] กรุณาคลิกขวา แล้วเลือก "Run as administrator"
  pause
  exit /b 1
)
for /f %%p in ('node port.js get') do set "PORT=%%p"
echo  - หยุดเซิร์ฟเวอร์
schtasks /End /TN "PrintTracker" >nul 2>&1
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -like '*server.js*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }" >nul 2>&1
timeout /t 2 /nobreak >nul
echo  - เปิดเซิร์ฟเวอร์ใหม่
schtasks /Run /TN "PrintTracker" >nul
timeout /t 5 /nobreak >nul
powershell -NoProfile -Command "try { (Invoke-WebRequest -UseBasicParsing http://localhost:%PORT%/health).Content } catch { 'ยังเปิดไม่ได้ ดูข้อผิดพลาดใน data\server.log' }"
echo.
pause
