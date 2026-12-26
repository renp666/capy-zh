param(
    [string]$DataDir = (Join-Path $env:LOCALAPPDATA 'capy-zh')
)

$ErrorActionPreference = 'Stop'
$exe = Join-Path $DataDir 'capy-zh.exe'

if (Test-Path -LiteralPath $exe) {
    & $exe uninstall
    if ($LASTEXITCODE -ne 0) {
        Write-Host "capy-zh.exe uninstall 返回退出码 $LASTEXITCODE，继续清理目录。" -ForegroundColor Yellow
    }
} else {
    Write-Host "未找到 $exe，跳过快捷方式还原。"
}

if (Test-Path -LiteralPath $DataDir) {
    Remove-Item -LiteralPath $DataDir -Recurse -Force
    Write-Host "已删除 $DataDir"
}

Write-Host "卸载完成：快捷方式已还原，Capy 恢复英文界面。" -ForegroundColor Green
