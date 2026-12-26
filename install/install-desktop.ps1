param(
    [switch]$Autostart,
    [switch]$NoShortcut,
    [string]$App,
    [string]$DataDir = (Join-Path $env:LOCALAPPDATA 'capy-zh'),
    [string]$ExePath = (Join-Path $PSScriptRoot 'capy-zh.exe')
)

$ErrorActionPreference = 'Stop'

function Get-ExeFromCommand([string]$cmd) {
    if (-not $cmd) { return $null }
    $cmd = $cmd.Trim()
    if ($cmd.StartsWith('"')) {
        $end = $cmd.IndexOf('"', 1)
        if ($end -gt 1) { return $cmd.Substring(1, $end - 1) }
        return $null
    }
    $m = [regex]::Match($cmd, '(?i)^(.+?\.exe)(\s|$)')
    if ($m.Success) { return $m.Groups[1].Value }
    return ($cmd -split '\s+')[0]
}

function Find-CapyApp {
    $candidates = New-Object System.Collections.Generic.List[string]

    $cfg = Join-Path $DataDir 'config.json'
    if (Test-Path -LiteralPath $cfg) {
        try {
            $j = Get-Content -LiteralPath $cfg -Raw -Encoding UTF8 | ConvertFrom-Json
            if ($j.app) { $candidates.Add([string]$j.app) }
        } catch {}
    }

    try {
        Get-Process -Name 'Capy' -ErrorAction SilentlyContinue | ForEach-Object {
            if ($_.Path) { $candidates.Add($_.Path) }
        }
    } catch {}

    foreach ($key in @(
        'HKCU:\Software\Classes\capy\shell\open\command',
        'HKLM:\Software\Classes\capy\shell\open\command',
        'Registry::HKEY_CLASSES_ROOT\capy\shell\open\command'
    )) {
        try {
            $v = (Get-ItemProperty -LiteralPath $key -ErrorAction Stop).'(default)'
            if ($v) {
                $p = Get-ExeFromCommand ([string]$v)
                if ($p) { $candidates.Add($p) }
            }
        } catch {}
    }

    foreach ($root in @(
        'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
        'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall',
        'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall'
    )) {
        if (-not (Test-Path -LiteralPath $root)) { continue }
        Get-ChildItem -LiteralPath $root -ErrorAction SilentlyContinue | ForEach-Object {
            $props = Get-ItemProperty -LiteralPath $_.PSPath -ErrorAction SilentlyContinue
            if ($props.DisplayName -and ([string]$props.DisplayName) -match '^Capy') {
                if ($props.DisplayIcon) {
                    $icon = [string]$props.DisplayIcon
                    if ($icon.StartsWith('"')) {
                        $e = $icon.IndexOf('"', 1)
                        if ($e -gt 1) { $icon = $icon.Substring(1, $e - 1) }
                    } else {
                        $icon = ($icon -replace ',\s*-?\d+\s*$', '')
                    }
                    $candidates.Add($icon)
                }
                if ($props.UninstallString) {
                    $u = Get-ExeFromCommand ([string]$props.UninstallString)
                    if ($u) { $candidates.Add((Join-Path (Split-Path -Parent $u) 'Capy.exe')) }
                }
            }
        }
    }

    $backup = Join-Path $DataDir 'shortcut-backup.json'
    if (Test-Path -LiteralPath $backup) {
        try {
            $arr = Get-Content -LiteralPath $backup -Raw -Encoding UTF8 | ConvertFrom-Json
            foreach ($e in @($arr)) {
                if ($e.target) { $candidates.Add([string]$e.target) }
            }
        } catch {}
    }

    foreach ($key in @(
        'HKCU:\Software\Microsoft\Windows\CurrentVersion\App Paths\Capy.exe',
        'HKLM:\Software\Microsoft\Windows\CurrentVersion\App Paths\Capy.exe'
    )) {
        try {
            $v = (Get-ItemProperty -LiteralPath $key -ErrorAction Stop).'(default)'
            if ($v) { $candidates.Add([string]$v) }
        } catch {}
    }

    if ($env:LOCALAPPDATA) {
        $candidates.Add((Join-Path $env:LOCALAPPDATA 'Programs\Capy\Capy.exe'))
        $candidates.Add((Join-Path $env:LOCALAPPDATA 'Capy\Capy.exe'))
    }
    if ($env:ProgramFiles) { $candidates.Add((Join-Path $env:ProgramFiles 'Capy\Capy.exe')) }
    if (${env:ProgramFiles(x86)}) { $candidates.Add((Join-Path ${env:ProgramFiles(x86)} 'Capy\Capy.exe')) }

    foreach ($c in $candidates) {
        if (-not $c) { continue }
        $p = $c.Trim().Trim('"').Trim()
        if (-not $p) { continue }
        if (Test-Path -LiteralPath $p -PathType Leaf) {
            try { return (Get-Item -LiteralPath $p -Force).FullName } catch { return $p }
        }
    }
    return $null
}

if (-not (Test-Path -LiteralPath $ExePath)) {
    Write-Host "找不到 capy-zh.exe：$ExePath" -ForegroundColor Red
    Write-Host "请先解压 capy-zh-windows-x64.zip，并保持 capy-zh.exe 与本脚本在同一目录。"
    exit 1
}

if ($App) {
    $App = $App.Trim().Trim('"').Trim()
    if (Test-Path -LiteralPath $App -PathType Container) { $App = Join-Path $App 'Capy.exe' }
    if (-not (Test-Path -LiteralPath $App -PathType Leaf)) {
        Write-Host "找不到指定的 Capy.exe：$App" -ForegroundColor Red
        Write-Host "请传入 Capy.exe 的完整路径，例如：.\install.ps1 -App `"D:\02AgentSoft\Capy\Capy.exe`""
        exit 1
    }
    $App = (Get-Item -LiteralPath $App -Force).FullName
} else {
    $App = Find-CapyApp
    if ($App) {
        Write-Host "已自动找到 Capy：$App"
    }
}

if (-not $App) {
    Write-Host "未自动找到 Capy.exe。" -ForegroundColor Yellow
    Write-Host "请把 Capy.exe 拖入本窗口，或输入它的完整路径（例如 D:\02AgentSoft\Capy\Capy.exe）："
    $inputPath = Read-Host "Capy.exe 路径"
    if ($inputPath) { $inputPath = $inputPath.Trim().Trim('"').Trim() }
    if (-not $inputPath -or -not (Test-Path -LiteralPath $inputPath -PathType Leaf)) {
        Write-Host "找不到 Capy.exe：$inputPath" -ForegroundColor Red
        Write-Host "请重新运行 install.cmd，或手动运行：capy-zh.exe install --app `"D:\路径\Capy.exe`""
        exit 1
    }
    $App = (Get-Item -LiteralPath $inputPath -Force).FullName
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
    $installArgs = @('install', '--app', $App)
    & $dest @installArgs
    if ($LASTEXITCODE -ne 0) {
        Write-Host "快捷方式重定向失败（退出码 $LASTEXITCODE）。" -ForegroundColor Red
        exit $LASTEXITCODE
    }
    if ($Autostart) {
        $autoArgs = @('autostart', 'install', '--app', $App)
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
