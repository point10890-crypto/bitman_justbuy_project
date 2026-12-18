param(
    [string]$MiniPcHost = 'minipc-nqylp',
    [string]$MiniPcHostKeyAlias = '192.168.55.103',
    [string]$MiniPcUser = 'dynas'
)
$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot 'formula-watch'
$files = 'watch.cjs','verify.cjs','watch.test.cjs','verify.test.cjs','package.json','package-lock.json','guard.ps1','guard.test.ps1','install.ps1'
$files += 'alert-health.cjs','alert-signals.cjs','telegram.cjs','alerts.cjs','alert-fixture.cjs',
    'alert-health.test.cjs','alert-signals.test.cjs','telegram.test.cjs','alerts.test.cjs'
$files += 'quality.cjs','quality.test.cjs'
$release = 'formula-' + [guid]::NewGuid().ToString('N')
$zip = Join-Path $env:TEMP ($release + '.zip')
$target = "$MiniPcUser@$MiniPcHost"
$options = @('-o','BatchMode=yes','-o','ConnectTimeout=10','-o', "HostKeyAlias=$MiniPcHostKeyAlias")
try {
    Compress-Archive -LiteralPath @($files | ForEach-Object {Join-Path $source $_}) -DestinationPath $zip
    $digest = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash
    scp @options $zip "${target}:C:/Windows/Temp/$release.zip"
    if ($LASTEXITCODE -ne 0) {throw 'Upload failed'}
    $remote = @'
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$root = 'C:\Program Files\BitManFormula'
if (!(Test-Path -LiteralPath $root)) {New-Item -Path $root -ItemType Directory | Out-Null}
if ((Get-Item -LiteralPath $root).Attributes -band [IO.FileAttributes]::ReparsePoint) {throw 'Reparse point rejected'}
$package = 'C:\Windows\Temp\RELEASE_ID.zip'
$copy = "$root\RELEASE_ID.zip"
Copy-Item -LiteralPath $package -Destination $copy
if ((Get-FileHash -LiteralPath $copy -Algorithm SHA256).Hash -ne 'EXPECTED_SHA') {throw 'Package mismatch'}
Expand-Archive -LiteralPath $copy -DestinationPath "$root\RELEASE_ID"
& "$root\RELEASE_ID\install.ps1"
Remove-Item -LiteralPath $package,$copy
'@
    $remote = $remote.Replace('RELEASE_ID',$release).Replace('EXPECTED_SHA',$digest)
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($remote))
    ssh @options $target "powershell.exe -NoProfile -NonInteractive -OutputFormat Text -ExecutionPolicy Bypass -EncodedCommand $encoded"
    if ($LASTEXITCODE -ne 0) {throw 'MiniPC formula installation failed'}
    Write-Output "MiniPC formula release: $release"
} finally {
    if (Test-Path -LiteralPath $zip) {Remove-Item -LiteralPath $zip}
}
