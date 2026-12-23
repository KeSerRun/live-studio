$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (!(Test-Path $csc)) {
    $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
}
if (!(Test-Path $csc)) {
    Write-Error 'csc.exe not found (need .NET Framework 4.x)'
    exit 1
}

$icon = Join-Path $root 'assets\icon.ico'
if (!(Test-Path $icon)) {
    & node (Join-Path $root 'scripts\make-icon.js')
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

$out = Join-Path $root 'live-studio.exe'
& $csc /nologo /target:winexe /codepage:65001 /optimize+ /r:System.Windows.Forms.dll /r:System.Drawing.dll "/win32icon:$icon" "/out:$out" (Join-Path $root 'launcher\Launcher.cs')
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
Write-Host "Built launcher: $out"