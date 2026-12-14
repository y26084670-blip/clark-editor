#Requires -Version 5.1
#Requires -RunAsAdministrator
<#
.SYNOPSIS
Устанавливает новый узел CLARK для доменной сети. Существующие узлы не обновляет.
.DESCRIPTION
Запускать в Windows PowerShell x64 от администратора. Требуются .NET 10 SDK,
IIS с Windows Authentication и Hosting Bundle 10, доверенный сертификат в
LocalMachine\My, установленный Решатель на выбранном диске и проверенный dist
Editor со сборкой для корня сайта. Исходники и dist должны быть доверенными.
В CLARK-Server создаются web, worker и jobs. Для clark.app добавляются наследуемые
права чтения и запрет изменений для двух новых виртуальных учётных записей.
При ошибке файлы остаются на месте для проверки администратором.
.EXAMPLE
.\Install-JobServer.ps1 -Drive D -DnsName clark.school.local -CertificateThumbprint $thumbprint -EditorDist D:\Build\Editor\dist -Groups @{ G1 = 'SCHOOL\Class1' }
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z]$')][string] $Drive,
    [Parameter(Mandatory)][string] $DnsName,
    [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{40}$')][string] $CertificateThumbprint,
    [Parameter(Mandatory)][string] $EditorDist,
    [Parameter(Mandatory)][hashtable] $Groups,
    [ValidatePattern('^[A-Za-z0-9_-]{1,48}$')][string] $SiteName = 'ClarkJobs'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT -or -not [Environment]::Is64BitProcess) {
    throw 'Требуется 64-разрядная Windows PowerShell.'
}

function Assert-PlainPath([string] $Path) {
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Обнаружена ссылка: $Path" }
}

function Add-DirectoryRule($Acl, $Sid, $Rights, $Action = 'Allow') {
    $Acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
        $Sid, $Rights, 'ContainerInherit, ObjectInherit', 'None', $Action))
}

