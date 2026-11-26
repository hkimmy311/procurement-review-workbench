$ErrorActionPreference = 'Stop'
$taskPowerShell = Join-Path $env:USERPROFILE '.cache/codex-runtimes/codex-primary-runtime/dependencies/native/powershell/pwsh.exe'
$taskLauncher = Join-Path $PSScriptRoot '启动自动采购.ps1'
$taskAction = New-ScheduledTaskAction -Execute $taskPowerShell -Argument ('-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + $taskLauncher + '"') -WorkingDirectory $PSScriptRoot
$taskUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$taskTriggers = @((New-ScheduledTaskTrigger -AtLogOn -User $taskUser), (New-ScheduledTaskTrigger -Daily -At '09:30'), (New-ScheduledTaskTrigger -Daily -At '12:00'))
$taskPrincipal = New-ScheduledTaskPrincipal -UserId $taskUser -LogonType Interactive -RunLevel Highest
$taskSettings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -WakeToRun -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 5)
Register-ScheduledTask -TaskName 'ZB-Procurement-Local' -Action $taskAction -Trigger $taskTriggers -Principal $taskPrincipal -Settings $taskSettings -Description '本机采购审核服务：登录后启动，09:30及12:00采集；人工审核后继续执行。无需Codex会话。' -Force | Out-Null
Start-ScheduledTask -TaskName 'ZB-Procurement-Local'
Write-Output '已注册本机登录、09:30、12:00启动任务'
