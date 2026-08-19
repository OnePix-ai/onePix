param(
  [Parameter(Mandatory = $true)][string]$Installer,
  [Parameter(Mandatory = $true)][string]$Application,
  [Parameter(Mandatory = $true)][string]$Ffmpeg,
  [Parameter(Mandatory = $true)][string]$Ffprobe,
  [Parameter(Mandatory = $true)][string]$NativeFsGuard,
  [Parameter(Mandatory = $true)][string]$ExpectedSubject,
  [Parameter(Mandatory = $true)][string]$ExpectedThumbprint
)

Set-StrictMode -Version Latest
$ErrorActionPreference = "Stop"

function Assert-X64Pe([string]$Path) {
  $stream = [System.IO.File]::OpenRead($Path)
  try {
    $reader = [System.IO.BinaryReader]::new($stream)
    $stream.Seek(0x3c, [System.IO.SeekOrigin]::Begin) | Out-Null
    $peOffset = $reader.ReadInt32()
    $stream.Seek($peOffset, [System.IO.SeekOrigin]::Begin) | Out-Null
    if ($reader.ReadUInt32() -ne 0x00004550) {
      throw "Invalid PE signature"
    }
    if ($reader.ReadUInt16() -ne 0x8664) {
      throw "PE architecture is not x64"
    }
  }
  finally {
    $stream.Dispose()
  }
}

$files = @(
  @{ Role = "installer"; Path = $Installer },
  @{ Role = "application"; Path = $Application },
  @{ Role = "ffmpeg"; Path = $Ffmpeg },
  @{ Role = "ffprobe"; Path = $Ffprobe },
  @{ Role = "native_fs_guard"; Path = $NativeFsGuard }
)

foreach ($file in $files) {
  if (-not (Test-Path -LiteralPath $file.Path -PathType Leaf)) {
    throw "Required signed file is missing"
  }
  Assert-X64Pe $file.Path
  $signature = Get-AuthenticodeSignature -LiteralPath $file.Path
  if ($signature.Status -ne [System.Management.Automation.SignatureStatus]::Valid) {
    throw "Authenticode signature is invalid"
  }
  if ($signature.SignerCertificate.Subject -cne $ExpectedSubject) {
    throw "Authenticode subject differs"
  }
  if ($signature.SignerCertificate.Thumbprint.ToLowerInvariant() -cne $ExpectedThumbprint.ToLowerInvariant()) {
    throw "Authenticode thumbprint differs"
  }
}

[ordered]@{
  architecture = "x64"
  certificate_subject = $ExpectedSubject
  certificate_thumbprint = $ExpectedThumbprint.ToLowerInvariant()
  files = @($files | ForEach-Object { $_.Role })
  schema_version = 1
} | ConvertTo-Json -Compress
