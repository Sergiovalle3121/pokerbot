@echo off
rem Con doble clic se vuelve a abrir minimizado, para que no quede una ventana negra delante.
if "%~1"=="ya" goto ya
if not defined BOT_DE_POKER_COMO set "BOT_DE_POKER_COMO=/min"
start "Bot de poker" %BOT_DE_POKER_COMO% cmd /c ""%~f0" ya"
exit /b
:ya
title Bot de poker
if not exist "%~dp0abrir.mjs" goto faltan
set "NODO=node"
where node <nul >nul 2>nul
if not errorlevel 1 goto abrir
set "NODO=%ProgramFiles%\nodejs\node.exe"
if not exist "%NODO%" goto sinnode
:abrir
"%NODO%" "%~dp0abrir.mjs"
if errorlevel 2 exit
if errorlevel 1 goto fallo
exit
:faltan
set "AVISO=Faltan archivos. Este archivo tiene que estar en la misma carpeta que abrir.mjs. Si lo abriste desde un archivo zip, saca primero la carpeta entera."
goto avisar
:sinnode
set "AVISO=Falta Node, el programa que hace funcionar al bot. Se baja gratis de nodejs.org. Despues, vuelve a abrir este archivo."
goto avisar
:fallo
set "AVISO=El bot no se pudo abrir. Copia otra vez la carpeta entera y prueba de nuevo."
:avisar
if defined BOT_DE_POKER_AVISOS echo %AVISO%>>"%BOT_DE_POKER_AVISOS%"& exit
powershell.exe -NoProfile -WindowStyle Hidden -Command "Add-Type -AssemblyName System.Windows.Forms; [void][System.Windows.Forms.MessageBox]::Show((New-Object System.Windows.Forms.Form -Property @{TopMost=$true}), $env:AVISO, 'Bot de poker', 'OK', 'Warning')"
exit
