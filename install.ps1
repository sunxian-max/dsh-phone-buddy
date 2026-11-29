<#
.SYNOPSIS
  phone-buddy installer: locate adb / node, check device, write DSH mount row.

.DESCRIPTION
  Idempotent. An existing mcp-phone row is replaced, never duplicated.
  Does not modify any device state. ASCII-only on purpose: Windows PowerShell 5.1
  reads .ps1 as ANSI, so non-ASCII text breaks quote pairing.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\install.ps1
  powershell -ExecutionPolicy Bypass -File .\install.ps1 -PersonaName mymain
  powershell -ExecutionPolicy Bypass -File .\install.ps1 -WhatIf
#>
param(
    [string]$PersonaName = "",
    [string]$AdbPath = "",
    [switch]$WhatIf
)

$ErrorActionPreference = "Stop"

Write-Host "=== phone-buddy installer ===" -ForegroundColor Cyan

# ---------- 1. plugin dir ----------
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$server = Join-Path $here "server.mjs"
if (-not (Test-Path $server)) {
    throw "server.mjs not found in $here - run this script from the plugin directory"
}
Write-Host "[1/6] plugin dir: $here"

# ---------- 2. node ----------
$nodeCandidates = @(
    $env:PHONE_BUDDY_NODE,
    "$env:USERPROFILE\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe",
    "$env:USERPROFILE\.dsh\plugins\rea-bundle\vendor\node\node.exe",
    (Get-Command node -ErrorAction SilentlyContinue).Source
) | Where-Object { $_ -and (Test-Path $_) }

if (-not $nodeCandidates) {
    throw "node not found. Install Node.js 18+ or set PHONE_BUDDY_NODE"
}
# @() forces an array: a single match would otherwise be a bare string and [0] returns its first char.
$node = @($nodeCandidates)[0]
Write-Host "[2/6] node: $node"

# ---------- 3. adb ----------
if (-not $AdbPath) {
    $adbCandidates = @(
        (Get-Command adb -ErrorAction SilentlyContinue).Source,
        "$env:USERPROFILE\.dsh\plugins\rea-bundle\vendor\platform-tools\adb.exe",
        "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe",
        "C:\Android\platform-tools\adb.exe"
    ) | Where-Object { $_ -and (Test-Path $_) }
    if ($adbCandidates) { $AdbPath = @($adbCandidates)[0] }
}

if (-not $AdbPath) {
    Write-Host "[3/6] WARN: adb not found; plugin installs but device ops will fail" -ForegroundColor Yellow
    Write-Host "      install platform-tools, or pass -AdbPath <path>" -ForegroundColor Yellow
    $AdbPath = "adb"
} else {
    Write-Host "[3/6] adb: $AdbPath"
}

# ---------- 4. device check ----------
Write-Host "[4/6] checking devices..."
try {
    $devOut = & $AdbPath devices 2>$null | Select-Object -Skip 1 | Where-Object { $_.Trim() }
    if ($devOut) {
        $devOut | ForEach-Object { Write-Host "      $_" }
    } else {
        Write-Host "      no device. Plug USB and authorize, or adb connect for emulators:" -ForegroundColor Yellow
        Write-Host "      LDPlayer 127.0.0.1:5555 / MuMu 127.0.0.1:7555 / Nox 127.0.0.1:62001" -ForegroundColor Yellow
    }
} catch {
    Write-Host "      adb call failed: $_" -ForegroundColor Yellow
}

try {
    $imes = & $AdbPath shell ime list -a -s 2>$null
    if ($imes -match "adbkeyboard") {
        Write-Host "      ADBKeyboard: installed" -ForegroundColor Green
    } else {
        Write-Host "      ADBKeyboard: NOT installed (required for Chinese input)" -ForegroundColor Yellow
        Write-Host "      run: adb install ADBKeyboard.apk" -ForegroundColor Yellow
        Write-Host "           adb shell ime enable com.android.adbkeyboard/.AdbIME" -ForegroundColor Yellow
    }
} catch { }

