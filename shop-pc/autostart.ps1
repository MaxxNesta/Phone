# Starts the shop computer's ERP with Windows, whether or not anybody signs in.
#   Run as administrator, once:
#     powershell -ExecutionPolicy Bypass -File shop-pc\autostart.ps1 -Settings C:\erp\shop.env
#   Trying it without administrator rights: add -AtSignIn. Taking it out: -Remove
param([string]$Settings, [switch]$AtSignIn, [switch]$Remove, [string]$Name = "ERP shop computer")
$ErrorActionPreference = "Stop"
if ($Remove) { Stop-ScheduledTask $Name -ErrorAction SilentlyContinue; Unregister-ScheduledTask $Name -Confirm:$false; "Removed."; exit }
if (-not $Settings -or -not (Test-Path $Settings)) { throw "Give the shop's settings file: -Settings C:\erp\shop.env" }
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
  # LOCAL SERVICE, an account with few rights: it may read the program and write only the shop's data.
  $sid = "S-1-5-19"
  $when = New-ScheduledTaskTrigger -AtStartup
  $who = New-ScheduledTaskPrincipal -UserId $sid -LogonType ServiceAccount
}
function Set-Access { & icacls @args | Out-Null; if ($LASTEXITCODE) { throw "Could not set who may open $($args[0])" } }
# Settings (passwords) and data (a copy is unlocked here while it is being made): administrators,
# Windows itself and that account only. What was already in the folder follows the folder.
$data = ((Get-Content $Settings) -match '^SHOP_DATA=')[0].Substring(10).Trim('"').Replace('/', '\')
New-Item -ItemType Directory -Force $data | Out-Null
Set-Access $data /inheritance:r /grant:r "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" "*${sid}:(OI)(CI)M"
if (Get-ChildItem $data) { Set-Access "$data\*" /reset /T /Q }
Set-Access $Settings /inheritance:r /grant:r "*S-1-5-32-544:F" "*S-1-5-18:F" "*${sid}:R"
if (-not $AtSignIn) {
  # Windows runs this program by itself, so only an administrator may change it.
  Set-Access $app /inheritance:r /grant:r "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" "*${sid}:(OI)(CI)RX"
  Set-Access "$app\*" /reset /T /Q
  Set-Access "$app\.next" /grant "*${sid}:(OI)(CI)M"
}
Register-ScheduledTask -TaskName $Name -Action $action -Trigger $when -Settings $set -Principal $who -Force | Out-Null
Start-ScheduledTask $Name
"Started. It will start by itself from now on."
