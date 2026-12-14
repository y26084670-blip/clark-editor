#Requires -Version 5.1
# Временный комплект содержит только имитацию установщика. Службы, домен,
# сеть и системные хранилища сертификатов не используются.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$work = Join-Path ([IO.Path]::GetTempPath()) ('clark-' + [guid]::NewGuid().ToString('N'))
$bundle = Join-Path $work 'Тест комплекта'
$tls = Join-Path $work 'tls'
$entry = Join-Path $bundle 'Install-ClarkServer.ps1'
$called = Join-Path $bundle 'JobServer/called'
$params = @{
    Drive = 'D'
    DnsName = 'clark.school.local'
    TlsDirectory = $tls
    Groups = @{ G1 = 'SCHOOL\Class1' }
}
function Check($Condition, $Label) {
    if (!$Condition) { throw "FAILED $Label" }
    Write-Output "PASS $Label"
}
function Expect-Rejection([string] $Label) {
    $rejected = $false
    try { & $entry @params | Out-Null }
    catch { $rejected = $true }
    Check ($rejected -and ![IO.File]::Exists($called)) $Label
}
function Expect-Error([scriptblock] $Operation, [string] $Label) {
    try { & $Operation | Out-Null }
    catch { Write-Output "PASS $Label"; return }
    throw "Accepted: $Label"
}

# Имитируем только HTTP-передачу. Чтение настроек, контрольная сумма,
# повтор при смене выпуска и распаковка выполняются штатными функциями.
function Test-PackageDownload([string] $Repository) {
    $fileName = 'CLARK-Server.zip'
    $remoteZip = Join-Path $Repository $fileName
    $sumFile = "$remoteZip.sha256"
    $expected = (Get-FileHash -LiteralPath $remoteZip -Algorithm SHA256).Hash.ToLowerInvariant()
    $badSum = ('0' * 64) + '  ' + $fileName
    [IO.File]::WriteAllText($sumFile, "$expected  $fileName`n")
    Check ((Test-ClarkArchive $remoteZip $sumFile) -eq $expected) 'valid release SHA-256'
    foreach ($bad in '', ('0' * 63), "$expected  other.zip", "$expected  $fileName`n$badSum") {
        $invalid = Join-Path $Repository 'invalid.sha256'
        [IO.File]::WriteAllText($invalid, $bad)
        Expect-Error { Get-ArchiveDigest $invalid } 'invalid checksum format'
    }
    foreach ($target in 'https://objects.githubusercontent.com/asset',
                         'https://release-assets.githubusercontent.com/asset?signature=abcd') {
        Check ((Get-ClarkAssetUri $target).AbsoluteUri -ceq $target) 'GitHub archive redirect'
    }
    foreach ($target in 'http://objects.githubusercontent.com/x', 'https://objects.githubusercontent.com.invalid/x',
        'https://user@release-assets.githubusercontent.com/x', 'https://objects.githubusercontent.com:8080/x', '/x') {
        Expect-Error { Get-ClarkAssetUri $target } "unexpected redirect $target"
    }

    $calls = @{ archive = 0; digest = 0; retries = 0 }
    function Start-Sleep([int] $Seconds) { $calls.retries++ }
    function Receive-ClarkFile([string] $Url, [string] $File, [long] $Limit) {
        $baseUrl = 'https://github.com/y26084670-blip/clark-editor/releases/download/server-current/'
        if ($Url -ceq ($baseUrl + 'CLARK-Server.zip.sha256')) {
            $calls.digest++
            # Первая сумма относится к предыдущей публикации.
            if ($calls.digest -eq 1) { [IO.File]::WriteAllText($File, $badSum) }
            else { [IO.File]::Copy($sumFile, $File) }
        } elseif ($Url -ceq ($baseUrl + 'CLARK-Server.zip')) {
            $calls.archive++
            [IO.File]::Copy($remoteZip, $File)
        } else { throw "Unexpected URL $Url" }
    }
    foreach ($folder in 'download','cache','repeat','offline','damaged') {
        [void] [IO.Directory]::CreateDirectory((Join-Path $Repository $folder))
    }
    $cacheDir = Join-Path $Repository 'cache'
    $received = Get-ClarkPackage (Join-Path $Repository 'download') $cacheDir
    Check ($received -eq $expected -and $calls.digest -eq 2 -and $calls.retries -eq 1) 'retry mixed server-current pair'
    $cacheZip = Join-Path $cacheDir $fileName
    Save-ClarkPackage (Join-Path $Repository 'download') $cacheDir
    $transfers = $calls.archive
    $received = Get-ClarkPackage (Join-Path $Repository 'repeat') $cacheDir
    Check ($received -eq $expected -and $calls.digest -eq 3 -and $calls.archive -eq $transfers) 'reuse verified local ZIP'
    $repeat = Join-Path $Repository 'repeat'
    [IO.File]::WriteAllText((Join-Path $repeat $fileName), 'replacement')
    [IO.File]::Delete((Join-Path $repeat "$fileName.sha256"))
    Expect-Error { Save-ClarkPackage $repeat $cacheDir } 'cache update interrupted between files'
    $received = Get-ClarkPackage (Join-Path $Repository 'offline') $cacheDir -Offline
    Check ($received -eq $expected) 'offline uses restored release pair'
    [IO.File]::AppendAllText($cacheZip, 'corruption')
    Expect-Error { Get-ClarkPackage (Join-Path $Repository 'damaged') $cacheDir -Offline } 'reject corrupted offline ZIP'
    Check ($calls.digest -eq 3 -and $calls.archive -eq $transfers) 'offline never contacts GitHub'

    foreach ($name in '../escape', '/absolute', 'x\file', 'c:stream', 'dir/../x', 'dir//x', 'aux.txt') {
        [IO.File]::Delete($cacheZip)
        $test = [IO.Compression.ZipFile]::Open($cacheZip, 'Create')
        try { [void] $test.CreateEntry($name) }
        finally { $test.Dispose() }
        Expect-Error { Expand-ClarkArchive $cacheZip (Join-Path $cacheDir 'scratch') } "unsafe ZIP path $name"
    }
}

