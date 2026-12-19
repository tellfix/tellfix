# Installs the Tellfix CLI, `tellfix`, on Windows. In PowerShell:
#
#   irm https://tellfix.app/install.ps1 | iex
#
# It downloads tellfix.exe from tellfix.app, checks it against the release's
# SHA-256 checksums, checks that it runs, and only then puts it in
# %LOCALAPPDATA%\tellfix\bin and adds that folder to your PATH. It needs no
# Node and no administrator. Run it again to update.
#
#   $env:TELLFIX_VERSION = "0.3.0"      install that version instead of the newest
#   $env:TELLFIX_INSTALL_DIR = "<dir>"  install there instead
#   $env:TELLFIX_REQUIRE_SIGNATURE = "1" fail if cosign is not installed
#
# On macOS or Linux: curl -fsSL https://tellfix.app/install.sh | sh

# In a script block, so its settings stay out of the session that runs it.
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'

  $base = if ($env:TELLFIX_DOWNLOAD_URL) { $env:TELLFIX_DOWNLOAD_URL } else { 'https://tellfix.app/cli' }
  $dir = if ($env:TELLFIX_INSTALL_DIR) { $env:TELLFIX_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA 'tellfix\bin' }
  if (-not [Environment]::Is64BitOperatingSystem) { throw 'tellfix install: tellfix needs 64-bit Windows' }
  $file = 'tellfix-windows-x64.exe.gz'

  $tmp = Join-Path ([IO.Path]::GetTempPath()) ('tellfix-' + [guid]::NewGuid())
  New-Item -ItemType Directory -Path $tmp | Out-Null
  try {
    $version = $env:TELLFIX_VERSION
    if (-not $version) {
      Invoke-WebRequest -UseBasicParsing -Uri "$base/latest" -OutFile (Join-Path $tmp 'latest')
      $version = (Get-Content -Raw (Join-Path $tmp 'latest')).Trim()
    }
    $version = $version.TrimStart('v')
    if ($version -notmatch '^[0-9A-Za-z.-]+$') { throw "tellfix install: `"$version`" is not a tellfix version" }

    Write-Host "Downloading tellfix $version for windows-x64..."
    $download = Join-Path $tmp $file
    $sumsPath = Join-Path $tmp 'SHA256SUMS'
    $bundlePath = Join-Path $tmp 'SHA256SUMS.sigstore.json'
    Invoke-WebRequest -UseBasicParsing -Uri "$base/v$version/$file" -OutFile $download
    Invoke-WebRequest -UseBasicParsing -Uri "$base/v$version/SHA256SUMS" -OutFile $sumsPath

    $requireSig = $env:TELLFIX_REQUIRE_SIGNATURE -eq '1'
    $skipSig = (-not $requireSig) -and ($env:TELLFIX_SKIP_SIGNATURE -eq '1')
    $oidcIssuer = 'https://token.actions.githubusercontent.com'
    $certIdentity = 'https://github.com/tellfix/tellfix/.github/workflows/ci.yml@refs/heads/main'

    if ($skipSig) {
      Write-Host 'Note: skipping cryptographic signature verification (TELLFIX_SKIP_SIGNATURE=1).'
    } else {
      $cosign = Get-Command cosign -ErrorAction SilentlyContinue

      if ($cosign) {
        Invoke-WebRequest -UseBasicParsing -Uri "$base/v$version/SHA256SUMS.sigstore.json" -OutFile $bundlePath
        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        try {
          & $cosign.Source verify-blob --bundle $bundlePath --certificate-oidc-issuer $oidcIssuer --certificate-identity $certIdentity $sumsPath 2>$null | Out-Null
          $sigExit = $LASTEXITCODE
        } finally {
          $ErrorActionPreference = $prevEap
        }
        if ($sigExit -ne 0) {
          throw 'tellfix install: signature verification failed for SHA256SUMS, so it was not installed. Try again; if it keeps happening, email hello@tellfix.app'
        }
      } elseif ($requireSig) {
        throw 'tellfix install: TELLFIX_REQUIRE_SIGNATURE=1 is set, but cosign is not installed'
      } else {
        Write-Host 'Note: skipping cryptographic signature verification because cosign is not installed. Install cosign and set $env:TELLFIX_REQUIRE_SIGNATURE = "1" to enforce signature verification.'
      }
    }

    $expected = Get-Content $sumsPath |
      ForEach-Object { $parts = $_.Trim() -split '\s+'; if ($parts.Count -eq 2 -and $parts[1] -eq $file) { $parts[0] } } |
      Select-Object -First 1
    if (-not $expected) { throw "tellfix install: tellfix $version has no checksum for $file" }
    $actual = (Get-FileHash -Algorithm SHA256 -Path $download).Hash.ToLowerInvariant()
    if ($actual -ne $expected.ToLowerInvariant()) {
      throw 'tellfix install: the download does not match its checksum, so it was not installed. Try again; if it keeps happening, email hello@tellfix.app'
    }

    $exe = Join-Path $tmp 'tellfix.exe'
    $in = [IO.File]::OpenRead($download)
    try {
      $gzip = New-Object IO.Compression.GZipStream($in, [IO.Compression.CompressionMode]::Decompress)
      $out = [IO.File]::Create($exe)
      try { $gzip.CopyTo($out) } finally { $out.Dispose(); $gzip.Dispose() }
    } finally { $in.Dispose() }

    & $exe --version | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'tellfix install: the downloaded tellfix does not run on this machine' }

    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    $target = Join-Path $dir 'tellfix.exe'
    Move-Item -Force -Path $exe -Destination $target
    Write-Host "Installed tellfix $version to $target"

    # On the user's PATH for every new terminal, and this one.
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    $entries = if ($userPath) { $userPath -split ';' } else { @() }
    if ($entries -notcontains $dir) {
      $joined = if ($userPath) { "$dir;$userPath" } else { $dir }
      [Environment]::SetEnvironmentVariable('Path', $joined, 'User')
      Write-Host "Added $dir to your PATH."
    }
    if (($env:Path -split ';') -notcontains $dir) { $env:Path = "$dir;$env:Path" }
    Write-Host ''
    Write-Host 'Next: tellfix login'
  } finally {
    Remove-Item -Recurse -Force -Path $tmp -ErrorAction SilentlyContinue
  }
}