$volume = $Drive.ToUpperInvariant() + ':\'
$disk = [IO.DriveInfo]::new($volume)
if ($disk.DriveType -ne 'Fixed' -or $disk.DriveFormat -ne 'NTFS') { throw 'Выберите локальный диск NTFS.' }
$base = Join-Path $volume 'CLARK-Server'
$web = Join-Path $base 'web'
$worker = Join-Path $base 'worker'
$jobs = Join-Path $base 'jobs'
$solver = Join-Path $volume 'clark.app'
$service = 'ClarkJobWorker'
$serviceUser = "NT SERVICE\$service"
$poolUser = "IIS AppPool\$SiteName"
$sc = Join-Path $env:SystemRoot 'System32\sc.exe'
$dotnet = Join-Path $env:ProgramFiles 'dotnet\dotnet.exe'
$project = Join-Path $PSScriptRoot '..\JobServer\JobServer.csproj'
$dist = (Get-Item -LiteralPath $EditorDist).FullName
if ((Test-Path -LiteralPath $base) -or (Get-Service -Name $service -ErrorAction SilentlyContinue)) {
    throw "Каталог $base или служба $service уже существует. Установка отменена."
}
if ([Uri]::CheckHostName($DnsName) -ne [UriHostNameType]::Dns -or $DnsName -notmatch '^[A-Za-z0-9.-]+$') {
    throw 'Укажите DNS-имя узла без протокола и порта.'
}
if ($Groups.Count -eq 0) { throw 'Укажите доменные группы для доступа к расчётам.' }
foreach ($key in $Groups.Keys) {
    if ($key -cnotmatch '^G[A-Za-z0-9_-]{1,30}$' -or $Groups[$key] -notmatch '^[^\\]+\\[^\\]+$') {
        throw "Неверное соответствие группы $key. Пример: G1 = SCHOOL\Class1"
    }
    [void] [Security.Principal.NTAccount]::new($Groups[$key]).Translate([Security.Principal.SecurityIdentifier])
}
$cert = Get-Item -LiteralPath "Cert:\LocalMachine\My\$CertificateThumbprint"
if (-not $cert.HasPrivateKey -or -not (Test-Certificate -Cert $cert -Policy SSL -DNSName "dns=$DnsName")) {
    throw "Требуется действующий сертификат TLS с закрытым ключом для $DnsName."
}
foreach ($path in @($project, $dist, "$dist\index.html", $solver, "$solver\version.json", "$solver\config\runtime.json",
                    "$solver\commands\Invoke-ClarkSolver.ps1", "$solver\runtime\bin\clark3XX32.exe", "$solver\runtime\bin\clark3XX64.exe")) {
    Assert-PlainPath $path
}
$runtime = [IO.File]::ReadAllText("$solver\config\runtime.json") | ConvertFrom-Json
$mpi = [IO.Path]::GetFullPath([IO.Path]::Combine($solver, [string] $runtime.mpiexec))
if (-not $mpi.StartsWith("$solver\", [StringComparison]::OrdinalIgnoreCase) -or -not [IO.File]::Exists($mpi)) {
    throw "Для службы укажите mpiexec из комплекта $solver в config\runtime.json."
}
Assert-PlainPath $mpi
if (Get-ChildItem -LiteralPath $dist -Recurse -Force | Where-Object {
        ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $_.Name -ieq 'web.config'
    } | Select-Object -First 1) { throw 'В dist обнаружена ссылка или дополнительный web.config.' }
if (-not ((& $dotnet --list-sdks) -match '^10\.')) { throw 'Не установлен .NET 10 SDK x64.' }
if ((Get-Service W3SVC).Status -ne 'Running') { throw 'Запустите IIS (W3SVC).' }
Add-Type -Path "$env:SystemRoot\System32\inetsrv\Microsoft.Web.Administration.dll"
$iis = [Microsoft.Web.Administration.ServerManager]::new()
try {
    if ($iis.Sites[$SiteName] -or $iis.ApplicationPools[$SiteName]) { throw "Сайт или пул IIS $SiteName уже существует." }
    foreach ($existing in $iis.Sites) {
        foreach ($binding in $existing.Bindings) {
            if ($binding.Protocol -eq 'https' -and $binding.BindingInformation.EndsWith(":443:$DnsName", [StringComparison]::OrdinalIgnoreCase)) {
                throw "Имя https://$DnsName уже занято в IIS."
            }
        }
    }
    $config = $iis.GetApplicationHostConfiguration()
    $modules = $config.GetSection('system.webServer/globalModules').GetCollection()
    foreach ($required in @('WindowsAuthenticationModule', 'AspNetCoreModuleV2')) {
        $module = $modules | Where-Object { $_.GetAttributeValue('name') -eq $required } | Select-Object -First 1
        if (-not $module) { throw "В IIS отсутствует $required. Проверьте Windows Authentication и Hosting Bundle." }
        $imagePath = [Environment]::ExpandEnvironmentVariables($module.GetAttributeValue('image'))
        Assert-PlainPath $imagePath
    }

    # Сначала закрываем дерево от обычных пользователей. В него попадёт исполняемый код.
    [void] (New-Item -ItemType Directory -Path $base)
    $baseAcl = Get-Acl -LiteralPath $base
    $baseAcl.SetAccessRuleProtection($true, $false)
    foreach ($sid in @('S-1-5-18', 'S-1-5-32-544')) {
        Add-DirectoryRule $baseAcl ([Security.Principal.SecurityIdentifier]::new($sid)) 'FullControl'
    }
    Set-Acl -LiteralPath $base -AclObject $baseAcl
    foreach ($directory in @($web, $worker, $jobs)) { [void] (New-Item -ItemType Directory -Path $directory) }
    & $dotnet publish $project -c Release -r win-x64 --self-contained true -o $web
    if ($LASTEXITCODE -ne 0) { throw 'Не удалось собрать JobServer.' }
    Assert-PlainPath "$web\JobServer.exe"
    $utf8 = [Text.UTF8Encoding]::new($false)
    $settings = [IO.File]::ReadAllText("$web\appsettings.json") | ConvertFrom-Json
    $settings.JobServer.Deployment = 'lan'
    $settings.JobServer.ServerCalculationEnabled = $true
    $settings.JobServer.Groups = $Groups
    $settings | Add-Member -NotePropertyName AllowedHosts -NotePropertyValue $DnsName -Force
    [IO.File]::WriteAllText("$web\appsettings.json", ($settings | ConvertTo-Json -Depth 8), $utf8)

    # Отдельная копия запускается службой Windows и не зависит от перезапусков IIS.
    Get-ChildItem -LiteralPath $web -Force | Where-Object { $_.Name -notin @('wwwroot', 'web.config') } |
        Copy-Item -Destination $worker -Recurse
    $public = Join-Path $web 'wwwroot'
    [void] [IO.Directory]::CreateDirectory($public)
    Get-ChildItem -LiteralPath $dist -Force | Copy-Item -Destination $public -Recurse
    [IO.File]::WriteAllText("$public\clark-deployment.json", '{"deployment":"lan"}', $utf8)
    [xml] $webConfig = [IO.File]::ReadAllText("$web\web.config")
    $section = $webConfig.SelectSingleNode('//system.webServer')
    foreach ($tag in @('security', 'requestFiltering', 'requestLimits')) {
        $child = $section.SelectSingleNode($tag)
        if (-not $child) { $child = $section.AppendChild($webConfig.CreateElement($tag)) }
        $section = $child
    }
    $section.SetAttribute('maxAllowedContentLength', '142606336')
    $moduleConfig = $webConfig.SelectSingleNode('//system.webServer/aspNetCore')
    $vars = $moduleConfig.AppendChild($webConfig.CreateElement('environmentVariables'))
    $temp = $vars.AppendChild($webConfig.CreateElement('environmentVariable'))
    $temp.SetAttribute('name', 'ASPNETCORE_TEMP')
    $temp.SetAttribute('value', $jobs)
    $webConfig.Save("$web\web.config")

    $pool = $iis.ApplicationPools.Add($SiteName)
    $pool.ManagedRuntimeVersion = ''
    $pool.Enable32BitAppOnWin64 = $false
    $pool.ProcessModel.IdentityType = [Microsoft.Web.Administration.ProcessModelIdentityType]::ApplicationPoolIdentity
    $iis.CommitChanges()
    & $sc create $service 'binPath=' "$worker\JobServer.exe --worker" 'obj=' $serviceUser 'start=' demand
    if ($LASTEXITCODE -ne 0) { throw "Не удалось зарегистрировать службу $service." }

    $jobsAcl = Get-Acl -LiteralPath $jobs
    $solverAcl = Get-Acl -LiteralPath $solver
    foreach ($account in @($serviceUser, $poolUser)) {
        $sid = [Security.Principal.NTAccount]::new($account).Translate([Security.Principal.SecurityIdentifier])
        $baseAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'Traverse', 'Allow'))
        $code = if ($account -eq $serviceUser) { $worker } else { $web }
        $codeAcl = Get-Acl -LiteralPath $code
        Add-DirectoryRule $codeAcl $sid 'ReadAndExecute'
        Set-Acl -LiteralPath $code -AclObject $codeAcl
        Add-DirectoryRule $jobsAcl $sid 'Modify'
        Add-DirectoryRule $solverAcl $sid 'ReadAndExecute'
        Add-DirectoryRule $solverAcl $sid 'Write, Delete, DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership' 'Deny'
    }
    Set-Acl -LiteralPath $base -AclObject $baseAcl
    Set-Acl -LiteralPath $solver -AclObject $solverAcl
    Set-Acl -LiteralPath $jobs -AclObject $jobsAcl

    # Публикуем единственную привязку HTTPS одновременно с правилами аутентификации.
    $site = $iis.Sites.Add($SiteName, "*:443:$DnsName", $web, $cert.GetCertHash(), 'My', [Microsoft.Web.Administration.SslFlags]::Sni)
    $site.Applications['/'].ApplicationPoolName = $SiteName
    $auth = 'system.webServer/security/authentication'
    $config = $iis.GetApplicationHostConfiguration()
    $config.GetSection("$auth/anonymousAuthentication", $SiteName).SetAttributeValue('enabled', $false)
    $config.GetSection("$auth/windowsAuthentication", $SiteName).SetAttributeValue('enabled', $true)
    & $sc config $service 'start=' auto
    if ($LASTEXITCODE -ne 0) { throw 'Не удалось настроить автозапуск службы.' }
    Start-Service -Name $service
    $iis.CommitChanges()
    Write-Host "Установлены $service и сайт https://$DnsName/. Данные очереди: $jobs."
}
finally { $iis.Dispose() }