# ---------- 5. write cordis.patch.yml ----------
$patch = "$env:USERPROFILE\.dsh\profiles\desktop\cordis.patch.yml"
if (-not (Test-Path $patch)) {
    throw "DSH config not found: $patch (has the desktop profile been initialized?)"
}
Write-Host "[5/6] mount target: $patch"

$stamp = Get-Date -Format "yyyyMMddHHmmss"
Copy-Item $patch "$patch.bak-phone-$stamp"
Write-Host "      backup: $patch.bak-phone-$stamp"

$nodeFwd   = $node   -replace '\\', '/'
$serverFwd = $server -replace '\\', '/'
$adbFwd    = if ($AdbPath -eq "adb") { "adb" } else { $AdbPath -replace '\\', '/' }

$personaLine = ""
if ($PersonaName) { $personaLine = "      PERSONA_NAME: $PersonaName" }

$blockLines = @(
    "",
    "# ---- phone-buddy: Android device control MCP (shot/tap/type-cn/send-verify) ----",
    "# Works with both physical devices and emulators: leave DEVICE_SERIAL unset to auto-pick the first online device.",
    "# Emulators must be connected first (LDPlayer 127.0.0.1:5555 / MuMu 127.0.0.1:7555 / Nox 127.0.0.1:62001).",
    "# Personas live in knowledge/personas/*.md; the file name is the id, PERSONA_NAME picks the default.",
    "- id: mcp-phone",
    "  name: ""@deepseek-ai/dsh-mcp-client""",
    "  config:",
    "    serverName: phone",
    "    transport: stdio",
    "    command: $nodeFwd",
    "    args:",
    "      - $serverFwd",
    "    env:",
    "      ADB_PATH: $adbFwd"
)
if ($personaLine) { $blockLines += $personaLine }
$blockLines += "    failOnStartupError: false"
$block = $blockLines -join "`n"

# idempotent strip: remove previous phone-buddy comment header + following indented block
$lines = Get-Content $patch -Encoding UTF8
$kept = New-Object System.Collections.Generic.List[string]
$skipping = $false
foreach ($line in $lines) {
    if ($line -match '^# ---- phone-buddy:') { $skipping = $true; continue }
    if ($skipping) {
        # A previous block can contain unindented comment lines between the header and the row,
        # so every line-shaped thing is skipped until a real top-level key shows up.
        if ($line -match '^\s') { continue }
        if ($line -match '^#') { continue }
        if ($line -match '^- id: mcp-phone') { continue }
        if ($line.Trim() -eq '') { continue }
        $skipping = $false
    }
    if ($line -match '^- id: mcp-phone') { continue }
    $kept.Add($line)
}

$final = (($kept -join "`n").TrimEnd()) + "`n" + $block + "`n"

if ($WhatIf) {
    Write-Host "      [WhatIf] would append:" -ForegroundColor Cyan
    Write-Host $block
} else {
    Set-Content -Path $patch -Value $final -Encoding UTF8
    Write-Host "      wrote mcp-phone mount row" -ForegroundColor Green
}

# ---------- 6. next steps ----------
Write-Host "[6/6] done" -ForegroundColor Green
Write-Host ""
Write-Host "Next:" -ForegroundColor Cyan
Write-Host "  1. Restart DSH (config is read at startup)"
Write-Host "  2. After restart run phone_status"
Write-Host "  3. Then phone_devices / phone_shot / banter_quick / banter_personas"
Write-Host ""

if (-not $PersonaName) {
    $pdir = Join-Path $here "knowledge\personas"
    $personas = Get-ChildItem $pdir -Filter *.md -ErrorAction SilentlyContinue |
        Where-Object { $_.BaseName -ne 'TEMPLATE' } | Select-Object -ExpandProperty BaseName
    if ($personas) {
        Write-Host "No -PersonaName given; default will be first available persona." -ForegroundColor Yellow
        Write-Host "Available: $($personas -join ', ')" -ForegroundColor Yellow
    } else {
        Write-Host "No persona yet. Copy TEMPLATE.md to <yourname>.md" -ForegroundColor Yellow
    }
}
