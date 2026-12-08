@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title ติดตั้งเซิร์ฟเวอร์ระบบติดตามงานพิมพ์

net session >nul 2>&1
if errorlevel 1 (
  echo.
  echo  [!] กรุณาคลิกขวาที่ไฟล์นี้ แล้วเลือก "Run as administrator"
  echo.
  pause
  exit /b 1
)

where node >nul 2>&1
if errorlevel 1 (
  echo.
  echo  [!] ยังไม่ได้ติดตั้ง Node.js
  echo      ดาวน์โหลดรุ่น LTS จาก https://nodejs.org แล้วติดตั้ง จากนั้นรันไฟล์นี้อีกครั้ง
  echo.
  start "" https://nodejs.org
  pause
  exit /b 1
)
node -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)"
if errorlevel 1 (
  echo.
  echo  [!] Node.js เวอร์ชันเก่าเกินไป ต้องเป็น 22.13 ขึ้นไป ดาวน์โหลดรุ่น LTS ล่าสุดจาก https://nodejs.org
  echo.
  pause
  exit /b 1
)
if not exist "%~dp0..\apps-script\Core.gs" (
  echo  [!] ไม่พบโฟลเดอร์ apps-script ข้างโฟลเดอร์ server — แตกไฟล์ zip ให้ครบทั้งโฟลเดอร์
  pause
  exit /b 1
)
if not exist "%~dp0data" mkdir "%~dp0data"

rem ---- ระบบเพลท: ถ้ามีโฟลเดอร์ plate ข้างโฟลเดอร์ server ให้รันในเซิร์ฟเวอร์นี้ด้วย ----
if not exist "%~dp0..\plate\index.html" goto noplate
echo  - ระบบเพลท: ย้าย PlateServer ตัวเดิมมารันในเซิร์ฟเวอร์นี้ - ข้อมูลเดิมคัดลอกมาให้ ไฟล์เดิมไม่ถูกลบ
node plate-setup.js
:noplate

rem ---- เลือกพอร์ต: ถ้ามีระบบอื่นในเครื่องใช้พอร์ตนี้อยู่แล้ว จะเปลี่ยนไปใช้พอร์ตว่างให้อัตโนมัติ ----
for /f %%p in ('node port.js get') do set "PORT=%%p"
node port.js check
if errorlevel 2 goto portbusy
goto portok
:portbusy
for /f %%p in ('node port.js suggest') do set "NEWPORT=%%p"
echo.
echo  [!] พอร์ต %PORT% มีโปรแกรมอื่นในเครื่องนี้ใช้อยู่ (หรือสงวนไว้ให้ DummyServer)
echo      ระบบนี้จะใช้พอร์ต %NEWPORT% แทน - ทั้งสองระบบเปิดพร้อมกันได้ ไม่ชนกัน
set "PORT=%NEWPORT%"
node port.js set %PORT% >nul
echo.
:portok

echo  - เปิดไฟร์วอลล์พอร์ต %PORT% ให้มือถือ/คอมใน Wi-Fi เดียวกันเข้าได้ (ลบกฎที่บล็อก Node.js ด้วย)
node netfix.js firewall

echo  - ตั้งให้เซิร์ฟเวอร์เปิดเองทุกครั้งที่เปิดเครื่อง (ไม่ต้องล็อกอิน Windows)
schtasks /Create /TN "PrintTracker" /TR "\"%~dp0run-server.bat\"" /SC ONSTART /RU SYSTEM /RL HIGHEST /F >nul
if errorlevel 1 (
  echo  [!] ตั้งงานอัตโนมัติไม่สำเร็จ
  pause
  exit /b 1
)
powershell -NoProfile -Command "$s=New-ScheduledTaskSettingsSet -ExecutionTimeLimit 0 -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1); Set-ScheduledTask -TaskName 'PrintTracker' -Settings $s | Out-Null" >nul 2>&1
if errorlevel 1 echo  [!] ตั้งค่าให้ทำงานต่อเนื่องไม่สำเร็จ - เปิด Task Scheduler แล้วเอาติ๊ก "Stop the task if it runs longer than" ของงาน PrintTracker ออก

echo  - เริ่มเซิร์ฟเวอร์ (ปิดตัวเก่าก่อน ถ้าเปิดอยู่)
schtasks /End /TN "PrintTracker" >nul 2>&1
powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -like '*server.js*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }" >nul 2>&1
timeout /t 2 /nobreak >nul
schtasks /Run /TN "PrintTracker" >nul
timeout /t 5 /nobreak >nul
powershell -NoProfile -Command "try { (Invoke-WebRequest -UseBasicParsing http://localhost:%PORT%/health).Content } catch { 'ยังเปิดไม่ได้ ดูข้อผิดพลาดใน data\server.log' }"

echo.
echo  ติดตั้งเสร็จแล้ว
echo  - เปิดในเครื่องนี้: http://localhost:%PORT%
echo  - มือถือ/คอมใน Wi-Fi โรงงาน ใช้ที่อยู่ด้านล่าง (IPv4 Address):
for /f "tokens=2 delims=:" %%a in ('ipconfig ^| findstr /c:"IPv4"') do echo        http://%%a:%PORT%
echo    (ตัดช่องว่างหน้าเลข IP ออก เช่น http://192.168.1.20:%PORT%)
echo    ถ้าเครื่องอื่นเปิดไม่ได้: คลิกขวา fix-network.bat แล้วเลือก Run as administrator
if exist "%~dp0..\plate\index.html" for /f %%p in ('node port.js plate') do echo  - ระบบเพลท: http://localhost:%%p  หรือ  http://localhost:%PORT%/plate/  - ลิงก์เดิมของแผนกเพลทใช้ได้ต่อ
echo  - ผู้ดูแลระบบเริ่มต้น: เลือกแผนก PPC แล้วใช้ admin / admin1234 (เปลี่ยนรหัสผ่านทันที)
echo.
start "" http://localhost:%PORT%
pause
