# Run under the signed-in Windows user. No saved password or elevated privileges.
param([switch]$Remove)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$name = 'NijoMart private rehearsal checks'
$scriptPath = Join-Path $PSScriptRoot 'maintain-private.mjs'
$node = (Get-Command node.exe).Source
if ($Remove) {
    $task = Get-ScheduledTask -TaskName $name -ErrorAction Stop
    if ($task.Actions.Arguments -ne ('"' + $scriptPath + '"')) { throw 'Different task with this name' }
    Unregister-ScheduledTask -TaskName $name -Confirm:$false
    return
}
$action = New-ScheduledTaskAction -Execute $node -Argument ('"' + $scriptPath + '"') -WorkingDirectory $root
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(5) -RepetitionInterval (New-TimeSpan -Minutes 5)
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 25) -StartWhenAvailable
$principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Settings $settings -Principal $principal
