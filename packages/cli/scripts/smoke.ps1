# Installs tellfix the way a user does on Windows, from a site that serves
# install.ps1 and cli/ the way tellfix.app does, and checks that the
# installed tellfix.exe works on this machine. Runs under PowerShell 7 and
# Windows PowerShell 5.1. .github/workflows/cli-install.yml runs it
# (smoke.sh is macOS' and Linux'):
#
#   pwsh -File scripts/smoke.ps1 https://tellfix.app
param([Parameter(Mandatory)][string]$Site)
$ErrorActionPreference = 'Stop'
$api = if ($env:TELLFIX_SMOKE_API) { $env:TELLFIX_SMOKE_API } else { 'https://app.tellfix.app' }
$work = Join-Path ([IO.Path]::GetTempPath()) ('tellfix-smoke-' + [guid]::NewGuid())
$bin = Join-Path $work 'bin'

function Fail($message) { throw "smoke: $message" }

$rawArch = [Environment]::GetEnvironmentVariable('PROCESSOR_ARCHITECTURE', 'Machine')
if (-not $rawArch) { $rawArch = $env:PROCESSOR_ARCHITEW6432 }
if (-not $rawArch) { $rawArch = $env:PROCESSOR_ARCHITECTURE }
if (-not $rawArch) { $rawArch = [Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString() }
$actualArch = switch ($rawArch) {
  { $_ -in 'amd64', 'x64', 'x86_64' } { 'x64'; break }
  { $_ -in 'arm64', 'aarch64' } { 'arm64'; break }
  default { if ($_) { $_.ToLowerInvariant() } else { 'unknown' } }
}
$expectedArch = $env:TELLFIX_SMOKE_ARCH
if ($expectedArch -and $actualArch -ne $expectedArch) {
  Fail "expected arch $expectedArch, got $actualArch (OS arch: $rawArch)"
}

# Its exit code, with its stderr in $script:err.
function Code {
  $out = & $args[0] @($args | Select-Object -Skip 1) 2>&1
  $script:err = ($out | Where-Object { $_ -is [Management.Automation.ErrorRecord] }) -join "`n"
  $LASTEXITCODE
}

$userPathBefore = [Environment]::GetEnvironmentVariable('Path', 'User')
try {
  $version = (Invoke-WebRequest -UseBasicParsing -Uri "$Site/cli/latest").Content
  if ($version -is [byte[]]) { $version = [Text.Encoding]::UTF8.GetString($version) }
  $version = $version.Trim()
  $env:TELLFIX_DOWNLOAD_URL = "$Site/cli"
  $env:TELLFIX_INSTALL_DIR = $bin
  $env:TELLFIX_CONFIG_DIR = Join-Path $work 'config'
  Invoke-RestMethod -UseBasicParsing -Uri "$Site/install.ps1" | Invoke-Expression
  $tellfix = Join-Path $bin 'tellfix.exe'

  if ((& $tellfix --version) -ne $version) { Fail "--version is not $version" }
  if (-not ((& $tellfix --help) -match 'issue list')) { Fail '--help lists no commands' }
  if (-not ((& $tellfix skill print) -match 'tellfix issue list')) { Fail 'the skill is not built in' }
  # install.ps1 put it on this session's PATH, and the user's
  if ((Get-Command tellfix).Source -ne $tellfix) { Fail 'tellfix is not on the PATH' }
  if (([Environment]::GetEnvironmentVariable('Path', 'User') -split ';') -notcontains $bin) { Fail 'the user PATH lacks it' }

  $ErrorActionPreference = 'Continue'
  if ((Code $tellfix frobnicate) -ne 2) { Fail 'a usage error does not exit 2' }
  if ((Code $tellfix whoami --url $api) -ne 4) { Fail 'logged out does not exit 4' }
  # A real HTTPS request: the server refuses the token, so it exits 4.
  $env:TELLFIX_TOKEN = 'tfx_smoke_not_a_token'
  if ((Code $tellfix whoami --url $api) -ne 4) { Fail "a refused token does not exit 4: $err" }
  if ($err -notmatch 'did not accept the token') { Fail "a refused token says: $err" }
  Remove-Item Env:TELLFIX_TOKEN

  Write-Host "tellfix $version works on Windows $actualArch, PowerShell $($PSVersionTable.PSVersion)"
} finally {
  [Environment]::SetEnvironmentVariable('Path', $userPathBefore, 'User')
  Remove-Item -Recurse -Force -Path $work -ErrorAction SilentlyContinue
}

# Every check passed: the exit codes the checks provoked are not this script's.
exit 0
