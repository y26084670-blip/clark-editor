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

function Test-DownloadIndicator([string] $Folder) {
    $ProgressPreference = 'Continue'
    $records = [Collections.Generic.List[object]]::new()
    function Write-Progress([string] $Activity, [string] $Status, [int] $PercentComplete, [switch] $Completed) {
        $records.Add([pscustomobject]@{
            Label = $Activity; Text = $Status; Percent = $PercentComplete; Done = $Completed.IsPresent
        })
    }
    function Get-ClarkResponse($Client, [uri] $Url) {
        if ($Url.AbsolutePath -eq '/fail') { throw 'Simulated connection failure' }
        $size = if ($Url.AbsolutePath.EndsWith('.sha256')) { 84 } else { 1MB }
        $response = [Net.Http.HttpResponseMessage]::new([Net.HttpStatusCode]::OK)
        $response.Content = [Net.Http.ByteArrayContent]::new([byte[]]::new($size))
        return $response
    }

    $url = 'https://example.invalid/CLARK-Server.zip'
    $file = Join-Path $Folder 'CLARK-Server.zip'
    Receive-ClarkFile $url $file 1MB
    Check ($records[0].Label -eq 'Загрузка CLARK-Server.zip' -and $records[0].Text -like '*GitHub*' -and
           $records[1].Percent -eq 0 -and $records[2].Percent -in 1..99 -and $records[2].Text -like '*из*МБ*' -and
           $records[-2].Percent -eq 100 -and $records[-1].Done) 'live ZIP progress from connection to completion'
    $records.Clear()
    Receive-ClarkFile "$url.sha256" "$file.sha256" 1KB
    Check ($records[0].Label -like '*.zip.sha256' -and $records[-2].Text -like '*84*байт*' -and
           $records[-1].Done) 'checksum progress in bytes'

    $records.Clear()
    $unknown = New-ClarkProgress 'Загрузка' 0
    $unknown.Timer = [Diagnostics.Stopwatch]::StartNew()
    $stream = [IO.MemoryStream]::new([byte[]]::new(4096))
    try { Copy-ClarkStream $stream ([IO.Stream]::Null) 1MB $unknown }
    finally { $stream.Dispose() }
    Check ($records.Count -eq 1 -and $records[0].Percent -eq -1 -and
           $records[0].Text -like '*байт*' -and $records[0].Text -notlike '*%*') 'unknown length shows received bytes immediately'

    $records.Clear()
    Expect-Error { Receive-ClarkFile 'https://example.invalid/fail' $file 1MB } 'connection failed'
    Check ($records.Count -eq 2 -and $records[-1].Done) 'clear progress before retry'
    $records.Clear()
    $log = @(Receive-ClarkFile $url (Join-Path $Folder 'silent.zip') 1MB -NonInteractive 6>&1)
    Check ($records.Count -eq 0 -and "$($log[-1])" -like '*100 %') 'unattended download keeps only transcript progress'
}

