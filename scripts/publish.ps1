<#
.SYNOPSIS
  One-shot publish for dsh-phone-buddy: create the GitHub repo, push main + tag,
  and render the catalog entry for awesome-dsh-plugin.

.DESCRIPTION
  Needs a GitHub Personal Access Token with `repo` scope. The token is used in the
  push URL only and never persisted to .git/config.

  ASCII-only on purpose: Windows PowerShell 5.1 reads .ps1 as ANSI, so a non-ASCII
  literal breaks quote pairing and the script fails to parse. Localized catalog
  text lives in scripts/catalog-entry.template.json (UTF-8) and is filled in here.

.EXAMPLE
  $env:GH_TOKEN = "ghp_xxx"
  powershell -ExecutionPolicy Bypass -File .\scripts\publish.ps1 -User yourname

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\publish.ps1 -User yourname -WhatIf
#>
param(
    [Parameter(Mandatory = $true)][string]$User,
    [string]$Repo = "dsh-phone-buddy",
    [string]$Token = $env:GH_TOKEN,
    [switch]$WhatIf
)

$ErrorActionPreference = "Stop"

if (-not $Token) {
    throw "No token. Set `$env:GH_TOKEN or pass -Token. Needs 'repo' scope."
}

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $here
Push-Location $root
try {
    if (-not (Test-Path ".git")) { throw "not a git repo: $root" }
    $branch = (git rev-parse --abbrev-ref HEAD).Trim()
    $commitFull = (git rev-parse HEAD).Trim()
    $commitShort = (git rev-parse --short HEAD).Trim()
    $tag = (git describe --tags --abbrev=0 2>$null)
    if (-not $tag) { throw "no tag found; run: git tag -a v1.0.0 -m 'v1.0.0'" }
    $version = $tag.TrimStart('v')

    $dirty = git status --porcelain
    if ($dirty) {
        Write-Host "WARN: working tree dirty; uncommitted changes will NOT be published:" -ForegroundColor Yellow
        $dirty | ForEach-Object { Write-Host "      $_" }
    }

    Write-Host "[1/4] $User/$Repo | branch=$branch | commit=$commitShort | tag=$tag"

    $headers = @{
        Authorization = "token $Token"
        "User-Agent"  = "dsh-phone-buddy-publisher"
        Accept        = "application/vnd.github+json"
    }
    $body = @{
        name        = $Repo
        description = "Android device control + banter knowledge base for DeepSeek Harness (14 MCP tools)"
        private     = $false
        has_issues  = $true
        has_wiki    = $false
    } | ConvertTo-Json

    Write-Host "[2/4] creating repo $User/$Repo ..."
    if ($WhatIf) {
        Write-Host "      [WhatIf] POST https://api.github.com/user/repos" -ForegroundColor Cyan
    } else {
        try {
            $created = Invoke-RestMethod -Method Post -Uri "https://api.github.com/user/repos" `
                -Headers $headers -Body $body -ContentType "application/json"
            Write-Host "      created: $($created.html_url)" -ForegroundColor Green
        } catch {
            if ($_.Exception.Message -match "already exists|422") {
                Write-Host "      repo exists, pushing into it" -ForegroundColor Yellow
            } else {
                throw "create repo failed: $($_.Exception.Message)"
            }
        }
    }

    $pushUrl = "https://$User`:$Token@github.com/$User/$Repo.git"

    Write-Host "[3/4] pushing ..."
    if ($WhatIf) {
        Write-Host "      [WhatIf] git push <token-url> refs/heads/$branch" -ForegroundColor Cyan
        Write-Host "      [WhatIf] git push <token-url> refs/tags/$tag" -ForegroundColor Cyan
    } else {
        git push $pushUrl "refs/heads/$branch`:refs/heads/$branch" 2>&1 | Select-Object -Last 3
        if ($LASTEXITCODE -ne 0) { throw "push branch failed" }
        git push $pushUrl "refs/tags/$tag`:refs/tags/$tag" 2>&1 | Select-Object -Last 3
        if ($LASTEXITCODE -ne 0) { throw "push tag failed" }
        Write-Host "      pushed" -ForegroundColor Green
    }

    Write-Host "[4/4] rendering catalog entry ..."
    $tplPath = Join-Path $here "catalog-entry.template.json"
    if (-not (Test-Path $tplPath)) { throw "missing template: $tplPath" }
    $tpl = Get-Content $tplPath -Raw -Encoding UTF8
    $ts = [int][double]::Parse((Get-Date -UFormat %s))
    $rendered = $tpl.
        Replace("{{USER}}", $User).
        Replace("{{REPO}}", $Repo).
        Replace("{{VERSION}}", $version).
        Replace("{{TIMESTAMP}}", "$ts").
        Replace("{{COMMIT}}", $commitFull)

    $outFile = Join-Path $root "catalog-entry.json"
    if ($WhatIf) {
        Write-Host "      [WhatIf] would write $outFile" -ForegroundColor Cyan
    } else {
        Set-Content -Path $outFile -Value $rendered -Encoding UTF8
        Write-Host "      written: $outFile" -ForegroundColor Green
    }
    Write-Host $rendered

    Write-Host ""
    Write-Host "Next: PR against the catalog repo, append this object to plugins[]." -ForegroundColor Cyan
    Write-Host "Index: https://cdn.jsdelivr.net/npm/dsh-plugin-catalog/index.json" -ForegroundColor Cyan
    Write-Host ""
    Write-Host "IMPORTANT: revoke the token after use; it was visible in this session." -ForegroundColor Yellow
}
finally {
    Pop-Location
}
