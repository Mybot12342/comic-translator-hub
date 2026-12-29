@echo off
title Comic Translator Hub — Go cai dat Local AI (Uninstall)
set "ROOT_DIR=%~dp0"
set "BACKEND_DIR=%ROOT_DIR%local_backend"
set "START_BAT=%ROOT_DIR%start_local_ai.bat"
set "README_TXT=%ROOT_DIR%README_LOCAL_AI.txt"
set "SELF_BAT=%~f0"

cls
echo ============================================================================
echo   COMIC TRANSLATOR HUB — GO CAI DAT / DON DEP LOCAL AI
echo ============================================================================
echo.
echo   Thu muc hien tai: %ROOT_DIR%
echo.
echo   [1] GO HOAN TOAN Local AI (xoa local_backend\, .venv, models, start_local_ai.bat)
echo       - Khong dung den chrome_extension\ hay bat ky file nao khac cua ban.
echo.
echo   [2] CHI RESET / DOI BAN (xoa .venv, models, local_config.json)
echo       - Giu lai start_local_ai.bat ^& code de chon lai ban Yeu / Trung / Manh.
echo.
echo   [3] Huy (Thoat)
echo.
echo ============================================================================
choice /c 123 /n /m "Chon thao tac (1 / 2 / 3): "
if errorlevel 3 goto :CANCEL
if errorlevel 2 goto :MODE_RESET
goto :MODE_FULL

:STOP_SERVER
echo.
echo [CTH-Uninstall] Dang kiem tra va dung Local AI Server (neu dang chay)...
powershell -NoProfile -ExecutionPolicy Bypass -Command "try { Get-CimInstance Win32_Process | Where-Object { ($_.Name -match 'python') -and ($_.CommandLine -match 'server\.py') -and ($_.CommandLine -match 'local_backend') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue; Write-Host ('[CTH-Uninstall] Da dung PID ' + $_.ProcessId) } } catch {}"
timeout /t 1 /nobreak >nul
exit /b 0

:MODE_RESET
echo.
choice /c YN /n /m "Xac nhan xoa .venv, models va local_config.json de chon lai ban? (Y/N): "
if errorlevel 2 goto :CANCEL

call :STOP_SERVER
if exist "%BACKEND_DIR%\.venv" (
    echo [CTH-Uninstall] Dang xoa local_backend\.venv ...
    rmdir /s /q "%BACKEND_DIR%\.venv"
)
if exist "%BACKEND_DIR%\models" (
    echo [CTH-Uninstall] Dang xoa local_backend\models ...
    rmdir /s /q "%BACKEND_DIR%\models"
)
if exist "%BACKEND_DIR%\__pycache__" (
    rmdir /s /q "%BACKEND_DIR%\__pycache__"
)
if exist "%BACKEND_DIR%\local_config.json" (
    del /f /q "%BACKEND_DIR%\local_config.json"
)
del /f /q "%TEMP%\cth_local_ai_*.zip" 2>nul

echo.
echo [OK] Da reset Local AI thanh cong!
echo      Chay lai start_local_ai.bat de chon lai ban Yeu / Trung / Manh.
echo.
pause
exit /b 0

:MODE_FULL
echo.
choice /c YN /n /m "Xac nhan GO HOAN TOAN Local AI khoi thu muc nay? (Y/N): "
if errorlevel 2 goto :CANCEL

call :STOP_SERVER
if exist "%BACKEND_DIR%" (
    echo [CTH-Uninstall] Dang xoa thu muc local_backend\ (gom .venv va models)...
    rmdir /s /q "%BACKEND_DIR%"
)
if exist "%START_BAT%" (
    echo [CTH-Uninstall] Dang xoa start_local_ai.bat ...
    del /f /q "%START_BAT%"
)
if exist "%README_TXT%" (
    echo [CTH-Uninstall] Dang xoa README_LOCAL_AI.txt ...
    del /f /q "%README_TXT%"
)
del /f /q "%TEMP%\cth_local_ai_*.zip" 2>nul

echo.
echo ============================================================================
echo   [OK] DA GO HOAN TOAN LOCAL AI KHOI MAY!
echo   - Chrome Extension van hoat dong binh thuong o che do Thuan Cloud AI.
echo   - Khong anh huong toi API Key, lich su dich hay thu muc chrome_extension\.
echo ============================================================================
echo.
echo Dang tu dong xoa file uninstall_local_ai.bat ...
timeout /t 2 /nobreak >nul
start "" /b cmd /c "timeout /t 1 /nobreak >nul & del /f /q ""%SELF_BAT%"""
exit /b 0

:CANCEL
echo.
echo [CTH-Uninstall] Da huy thao tac.
pause
exit /b 0
