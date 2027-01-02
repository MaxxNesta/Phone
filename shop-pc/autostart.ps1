# Starts the shop computer's ERP with Windows, whether or not anybody signs in.
#   Run as administrator, once:
#     powershell -ExecutionPolicy Bypass -File shop-pc\autostart.ps1 -Settings "C:\Program Files\ERP\shop.env"
#   Trying it without administrator rights: add -AtSignIn. Taking it out: -Remove
param([string]$Settings, [switch]$AtSignIn, [switch]$Remove, [string]$Name = "ERP shop computer")
$ErrorActionPreference = "Stop"
if ($Remove) { Stop-ScheduledTask $Name -ErrorAction SilentlyContinue; Unregister-ScheduledTask $Name -Confirm:$false; "Removed."; exit }
if (-not $Settings -or -not (Test-Path $Settings)) { throw "Give the shop's settings file: -Settings 'C:\Program Files\ERP\shop.env'" }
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
  # Only administrators can create anything here, so nobody can plant a folder or a link, or swap one above it.
  foreach ($p in $app, $data, $Settings) {
    if (-not $p.StartsWith("$env:ProgramFiles\") -or $p.Contains("..")) { throw "Put it under $env:ProgramFiles, not $p" }
  }
}
Stop-ScheduledTask $Name -ErrorAction SilentlyContinue
function Set-Access { & icacls @args | Out-Null; if ($LASTEXITCODE) { throw "Could not set who may open $($args[0])" } }
# Owner and permissions of one file or folder, set in one step: administrators, Windows itself and $Extra.
function Set-Lock([string]$Path, [string[]]$Extra) {
  $folder = Test-Path $Path -PathType Container
  $acl = if ($folder) { New-Object Security.AccessControl.DirectorySecurity } else { New-Object Security.AccessControl.FileSecurity }
  $acl.SetAccessRuleProtection($true, $false)
  if (-not $AtSignIn) { $acl.SetOwner((New-Object Security.Principal.SecurityIdentifier "S-1-5-32-544")) }
  $inherit = if ($folder) { "ContainerInherit,ObjectInherit" } else { "None" }
  foreach ($r in @("S-1-5-32-544", "FullControl"), @("S-1-5-18", "FullControl"), $Extra) {
    if ($r) { $acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier $r[0]), $r[1], $inherit, "None", "Allow"))) }
  }
  (Get-Item -Force $Path).SetAccessControl($acl)
}
# The account comes last: until what is inside is checked and follows the top, it can change nothing.
function Protect-Path([string]$Path, [string]$Right) {
  if (-not $AtSignIn) { Set-Lock $Path }
  if (Test-Path $Path -PathType Container) {
    # A link left inside would carry these changes to wherever it points.
    $link = Get-ChildItem -Force -Recurse $Path -Attributes ReparsePoint | Select-Object -First 1
    if ($link) { throw "Remove this link first: $($link.FullName)" }
    if (Get-ChildItem -Force $Path) {
      if (-not $AtSignIn) { Set-Access "$Path\*" /setowner "*S-1-5-32-544" /T /L /Q }
      Set-Access "$Path\*" /reset /T /L /Q
    }
  }
  Set-Lock $Path @($sid, $Right)
}
New-Item -ItemType Directory -Force $data | Out-Null
Protect-Path $data "Modify"       # a copy is unlocked here while it is being made
Protect-Path $Settings "Read"   # passwords
if (-not $AtSignIn) {
  Protect-Path $app "ReadAndExecute"     # Windows runs this by itself: only an administrator may change it
  Set-Access "$app\.next" /grant "*${sid}:(OI)(CI)M"
}
Register-ScheduledTask -TaskName $Name -Action $action -Trigger $when -Settings $set -Principal $who -Force | Out-Null
Start-ScheduledTask $Name
"Started. It will start by itself from now on."
