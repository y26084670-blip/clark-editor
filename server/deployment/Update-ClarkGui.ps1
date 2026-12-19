#Requires -Version 5.1
<#
.SYNOPSIS
Проверяет версии двух GUI. С -Apply заменяет только www установки Caddy.
.EXAMPLE
.\Update-ClarkGui.ps1 -Drive D -Apply
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z]$')][string] $Drive,
    [switch] $Apply
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Net.Http
Add-Type -AssemblyName System.IO.Compression.FileSystem

function Copy-LimitedStream($InputStream, $OutputStream, [long] $Limit) {
    $buffer = [byte[]]::new(65536)
    while (($count = $InputStream.Read($buffer, 0, $buffer.Length)) -gt 0) {
        $Limit -= $count
        if ($Limit -lt 0) { throw 'Превышен допустимый размер файла.' }
        $OutputStream.Write($buffer, 0, $count)
    }
}

# GitHub Releases даёт временную ссылку на файл. Для Pages переходы запрещены.
function Get-ReleaseAssetUri([string] $Origin, [uri] $Target) {
    if ($Origin -cnotmatch '\Ahttps://github\.com/y26084670-blip/clark-(editor|viewer)/releases/download/gui-v5\.[0-9]+\.[0-9]+/CLARK-(Editor|Viewer)\.zip\z' -or
        !$Target -or !$Target.IsAbsoluteUri -or $Target.Scheme -ne 'https' -or
        !$Target.IsDefaultPort -or $Target.UserInfo -or $Target.Fragment -or
        $Target.IdnHost -notin @('release-assets.githubusercontent.com', 'objects.githubusercontent.com')) {
        throw 'Отклонено перенаправление при загрузке GUI.'
    }
    return $Target
}

