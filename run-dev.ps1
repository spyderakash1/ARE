$ErrorActionPreference = "Stop"

$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$toolsRoot = Join-Path $projectRoot ".tools"
$nodeRoot = Join-Path $toolsRoot "node"
$nodeVersion = "v22.23.4"
$nodeDirectory = Join-Path $nodeRoot "node-$nodeVersion-win-x64"
$nodeExecutable = Join-Path $nodeDirectory "node.exe"

if (-not (Test-Path -LiteralPath $nodeExecutable)) {
    New-Item -ItemType Directory -Force -Path $nodeRoot | Out-Null
    $archive = Join-Path $toolsRoot "node.zip"
    $downloadUrl = "https://nodejs.org/dist/$nodeVersion/node-$nodeVersion-win-x64.zip"
    Write-Host "Downloading the pinned Node.js runtime..."
    Invoke-WebRequest -Uri $downloadUrl -OutFile $archive
    Expand-Archive -LiteralPath $archive -DestinationPath $nodeRoot -Force
    Remove-Item -LiteralPath $archive -Force
}

$env:PATH = "$nodeDirectory;$env:PATH"
$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
$pathEntries = @($userPath -split ";" | Where-Object { $_ })
if ($pathEntries -notcontains $nodeDirectory) {
    [Environment]::SetEnvironmentVariable(
        "Path",
        (($pathEntries + $nodeDirectory) -join ";"),
        "User"
    )
}

if (-not (Test-Path -LiteralPath (Join-Path $nodeDirectory "corepack.cmd"))) {
    throw "The downloaded Node.js runtime does not include Corepack."
}

Write-Host "Starting ARE with the pinned Node.js runtime..."
& (Join-Path $nodeDirectory "corepack.cmd") npm run dev
if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
}
