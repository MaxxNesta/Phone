# Starts the shop computer's ERP with Windows, whether or not anybody signs in.
#   Run as administrator, once:
#     powershell -ExecutionPolicy Bypass -File shop-pc\autostart.ps1 -Settings C:\ProgramData\ERP\shop.env
#   Trying it without administrator rights: add -AtSignIn. Taking it out: -Remove
param([string]$Settings, [switch]$AtSignIn, [switch]$Remove, [string]$Name = "ERP shop computer")
$ErrorActionPreference = "Stop"
if ($Remove) { Stop-ScheduledTask $Name -ErrorAction SilentlyContinue; Unregister-ScheduledTask $Name -Confirm:$false; "Removed."; exit }
if (-not $Settings -or -not (Test-Path $Settings)) { throw "Give the shop's settings file: -Settings C:\ProgramData\ERP\shop.env" }
$Settings = (Resolve-Path $Settings).Path
$app = Split-Path $PSScriptRoot -Parent
$node = (Get-Command node.exe).Source
if (-not $AtSignIn -and -not $node.StartsWith("$env:ProgramFiles\")) { throw "Install Node.js for all users, under Program Files. This one is $node" }
$action = New-ScheduledTaskAction -Execute $node -Argument "--env-file=`"$Settings`" shop-pc/run.mjs" -WorkingDirectory $app
# Windows' own defaults would stop it after three days, and on battery when the power goes.
$set = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -StartWhenAvailable -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
if ($AtSignIn) {
  $me = [Security.Principal.WindowsIdentity]::GetCurrent()
  $sid = $me.User.Value
  $when = New-ScheduledTaskTrigger -AtLogOn -User $me.Name
  $who = New-ScheduledTaskPrincipal -UserId $me.Name -LogonType Interactive
} else {
  # LOCAL SERVICE, an account with few rights: it may read the program and write only the shop's data and the page cache.
  $sid = "S-1-5-19"
  $when = New-ScheduledTaskTrigger -AtStartup
  $who = New-ScheduledTaskPrincipal -UserId $sid -LogonType ServiceAccount
}
$data = ((Get-Content $Settings) -match '^SHOP_DATA=')[0].Substring(10).Trim('"').Replace('/', '\')
if (-not $AtSignIn) {
  # Only here are the folders above safe too: elsewhere another user could swap the whole folder.
  foreach ($p in $app, $data, $Settings) {
    if (-not ($p.StartsWith("$env:ProgramFiles\") -or $p.StartsWith("$env:ProgramData\")) -or $p.Contains("..")) { throw "Put it under $env:ProgramFiles or $env:ProgramData, not $p" }
  }
}
function Set-Access { & icacls @args | Out-Null; if ($LASTEXITCODE) { throw "Could not set who may open $($args[0])" } }
# Old permissions and owners go first; then administrators, Windows itself and that one account, nobody else.
function Protect-Path([string]$Path, [string]$Right) {
  $in = if (Test-Path $Path -PathType Container) { "(OI)(CI)" } else { "" }
  if (-not $AtSignIn) { Set-Access $Path /setowner "*S-1-5-32-544" /T /Q }
  Set-Access $Path /reset /T /Q
  Set-Access $Path /inheritance:r /grant:r "*S-1-5-32-544:${in}F" "*S-1-5-18:${in}F" "*${sid}:${in}$Right"
}
New-Item -ItemType Directory -Force $data | Out-Null
Protect-Path $data "M"       # a copy is unlocked here while it is being made
Protect-Path $Settings "R"   # passwords
if (-not $AtSignIn) {
  Protect-Path $app "RX"     # Windows runs this by itself: only an administrator may change it
  Set-Access "$app\.next" /grant "*${sid}:(OI)(CI)M"
}
Register-ScheduledTask -TaskName $Name -Action $action -Trigger $when -Settings $set -Principal $who -Force | Out-Null
Start-ScheduledTask $Name
"Started. It will start by itself from now on."