# Адреса строятся локально. Из манифеста не принимаются пути или URL загрузки.
function Receive-GuiFile([string] $Url, [string] $File, [long] $Limit) {
    $handler = [Net.Http.HttpClientHandler]::new()
    $handler.AllowAutoRedirect = $false
    $handler.UseCookies = $false
    $handler.UseDefaultCredentials = $false
    $client = [Net.Http.HttpClient]::new($handler)
    try {
        $client.DefaultRequestHeaders.UserAgent.ParseAdd('CLARK-Updater/5.0')
        $reply = $client.GetAsync($Url, [Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
        try {
            if ([int]$reply.StatusCode -in 301, 302, 303, 307, 308) {
                $uri = Get-ReleaseAssetUri $Url $reply.Headers.Location
                $reply.Dispose()
                $reply = $client.GetAsync($uri, [Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
            }
            if ($reply.StatusCode -ne [Net.HttpStatusCode]::OK) { throw "HTTP $([int]$reply.StatusCode) $Url" }
            $stream = $reply.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
            if ($stream.CanTimeout) { $stream.ReadTimeout = 60000 }
            $target = [IO.File]::Open($File, 'CreateNew', 'Write', 'None')
            try { Copy-LimitedStream $stream $target $Limit }
            finally { $target.Dispose() }
        }
        finally { $reply.Dispose() }
    }
    finally { $client.Dispose() }
}

function Read-GuiVersion($Info, [string] $Component) {
    if ($Info -isnot [PSCustomObject] -or $Info.component -isnot [string] -or $Info.base -isnot [string] -or
        $Info.version -isnot [string] -or $Info.component -cne $Component -or $Info.base -cne "/clark-$Component/" -or
        $Info.version -cnotmatch '\A5\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\z') {
        throw "Несовместимый выпуск $Component."
    }
    return [version] $Info.version
}

function Expand-GuiPackage([string] $Archive, [string] $Directory) {
    $zip = [IO.Compression.ZipFile]::OpenRead($Archive)
    try {
        [long] $remaining = 2GB
        if ($zip.Entries.Count -gt 50000) { throw 'Слишком много файлов в архиве.' }
        foreach ($entry in $zip.Entries) {
            $name = $entry.FullName
            # Разрешены только обычные файлы в новом пустом каталоге. Без ADS,
            # ссылок, имён устройств, повторных записей и выхода из каталога.
            if ([string]::IsNullOrEmpty($name) -or $name -match '^/|//|/$|[\\:*?"<>|\x00-\x1f]' -or
                ($name -split '/' -match '([. ]$|^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(\.|$))') -or
                ($entry.PSObject.Properties['ExternalAttributes'] -and (($entry.ExternalAttributes -shr 16) -band 0xf000) -eq 0xa000)) {
                throw "Недопустимый путь ZIP: $name"
            }
            $remaining -= $entry.Length
            if ($remaining -lt 0) { throw 'Слишком большой объём распакованных файлов.' }
            $path = [IO.Path]::Combine($Directory, $name)
            [void] [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path))
            $source = $entry.Open()
            try {
                $destination = [IO.File]::Open($path, 'CreateNew', 'Write', 'None')
                try {
                    Copy-LimitedStream $source $destination $entry.Length
                    if ($destination.Length -ne $entry.Length) { throw "Повреждён файл $name." }
                }
                finally { $destination.Dispose() }
            }
            finally { $source.Dispose() }
        }
    }
    finally { $zip.Dispose() }
}

function Switch-GuiSite($Site, $Next, $Backup) {
    [IO.Directory]::Move($Site, $Backup)
    try { [IO.Directory]::Move($Next, $Site) }
    catch {
        [IO.Directory]::Move($Backup, $Site)
        throw
    }
}

function New-GuiDirectory([string] $Current, [string] $Next) {
    [void] [IO.Directory]::CreateDirectory($Next)
    if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { return }
    # Каталоги Editor и Viewer могут иметь свои правила. Переносим их до
    # распаковки, чтобы новые файлы унаследовали разрешения своего каталога.
    $access = [Security.AccessControl.AccessControlSections]::Access
    $rules = (Get-Acl -LiteralPath $Current).GetSecurityDescriptorSddlForm($access)
    $acl = Get-Acl -LiteralPath $Next
    if ($acl.GetSecurityDescriptorSddlForm($access) -ceq $rules) { return }
    $acl.SetSecurityDescriptorSddlForm($rules, $access)
    Set-Acl -LiteralPath $Next -AclObject $acl
}

function Update-GuiTree([string] $Root, [bool] $Install) {
    $site = Join-Path $Root 'www'
    foreach ($path in $Root, $site, (Join-Path $site 'clark-editor'), (Join-Path $site 'clark-viewer')) {
        if ([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::ReparsePoint) { throw "Обнаружена ссылка: $path" }
    }
    $work = $null
    # The server installer uses this same lock for its whole switch, including rollback.
    $lockPath = Join-Path $Root 'gui-update.lock'
    if ((Test-Path -LiteralPath $lockPath) -and
        ([IO.File]::GetAttributes($lockPath) -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Недопустимая ссылка на файл блокировки.'
    }
    try { $lock = [IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None') }
    catch [IO.IOException] { throw 'Не удалось занять gui-update.lock. Проверьте, не выполняется ли установка сервера или обновление GUI.' }
    try {
        # Короткие имена сохраняют запас для путей примеров в Windows PowerShell 5.1.
        $suffix = [guid]::NewGuid().ToString('N').Substring(0,8)
        $candidate = Join-Path $Root "g-$suffix"
        $backup = Join-Path $Root "www-bak-$suffix"
        if ((Test-Path -LiteralPath $candidate) -or (Test-Path -LiteralPath $backup)) {
            throw 'Временный каталог уже занят. Повторите обновление.'
        }
        $work = $candidate
        $next = Join-Path $work 'www'
        [void] [IO.Directory]::CreateDirectory($work)
        $releases = @{}
        $newer = $false
        foreach ($product in 'Editor', 'Viewer') {
            $id = $product.ToLowerInvariant()
            $name = "CLARK-$product.zip"
            $url = "https://y26084670-blip.github.io/clark-$id/"
            $local = [IO.File]::ReadAllText((Join-Path $site "clark-$id/clark-gui.json")) | ConvertFrom-Json
            $installed = Read-GuiVersion $local $id
            $json = Join-Path $work "$id.json"
            Receive-GuiFile ($url + 'clark-release.json') $json 16KB
            $release = [IO.File]::ReadAllText($json) | ConvertFrom-Json
            $version = Read-GuiVersion $release $id
            if ($version -lt $installed -or $release.file -isnot [string] -or $release.file -cne $name -or
                $release.sha256 -isnot [string] -or $release.sha256 -notmatch '\A[a-f0-9]{64}\z' -or
                ($release.bytes -isnot [int] -and $release.bytes -isnot [long]) -or $release.bytes -lt 1 -or $release.bytes -gt 1GB) {
                throw "Отклонён манифест $product."
            }
            $asset = "https://github.com/y26084670-blip/clark-$id/releases/download/gui-v$version/$name"
            $releases[$id] = @{ Info = $release; Url = $asset; Path = Join-Path $work $name }
            $newer = $newer -or ($version -gt $installed)
            Write-Output "$product $installed -> $version"
        }
        if (!$Install -or !$newer) { return }

        New-GuiDirectory $site $next
        foreach ($id in 'editor', 'viewer') {
            $item = $releases[$id]
            $info = $item.Info
            Receive-GuiFile $item.Url $item.Path $info.bytes
            if ((Get-Item -LiteralPath $item.Path).Length -ne $info.bytes -or
                (Get-FileHash -LiteralPath $item.Path -Algorithm SHA256).Hash -ne $info.sha256) {
                throw "Не совпадает размер или SHA-256 архива $id."
            }
            $target = Join-Path $next "clark-$id"
            New-GuiDirectory (Join-Path $site "clark-$id") $target
            Expand-GuiPackage $item.Path $target
            $meta = [IO.File]::ReadAllText((Join-Path $target 'clark-gui.json')) | ConvertFrom-Json
            if ((Read-GuiVersion $meta $id) -ne [version]$info.version -or
                (Get-Item -LiteralPath (Join-Path $target 'index.html')).Length -lt 1) {
                throw "Неполная сборка $id."
            }
        }
        [IO.File]::WriteAllText((Join-Path $next 'clark-editor/clark-deployment.json'), '{"deployment":"lan"}')
        Switch-GuiSite $site $next $backup
        Write-Output "Сайт обновлён. Предыдущий каталог сохранён в $backup."
    }
    finally {
        $lock.Dispose()
        if ($work -and [IO.Directory]::Exists($work)) { [IO.Directory]::Delete($work, $true) }
    }
}

if ($MyInvocation.InvocationName -ne '.') {
    if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { throw 'Запустите сценарий в Windows.' }
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Update-GuiTree ($Drive.ToUpperInvariant() + ':\CLARK-Server') $Apply.IsPresent
}
