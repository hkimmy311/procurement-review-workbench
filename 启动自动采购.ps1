$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$taskConfig = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'config.local.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$taskHealth = 'http://127.0.0.1:' + $taskConfig.port + '/api/health'
try {
    if ((Invoke-RestMethod -Uri $taskHealth -TimeoutSec 3).service -eq 'zb-procurement') { exit 0 }
} catch { }
$taskNodeCommand = Get-Command node -ErrorAction SilentlyContinue
$taskNodePath = if ($taskNodeCommand) { $taskNodeCommand.Source } else { Join-Path $env:USERPROFILE '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node.exe' }
if (-not (Test-Path -LiteralPath $taskNodePath)) { throw '未找到本机 Node.js 运行环境' }
$taskProxy = Get-ItemProperty 'HKCU:/Software/Microsoft/Windows/CurrentVersion/Internet Settings'
if (-not $env:HTTPS_PROXY -and $taskProxy.ProxyEnable -and $taskProxy.ProxyServer -match '^(127\.0\.0\.1|localhost):\d+$') {
    $env:HTTPS_PROXY = 'http://' + $taskProxy.ProxyServer
}
$env:NO_PROXY = '127.0.0.1,localhost,' + $env:NO_PROXY
$taskLogFolder = Join-Path $PSScriptRoot 'data/logs'
New-Item -ItemType Directory -Path $taskLogFolder -Force | Out-Null
$taskServerPath = Join-Path $PSScriptRoot 'app/server.mjs'
Start-Process -FilePath $taskNodePath -ArgumentList @('--use-env-proxy', ('"' + $taskServerPath + '"')) -WorkingDirectory $PSScriptRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $taskLogFolder 'server.log') -RedirectStandardError (Join-Path $taskLogFolder 'server-error.log') | Out-Null
for ($taskAttempt = 0; $taskAttempt -lt 20; $taskAttempt++) {
    Start-Sleep -Milliseconds 500
    try { if ((Invoke-RestMethod -Uri $taskHealth -TimeoutSec 2).service -eq 'zb-procurement') { exit 0 } } catch { }
}
throw '采购审核服务未启动，请检查 data/logs/server-error.log'
