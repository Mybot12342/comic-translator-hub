@echo off
title Comic Translator Hub — Local AI Server (Monitor)
set "ROOT_DIR=%~dp0"
set "BACKEND_DIR=%ROOT_DIR%local_backend"
set "CONFIG_FILE=%BACKEND_DIR%\local_config.json"
set "SERVER_FILE=%BACKEND_DIR%\server.py"
set "SELECTED_PROFILE="
set "EDITION_NAME="

rem 1. Neu da co san ban cai (local_config.json + server.py) -> tu nhan dien & chay thang dung ban do
if not exist "%CONFIG_FILE%" goto :CHOOSE_PROFILE
if not exist "%SERVER_FILE%" goto :CHOOSE_PROFILE

for /f "usebackq delims=" %%P in (`powershell -NoProfile -Command "try { (Get-Content -Raw -LiteralPath $env:CONFIG_FILE | ConvertFrom-Json).profile.ToLower().Trim() } catch { '' }"`) do set "SELECTED_PROFILE=%%P"

if /i "%SELECTED_PROFILE%"=="weak" (
    set "EDITION_NAME=Yeu"
    goto :FOUND_EDITION
)
if /i "%SELECTED_PROFILE%"=="medium" (
    set "EDITION_NAME=Trung"
    goto :FOUND_EDITION
)
if /i "%SELECTED_PROFILE%"=="strong" (
    set "EDITION_NAME=Manh"
    goto :FOUND_EDITION
)

rem 2. Khong co ban nao (hoac chua co local_config.json) -> cho chon 1/2/3
:CHOOSE_PROFILE
cls
echo ============================================================================
echo   CHON BAN LOCAL AI (Tu dong tai ve neu chua co local_backend)
echo ============================================================================
echo.
echo   [1] YEU   (Gaming / CPU) : 0 MB VRAM        ^| ~450-700 MB RAM ^| Xa sau 45s
echo       - Vua choi Wuthering Waves vua dich, may khong card roi, khong drop FPS.
echo.
echo   [2] TRUNG (Can bang)     : ~0.5-0.9 GB VRAM ^| ~0.8-1.1 GB RAM ^| Xa sau 90s
echo       - Can bang toc do ^& do net, tu dung GPU nhe (fallback CPU).
echo.
echo   [3] MANH  (Chi tiet cao) : ~1.0-1.8 GB VRAM ^| ~1.2-1.8 GB RAM ^| Xa sau 180s
echo       - Chinh xac cao nhat cho Manga day chu nho ^& Raw Nhat/Han.
echo.
echo ============================================================================
choice /c 123 /n /m "Chon ban (1 / 2 / 3): "
if errorlevel 3 (
    set "SELECTED_PROFILE=strong"
    set "EDITION_NAME=Manh"
) else if errorlevel 2 (
    set "SELECTED_PROFILE=medium"
    set "EDITION_NAME=Trung"
) else (
    set "SELECTED_PROFILE=weak"
    set "EDITION_NAME=Yeu"
)

rem Neu da co san server.py -> bo qua buoc tai
if exist "%SERVER_FILE%" goto :WRITE_CONFIG

echo.
echo [CTH-Local] Khong thay local_backend. Dang tai ban %EDITION_NAME% tu GitHub Releases...
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; $ed=$env:EDITION_NAME; $root=$env:ROOT_DIR.TrimEnd('\'); $zipUrl=''; try { $rel=Invoke-RestMethod -UseBasicParsing -Uri 'https://api.github.com/repos/Mybot12342/comic-translator-hub/releases/latest' -Headers @{'User-Agent'='CTH-LocalAI'}; $asset=$rel.assets | Where-Object { $_.name -like ('ComicTranslator-LocalAI-' + $ed + '*.zip') } | Select-Object -First 1; if ($asset) { $zipUrl=$asset.browser_download_url } } catch {}; if (-not $zipUrl) { $zipUrl='https://github.com/Mybot12342/comic-translator-hub/releases/latest/download/ComicTranslator-LocalAI-' + $ed + '.zip' }; $tmpZip=Join-Path $env:TEMP ('cth_local_ai_' + $ed + '.zip'); Write-Host ('[CTH-Local] Tai tu: ' + $zipUrl); Invoke-WebRequest -UseBasicParsing -Uri $zipUrl -OutFile $tmpZip; Expand-Archive -Path $tmpZip -DestinationPath $root -Force; Remove-Item $tmpZip -Force -ErrorAction SilentlyContinue; Write-Host '[CTH-Local] Da giai nen va cap nhat local_backend thanh cong!'"
if exist "%SERVER_FILE%" goto :WRITE_CONFIG

echo.
echo [LOI] Khong tai duoc ban %EDITION_NAME% tu dong.
echo       Hay tai thu cong file ZIP tu: https://github.com/Mybot12342/comic-translator-hub/releases/latest
echo       Giai nen de vao thu muc nay roi chay lai start_local_ai.bat.
pause
exit /b 1

:WRITE_CONFIG
if not exist "%BACKEND_DIR%" mkdir "%BACKEND_DIR%"
> "%CONFIG_FILE%" echo {"profile": "%SELECTED_PROFILE%"}
echo [CTH-Local] Da luu ban: %EDITION_NAME% (%SELECTED_PROFILE%)
goto :SETUP_VENV

:FOUND_EDITION
echo.
echo [CTH-Local] Phat hien ban da cai: %EDITION_NAME% (%SELECTED_PROFILE%)
echo             (Giu cua so nay mo de theo doi trang thai ^& mat ket noi)

:SETUP_VENV
cd /d "%BACKEND_DIR%"
if exist ".venv\Scripts\python.exe" goto :RUN_SERVER

echo.
echo [CTH-Local] Dang tao moi truong ao Python (.venv)...
python -m venv .venv
if errorlevel 1 (
    echo [LOI] Khong tim thay Python 3.10+ trong PATH.
    pause
    exit /b 1
)
echo [CTH-Local] Dang cai dat thu vien Local AI...
.venv\Scripts\python.exe -m pip install --upgrade pip
.venv\Scripts\python.exe -m pip install -r requirements.txt
if /i "%SELECTED_PROFILE%"=="weak" goto :VENV_CPU
echo [CTH-Local] Ban %EDITION_NAME%: cai dat onnxruntime-directml de tang toc GPU...
.venv\Scripts\python.exe -m pip install --force-reinstall --no-deps onnxruntime-directml
goto :RUN_SERVER

:VENV_CPU
echo [CTH-Local] Ban YEU (CPU/Gaming): giu nguyen onnxruntime CPU nhe (khong cai DirectML).

:RUN_SERVER
echo.
echo ============================================================================
echo   COMIC TRANSLATOR HUB — LOCAL AI SERVER (http://127.0.0.1:8765)
echo   Ban dang chay: %EDITION_NAME% (%SELECTED_PROFILE%) ^| 0 VRAM khi ranh
echo   GIU CUA SO NAY MO de theo doi ket noi. Dong cua so de tat server.
echo ============================================================================
echo.
.venv\Scripts\python.exe server.py
set "EXIT_CODE=%ERRORLEVEL%"
echo.
echo [CANH BAO] Local AI Server da dung / mat ket noi (Ma thoat: %EXIT_CODE%)!
choice /c RQ /n /m "Bam [R] de khoi dong lai server, hoac [Q] de dong cua so: "
if errorlevel 2 exit /b %EXIT_CODE%
goto :RUN_SERVER
