$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$taskNodeCommand = Get-Command node -ErrorAction SilentlyContinue
$taskNodePath = if ($taskNodeCommand) { $taskNodeCommand.Source } else { Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe' }
if (-not (Test-Path -LiteralPath $taskNodePath)) { throw '未找到 Node.js 24，请安装后运行。' }
$taskProxy = Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'
if (-not $env:HTTPS_PROXY -and $taskProxy.ProxyEnable -and $taskProxy.ProxyServer -match '^(127\.0\.0\.1|localhost):\d+$') {
    $env:HTTPS_PROXY = 'http://' + $taskProxy.ProxyServer
}
$env:NO_PROXY = '127.0.0.1,localhost,' + $env:NO_PROXY
& $taskNodePath --use-env-proxy (Join-Path $PSScriptRoot 'app/server.mjs')
