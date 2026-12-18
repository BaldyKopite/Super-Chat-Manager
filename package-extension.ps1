# package-extension.ps1 - Creates a clean ZIP archive for Chrome Web Store submission
param(
    [string]$OutputFile = ""
)

$sourceDir = Join-Path $PSScriptRoot "code"
if (-not (Test-Path $sourceDir)) {
    Write-Error "Source directory not found: $sourceDir"
    exit 1
}

$manifestPath = Join-Path $sourceDir "manifest.json"
$version = "2.0.1"
if (Test-Path $manifestPath) {
    try {
        $manifestObj = Get-Content $manifestPath -Raw | ConvertFrom-Json
        if ($manifestObj.version) { $version = $manifestObj.version }
    } catch {}
}

if (-not $OutputFile) {
    $OutputFile = Join-Path $PSScriptRoot "superchat-manager-v$version.zip"
} elseif (-not [System.IO.Path]::IsPathRooted($OutputFile)) {
    $OutputFile = Join-Path $PSScriptRoot $OutputFile
}

if (Test-Path $OutputFile) {
    Remove-Item $OutputFile -Force
}

Write-Host "Creating $OutputFile from $sourceDir..." -ForegroundColor Cyan

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$zip = [System.IO.Compression.ZipFile]::Open($OutputFile, [System.IO.Compression.ZipArchiveMode]::Create)

try {
    $allFiles = Get-ChildItem -Path $sourceDir -Recurse -File | Where-Object {
        $_.Name -ne ".gitignore" -and $_.Name -ne "README.md"
    }
    foreach ($file in $allFiles) {
        $relativePath = $file.FullName.Substring($sourceDir.Length + 1)
        # Ensure POSIX forward slashes for Chrome Web Store compatibility
        $entryName = $relativePath.Replace('\', '/')
        [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $file.FullName, $entryName, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
    }
}
finally {
    $zip.Dispose()
}

$zipSize = (Get-Item $OutputFile).Length / 1KB
Write-Host "Successfully packaged $OutputFile ($([math]::Round($zipSize, 1)) KB)" -ForegroundColor Green
