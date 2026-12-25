@echo off
cd /d "%~dp0"
set PORT=5228
if not exist node_modules call npm install
start "" /b powershell -NoProfile -Command "for($i=0;$i -lt 120;$i++){try{(New-Object Net.Sockets.TcpClient('localhost',%PORT%)).Close();Start-Process chrome '--app=http://localhost:%PORT%/';break}catch{Start-Sleep -Milliseconds 500}}"
call npm run dev -- --port %PORT% --strictPort --bypass-lock
pause