# Имитируем только HTTP-передачу. Чтение настроек, контрольная сумма,
# повтор при смене выпуска и распаковка выполняются штатными функциями.
function Test-PackageDownload([string] $Repository) {
    $stream = [IO.MemoryStream]::new([byte[]]::new(4MB))
    try {
        $progress = New-ClarkProgress 'Тест' $stream.Length
        $messages = @(Copy-ClarkStream $stream ([IO.Stream]::Null) $stream.Length $progress 6>&1)
        Check ($progress.Bytes -eq 4MB -and $messages.Count -in 1..10 -and
               "$($messages[0])" -match '\d+ %') 'bounded percentage updates in PowerShell transcript'
        $stream.Position = 0
        Expect-Error { Copy-ClarkStream $stream ([IO.Stream]::Null) 1MB } 'stream size limit'
    } finally { $stream.Dispose() }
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
    function Receive-ClarkFile([string] $Url, [string] $File, [long] $Limit, [switch] $NonInteractive) {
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
    # Подменяем только Планировщик и расположение Program Files. Реальные
    # сценарии и права служебного каталога проверяем во временном дереве.
    $tasks = @{}
    $programs = Join-Path (Split-Path -Parent $ServerRoot) 'Program Files'
    [void] [IO.Directory]::CreateDirectory($programs)
    $state = @{ moves = 0 }
    function Get-ClarkUpdateFolder($Drive) { Join-Path $programs "CLARK-Updates-$Drive" }
    function Get-ScheduledTask($TaskPath) { $tasks.Values }
    function New-ScheduledTaskAction($Execute,$Argument) {
        [pscustomobject]@{ Execute = $Execute; Arguments = $Argument }
    }
    function New-ScheduledTaskTrigger([switch] $Daily, $At) { $At.ToString('HH:mm') }
    function Register-ScheduledTask($TaskName,$TaskPath,$Description,$Action,$Trigger,$User,$RunLevel,[switch] $Force) {
        $tasks[$TaskName] = [PSCustomObject]@{ TaskName = $TaskName; Description = $Description
            Actions = @($Action); Trigger = $Trigger; User = $User; RunLevel = $RunLevel; Enabled = $true }
    }
    function Set-ScheduledTask($TaskName,$TaskPath,$Action) {
        $tasks[$TaskName].Actions = @($Action)
        $state.moves++
    }
    function Unregister-ScheduledTask($TaskName,$TaskPath,[switch] $Confirm) { $tasks.Remove($TaskName) }
    [void] [IO.Directory]::CreateDirectory($ServerRoot)
    [IO.File]::WriteAllText((Join-Path $ServerRoot 'Update-ClarkGui.ps1'), 'local version')
    $options = @{ updateTime = '02:30'; autoUpdateGui = $true; autoUpdateServer = $true }
    $folder = Get-ClarkUpdateFolder 'D'
    $guiFile = Join-Path $folder 'Update-ClarkGui.ps1'
    $serverFile = Join-Path $folder 'Install-ClarkServer.ps1'
    $prefix = '-NoProfile -NonInteractive -File "'
    $guiArgs = $prefix + $guiFile + '" -Drive D -Apply'
    $serverArgs = $prefix + $serverFile + '" -ServerDrive D -NonInteractive'

    Set-ClarkSchedule 'D' $SourcePath $null 'GUI'
    Check (!$tasks.Count -and !(Test-Path -LiteralPath $folder)) 'no schedule created by a normal upgrade'
    Set-ClarkSchedule 'D' $SourcePath $options 'GUI'
    $gui = $tasks['CLARK GUI']
    Check ($gui.Trigger -eq '02:30' -and $gui.User -eq 'SYSTEM' -and
           $gui.Actions[0].Arguments -eq $guiArgs -and [IO.File]::ReadAllText($guiFile) -eq 'fixture') 'schedule GUI from bundle outside the live server'
    Set-ClarkSchedule 'D' $SourcePath $options 'Server'
    Set-ClarkSchedule 'D' $SourcePath $options 'Server'
    $server = $tasks['CLARK Server']
    Check ($tasks.Count -eq 2 -and $server.Trigger -eq '03:00' -and $server.Actions[0].Arguments -eq $serverArgs -and
           $server.RunLevel -eq 'Highest' -and [IO.File]::Exists($serverFile)) 'repeat server schedule uses separate script and explicit drive'
    Check ((Get-ClarkServerVolume $folder 'D') -eq 'D:\') 'scheduled update targets server disk even when Program Files is elsewhere'
    Expect-Error { Get-ClarkServerVolume $folder 'E' } 'mismatched server drive'
    Expect-Error { Get-ClarkServerVolume $folder '' } 'no accidental first install in Program Files'
    Expect-Error { Get-ClarkServerVolume $ServerRoot 'D' } 'server tree cannot act as the update folder'
    Check ((Get-ClarkServerVolume $SourcePath '') -eq [IO.Path]::GetPathRoot($SourcePath)) 'manual disk from installer location'

    $gui.Actions[0].Arguments = $prefix + 'D:\CLARK-Server\Update-ClarkGui.ps1" -Drive D -Apply'
    $gui.Enabled = $false
    $gui.Trigger = '23:48'
    $server.Actions[0].Arguments = $prefix + 'D:\CLARK-Server\maintenance\Install-ClarkServer.ps1" -NonInteractive'
    $server.Trigger = '00:18'
    [IO.File]::WriteAllText($guiFile, 'prior script')
    [IO.File]::Delete($serverFile)
    foreach ($product in 'GUI','Server') {
        Set-ClarkSchedule 'D' $SourcePath $null $product
        Set-ClarkSchedule 'D' $SourcePath $null $product
    }
    Check ($state.moves -eq 2 -and $gui.Actions[0].Arguments -eq $guiArgs -and !$gui.Enabled -and
        $gui.Trigger -eq '23:48' -and $server.Trigger -eq '00:18' -and $server.Actions[0].Arguments -eq $serverArgs -and
        [IO.File]::ReadAllText($guiFile) -eq 'fixture' -and [IO.File]::Exists($serverFile)) 'migrate only actions once and refresh bundled scripts'

    $other = $prefix + 'E:\CLARK-Server\Update-ClarkGui.ps1" -Drive E -Apply'
    $gui.Actions[0].Arguments = $other
    Set-ClarkSchedule 'D' $SourcePath $null 'GUI'
    Check ($gui.Actions[0].Arguments -eq $other -and $state.moves -eq 2) 'leave another drive untouched'
    $options.autoUpdateServer = $false
    Set-ClarkSchedule 'D' $SourcePath $options 'Server'
    Check ($tasks.Count -eq 1 -and $tasks.ContainsKey('CLARK GUI')) 'disable only managed server schedule'
    $gui.Description = 'Custom'
    Set-ClarkSchedule 'D' $SourcePath $null 'GUI'
    Expect-Error { Set-ClarkSchedule 'D' $SourcePath $options 'GUI' } 'preserve manually configured task'
    Check ($tasks['CLARK GUI'].Description -eq 'Custom') 'manual schedule remains unchanged'
}

function Test-ClassroomSetup([string] $Folder, [hashtable] $Options) {
    [void] [IO.Directory]::CreateDirectory($Folder)
    $scratch = Join-Path $Folder 'preview'
    [void] [IO.Directory]::CreateDirectory($scratch)
    $config = Join-Path $Folder 'server-install.json'
    $table = Join-Path $Folder 'workstations.json'
    $machine = 'CLASS-PC'
    function Get-ClarkComputerName { $machine }
    $answers = [Collections.Queue]::new()
    $prompts = [Collections.Generic.List[string]]::new()
    function Read-Host([string] $Prompt) {
        $prompts.Add($Prompt)
        return $answers.Dequeue()
    }

    foreach ($bad in 'https://pc', 'pc:80', 'a.', 'a..b', 'a.-b', 'a-.b', 'pc_1', '127.0.0.1', ('a' * 64),
                     ((('a' * 63) + '.') * 3 + ('a' * 62))) {
        Check (!(Test-ClarkDnsName $bad)) "invalid DNS $bad"
    }
    $machine = 'INVALID_PC'
    foreach ($answer in '', 'https://pc', 'class.lan', 'bad-mode', 'external') { $answers.Enqueue($answer) }
    $settings = Request-ClarkSettings $config -CheckOnly
    Check ($prompts[2] -like 'DNS*' -and $prompts[3] -notlike 'DNS*' -and $answers.Count -eq 0 -and
           $settings.dnsName -eq 'class.lan' -and $settings.certificateMode -eq 'external') 'validate DNS and mode immediately, allow alternate computer name'
    $machine = 'CLASS-PC'
    foreach ($answer in '', 'domain', '', 'G1', 'SCHOOL\Class1', '') { $answers.Enqueue($answer) }
    $domain = Request-ClarkSettings $config -CheckOnly
    Check ($domain.certificateMode -eq 'external' -and $domain.groups.G1 -eq 'SCHOOL\Class1') 'interactive domain mode with external TLS'
    foreach ($answer in '', '') { $answers.Enqueue($answer) }
    $new = Resolve-ClarkSettings $Folder
    Check ($new.dnsName -eq $machine -and $new.accessMode -eq 'workstation' -and $new.certificateMode -eq 'auto' -and
           (Read-ClarkSettings $config).dnsName -eq $machine -and $answers.Count -eq 0) 'two Enter presses use the machine name and auto HTTPS'
    [IO.File]::WriteAllText($config, '{"dnsName":"clark.school.local","accessMode":"workstation","tlsDirectory":"tls","updateTime":"05:45"}')
    $original = [IO.File]::ReadAllText($config)
    Expect-Error { Resolve-ClarkSettings $Folder -NonInteractive } 'no unattended switch to auto for an unfinished previous setup'
    Expect-Error { Resolve-ClarkSettings $Folder -Current } 'no implicit migration for existing server'
    $answers.Enqueue('external')
    Expect-Error { Resolve-ClarkSettings $Folder } 'declining migration retains external TLS requirement'
    $answers.Enqueue('')
    $preview = Resolve-ClarkSettings $Folder -CheckOnly
    Initialize-ClarkTable $preview $Folder $scratch -CheckOnly
    $previewArgs = Invoke-ClarkBundle @Options -Settings $preview -CheckOnly
    Check ($previewArgs.CheckOnly -and $previewArgs.Workstations -eq (Join-Path $scratch 'workstations.json') -and
           ![IO.File]::Exists($table) -and [IO.File]::ReadAllText($config) -ceq $original -and
           [IO.Directory]::GetFiles($Folder, '*.bak').Length -eq 0) 'check-only keeps both inputs untouched'
    $answers.Enqueue('')
    $migrated = Resolve-ClarkSettings $Folder
    $backups = [IO.Directory]::GetFiles($Folder, 'server-install.json.*.bak')
    Check ($backups.Length -eq 1 -and [IO.File]::ReadAllText($backups[0]) -ceq $original -and
           $migrated.dnsName -eq $machine -and $migrated.updateTime -eq '05:45' -and
           $migrated.certificateMode -eq 'auto') 'upgrade previous clark.school.local example with backup'
    Expect-Error { Initialize-ClarkTable $migrated $Folder $scratch -Current } 'no replacement table for the existing server'
    Initialize-ClarkTable $migrated $Folder $scratch
    $room = ([IO.File]::ReadAllText($table) | ConvertFrom-Json).rooms[0]
    $station = $room.stations[0]
    Check ($room.room -ceq 'A101' -and $room.lesson -ceq 'L01' -and $room.stations.Count -eq 1 -and
           $station.name -ceq 'SERVER' -and
           $station.local -is [bool] -and $station.local -and !$station.PSObject.Properties['dns'] -and
           !$station.PSObject.Properties['ip']) 'default classroom table allows a single local station'
    $again = Resolve-ClarkSettings $Folder -NonInteractive
    Initialize-ClarkTable $again $Folder $scratch
    $sent = Invoke-ClarkBundle @Options -Settings $again
    Check ($sent.CertificateMode -eq 'auto' -and $sent.DnsName -eq $machine -and !$sent.ContainsKey('TlsKey') -and
           !$sent.ContainsKey('TlsCertificate') -and $sent.Workstations -eq $table) 'repeat auto setup without TLS folder'
    foreach ($name in 'Caddyfile.auto', 'Install-ClarkTrust.ps1') {
        $path = Join-Path $Options.Bundle "JobServer/$name"
        [IO.File]::Delete($path)
        $rejected = $false
        try { [void] (Invoke-ClarkBundle @Options -Settings $again) }
        catch { $rejected = $_.Exception.Message -like "*$name*-Offline*" }
        Check $rejected "actionable offline upgrade message for missing $name"
        [IO.File]::WriteAllText($path, 'fixture')
    }

    $custom = '{"schemaVersion":1,"rooms":[{"room":"B001","stations":[{"name":"LAB","ip":"192.0.2.1"}]}]}'
    [IO.File]::WriteAllText($table, $custom)
    [IO.File]::WriteAllText($config, '{"dnsName":"school.lan"}')
    $answers.Enqueue('')
    $customSettings = Resolve-ClarkSettings $Folder
    $notice = Initialize-ClarkTable $customSettings $Folder $scratch 6>&1
    Check ($customSettings.dnsName -eq 'school.lan' -and [IO.File]::ReadAllText($table) -ceq $custom -and
           "$notice" -like '*local:true*первой аудитории*общую очередь*') 'keep explicit DNS and explain implicit server access without changing the table'
    $legacy = '{"schemaVersion":1,"rooms":[{"room":"B001","stations":[{"name":"PC01","local":true}]}]}'
    [IO.File]::WriteAllText($table, $legacy)
    Initialize-ClarkTable $customSettings $Folder $scratch
    Check ([IO.File]::ReadAllText($table) -ceq $legacy) 'preserve the existing server station name and job history'
    [IO.File]::WriteAllText($table, 'invalid')
    Expect-Error { Initialize-ClarkTable $customSettings $Folder $scratch } 'do not repair invalid table silently'
    Check ([IO.File]::ReadAllText($table) -ceq 'invalid') 'invalid table preserved'
    [IO.File]::WriteAllText($config, '{"dnsName":"auto","certificateMode":"auto","workstations":"custom.json"}')
    $customSettings = Resolve-ClarkSettings $Folder -NonInteractive
    Expect-Error { Initialize-ClarkTable $customSettings $Folder $scratch } 'do not substitute missing custom table'
}

function Test-TrustExport([string] $Root, [string] $Folder) {
    [void] [IO.Directory]::CreateDirectory((Join-Path $Root 'web'))
    $settings = Join-Path $Root 'web/appsettings.json'
    $source = Join-Path $Root 'CLARK-RootCA.cer'
    $trust = Join-Path $Root 'Install-ClarkTrust.ps1'
    $pin = Join-Path $Root '.clark-root.sha256'
    $client = Join-Path $Folder 'CLARK-RootCA.cer'
    $helper = Join-Path $Folder 'Install-ClarkTrust.ps1'
    [IO.File]::WriteAllText($settings, '{"Caddy":{}}')
    Export-ClarkTrust $Root $Folder
    Check (![IO.File]::Exists($client)) 'no trust export for legacy external installation'
    [IO.File]::WriteAllText($settings, '{"Caddy":{"CertificateMode":"auto"}}')
    [IO.File]::WriteAllText($source, 'public bytes')
    [IO.File]::WriteAllText($trust, 'client helper')
    [IO.File]::WriteAllText($pin, (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash)
    Export-ClarkTrust $Root $Folder
    Export-ClarkTrust $Root $Folder
    Check ([IO.File]::ReadAllText($client) -eq 'public bytes' -and [IO.File]::ReadAllText($helper) -eq 'client helper') 'export server CA and helper after successful install and update'
    [IO.File]::WriteAllText($source, 'changed')
    Expect-Error { Export-ClarkTrust $Root $Folder } 'reject unknown root before publication'
    Check ([IO.File]::ReadAllText($client) -eq 'public bytes') 'client copy preserved on fingerprint mismatch'
}

function Test-AutomatedInstaller($Script, $Source, $Staging, $Sample) {
    # Скрипт загружается как библиотека. Планировщик и службы Windows не вызываются.
    . $Script
    $indicator = Join-Path $Staging 'indicator'
    [void] [IO.Directory]::CreateDirectory($indicator)
    Test-DownloadIndicator $indicator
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
    Test-ClassroomSetup (Join-Path $Staging 'auto') $opts
    Test-TrustExport (Join-Path $Staging 'CLARK-Server') $Staging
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
    Check ($conf.accessMode -eq 'workstation' -and !$conf.autoUpdateServer -and
           $conf.dnsName -eq [Environment]::MachineName) 'default classroom mode, no unattended server update'
    $argsCheck = Invoke-ClarkBundle @opts -Settings $conf -CheckOnly
    Check ([IO.File]::Exists($mock) -and $argsCheck.CheckOnly -and $argsCheck.BundleSha256 -eq $opts.Sha256 -and
           $argsCheck.Workstations -eq (Join-Path $Staging 'workstations.json') -and
           $argsCheck.CertificateMode -eq 'auto' -and !$argsCheck.ContainsKey('TlsKey') -and
           !$argsCheck.ContainsKey('TlsCertificate')) 'check-only uses auto TLS and paths relative to settings'
    [IO.File]::Delete($mock)
    $apply = Invoke-ClarkBundle @opts -Settings $conf -ApplyConfig
    Check ($apply.ApplyConfig -and $apply.DnsName -eq $conf.dnsName) 'explicit reconfiguration'
    $existing = Invoke-ClarkBundle @opts -UseCurrent -Repair
    Check ($existing.UseCurrent -and $existing.Repair -and !$existing.ContainsKey('Workstations') -and
           !$existing.ContainsKey('Groups') -and !$existing.ContainsKey('TlsKey') -and
           !$existing.ContainsKey('CertificateMode')) 'repair retains the active configuration'
    Check (!$existing.ContainsKey('SelectNetwork') -and !$existing.ContainsKey('NonInteractive')) 'standard upgrade uses the saved network'
    $choose = Invoke-ClarkBundle @opts -UseCurrent -SelectNetwork
    Check ($choose.UseCurrent -and $choose.SelectNetwork -and !$choose.ContainsKey('ApplyConfig')) 'network selection preserves server settings'
    $quiet = Invoke-ClarkBundle @opts -UseCurrent -NonInteractive
    Check ($quiet.UseCurrent -and $quiet.NonInteractive -and !$quiet.ContainsKey('SelectNetwork')) 'scheduled upgrade forwards non-interactive mode'
    $plan = Invoke-ClarkBundle @opts -Settings $conf -CheckOnly -NonInteractive
    Check ($plan.CheckOnly -and $plan.NonInteractive -and $plan.CertificateMode -eq 'auto') 'unattended preview cannot prompt for an adapter'
    Expect-Error { Invoke-ClarkBundle @opts -UseCurrent -NonInteractive -SelectNetwork } 'network selection requires an interactive run'

    # Старый комплект не знает новых ключей. Его запуск по расписанию остаётся совместимым.
    $previous = $opts.Clone()
    $previous.Bundle = Join-Path $Staging 'old-bundle'
    Copy-Item -LiteralPath $unpacked -Destination $previous.Bundle -Recurse
    [IO.File]::WriteAllText((Join-Path $previous.Bundle 'JobServer/Install-CaddyJobServer.ps1'), @'
[CmdletBinding()]
param($Drive, $CaddyExe, $EditorDist, $ViewerDist, $BundleSha256, [switch] $UseCurrent)
return $PSBoundParameters
'@)
    $legacyRun = Invoke-ClarkBundle @previous -UseCurrent -NonInteractive
    Check ($legacyRun.UseCurrent -and !$legacyRun.ContainsKey('NonInteractive')) 'old archive receives only supported options'
    $rejected = $false
    try { [void] (Invoke-ClarkBundle @previous -UseCurrent -SelectNetwork) }
    catch { $rejected = $_.Exception.Message -like '*CLARK-Server.zip*-SelectNetwork*' }
    Check $rejected 'explicit selection reports unsupported archive before dispatch'

    [IO.File]::WriteAllText($settingsFile, '{"dnsName":"clark.school.local","tlsDirectory":"tls"}')
    $legacy = Resolve-ClarkSettings $Staging -NonInteractive
    $old = Invoke-ClarkBundle @opts -Settings $legacy
    Check ($old.CertificateMode -eq 'external' -and $old.DnsName -eq 'clark.school.local' -and
           $old.TlsKey -eq (Join-Path $Staging 'tls/server.key')) 'legacy workstation setup retains prepared certificate'

    $domainConfig = @{
        dnsName = 'clark.school.local'; accessMode = 'domain'; tlsDirectory = 'tls'
        groups = @{ G1 = 'SCHOOL\Class1' }; autoUpdateGui = $false
        autoUpdateServer = $true; updateTime = '02:30'
    }
    [IO.File]::WriteAllText($settingsFile, ($domainConfig | ConvertTo-Json))
    $domainConf = Resolve-ClarkSettings $Staging -NonInteractive
    $dispatch = Invoke-ClarkBundle @opts -Settings $domainConf
    Check ($domainConf.autoUpdateServer -and !$domainConf.autoUpdateGui -and $dispatch.CertificateMode -eq 'external' -and
           $dispatch.Groups.G1 -eq 'SCHOOL\Class1' -and !$dispatch.ContainsKey('Workstations')) 'automated domain mode'
    foreach ($invalid in @(@{ updateTime = '24:00' }, @{ autoUpdateGui = 'false' }, @{ autoUpdateServer = 1 },
                           @{ accessMode = 'unknown' }, @{ workstations = 'workstations.json' }, @{ typo = $true },
                           @{ certificateMode = 'auto' }, @{ certificateMode = 'other' },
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
    foreach ($version in '5.0.0', '5.1.0', '5.1.99') {
        [IO.File]::WriteAllText($manifest, $old.Replace('5.0.0', $version))
        $rejected = $false
        try { [void] (Get-GuiFolder $editor 'editor') } catch { $rejected = $_.Exception.Message -like '*5.2.0*' }
        Check $rejected "Editor $version rejected for workstations"
    }
    [IO.File]::WriteAllText($manifest, $old.Replace('5.0.0', '5.2.0'))
    Check ((Get-GuiFolder $editor 'editor') -eq $editor) 'Editor 5.2 accepted for workstations'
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
param($Drive, $DnsName, $Groups, $CaddyExe, $CertificateMode, $TlsCertificate, $TlsKey, $ClientRootSha256,
      $EditorDist, $ViewerDist, $Workstations, $BundleSha256, [switch] $UseCurrent,
      [switch] $CheckOnly, [switch] $Repair, [switch] $ApplyConfig, [switch] $NonInteractive, [switch] $SelectNetwork)
[IO.File]::WriteAllText((Join-Path $PSScriptRoot 'called'), 'called')
return $PSBoundParameters
'@)
    foreach ($file in 'server-bundle.json', 'Caddy/caddy.exe', 'JobServer/JobServer.exe',
                      'JobServer/Update-ClarkGui.ps1', 'JobServer/Caddyfile.workstation', 'JobServer/Caddyfile.auto',
                      'JobServer/Install-ClarkTrust.ps1',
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
    foreach ($set in $sets) {
        Check ('NonInteractive' -in $set.Parameters.Name -and 'SelectNetwork' -in $set.Parameters.Name) "network options in $($set.Name) mode"
    }

    # В доверенном классе для HTTPS достаточно сертификата сайта и ключа.
    $file = Join-Path $work 'workstations.json'
    $example = Join-Path $PSScriptRoot '../deployment/workstations.example.json'
    $stations = ([IO.File]::ReadAllText($example) | ConvertFrom-Json).rooms[0].stations
    Check ($stations[0].name -ceq 'SERVER' -and $stations[0].local -eq $true -and
           $stations[1].name -ceq 'PC01' -and $stations[2].name -ceq 'PC02') 'example starts with the server and keeps client names'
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
    $chosen = & $entry @params -SelectNetwork
    Check ($chosen.SelectNetwork -and !$chosen.ContainsKey('ApplyConfig')) 'unpacked installer forwards explicit network selection'
    [IO.File]::Delete($called)
    $params.NonInteractive = $true
    $params.SelectNetwork = $true
    Expect-Rejection 'unpacked installer rejects non-interactive network selection'
    $params.Remove('SelectNetwork')
    $params.Remove('NonInteractive')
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
