<#
.SYNOPSIS
Attach playwright-cli to a Chrome profile with the Playwright Extension and run
commands in the same session so the daemon stays alive on Windows.

.DESCRIPTION
Reads PLAYWRIGHT_MCP_EXTENSION_TOKEN from the environment, or from the first
existing gitignored env file: .env.playwright or scratch/.env.playwright.
Optionally override the Chrome profile via -Profile or PLAYWRIGHT_CHROME_PROFILE
(defaults to "Profile 13").

.EXAMPLE
pwsh scripts/playwright-attach.ps1
pwsh scripts/playwright-attach.ps1 "tab-list"
pwsh scripts/playwright-attach.ps1 -Profile "Profile 13" "goto https://my.greenhouse.io" "snapshot"
#>
param(
    [Parameter(Position = 0, ValueFromRemainingArguments = $true)]
    [string[]]$Commands,
    [string]$ProfileName = $(if ($env:PLAYWRIGHT_CHROME_PROFILE) { $env:PLAYWRIGHT_CHROME_PROFILE } else { "Profile 13" })
)

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot

if (-not $env:PLAYWRIGHT_MCP_EXTENSION_TOKEN) {
    $candidates = @(
        (Join-Path $repoRoot ".env.playwright"),
        (Join-Path $repoRoot "scratch\.env.playwright")
    )
    $envFile = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
    if ($envFile) {
        Get-Content $envFile | ForEach-Object {
            if ($_ -match '^\s*([^#=]+?)\s*=\s*(.*)\s*$') {
                Set-Item -Path "Env:$($Matches[1])" -Value $Matches[2]
            }
        }
    }
}

playwright-cli attach --cdp="extension://chrome/$ProfileName"

if ($Commands.Count -eq 0) {
    playwright-cli -s=chrome tab-list
} else {
    foreach ($cmd in $Commands) {
        Write-Host "`n>>> playwright-cli -s=chrome $cmd" -ForegroundColor Cyan
        Invoke-Expression "playwright-cli -s=chrome $cmd"
    }
}
