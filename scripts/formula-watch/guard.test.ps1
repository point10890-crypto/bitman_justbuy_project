$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\guard.ps1" -LibraryOnly
$stamp = [DateTimeOffset]::Parse('2026-12-21T10:00:00+09:00')
$record = [pscustomobject]@{
    session = $true
    at = $stamp.ToString('o')
    diagnostics = @{phase='PUBLISHED'; startedAt=$stamp.AddSeconds(-100).ToString('o')}
    expected = @{running=$false; status='PARTIAL'}
}
$script:decisionCount = 0
function Assert-Decision([string]$ExpectedValue, [bool]$Healthy=$true, $Last=$null, [int]$Total=0) {
    $actual = Get-FormulaRecoveryDecision $record $stamp $Last $Total $Healthy
    if ($actual -ne $ExpectedValue) {throw "Expected $ExpectedValue, got $actual"}
    $script:decisionCount++
}
Assert-Decision OK
$record.expected.status = 'WAITING'
$record.diagnostics.phase = 'NO_DATA'
Assert-Decision OK $false
$record.expected.running = $true
$record.diagnostics.phase = 'SCANNING'
Assert-Decision OK
$record.diagnostics.startedAt = $stamp.AddSeconds(-310).ToString('o')
Assert-Decision HUNG_SCAN
Assert-Decision COOLDOWN $true ($stamp.AddMinutes(-20)) 1
Assert-Decision COOLDOWN $true ($stamp.AddHours(-1)) 2
$record.expected.running = $false
$record.at = $stamp.AddSeconds(-350).ToString('o')
Assert-Decision HUNG_API $false
Assert-Decision OK
$record.at = $stamp.AddSeconds(-450).ToString('o')
Assert-Decision HUNG_SCHEDULER
$record.session = $false
Assert-Decision OUTSIDE

# A stuck prefetch owns the same single executor as a live scan. Before
# the market opens it must not trigger a restart, even after five minutes.
$stamp = [DateTimeOffset]::Parse('2026-12-21T09:04:00+09:00')
$record = [pscustomobject]@{
    session = $false
    window = $true
    at = '2026-12-21T00:04:00.000000000Z'
    diagnostics = @{phase='WARMING'; startedAt=$stamp.AddMinutes(-10).ToString('o')}
    expected = @{running=$true; status='WAITING'}
}
Assert-Decision OUTSIDE
$stamp = $stamp.AddMinutes(5)
Assert-Decision OK $false
$stamp = $stamp.AddSeconds(1)
Assert-Decision HUNG_API $false
Assert-Decision OK
$stamp = $stamp.AddMinutes(2)
Assert-Decision HUNG_SCHEDULER
Assert-Decision COOLDOWN $true ($stamp.AddMinutes(-15)) 1
$record.window = $false
Assert-Decision OUTSIDE $false
$record.window = $true
$record.at = $stamp.AddMinutes(-14).ToString('o')
Assert-Decision OUTSIDE $false
$record.at = $stamp.ToString('o')
$record.session = $true
Assert-Decision HUNG_SCAN
Assert-Decision COOLDOWN $true ($stamp.AddHours(-1)) 2
$record.diagnostics.startedAt = $stamp.AddSeconds(-300).ToString('o')
Assert-Decision OK
$record.diagnostics.startedAt = $stamp.AddSeconds(-301).ToString('o')
Assert-Decision HUNG_SCAN
$record.expected.running = $false
Assert-Decision OK

# A stale record cannot authorize a restart outside today's trading session.
$stamp = [DateTimeOffset]::Parse('2026-12-21T15:30:00+09:00')
$record.at = $stamp.AddMinutes(-12).ToString('o')
Assert-Decision OUTSIDE $false
$stamp = [DateTimeOffset]::Parse('2026-12-20T10:00:00+09:00')
$record.at = $stamp.AddMinutes(-12).ToString('o')
Assert-Decision OUTSIDE $false
$stamp = $stamp.AddDays(1)
Assert-Decision OUTSIDE $false
Write-Output "All $script:decisionCount recovery decisions passed"
