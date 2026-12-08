@echo off
rem Runs the server and restarts it 5 seconds after it stops. Used by the scheduled task "PrintTracker".
cd /d "%~dp0"
if not exist "%~dp0data" mkdir "%~dp0data"
set "NODE=node"
where node >nul 2>&1 || set "NODE=%ProgramFiles%\nodejs\node.exe"
:loop
"%NODE%" --disable-warning=ExperimentalWarning server.js 2>> "%~dp0data\crash.log"
timeout /t 5 /nobreak >nul
goto loop