function Test-InstallSchedule($ServerRoot, $SourcePath) {
    # Все команды Планировщика, проверки ACL и создание каталога SYSTEM заменены
    # локальными функциями. Копии сценариев остаются внутри временного дерева.
    $tasks = @{}
    function Get-ScheduledTask($TaskPath) { $tasks.Values }
    function New-ScheduledTaskAction($Execute,$Argument) { $Argument }
    function New-ScheduledTaskTrigger([switch] $Daily, $At) { $At.ToString('HH:mm') }
    function Register-ScheduledTask($TaskName,$TaskPath,$Description,$Action,$Trigger,$User,$RunLevel,[switch] $Force) {
        $tasks[$TaskName] = [PSCustomObject]@{ TaskName = $TaskName; Description = $Description
            Action = $Action; Trigger = $Trigger; User = $User; RunLevel = $RunLevel }
    }
    function Unregister-ScheduledTask($TaskName,$TaskPath,[switch] $Confirm) { $tasks.Remove($TaskName) }
    function New-PrivateFolder($Path) { [void] [IO.Directory]::CreateDirectory($Path) }
    function Assert-ClarkScriptAccess($Path,[switch] $Directory) { [void] (Get-BundlePath $Path -Directory:$Directory) }

    [void] [IO.Directory]::CreateDirectory($ServerRoot)
    [IO.File]::Copy((Join-Path $SourcePath 'JobServer/Update-ClarkGui.ps1'), (Join-Path $ServerRoot 'Update-ClarkGui.ps1'))
    $osRoot = $env:SystemRoot
    if (!$osRoot) { $env:SystemRoot = $ServerRoot }
    $options = @{ updateTime = '02:30'; autoUpdateGui = $true; autoUpdateServer = $true }
    try {
        Set-ClarkSchedule $ServerRoot $SourcePath $options 'GUI'
        $gui = $tasks['CLARK GUI']
        Check ($gui.Trigger -eq '02:30' -and $gui.User -eq 'SYSTEM' -and
               $gui.Action.Contains('Update-ClarkGui.ps1') -and $gui.Action.EndsWith('-Apply')) 'GUI scheduled from the installed site'
        Set-ClarkSchedule $ServerRoot $SourcePath $options 'Server'
        Set-ClarkSchedule $ServerRoot $SourcePath $options 'Server'
        $server = $tasks['CLARK Server']
        $maintenance = Join-Path $ServerRoot 'maintenance/Install-ClarkServer.ps1'
        Check ($tasks.Count -eq 2 -and $server.Trigger -eq '03:00' -and $server.Action.Contains($maintenance) -and
               $server.Action.EndsWith('-NonInteractive') -and $server.RunLevel -eq 'Highest') 'repeat server schedule uses private maintenance copy'
        $options.autoUpdateServer = $false
        Set-ClarkSchedule $ServerRoot $SourcePath $options 'Server'
        Check ($tasks.Count -eq 1 -and $tasks.ContainsKey('CLARK GUI')) 'disable only managed server schedule'
        $gui.Description = 'Custom'
        Expect-Error { Set-ClarkSchedule $ServerRoot $SourcePath $options 'GUI' } 'preserve manually configured task'
    } finally { if (!$osRoot) { $env:SystemRoot = $osRoot } }
}

