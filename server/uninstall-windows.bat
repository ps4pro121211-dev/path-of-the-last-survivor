@echo off
chcp 65001 >nul
cd /d "%~dp0"
net session >nul 2>&1
if errorlevel 1 (
  echo  [!] กรุณาคลิกขวา แล้วเลือก "Run as administrator"
  pause
  exit /b 1
)
schtasks /End /TN "PrintTracker" >nul 2>&1
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -like '*server.js*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }" >nul 2>&1
schtasks /Delete /TN "PrintTracker" /F >nul 2>&1
netsh advfirewall firewall delete rule name="PrintTracker" >nul 2>&1
echo  หยุดและถอนการเปิดอัตโนมัติแล้ว — ข้อมูลยังอยู่ในโฟลเดอร์ data (ไม่ถูกลบ)
pause
