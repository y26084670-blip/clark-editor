#Requires -Version 5.1
#Requires -RunAsAdministrator
<#
.SYNOPSIS
Создаёт новый сервер CLARK с Caddy для доверенного класса или домена Windows.
.DESCRIPTION
Запускать из распакованного автономного комплекта win-x64 в Windows PowerShell
5.1 x64. Нужны выпуски GUI 5.x (Editor от 5.1 для рабочих мест), Caddy, сертификат узла с цепочкой
и ключ в PEM, установленный на том же диске Решатель. Доступ к ключу ограничьте заранее.
Для рабочих мест передайте -Workstations с путём к таблице администратора.
Для домена нужны -Groups и -ClientRootSha256 с отпечатком корня AD CS.
При наличии CLARK-Server или служб установка отменяется. После сбоя проверьте
созданные каталоги, службы и права вручную. Очередь установщик не удаляет.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z]$')][string] $Drive,
    [Parameter(Mandatory)][string] $DnsName,
    [Parameter(Mandatory)][string] $CaddyExe,
    [Parameter(Mandatory)][string] $TlsCertificate,
    [Parameter(Mandatory)][string] $TlsKey,
    [Parameter(Mandatory, ParameterSetName='Domain')][ValidatePattern('^[a-fA-F0-9]{64}$')][string] $ClientRootSha256,
    [Parameter(Mandatory, ParameterSetName='Domain')][hashtable] $Groups,
    [Parameter(Mandatory, ParameterSetName='Workstation')][string] $Workstations,
    [Parameter(Mandatory)][string] $EditorDist,
    [Parameter(Mandatory)][string] $ViewerDist
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSEdition -ne 'Desktop' -or -not [Environment]::Is64BitProcess) {
    throw 'Требуется Windows PowerShell 5.1 x64.'
}

$byStation = $PSCmdlet.ParameterSetName -eq 'Workstation'
$templateName = if ($byStation) { 'Caddyfile.workstation' } else { 'Caddyfile' }

function Get-PlainPath {
    param([string] $Path, [switch] $Directory)
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.PSProvider.Name -ne 'FileSystem' -or $item.PSIsContainer -ne $Directory.IsPresent -or
        (!$Directory -and $item.LinkType -eq 'HardLink')) {
        throw "Недопустимый путь или ссылка: $Path"
    }
    for ($node = $item; $null -ne $node; $node = [IO.Directory]::GetParent($node.FullName)) {
        if ($node.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "В пути обнаружена ссылка: $($node.FullName)"
        }
    }
    return $item.FullName
}

function Get-GuiFolder {
    param([string] $Path, [string] $Component)
    $folder = Get-PlainPath $Path -Directory
    $index = Get-PlainPath "$folder\index.html"
    $manifest = Get-PlainPath "$folder\clark-gui.json"
    $gui = [IO.File]::ReadAllText($manifest) | ConvertFrom-Json
    if ((Get-Item -LiteralPath $index).Length -lt 1 -or $gui -isnot [PSCustomObject] -or
        $gui.component -isnot [string] -or $gui.component -cne $Component -or
        $gui.version -isnot [string] -or $gui.version -cnotmatch '\A5\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\z' -or
        $gui.base -isnot [string] -or $gui.base -cne "/clark-$Component/") {
        throw "Ожидается сборка $Component 5.x для /clark-$Component/."
    }
    if ($byStation -and $Component -ceq 'editor' -and $gui.version -cmatch '^5\.0\.') {
        throw 'Для рабочих мест нужен Editor версии 5.1.0 или новее в линейке 5.x.'
    }
    $prefix = $folder.TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
    if ($base.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) -or
        $TlsKey.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) -or
        ($byStation -and $Workstations.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase))) {
        throw 'Храните сервер, закрытый ключ и таблицу рабочих мест вне публикуемых каталогов.'
    }
    if (Get-ChildItem -LiteralPath $folder -Recurse -Force | Where-Object {
        ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        $_.Name -in @('Caddyfile', 'Caddyfile.workstation', 'workstations.json', 'appsettings.json', 'web.config', '.git') -or
        $_.Extension -in @('.pem', '.key', '.pfx', '.p12')
    } | Select-Object -First 1) { throw "В $folder обнаружена ссылка или служебный файл." }
    return $folder
}

