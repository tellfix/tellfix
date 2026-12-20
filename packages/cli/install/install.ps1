# Installs the Tellfix CLI, `tellfix`, on Windows. In PowerShell:
#
#   irm https://tellfix.app/install.ps1 | iex
#
# It downloads tellfix.exe from tellfix.app, checks it against the release's
# SHA-256 checksums, checks that it runs, and only then puts it in
# %LOCALAPPDATA%\tellfix\bin and adds that folder to your PATH. It needs no
# Node and no administrator. Run it again to update.
#
#   $env:TELLFIX_VERSION = "0.3.0"        install that version instead of the newest
#   $env:TELLFIX_INSTALL_DIR = "<dir>"    install there instead
#   $env:TELLFIX_REQUIRE_SIGNATURE = "1"  install only after cosign checks the signature
#   $env:TELLFIX_VERIFY_ATTESTATION = "1" verify GitHub build provenance with gh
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

    # SHA256SUMS is signed in CI with keyless Sigstore Cosign. With cosign on
    # this machine, the signature is checked against the release workflow's
    # identity before SHA256SUMS is trusted. Versions released before signing
    # (0.5.0 and older) have no signature, and get the checksum check alone.
    $requireSig = $env:TELLFIX_REQUIRE_SIGNATURE -eq '1'
    $cosign = Get-Command cosign -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ((-not $requireSig) -and ($env:TELLFIX_SKIP_SIGNATURE -eq '1')) {
      Write-Host 'Note: not checking the signature (TELLFIX_SKIP_SIGNATURE=1).'
    } elseif ($cosign) {
      $bundled = $true
      try {
        Invoke-WebRequest -UseBasicParsing -Uri "$base/v$version/SHA256SUMS.sigstore.json" -OutFile $bundlePath
      } catch {
        $bundled = $false
      }
      if ($bundled) {
        $prevEap = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        try {
          $cosignOutput = & $cosign.Source verify-blob --bundle $bundlePath `
            --certificate-oidc-issuer 'https://token.actions.githubusercontent.com' `
            --certificate-identity 'https://github.com/tellfix/tellfix/.github/workflows/ci.yml@refs/heads/main' `
            $sumsPath 2>&1 | Out-String
          $sigExit = $LASTEXITCODE
        } finally {
          $ErrorActionPreference = $prevEap
        }
        if ($sigExit -ne 0) {
          [Console]::Error.WriteLine($cosignOutput.Trim())
          throw "tellfix install: cosign could not verify the signature of tellfix $version (above), so it was not installed. If it keeps happening, email hello@tellfix.app"
        }
        Write-Host "Verified the signature of tellfix $version with cosign."
      } elseif ($requireSig) {
        throw "tellfix install: tellfix $version has no signature to check (TELLFIX_REQUIRE_SIGNATURE=1), so it was not installed"
      } else {
        Write-Host "Note: tellfix $version has no signature, so only its checksum is checked."
      }
    } elseif ($requireSig) {
      throw 'tellfix install: checking the signature (TELLFIX_REQUIRE_SIGNATURE=1) needs cosign, and this machine does not have it: https://docs.sigstore.dev/cosign/system_config/installation/'
    } else {
      Write-Host 'Note: install cosign to have the signature checked as well as the checksum.'
    }

    $expected = Get-Content $sumsPath |
      ForEach-Object { $parts = $_.Trim() -split '\s+'; if ($parts.Count -eq 2 -and $parts[1] -eq $file) { $parts[0] } } |
      Select-Object -First 1
    if (-not $expected) { throw "tellfix install: tellfix $version has no checksum for $file" }
    $actual = (Get-FileHash -Algorithm SHA256 -Path $download).Hash.ToLowerInvariant()
    if ($actual -ne $expected.ToLowerInvariant()) {
      throw 'tellfix install: the download does not match its checksum, so it was not installed. Try again; if it keeps happening, email hello@tellfix.app'
    }

    if ($env:TELLFIX_VERIFY_ATTESTATION -eq '1') {
      $gh = Get-Command gh -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
      if (-not $gh) {
        throw 'tellfix install: verifying GitHub build provenance (TELLFIX_VERIFY_ATTESTATION=1) needs the GitHub CLI (gh), and this machine does not have it: https://cli.github.com/'
      }
      $prevEap = $ErrorActionPreference
      $ErrorActionPreference = 'Continue'
      try {
        $ghOutput = & $gh.Source attestation verify $download --repo tellfix/tellfix 2>&1 | Out-String
        $attestExit = $LASTEXITCODE
      } finally {
        $ErrorActionPreference = $prevEap
      }
      if ($attestExit -ne 0) {
        [Console]::Error.WriteLine($ghOutput.Trim())
        throw "tellfix install: gh could not verify the build provenance attestation of tellfix $version (above), so it was not installed. If it keeps happening, email hello@tellfix.app"
      }
      Write-Host "Verified the build provenance attestation of tellfix $version with gh."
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