function Test-AutomatedInstaller($Script, $Source, $Staging, $Sample) {
    # Скрипт загружается как библиотека. Планировщик и службы Windows не вызываются.
    . $Script
    $repo = Join-Path $Staging 'repository'
    [void] [IO.Directory]::CreateDirectory($repo)
    $zip = Join-Path $repo 'CLARK-Server.zip'
    $pack = [IO.Compression.ZipFile]::Open($zip, 'Create')
    try {
        foreach ($item in (Get-ChildItem -LiteralPath $Source -File -Recurse)) {
            $name = $item.FullName.Substring($Source.Length + 1).Replace('\', '/')
            [void] [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($pack, $item.FullName, $name)
        }
    } finally { $pack.Dispose() }
    Test-PackageDownload $repo
    $unpacked = Join-Path $Staging 'extracted'
    [void] [IO.Directory]::CreateDirectory($unpacked)
    Expand-ClarkArchive $zip $unpacked
    Test-InstallSchedule (Join-Path $Staging 'CLARK-Server') $unpacked
    $mock = Join-Path $unpacked 'JobServer/called'
    $opts = @{
        Drive = 'D'
        Bundle = $unpacked
        Sha256 = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash
    }
    function Read-Host([string] $Prompt) {
        if ($Prompt -like 'DNS*') { return 'clark.school.local' }
        return ''
    }
    $previewConfig = Join-Path $Staging 'proposed.json'
    $preview = Request-ClarkSettings $previewConfig -CheckOnly
    Check ($preview.accessMode -eq 'workstation' -and ![IO.File]::Exists($previewConfig)) 'interactive check-only does not save settings'
    [void] (Request-ClarkSettings $previewConfig)
    Check ((Read-ClarkSettings $previewConfig).dnsName -eq $preview.dnsName) 'interactive settings retained'
    $settingsFile = Join-Path $Staging 'server-install.json'
    Expect-Error { Resolve-ClarkSettings $Staging -NonInteractive } 'no prompts for missing configuration'
    [IO.File]::Copy($Sample, $settingsFile)
    $conf = Resolve-ClarkSettings $Staging -NonInteractive
    Check ($conf.accessMode -eq 'workstation' -and !$conf.autoUpdateServer) 'default classroom mode, no unattended server update'
    $argsCheck = Invoke-ClarkBundle @opts -Settings $conf -CheckOnly
    Check ([IO.File]::Exists($mock) -and $argsCheck.CheckOnly -and $argsCheck.BundleSha256 -eq $opts.Sha256 -and
           $argsCheck.Workstations -eq (Join-Path $Staging 'workstations.json') -and
           $argsCheck.TlsKey -eq (Join-Path $Staging 'tls/server.key')) 'check-only uses paths relative to settings'
    [IO.File]::Delete($mock)
    $apply = Invoke-ClarkBundle @opts -Settings $conf -ApplyConfig
    Check ($apply.ApplyConfig -and $apply.DnsName -eq $conf.dnsName) 'explicit reconfiguration'
    $existing = Invoke-ClarkBundle @opts -UseCurrent -Repair
    Check ($existing.UseCurrent -and $existing.Repair -and !$existing.ContainsKey('Workstations') -and
           !$existing.ContainsKey('Groups') -and !$existing.ContainsKey('TlsKey')) 'repair retains the active configuration'

    $domainConfig = @{
        dnsName = 'clark.school.local'; accessMode = 'domain'; tlsDirectory = 'tls'
        groups = @{ G1 = 'SCHOOL\Class1' }; autoUpdateGui = $false
        autoUpdateServer = $true; updateTime = '02:30'
    }
    [IO.File]::WriteAllText($settingsFile, ($domainConfig | ConvertTo-Json))
    $domainConf = Resolve-ClarkSettings $Staging -NonInteractive
    $dispatch = Invoke-ClarkBundle @opts -Settings $domainConf
    Check ($domainConf.autoUpdateServer -and !$domainConf.autoUpdateGui -and
           $dispatch.Groups.G1 -eq 'SCHOOL\Class1' -and !$dispatch.ContainsKey('Workstations')) 'automated domain mode'
    foreach ($invalid in @(@{ updateTime = '24:00' }, @{ autoUpdateGui = 'false' }, @{ autoUpdateServer = 1 },
                           @{ accessMode = 'unknown' }, @{ workstations = 'workstations.json' }, @{ typo = $true },
                           @{ tlsDirectory = '../private' }, @{ tlsDirectory = 'D:\private' }, @{ groups = @{} })) {
        $broken = $domainConfig.Clone()
        foreach ($key in $invalid.Keys) { $broken[$key] = $invalid[$key] }
        [IO.File]::WriteAllText($settingsFile, ($broken | ConvertTo-Json))
        Expect-Error { Read-ClarkSettings $settingsFile } "reject invalid setting $($invalid.Keys)"
    }
}

function Test-PublicFolders([string] $ScriptPath) {
    # Загружаем только две функции чтения. Тело установщика не выполняется.
    $errors = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseFile($ScriptPath, [ref] $null, [ref] $errors)
    if ($errors) { throw ($errors | Out-String) }
    $functions = $ast.FindAll({ param($n)
        $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and
        $n.Name -in @('Get-PlainPath', 'Get-GuiFolder')
    }, $false)
    if ($functions.Count -ne 2) { throw 'Не найдены функции проверки комплектов.' }
    foreach ($fn in $functions) {
        Set-Item -LiteralPath ('Function:' + $fn.Name) -Value $fn.Body.GetScriptBlock()
    }

    $base = Join-Path $work 'CLARK-Server'
    $TlsKey = Join-Path $tls 'server.key'
    $Workstations = Join-Path $work 'workstations.json'
    $editor = Join-Path $bundle 'Editor'
    $viewer = Join-Path $bundle 'Viewer'
    $manifest = Join-Path $editor 'clark-gui.json'
    $old = '{"component":"editor","version":"5.0.0","base":"/clark-editor/"}'
    [IO.File]::WriteAllText($manifest, $old)
    [IO.File]::WriteAllText((Join-Path $viewer 'clark-gui.json'), $old.Replace('editor', 'viewer'))
    $byStation = $false
    Check ((Get-GuiFolder $editor 'editor') -eq $editor) 'Editor 5.0 accepted for domain'
    $byStation = $true
    Check ((Get-GuiFolder $viewer 'viewer') -eq $viewer) 'Viewer 5.0 accepted for workstations'
    $rejected = $false
    try { [void] (Get-GuiFolder $editor 'editor') } catch { $rejected = $_.Exception.Message -like '*5.1.0*' }
    Check $rejected 'Editor 5.0 rejected for workstations'
    [IO.File]::WriteAllText($manifest, $old.Replace('5.0.0', '5.1.0'))
    Check ((Get-GuiFolder $editor 'editor') -eq $editor) 'Editor 5.1 accepted for workstations'
    $Workstations = Join-Path $editor 'private.json'
    $rejected = $false
    try { [void] (Get-GuiFolder $editor 'editor') } catch { $rejected = $true }
    Check $rejected 'standalone installer rejects public table path'
    [IO.File]::WriteAllText((Join-Path $viewer 'workstations.json'), '{}')
    $rejected = $false
    try { [void] (Get-GuiFolder $viewer 'viewer') } catch { $rejected = $true }
    Check $rejected 'standalone installer rejects a stray public table'
    [IO.File]::Delete((Join-Path $viewer 'workstations.json'))
}

try {
    [void] [IO.Directory]::CreateDirectory($tls)
    foreach ($folder in 'JobServer', 'Caddy', 'Editor', 'Viewer') {
        [void] [IO.Directory]::CreateDirectory((Join-Path $bundle $folder))
    }
    [IO.File]::Copy((Join-Path $PSScriptRoot '../deployment/Install-ClarkServer.ps1'), $entry)
    [IO.File]::WriteAllText((Join-Path $bundle 'JobServer/Install-CaddyJobServer.ps1'), @'
[CmdletBinding()]
param($Drive, $DnsName, $Groups, $CaddyExe, $TlsCertificate, $TlsKey, $ClientRootSha256,
      $EditorDist, $ViewerDist, $Workstations, $BundleSha256, [switch] $UseCurrent,
      [switch] $CheckOnly, [switch] $Repair, [switch] $ApplyConfig)
[IO.File]::WriteAllText((Join-Path $PSScriptRoot 'called'), 'called')
return $PSBoundParameters
'@)
    foreach ($file in 'server-bundle.json', 'Caddy/caddy.exe', 'JobServer/JobServer.exe',
                      'JobServer/Update-ClarkGui.ps1', 'JobServer/Caddyfile.workstation',
                      'Editor/index.html', 'Editor/clark-gui.json',
                      'Viewer/index.html', 'Viewer/clark-gui.json') {
        [IO.File]::WriteAllText((Join-Path $bundle $file), 'fixture')
    }
    foreach ($file in 'server.pem', 'server.key') {
        [IO.File]::WriteAllText((Join-Path $tls $file), 'fixture')
    }
    $der = Join-Path $tls 'user-root.der'
    # Проверяем параметры штатного скрипта без его исполнения.
    $actualInstaller = Get-Command (Join-Path $PSScriptRoot '../deployment/Install-CaddyJobServer.ps1')
    Test-PublicFolders $actualInstaller.Path
    $sets = $actualInstaller.ParameterSets
    $workstationSet = ($sets | Where-Object Name -eq 'Workstation').Parameters.Name
    $domainSet = ($sets | Where-Object Name -eq 'Domain').Parameters.Name
    $currentSet = ($sets | Where-Object Name -eq 'Current').Parameters.Name
    Check ('UseCurrent' -in $currentSet -and 'Workstations' -notin $currentSet -and
           'Groups' -notin $currentSet) 'existing server parameter set'
    Check ('Workstations' -in $workstationSet -and 'Groups' -notin $workstationSet -and
           'ClientRootSha256' -notin $workstationSet) 'standalone workstation parameter set'
    Check ('Groups' -in $domainSet -and 'ClientRootSha256' -in $domainSet -and
           'Workstations' -notin $domainSet) 'standalone domain parameter set'

    # В доверенном классе для HTTPS достаточно сертификата сайта и ключа.
    $file = Join-Path $work 'workstations.json'
    $example = Join-Path $PSScriptRoot '../deployment/workstations.example.json'
    [IO.File]::Copy($example, $file)
    $domain = $params.Clone()
    $params.Remove('Groups')
    $params.Workstations = $file
    $actual = & $entry @params
    Check ([IO.File]::Exists($called) -and ![IO.File]::Exists($der)) 'workstation install without user CA'
    [IO.File]::Delete($called)
    Check ($actual.Workstations -eq $file -and !$actual.ContainsKey('ClientRootSha256') -and
           !$actual.ContainsKey('Groups')) 'external table without domain settings'
    Check ($actual.TlsCertificate -eq (Join-Path $tls 'server.pem') -and
           $actual.TlsKey -eq (Join-Path $tls 'server.key')) 'site TLS in workstation mode'
    $params.Groups = $domain.Groups
    Expect-Rejection 'mutually exclusive modes'
    $params.Remove('Groups')
    $params.Workstations = Join-Path $bundle 'Editor/workstations.json'
    [IO.File]::Copy($file, $params.Workstations)
    Expect-Rejection 'table inside Editor'
    [IO.File]::Delete($params.Workstations)
    $params.Workstations = Join-Path $work 'empty.json'
    [IO.File]::WriteAllText($params.Workstations, '')
    Expect-Rejection 'empty table'
    $params.Workstations = Join-Path $work 'missing.json'
    Expect-Rejection 'missing table'
    $params.Workstations = $file
    foreach ($relative in 'tls/server.key', 'Тест комплекта/JobServer/Caddyfile.workstation') {
        $path = Join-Path $work $relative
        [IO.File]::Delete($path)
        Expect-Rejection "missing $relative"
        [IO.File]::WriteAllText($path, 'fixture')
    }

    $params = $domain
    Expect-Rejection 'user CA remains mandatory in domain mode'
    $rsa = [Security.Cryptography.RSA]::Create()
    try {
        $request = [Security.Cryptography.X509Certificates.CertificateRequest]::new(
            'CN=CLARK test', $rsa, [Security.Cryptography.HashAlgorithmName]::SHA256,
            [Security.Cryptography.RSASignaturePadding]::Pkcs1)
        $now = [DateTimeOffset]::UtcNow
        $cert = $request.CreateSelfSigned($now.AddMinutes(-1), $now.AddMinutes(5))
        try { $bytes = $cert.RawData } finally { $cert.Dispose() }
    } finally { $rsa.Dispose() }
    [IO.File]::WriteAllBytes($der, $bytes)

    $actual = & $entry @params
    Check ([IO.File]::Exists($called)) 'only the bundled installer stub ran'
    [IO.File]::Delete($called)
    Check (!$actual.ContainsKey('Workstations') -and $actual.Drive -eq 'D' -and $actual.DnsName -eq $params.DnsName -and
           $actual.Groups.G1 -eq $params.Groups.G1) 'server settings'
    Check ($actual.ClientRootSha256 -ceq (Get-FileHash -LiteralPath $der -Algorithm SHA256).Hash) 'DER SHA-256'
    Check ($actual.TlsCertificate -eq (Join-Path $tls 'server.pem') -and
           $actual.TlsKey -eq (Join-Path $tls 'server.key')) 'external TLS directory'
    Check ($actual.EditorDist -eq (Join-Path $bundle 'Editor') -and
           $actual.ViewerDist -eq (Join-Path $bundle 'Viewer') -and
           $actual.CaddyExe -eq (Join-Path (Join-Path $bundle 'Caddy') 'caddy.exe')) 'paths relative to installer'

    Test-AutomatedInstaller $entry $bundle $work (Join-Path $PSScriptRoot '../deployment/server-install.example.json')

    [IO.File]::WriteAllText($der, 'not a certificate')
    Expect-Rejection 'invalid DER'
    [IO.File]::WriteAllText($der, "-----BEGIN CERTIFICATE-----`n$([Convert]::ToBase64String($bytes))`n-----END CERTIFICATE-----")
    Expect-Rejection 'PEM in place of DER'
    [IO.File]::WriteAllBytes($der, $bytes)
    $params.TlsDirectory = Join-Path $bundle 'Viewer/tls'
    Copy-Item -LiteralPath $tls -Destination $params.TlsDirectory -Recurse
    Expect-Rejection 'TLS directory inside a public GUI'
    [IO.Directory]::Delete($params.TlsDirectory, $true)
    $params.TlsDirectory = $tls
    $link = Join-Path $work 'linked'
    $kind = if ($env:OS -eq 'Windows_NT') { 'Junction' } else { 'SymbolicLink' }
    [void] (New-Item -ItemType $kind -Path $link -Value $tls)
    try {
        $params.TlsDirectory = $link
        Expect-Rejection 'linked TLS directory'
    } finally { [IO.Directory]::Delete($link) }
    $params.TlsDirectory = $tls
    foreach ($file in 'Caddy/caddy.exe', 'Editor/index.html', 'Viewer/clark-gui.json',
                      'JobServer/JobServer.exe', 'JobServer/Update-ClarkGui.ps1', 'server-bundle.json') {
        $path = Join-Path $bundle $file
        [IO.File]::Delete($path)
        Expect-Rejection "missing $file"
        [IO.File]::WriteAllText($path, 'fixture')
    }
} finally {
    if ([IO.Directory]::Exists($work)) { [IO.Directory]::Delete($work, $true) }
}