function Add-DirectoryRule($Acl, $Sid, $Rights, $Action = 'Allow') {
    $Acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
        $Sid, $Rights, 'ContainerInherit, ObjectInherit', 'None', $Action))
}

function Grant-DirectoryRead([string] $Path, $Sid) {
    $acl = Get-Acl -LiteralPath $Path
    Add-DirectoryRule $acl $Sid 'ReadAndExecute'
    Set-Acl -LiteralPath $Path -AclObject $acl
}

$volume = $Drive.ToUpperInvariant() + ':\'
$disk = [IO.DriveInfo]::new($volume)
if (-not $disk.IsReady -or $disk.DriveType -ne 'Fixed' -or $disk.DriveFormat -ne 'NTFS') {
    throw 'Выберите локальный стационарный диск NTFS.'
}
$base = Join-Path $volume 'CLARK-Server'
$solver = Join-Path $volume 'clark.app'
$web = "$base\web"
$worker = "$base\worker"
$jobs = "$base\jobs"
$www = "$base\www"
$caddy = "$base\caddy"
$sc = Join-Path $env:SystemRoot 'System32\sc.exe'
$services = [ordered]@{
    ClarkJobWorker = "$worker\JobServer.exe --worker"
    ClarkJobApi    = "$web\JobServer.exe --caddy"
    ClarkCaddy     = "$caddy\caddy.exe run --config $caddy\Caddyfile --adapter caddyfile"
}
if (Test-Path -LiteralPath $base) { throw "Каталог $base уже существует." }
foreach ($name in $services.Keys) {
    if (Get-Service -Name $name -ErrorAction SilentlyContinue) { throw "Служба $name уже существует." }
}
$listeners = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners()
foreach ($endpoint in $listeners) {
    if ($endpoint.Port -in @(443, 5180)) { throw "TCP-порт $($endpoint.Port) уже занят." }
}
if ([Uri]::CheckHostName($DnsName) -ne [UriHostNameType]::Dns -or $DnsName -notmatch '^[A-Za-z0-9.-]+$') {
    throw 'Укажите DNS-имя узла без протокола и порта.'
}
if ($byStation) {
    $Workstations = Get-PlainPath $Workstations
    $Groups = @{}
} else {
    if ($Groups.Count -eq 0) { throw 'Укажите доменные группы для доступа к расчётам.' }
    foreach ($key in $Groups.Keys) {
        if ($key -cnotmatch '^G[A-Za-z0-9_-]{1,30}$' -or $Groups[$key] -notmatch '^[^\\]+\\[^\\]+$') {
            throw "Неверное соответствие группы $key. Пример: G1 = SCHOOL\Class1"
        }
        [void] [Security.Principal.NTAccount]::new($Groups[$key]).Translate([Security.Principal.SecurityIdentifier])
    }
}

$CaddyExe = Get-PlainPath $CaddyExe
$TlsCertificate = Get-PlainPath $TlsCertificate
$TlsKey = Get-PlainPath $TlsKey
$leaf = [regex]::Match([IO.File]::ReadAllText($TlsCertificate),
    '(?s)-----BEGIN CERTIFICATE-----(.*?)-----END CERTIFICATE-----')
if (-not $leaf.Success) { throw 'Ожидается сертификат сайта в PEM.' }
$cert = [Security.Cryptography.X509Certificates.X509Certificate2]::new(
    [Convert]::FromBase64String($leaf.Groups[1].Value))
try {
    if (-not (Test-Certificate -Cert $cert -Policy SSL -DNSName "dns=$DnsName")) {
        throw "Проверьте срок действия, имя и цепочку доверия сертификата $DnsName."
    }
} finally { $cert.Dispose() }

if (!$byStation) {
    $hash = [Security.Cryptography.SHA256]::Create()
    try {
        $found = Get-ChildItem Cert:\LocalMachine\Root | Where-Object {
            [BitConverter]::ToString($hash.ComputeHash($_.RawData)).Replace('-', '') -eq $ClientRootSha256
        } | Select-Object -First 1
        if (-not $found) { throw 'Корень AD CS с заданным SHA-256 отсутствует в Cert:\LocalMachine\Root.' }
    } finally { $hash.Dispose() }
}

