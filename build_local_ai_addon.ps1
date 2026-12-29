$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$ManifestPath = Join-Path $Root "chrome_extension\manifest.json"
$Version = "3.0.12"
if (Test-Path $ManifestPath) {
    $Manifest = Get-Content -Raw -Encoding UTF8 $ManifestPath | ConvertFrom-Json
    if ($Manifest.version) {
        $Version = [string]$Manifest.version
    }
}

$DistDir = Join-Path $Root "dist"
if (-not (Test-Path $DistDir)) {
    New-Item -ItemType Directory -Path $DistDir | Out-Null
}

# Remove legacy single add-on zip if present
Get-ChildItem -Path $DistDir -Filter "ComicTranslator-LocalAI-Addon-v*.zip" -ErrorAction SilentlyContinue | Remove-Item -Force

$BackendFiles = @(
    "server.py",
    "detector.py",
    "ocr_engine.py",
    "inpainter.py",
    "profiles.py",
    "requirements.txt"
)

$Editions = @(
    @{
        Name    = "Yeu"
        Profile = "weak"
        Label   = "YEU (Gaming / CPU)"
        Vram    = "0 MB VRAM (100% CPU)"
        Ram     = "~450-700 MB RAM"
        Idle    = "~70 MB RAM / 0 VRAM (xa sau 45s)"
        Desc    = "Tot nhat khi vua choi Wuthering Waves vua dich, may khong card roi, khong drop FPS."
    },
    @{
        Name    = "Trung"
        Profile = "medium"
        Label   = "TRUNG (Can bang)"
        Vram    = "~0.5-0.9 GB VRAM"
        Ram     = "~0.8-1.1 GB RAM"
        Idle    = "~70 MB RAM / 0 VRAM (xa sau 90s)"
        Desc    = "Can bang toc do & do net, tu dung GPU nhe (fallback CPU)."
    },
    @{
        Name    = "Manh"
        Profile = "strong"
        Label   = "MANH (Chi tiet cao)"
        Vram    = "~1.0-1.8 GB VRAM"
        Ram     = "~1.2-1.8 GB RAM"
        Idle    = "~70 MB RAM / 0 VRAM (xa sau 180s)"
        Desc    = "Chinh xac cao nhat cho Manga day chu nho & Raw Nhat/Han."
    }
)

Add-Type -AssemblyName System.IO.Compression.FileSystem

foreach ($ed in $Editions) {
    $ZipName = "ComicTranslator-LocalAI-$($ed.Name)-v$Version.zip"
    $ZipPath = Join-Path $DistDir $ZipName
    $StageDir = Join-Path ([System.IO.Path]::GetTempPath()) ("cth_local_ai_" + $ed.Name + "_" + [guid]::NewGuid().ToString("N"))
    $StageBackend = Join-Path $StageDir "local_backend"

    try {
        New-Item -ItemType Directory -Path $StageBackend -Force | Out-Null

        Copy-Item (Join-Path $Root "start_local_ai.bat") (Join-Path $StageDir "start_local_ai.bat") -Force
        Copy-Item (Join-Path $Root "uninstall_local_ai.bat") (Join-Path $StageDir "uninstall_local_ai.bat") -Force

        foreach ($file in $BackendFiles) {
            $src = Join-Path $Root ("local_backend\" + $file)
            if (-not (Test-Path $src)) {
                throw "Thieu file bat buoc: $src"
            }
            Copy-Item $src (Join-Path $StageBackend $file) -Force
        }

        # Pre-seed local_config.json (UTF-8 NO BOM) so both Python json.load and start_local_ai.bat read it cleanly
        $CfgJson = "{`"profile`": `"$($ed.Profile)`"}"
        [System.IO.File]::WriteAllText((Join-Path $StageBackend "local_config.json"), $CfgJson, (New-Object System.Text.UTF8Encoding $false))

        $Readme = @"
====================================================================
  COMIC TRANSLATOR HUB — LOCAL AI BAN $($ed.Label) (v$Version)
====================================================================

THONG SO BAN NAY:
- Muc cau hinh : $($ed.Label) [$($ed.Profile)]
- Khi dich     : $($ed.Vram) | $($ed.Ram)
- Khi ranh     : $($ed.Idle)
- Cong dung    : $($ed.Desc)

YEU CAU:
- Windows 10/11
- Python 3.10 tro len (khi cai nho tich "Add Python to PATH")

HUONG DAN CAI DAT (3 BUOC):
1. Giai nen file ZIP nay vao thu muc du an chinh (cung cap voi
   chrome_extension\) HOAC bat ky thu muc nao ban muon.
2. Bam dup chay file: start_local_ai.bat
   - Ban da duoc gan san cau hinh $($ed.Name) ($($ed.Profile)), khong can chon lai.
   - Giu cua so CMD mo de theo doi trang thai & xem co bi mat ket noi khong.
3. Mo Chrome Extension -> Hub (Side Panel):
   - Tich chon "Local AI" va bam nut kiem tra (↻).
   - Extension se tu nhan dien & luu nho ban $($ed.Name) cho cac lan sau.

GO CAI DAT / DOI BAN:
- Bam dup chay file: uninstall_local_ai.bat
  + Chon [1] de go hoan toan Local AI (xoa sach .venv, models, server — khong anh huong Extension).
  + Chon [2] de reset .venv/models va chon lai ban Yeu / Trung / Manh.
====================================================================
"@
        Set-Content -Path (Join-Path $StageDir "README_LOCAL_AI.txt") -Value $Readme -Encoding UTF8

        if (Test-Path $ZipPath) {
            Remove-Item $ZipPath -Force
        }
        Compress-Archive -Path (Join-Path $StageDir "*") -DestinationPath $ZipPath -Force

        $ZipItem = Get-Item $ZipPath
        $SizeKB = [math]::Round($ZipItem.Length / 1KB, 2)
        Write-Host "[OK] $($ZipItem.Name) ($SizeKB KB) -> profile=$($ed.Profile)" -ForegroundColor Green
    } finally {
        if (Test-Path $StageDir) {
            Remove-Item $StageDir -Recurse -Force
        }
    }
}
