# One-time setup on a PC that HOSTS CoD4 games.
# Every 5 minutes it copies this PC's games_mp.log into the shared Google Drive folder "CoD4 Logs",
# where the squad stats site picks it up. Needs Google Drive for desktop, signed in, with "CoD4 Logs" in My Drive.
# Run it again any time to re-check the setup. To stop sharing, delete the task "CoD4 log to Google Drive" in Task Scheduler.
$ErrorActionPreference = 'Stop'
function Say($t, $c = 'Gray') { Write-Host $t -ForegroundColor $c }

# 1. Find the Google Drive folder.
$myDrive = $null
foreach ($root in (Get-PSDrive -PSProvider FileSystem).Root) {
  foreach ($n in 'My Drive', 'Mi unidad', 'Mon Drive', 'Meine Ablage') { if (Test-Path (Join-Path $root $n)) { $myDrive = Join-Path $root $n; break } }
  if ($myDrive) { break }
}
if (-not $myDrive) {
  Say 'Google Drive for desktop was not found. Install it from https://www.google.com/drive/download/ , sign in, then run this again.' Red
  Read-Host 'Press Enter to close'; exit 1
}
$shared = Join-Path $myDrive 'CoD4 Logs'
if (-not (Test-Path $shared)) {
  Say "There is no 'CoD4 Logs' folder in $myDrive." Yellow
  Say "If the folder was shared with you: open drive.google.com > Shared with me > right-click 'CoD4 Logs' > Organize > Add shortcut > My Drive. Then run this again." Yellow
  Read-Host 'Press Enter to close'; exit 1
}
Say "Shared folder: $shared" Green

# 2. Find this PC's CoD4 log (the game writes it only when this PC hosts).
$candidates = @("$env:LOCALAPPDATA\CallofDuty4MW", "$env:USERPROFILE\Documents", "${env:ProgramFiles(x86)}", "$env:ProgramFiles", 'C:\Games') |
  Where-Object { $_ -and (Test-Path $_) } |
  ForEach-Object { Get-ChildItem $_ -Recurse -Force -Filter games_mp.log -ErrorAction SilentlyContinue } |
  Where-Object { $_.FullName -notmatch '\\Mods\\|\\mods\\' } |
  Sort-Object LastWriteTime -Descending
if ($candidates) {
  Say 'Logs found on this PC (newest first):'
  $candidates | ForEach-Object { Say ("  {0}  ({1:N0} KB, {2})" -f $_.FullName, ($_.Length / 1KB), $_.LastWriteTime) }
  $log = $candidates[0].FullName
} else {
  # Not hosted yet: watch the CoD4X default location, where the log will appear after the first hosted game.
  $log = "$env:LOCALAPPDATA\CallofDuty4MW\main\games_mp.log"
  Say "No log yet. It will be shared once this PC hosts a game: $log" Yellow
}
Say "Sharing: $log" Green

# 3. Install the copy job.
$dir = Join-Path $env:LOCALAPPDATA 'CoD4LogShare'
New-Item -ItemType Directory $dir -Force | Out-Null
$target = Join-Path $shared "$env:COMPUTERNAME.log"
$copy = @"
`$src = '$log'
`$dst = '$target'
if (-not (Test-Path `$src)) { exit 0 }
`$s = Get-Item `$src; `$d = Get-Item `$dst -ErrorAction SilentlyContinue
if (`$d -and `$d.Length -eq `$s.Length -and `$d.LastWriteTime -ge `$s.LastWriteTime) { exit 0 }
`$tmp = `$dst + '.part'
Copy-Item `$src `$tmp -Force
Move-Item `$tmp `$dst -Force
"@
Set-Content (Join-Path $dir 'copy-log.ps1') $copy -Encoding utf8

$action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$dir\copy-log.ps1`""
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 4)
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName 'CoD4 log to Google Drive' -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null

# 4. Copy now.
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $dir 'copy-log.ps1')
if (Test-Path $target) { Say "Done. Copied to $target and it will stay up to date every 5 minutes." Green }
else { Say 'Done. The log will be copied every 5 minutes once this PC hosts a game.' Green }
Read-Host 'Press Enter to close'
