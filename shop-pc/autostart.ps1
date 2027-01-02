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
$action = New-ScheduledTaskAction -Execute (Get-Command node.exe).Source -Argument "--env-file=`"$Settings`" shop-pc/run.mjs" -WorkingDirectory $app
# Windows' own defaults would stop it after three days, and on battery when the power goes.
$set = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -StartWhenAvailable -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
if ($AtSignIn) {
  $me = [Security.Principal.WindowsIdentity]::GetCurrent().Name
  $when = New-ScheduledTaskTrigger -AtLogOn -User $me
  $who = New-ScheduledTaskPrincipal -UserId $me -LogonType Interactive
} else {
  # LOCAL SERVICE, an account with few rights: it may read the program and write only the shop's data.
  $data = ((Get-Content $Settings) -match '^SHOP_DATA=')[0].Substring(10).Trim('"')
  New-Item -ItemType Directory -Force $data | Out-Null
  icacls $data /grant "*S-1-5-19:(OI)(CI)M" | Out-Null
  icacls $app /grant "*S-1-5-19:(OI)(CI)RX" | Out-Null
  icacls "$app\.next" /grant "*S-1-5-19:(OI)(CI)M" | Out-Null
  # The settings hold the database password and the backup passphrase: administrators and that account only.
  icacls $Settings /inheritance:r /grant "*S-1-5-32-544:F" "*S-1-5-18:F" "*S-1-5-19:R" | Out-Null
  $when = New-ScheduledTaskTrigger -AtStartup
  $who = New-ScheduledTaskPrincipal -UserId "S-1-5-19" -LogonType ServiceAccount
}
Register-ScheduledTask -TaskName $Name -Action $action -Trigger $when -Settings $set -Principal $who -Force | Out-Null
Start-ScheduledTask $Name
"Started. It will start by itself from now on."