$EditorDist = Get-GuiFolder $EditorDist 'editor'
$ViewerDist = Get-GuiFolder $ViewerDist 'viewer'
foreach ($file in 'JobServer.exe', 'JobServer.dll', 'JobServer.deps.json', 'JobServer.runtimeconfig.json',
                  'coreclr.dll', 'hostfxr.dll', 'hostpolicy.dll', 'e_sqlite3.dll', 'appsettings.json',
                  $templateName, 'Update-ClarkGui.ps1') {
    [void] (Get-PlainPath "$PSScriptRoot\$file")
}
$template = [IO.File]::ReadAllText("$PSScriptRoot\$templateName")
foreach ($placeholder in '__HOST__', '__BASE__', '__SECRET__') {
    if (-not $template.Contains($placeholder)) { throw "В шаблоне Caddyfile отсутствует $placeholder." }
}
[void] (Get-PlainPath $solver -Directory)
foreach ($file in 'version.json', 'config\runtime.json', 'commands\Invoke-ClarkSolver.ps1',
                  'runtime\bin\clark3XX32.exe', 'runtime\bin\clark3XX64.exe', 'runtime\bin\libjulia.dll',
                  'solver\run\_run_mpi_win_app.cmd', 'solver\real32\lib\julia\sys.dll', 'solver\real64\lib\julia\sys.dll') {
    [void] (Get-PlainPath "$solver\$file")
}
$runtime = [IO.File]::ReadAllText("$solver\config\runtime.json") | ConvertFrom-Json
$mpi = [IO.Path]::GetFullPath([IO.Path]::Combine($solver, [string] $runtime.mpiexec))
if (-not $mpi.StartsWith("$solver\", [StringComparison]::OrdinalIgnoreCase) -or $runtime.mpiRanks -le 0) {
    throw 'В config\runtime.json укажите комплектный mpiexec и положительное mpiRanks.'
}
[void] (Get-PlainPath $mpi)

if ($byStation) {
    # Фиксируем проверенное содержимое, пока другой процесс не может изменить таблицу.
    $lock = [IO.File]::Open($Workstations, 'Open', 'Read', 'Read')
    try {
        & "$PSScriptRoot\JobServer.exe" --check-workstations $Workstations
        if ($LASTEXITCODE -ne 0) { throw 'Проверьте таблицу рабочих мест. Установка отменена.' }
        $tableBytes = [IO.File]::ReadAllBytes($Workstations)
    } finally { $lock.Dispose() }
}

# Каталог с первого момента доступен только SYSTEM и администраторам.
$baseAcl = [Security.AccessControl.DirectorySecurity]::new()
$baseAcl.SetAccessRuleProtection($true, $false)
foreach ($id in 'S-1-5-18', 'S-1-5-32-544') {
    Add-DirectoryRule $baseAcl ([Security.Principal.SecurityIdentifier]::new($id)) 'FullControl'
}
if (Test-Path -LiteralPath $base) { throw "Каталог $base уже существует." }
[void] [IO.Directory]::CreateDirectory($base, $baseAcl)
[void] (Get-PlainPath $base -Directory)
if (-not (Get-Acl -LiteralPath $base).AreAccessRulesProtected) { throw "Проверьте права на $base." }
foreach ($path in $web, $worker, $jobs, $www, $caddy, "$www\clark-editor", "$www\clark-viewer") {
    [void] (New-Item -ItemType Directory -Path $path)
}

# В web и worker помещаем только исполняемый комплект .NET и отдельные настройки.
Copy-Item -LiteralPath "$PSScriptRoot\Update-ClarkGui.ps1" -Destination $base
$files = Get-ChildItem -LiteralPath $PSScriptRoot -File -Force | Where-Object {
    $_.Extension -ieq '.dll' -or $_.Name -in @('JobServer.exe', 'JobServer.deps.json', 'JobServer.runtimeconfig.json')
}
foreach ($file in $files) {
    $source = Get-PlainPath $file.FullName
    Copy-Item -LiteralPath $source -Destination $web
    Copy-Item -LiteralPath $source -Destination $worker
}
Get-ChildItem -LiteralPath $EditorDist -Force | Copy-Item -Destination "$www\clark-editor" -Recurse
Get-ChildItem -LiteralPath $ViewerDist -Force | Copy-Item -Destination "$www\clark-viewer" -Recurse
$utf8 = [Text.UTF8Encoding]::new($false)
[IO.File]::WriteAllText("$www\clark-editor\clark-deployment.json", '{"deployment":"lan"}', $utf8)

$bytes = [byte[]]::new(32)
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
$secret = [BitConverter]::ToString($bytes).Replace('-', '')
$settings = [IO.File]::ReadAllText("$PSScriptRoot\appsettings.json") | ConvertFrom-Json
$settings.JobServer.Deployment = 'lan'
$settings.JobServer.ServerCalculationEnabled = $true
$settings.JobServer.Groups = $Groups
$settings | Add-Member -NotePropertyName AllowedHosts -NotePropertyValue $DnsName -Force
$settings.PSObject.Properties.Remove('Caddy')
[IO.File]::WriteAllText("$worker\appsettings.json", ($settings | ConvertTo-Json -Depth 8), $utf8)
$gateway = @{ ProxySecret = $secret }
if ($byStation) {
    $gateway.AccessMode = 'workstation'
    [IO.File]::WriteAllBytes("$web\workstations.json", $tableBytes)
} else {
    $gateway.ClientRootSha256 = $ClientRootSha256
}
$settings | Add-Member -NotePropertyName Caddy -NotePropertyValue $gateway
[IO.File]::WriteAllText("$web\appsettings.json", ($settings | ConvertTo-Json -Depth 8), $utf8)

Copy-Item -LiteralPath $CaddyExe -Destination "$caddy\caddy.exe"
Copy-Item -LiteralPath $TlsCertificate -Destination "$caddy\server.pem"
Copy-Item -LiteralPath $TlsKey -Destination "$caddy\server.key"
$config = $template.Replace('__HOST__', $DnsName).Replace('__BASE__', $base.Replace('\', '/')).Replace('__SECRET__', $secret)
[IO.File]::WriteAllText("$caddy\Caddyfile", $config, $utf8)
& "$caddy\caddy.exe" validate --config "$caddy\Caddyfile" --adapter caddyfile
if ($LASTEXITCODE -ne 0) { throw 'Caddy отклонил конфигурацию или пару сертификат/ключ.' }

# Сначала регистрируем виртуальные учётные записи, затем даём им права до запуска.
$baseAcl = Get-Acl -LiteralPath $base
$jobsAcl = Get-Acl -LiteralPath $jobs
$solverAcl = Get-Acl -LiteralPath $solver
foreach ($name in $services.Keys) {
    $account = "NT SERVICE\$name"
    & $sc create $name 'binPath=' $services[$name] 'obj=' $account 'start=' demand
    if ($LASTEXITCODE -ne 0) { throw "Не удалось создать службу $name." }
    $sid = [Security.Principal.NTAccount]::new($account).Translate([Security.Principal.SecurityIdentifier])
    $baseAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'Traverse', 'Allow'))
    if ($name -eq 'ClarkCaddy') {
        Grant-DirectoryRead $caddy $sid
        Grant-DirectoryRead $www $sid
        continue
    }
    $code = if ($name -eq 'ClarkJobApi') { $web } else { $worker }
    Grant-DirectoryRead $code $sid
    Add-DirectoryRule $jobsAcl $sid 'Modify'
    Add-DirectoryRule $solverAcl $sid 'ReadAndExecute'
    Add-DirectoryRule $solverAcl $sid 'Write, Delete, DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership' 'Deny'
}
Set-Acl -LiteralPath $base -AclObject $baseAcl
Set-Acl -LiteralPath $jobs -AclObject $jobsAcl
Set-Acl -LiteralPath $solver -AclObject $solverAcl

foreach ($name in $services.Keys) {
    & $sc config $name 'start=' auto
    if ($LASTEXITCODE -ne 0) { throw "Не удалось настроить автозапуск $name." }
    Start-Service -Name $name
}
Write-Host "Editor: https://$DnsName/clark-editor/"
Write-Host "Viewer: https://$DnsName/clark-viewer/"
Write-Host "Очередь и результаты: $jobs"
if ($byStation) { Write-Host "Действующая таблица рабочих мест: $web\workstations.json" }
