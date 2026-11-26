param([ValidateSet('znl','znl_price')][string]$Action)
$ErrorActionPreference='Stop'
$taskUtf8 = [System.Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = $taskUtf8
[Console]::OutputEncoding = $taskUtf8
$OutputEncoding = $taskUtf8
$projectRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
Set-Location -LiteralPath $projectRoot
try {
    $payload=[Console]::In.ReadToEnd()
        $config=Get-Content -Raw -Encoding utf8 "$projectRoot/config.local.json"|ConvertFrom-Json
        $python=$config.runtime.python
        if(!$python){$python=Join-Path $env:USERPROFILE '.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe'}
        $env:PYTHONIOENCODING='utf-8'
        $result=$payload|& $python "$projectRoot/automation/znl/uia-worker.py"
        [Console]::Write(($result -join [Environment]::NewLine))
        if($LASTEXITCODE){exit $LASTEXITCODE}
}catch{
    [Console]::Write((@{error=$_.Exception.Message}|ConvertTo-Json -Compress))
    exit 1
}
