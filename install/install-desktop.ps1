param(
    [switch]$Autostart,
    [switch]$NoShortcut,
    [string]$App,
    [string]$DataDir = (Join-Path $env:LOCALAPPDATA 'capy-zh'),
    [string]$ExePath = (Join-Path $PSScriptRoot 'capy-zh.exe')
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $ExePath)) {
    Write-Host "找不到 capy-zh.exe：$ExePath" -ForegroundColor Red
    Write-Host "请先解压 capy-zh-windows-x64.zip，并保持 capy-zh.exe 与本脚本在同一目录。"
    exit 1
}

New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
$dest = Join-Path $DataDir 'capy-zh.exe'
Copy-Item -LiteralPath $ExePath -Destination $dest -Force
Write-Host "已复制 capy-zh.exe 到 $dest"

$version = & $dest --version 2>&1
if ($LASTEXITCODE -ne 0) {
    Write-Host "capy-zh.exe 无法运行：$version" -ForegroundColor Red
    exit 1
}
Write-Host "版本：$version"

if (-not $NoShortcut) {
    $installArgs = @('install')
    if ($App) { $installArgs += @('--app', $App) }
    & $dest @installArgs
    if ($LASTEXITCODE -ne 0) {
        Write-Host "快捷方式重定向失败（退出码 $LASTEXITCODE）。" -ForegroundColor Red
        exit $LASTEXITCODE
    }
    if ($Autostart) {
        $autoArgs = @('autostart', 'install')
        if ($App) { $autoArgs += @('--app', $App) }
        & $dest @autoArgs
        if ($LASTEXITCODE -ne 0) {
            Write-Host "登录自启安装失败（退出码 $LASTEXITCODE）。" -ForegroundColor Red
            exit $LASTEXITCODE
        }
    }
}

Write-Host ""
Write-Host "安装完成：以后通过桌面 / 开始菜单的 Capy 快捷方式启动即为中文界面。" -ForegroundColor Green
Write-Host "卸载：运行 uninstall.ps1（或 capy-zh.exe uninstall）。"
