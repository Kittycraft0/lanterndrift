# Restarts only the live bots (the supervisor brings them back within 15 seconds). -DryRun only says what it would stop.
# One process or one process per bot: every node running run.js minecraft is stopped, except a speedrun test's bot.
param([switch]$DryRun)
$all = Get-CimInstance Win32_Process -Filter "Name='node.exe'"
$tests = @($all | Where-Object { $_.CommandLine -match 'speedrun\.js' } | ForEach-Object { $_.ProcessId })
foreach ($p in $all) {
  if ($p.CommandLine -notmatch 'run\.js minecraft' -or $tests -contains $p.ParentProcessId) { continue }
  if ($DryRun) { "would stop $($p.ProcessId)" } else { Stop-Process -Id $p.ProcessId -Force }
}
