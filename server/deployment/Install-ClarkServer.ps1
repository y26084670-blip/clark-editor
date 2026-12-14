#Requires -Version 5.1
#Requires -RunAsAdministrator
<#
.SYNOPSIS
Первая установка из распакованного CLARK-Server.zip в Windows PowerShell 5.1 x64.
Укажите -Workstations с таблицей доверенного класса или -Groups для домена.
Сертификаты HTTPS хранятся на сервере. Скачивания не требуются.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z]$')][string] $Drive,
    [Parameter(Mandatory)][string] $DnsName,
    [Parameter(Mandatory)][string] $TlsDirectory,
    [Parameter(Mandatory, ParameterSetName='Workstation')][string] $Workstations,
    [Parameter(Mandatory, ParameterSetName='Domain')][hashtable] $Groups
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-BundlePath([string] $Path, [switch] $Directory) {
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.PSProvider.Name -ne 'FileSystem' -or $item.PSIsContainer -ne $Directory.IsPresent -or
        (!$Directory -and ($item.Length -eq 0 -or $item.LinkType -eq 'HardLink'))) {
        throw "Ожидается обычный каталог или непустой файл: $Path"
    }
    # Проверяем также родительские каталоги, включая точки соединения NTFS.
    for ($node = $item; $null -ne $node; $node = [IO.Directory]::GetParent($node.FullName)) {
        if ($node.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "В пути обнаружена ссылка: $($node.FullName)"
        }
    }
    return $item.FullName
}

$bundle = Get-BundlePath $PSScriptRoot -Directory
$tls = Get-BundlePath $TlsDirectory -Directory
if ($tls -eq $bundle -or $tls.StartsWith($bundle + [IO.Path]::DirectorySeparatorChar,
        [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Храните сертификаты и ключ в отдельной защищённой папке вне комплекта.'
}

$install = Get-BundlePath (Join-Path $bundle 'JobServer/Install-CaddyJobServer.ps1')
foreach ($file in 'server-bundle.json', 'JobServer/JobServer.exe', 'JobServer/Update-ClarkGui.ps1',
                  'Editor/index.html', 'Editor/clark-gui.json', 'Viewer/index.html', 'Viewer/clark-gui.json') {
    [void] (Get-BundlePath (Join-Path $bundle $file))
}
# Общие параметры для двух взаимоисключающих режимов очереди.
$options = @{
    Drive            = $Drive
    DnsName          = $DnsName
    TlsCertificate   = Get-BundlePath (Join-Path $tls 'server.pem')
    TlsKey           = Get-BundlePath (Join-Path $tls 'server.key')
    CaddyExe         = Get-BundlePath (Join-Path $bundle 'Caddy/caddy.exe')
    EditorDist       = Get-BundlePath (Join-Path $bundle 'Editor') -Directory
    ViewerDist       = Get-BundlePath (Join-Path $bundle 'Viewer') -Directory
}
if ($PSCmdlet.ParameterSetName -eq 'Workstation') {
    $table = Get-BundlePath $Workstations
    if ($table.StartsWith($bundle + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Храните настроенную таблицу рабочих мест вне распакованного комплекта.'
    }
    [void] (Get-BundlePath (Join-Path $bundle 'JobServer/Caddyfile.workstation'))
    $options.Workstations = $table
} else {
    if (!$Groups.Count) { throw 'Укажите хотя бы одну доменную группу.' }
    $root = Get-BundlePath (Join-Path $tls 'user-root.der')
    $bytes = [IO.File]::ReadAllBytes($root)
    if ([Security.Cryptography.X509Certificates.X509Certificate2]::GetCertContentType($bytes) -ne
        [Security.Cryptography.X509Certificates.X509ContentType]::Cert) {
        throw 'В user-root.der требуется один сертификат в формате DER.'
    }
    $cert = [Security.Cryptography.X509Certificates.X509Certificate2]::new($bytes)
    try {
        if ([Convert]::ToBase64String($cert.RawData) -cne [Convert]::ToBase64String($bytes)) {
            throw 'В user-root.der требуется один двоичный сертификат DER без дополнительных данных.'
        }
        $sha = [Security.Cryptography.SHA256]::Create()
        try { $fingerprint = [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-', '') }
        finally { $sha.Dispose() }
    } finally { $cert.Dispose() }
    $options.Groups = $Groups
    $options.ClientRootSha256 = $fingerprint
}
& $install @options
