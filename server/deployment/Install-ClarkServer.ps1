#Requires -Version 5.1
#Requires -RunAsAdministrator
<#
.SYNOPSIS
Установка или обновление CLARK Server с Caddy в Windows PowerShell 5.1 x64.
.DESCRIPTION
Запускайте из папки установки на диске с clark.app. Настройки первой
установки берутся из server-install.json. Без файла два нажатия Enter выбирают
имя компьютера и рабочие места с автоматическим HTTPS. Для своих сертификатов
укажите external, для домена — domain. Действующие настройки сохраняются
до явного -ApplyConfig. -CheckOnly не меняет установку. -Offline использует
CLARK-Server.zip и CLARK-Server.zip.sha256 рядом со сценарием. -Repair
проверяет и восстанавливает установленный сервер. Для правил брандмауэра
установщик предложит выбрать сеть при нескольких подходящих вариантах.
-SelectNetwork повторяет выбор без -ApplyConfig. -NonInteractive запрещает
вопросы и несовместим с -SelectNetwork. Код 3 означает отложенное обновление
из-за занятой очереди.
С -Drive используется прежняя команда из распакованного комплекта без сети.
-ServerDrive задаётся Планировщиком для обновления с другого диска.
#>
[CmdletBinding(DefaultParameterSetName='Automatic')]
param(
    [Parameter(ParameterSetName='Automatic')][switch] $Offline,
    [Parameter(ParameterSetName='Automatic')][ValidatePattern('^[A-Za-z]$')][string] $ServerDrive,
    [switch] $NonInteractive,
    [switch] $SelectNetwork,
    [switch] $CheckOnly,
    [switch] $Repair,
    [switch] $ApplyConfig,
    [Parameter(Mandatory, ParameterSetName='Workstation')]
    [Parameter(Mandatory, ParameterSetName='Domain')][ValidatePattern('^[A-Za-z]$')][string] $Drive,
    [Parameter(Mandatory, ParameterSetName='Workstation')]
    [Parameter(Mandatory, ParameterSetName='Domain')][string] $DnsName,
    [Parameter(Mandatory, ParameterSetName='Workstation')]
    [Parameter(Mandatory, ParameterSetName='Domain')][string] $TlsDirectory,
    [Parameter(Mandatory, ParameterSetName='Workstation')][string] $Workstations,
    [Parameter(Mandatory, ParameterSetName='Domain')][hashtable] $Groups
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Net.Http
Add-Type -AssemblyName System.IO.Compression.FileSystem

function Get-BundlePath([string] $Path, [switch] $Directory) {
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.PSProvider.Name -ne 'FileSystem' -or $item.PSIsContainer -ne $Directory.IsPresent -or
        (!$Directory -and ($item.Length -eq 0 -or $item.LinkType -eq 'HardLink'))) {
        throw "Ожидается обычный каталог или непустой файл: $Path"
    }
    for ($node = $item; $null -ne $node; $node = [IO.Directory]::GetParent($node.FullName)) {
        if ($node.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "В пути обнаружена ссылка: $($node.FullName)"
        }
    }
    return $item.FullName
}

function Get-ClarkComputerName {
    return [Environment]::MachineName
}

function Test-ClarkDnsName($Name) {
    return ($Name -is [string] -and $Name.Length -le 253 -and
        [Uri]::CheckHostName($Name) -eq [UriHostNameType]::Dns -and
        @($Name.Split('.') -cnotmatch '\A[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\z').Count -eq 0)
}

function Request-ClarkDnsName {
    $computer = Get-ClarkComputerName
    $prompt = if (Test-ClarkDnsName $computer) { "DNS-имя сервера (Enter — $computer)" }
              else { "DNS-имя сервера (имя ПК «$computer» не подходит, введите другое)" }
    do {
        $dns = ([string] (Read-Host $prompt)).Trim()
        if (!$dns -or $dns -eq 'auto') { $dns = $computer }
        if (Test-ClarkDnsName $dns) { return $dns }
        Write-Warning 'Укажите DNS-имя без протокола, порта и пути. Допустимы латинские буквы, цифры и дефисы внутри частей имени.'
    } while ($true)
}

function ConvertTo-ClarkSettings($Object) {
    if ($Object -isnot [PSCustomObject]) { throw 'В server-install.json ожидается объект.' }
    $values = @{
        accessMode = 'workstation'
        tlsDirectory = 'tls'
        updateTime = '03:00'
        autoUpdateGui = $true
        autoUpdateServer = $false
    }
    foreach ($field in $Object.PSObject.Properties) {
        if ($field.Name -cnotin @('dnsName', 'accessMode', 'certificateMode', 'workstations', 'groups', 'tlsDirectory',
                                   'autoUpdateGui', 'updateTime', 'autoUpdateServer')) {
            throw "Неизвестный параметр в server-install.json — $($field.Name)."
        }
        $values[$field.Name] = $field.Value
    }
    $autoName = $values['dnsName'] -is [string] -and $values.dnsName -eq 'auto'
    if ($autoName) { $values.dnsName = Get-ClarkComputerName }
    if (!(Test-ClarkDnsName $values['dnsName'])) {
        throw 'В dnsName укажите корректное DNS-имя сервера без протокола и порта.'
    }
    if (!$values.ContainsKey('certificateMode')) {
        # Прежние файлы указывали имя узла и подразумевали внешний сертификат.
        $values.certificateMode = if ($autoName -and $values.accessMode -eq 'workstation') { 'auto' } else { 'external' }
    }
    if ($values.certificateMode -isnot [string] -or $values.certificateMode -cnotin @('auto','external')) {
        throw 'Укажите certificateMode auto или external.'
    }
    if ($values.autoUpdateGui -isnot [bool] -or $values.autoUpdateServer -isnot [bool] -or
        $values.updateTime -isnot [string] -or $values.updateTime -cnotmatch '\A([01][0-9]|2[0-3]):[0-5][0-9]\z') {
        throw 'Для автообновления укажите true или false и время в формате ЧЧ:ММ.'
    }
    if ($values.accessMode -isnot [string] -or $values.accessMode -cnotin @('workstation','domain')) {
        throw 'Допустимые значения accessMode — workstation или domain.'
    }
    if ($values.accessMode -eq 'workstation') {
        if ($values.ContainsKey('groups')) { throw 'Поле groups предназначено только для домена.' }
        if (!$values.ContainsKey('workstations')) { $values.workstations = 'workstations.json' }
    } else {
        if ($values.certificateMode -ne 'external') { throw 'Для домена требуется certificateMode external.' }
        if ($values.ContainsKey('workstations') -or $values['groups'] -isnot [PSCustomObject]) {
            throw 'В доменном режиме укажите groups и уберите workstations.'
        }
        $map = @{}
        foreach ($group in $values.groups.PSObject.Properties) {
            if ($group.Name -cnotmatch '\AG[A-Za-z0-9_-]{1,30}\z' -or $group.Value -isnot [string] -or
                $group.Value -notmatch '\A[^\\]+\\[^\\]+\z') {
                throw 'Формат groups — соответствия вида G1 и SCHOOL\Class1.'
            }
            $map[$group.Name] = $group.Value
        }
        if (!$map.Count) { throw 'Укажите хотя бы одну доменную группу.' }
        $values.groups = $map
    }
    foreach ($name in 'tlsDirectory','workstations') {
        if (!$values.ContainsKey($name)) { continue }
        $path = $values[$name]
        if ($path -isnot [string] -or [string]::IsNullOrWhiteSpace($path) -or
            $path -match '^[\\/]|[:*?"<>|\x00-\x1f]' -or ($path -split '[\\/]' -match '^(\.\.|)$|[. ]$')) {
            throw "Для $name укажите относительный путь внутри каталога установки."
        }
    }
    return $values
}

function Read-ClarkSettings([string] $Path, [switch] $AsObject) {
    $file = Get-BundlePath $Path
    if ((Get-Item -LiteralPath $file).Length -gt 1MB) { throw 'Слишком большой файл server-install.json.' }
    $json = [IO.File]::ReadAllText($file, [Text.UTF8Encoding]::new($false,$true))
    if ($json -notmatch '^\s*\{') { throw 'В server-install.json ожидается объект.' }
    $data = $json | ConvertFrom-Json
    if ($AsObject) { return $data }
    return ConvertTo-ClarkSettings $data
}

function Save-ClarkSettings([string] $Path, $Data, [switch] $Migrate) {
    $json = $Data | ConvertTo-Json -Depth 4
    $temp = "$Path.$([guid]::NewGuid().ToString('N'))"
    $stream = [IO.File]::Open($temp, 'CreateNew', 'Write', 'None')
    try {
        try {
            $bytes = [Text.Encoding]::UTF8.GetBytes($json)
            $stream.Write($bytes, 0, $bytes.Length)
        } finally { $stream.Dispose() }
        if ($Migrate) {
            [void] (Get-BundlePath $Path)
            [IO.File]::Replace($temp, $Path, "$temp.bak")
            Write-Host "Прежние настройки сохранены в $temp.bak."
        } else { [IO.File]::Move($temp, $Path) }
    } finally { [IO.File]::Delete($temp) }
    Write-Host "Настройки сохранены в $Path."
}

function Request-ClarkSettings([string] $Path, [switch] $CheckOnly) {
    $dns = Request-ClarkDnsName
    do {
        $choice = ([string] (Read-Host 'Рабочие места с автоматическим HTTPS (Enter), со своим сертификатом (external) или домен (domain)')).Trim()
        if ($choice -in @('', 'workstation', 'auto', 'external', 'domain')) { break }
        Write-Warning 'Нажмите Enter или введите external либо domain.'
    } while ($true)
    $data = [ordered]@{
        dnsName = $dns
        accessMode = if ($choice -eq 'domain') { 'domain' } else { 'workstation' }
        certificateMode = if ($choice -in @('domain','external')) { 'external' } else { 'auto' }
        tlsDirectory = 'tls'
        autoUpdateGui = $true
        updateTime = '03:00'
        autoUpdateServer = $false
    }
    if ($data.accessMode -eq 'domain') {
        $map = [ordered]@{}
        do {
            $name = Read-Host 'Код группы, например G1 (Enter для завершения)'
            if (!$name -and $map.Count) { break }
            if ($name -cnotmatch '\AG[A-Za-z0-9_-]{1,30}\z') {
                Write-Warning 'Введите код группы, например G1.'
                continue
            }
            do {
                $group = Read-Host 'Доменная группа, например SCHOOL\Class1'
            } until ($group -match '\A[^\\]+\\[^\\]+\z')
            $map[$name] = $group
        } while ($true)
        $data.groups = $map
    } else { $data.workstations = 'workstations.json' }
    $values = ConvertTo-ClarkSettings ($data | ConvertTo-Json -Depth 4 | ConvertFrom-Json)
    if (!$CheckOnly) {
        Save-ClarkSettings $Path $data
        Write-Host "Для обновления GUI выбрано время $($data.updateTime)."
    }
    return $values
}

function Get-ClarkAssetUri([uri] $Target) {
    if (!$Target -or !$Target.IsAbsoluteUri -or $Target.Scheme -ne 'https' -or
        !$Target.IsDefaultPort -or $Target.UserInfo -or $Target.Fragment -or
        $Target.IdnHost -notin @('release-assets.githubusercontent.com', 'objects.githubusercontent.com')) {
        throw 'Отклонено перенаправление при загрузке CLARK Server.'
    }
    return $Target
}

# Write-Host виден и в окне PowerShell 5.1, и в журнале Start-Transcript.
# Если сервер не указал Content-Length, показываем полученный объём.
function New-ClarkProgress([string] $Label, [long] $Total, [switch] $NoLog) {
    $step = if ($Total -gt 0) { [Math]::Ceiling($Total / 10) } else { 32MB }
    if (!$NoLog) { Write-Host "$Label — 0 %" }
    return @{ Label = $Label; Total = $Total; Bytes = 0L; Next = $step; Step = $step
              Log = !$NoLog; Timer = $null }
}

function Show-ClarkDownloadProgress([hashtable] $Progress) {
    $percent = -1
    if ($Progress.Total -gt 0) {
        $percent = [Math]::Min(100.0, [Math]::Floor(100.0 * $Progress.Bytes / $Progress.Total))
        if ($Progress.Total -lt 1MB) {
            $status = '{0} % — {1:N0} из {2:N0} байт' -f $percent, $Progress.Bytes, $Progress.Total
        } else {
            $status = '{0} % — {1:N2} из {2:N2} МБ' -f $percent, ($Progress.Bytes / 1MB), ($Progress.Total / 1MB)
        }
    } elseif ($Progress.Bytes -lt 1MB) {
        $status = 'Получено {0:N0} байт' -f $Progress.Bytes
    } else {
        $status = 'Получено {0:N2} МБ' -f ($Progress.Bytes / 1MB)
    }
    Write-Progress -Activity $Progress.Label -Status $status -PercentComplete $percent
}

function Copy-ClarkStream($Source, $Destination, [long] $Limit, [hashtable] $Progress) {
    $buffer = [byte[]]::new(131072)
    while (($count = $Source.Read($buffer, 0, $buffer.Length)) -gt 0) {
        $Limit -= $count
        if ($Limit -lt 0) { throw 'Превышен допустимый размер файла.' }
        $Destination.Write($buffer, 0, $count)
        if ($Progress) {
            $Progress.Bytes += $count
            # Первую порцию показываем сразу, затем обновляем окно не чаще пяти раз в секунду.
            if ($Progress.Timer -and ($Progress.Total -le 0 -or $Progress.Bytes -lt $Progress.Total) -and
                ($Progress.Bytes -eq $count -or $Progress.Timer.ElapsedMilliseconds -ge 200)) {
                Show-ClarkDownloadProgress $Progress
                $Progress.Timer.Restart()
            }
            if ($Progress.Log -and $Progress.Bytes -ge $Progress.Next) {
                if ($Progress.Total -le 0) {
                    Write-Host "$($Progress.Label) — $([Math]::Floor($Progress.Bytes / 1MB)) МБ"
                } elseif ($Progress.Bytes -lt $Progress.Total) {
                    Write-Host "$($Progress.Label) — $([Math]::Floor(100.0 * $Progress.Bytes / $Progress.Total)) %"
                }
                $Progress.Next = $Progress.Bytes + $Progress.Step
            }
        }
    }
}

function Copy-ClarkArchive([string] $Path, [string] $Destination, [string] $Label) {
    $source = [IO.File]::OpenRead((Get-BundlePath $Path))
    try {
        if ($source.Length -gt 2GB) { throw 'Слишком большой архив CLARK-Server.zip.' }
        $progress = New-ClarkProgress $Label $source.Length
        $target = [IO.File]::Open($Destination, 'CreateNew', 'Write', 'None')
        try { Copy-ClarkStream $source $target $source.Length $progress }
        finally { $target.Dispose() }
        Write-Host "$Label — 100 %"
    } finally { $source.Dispose() }
}

function Get-ClarkResponse($Client, [uri] $Url) {
    $headers = [Net.Http.HttpCompletionOption]::ResponseHeadersRead
    return $Client.GetAsync($Url, $headers).GetAwaiter().GetResult()
}

function Receive-ClarkFile([string] $Url, [string] $File, [long] $Limit, [switch] $NonInteractive) {
    $name = [IO.Path]::GetFileName($File)
    $label = "Загрузка $name"
    $live = !$NonInteractive -and $ProgressPreference -eq 'Continue'
    $handler = [Net.Http.HttpClientHandler]::new()
    $handler.AllowAutoRedirect = $false
    $handler.UseCookies = $false
    $handler.UseDefaultCredentials = $false
    $client = [Net.Http.HttpClient]::new($handler)
    try {
        $client.DefaultRequestHeaders.UserAgent.ParseAdd('CLARK-Server-Installer')
        $client.DefaultRequestHeaders.CacheControl = [Net.Http.Headers.CacheControlHeaderValue]::new()
        $client.DefaultRequestHeaders.CacheControl.NoCache = $true
        if ($live) { Write-Progress -Activity $label -Status 'Подключение к GitHub…' -PercentComplete -1 }
        $reply = Get-ClarkResponse $client $Url
        try {
            if ([int]$reply.StatusCode -in 301, 302, 303, 307, 308) {
                $uri = Get-ClarkAssetUri $reply.Headers.Location
                $reply.Dispose()
                $reply = Get-ClarkResponse $client $uri
            }
            if ($reply.StatusCode -ne [Net.HttpStatusCode]::OK) { throw "HTTP $([int]$reply.StatusCode) $Url" }
            $source = $reply.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
            if ($source.CanTimeout) { $source.ReadTimeout = 60000 }
            $length = [long] $reply.Content.Headers.ContentLength
            if ($length -gt $Limit) { throw "Превышен допустимый размер файла $name." }
            $isArchive = $File.EndsWith('.zip')
            $progress = New-ClarkProgress $label $length -NoLog:(!$isArchive)
            if ($live) {
                $progress.Timer = [Diagnostics.Stopwatch]::StartNew()
                Show-ClarkDownloadProgress $progress
            }
            $target = [IO.File]::Open($File, 'CreateNew', 'Write', 'None')
            try { Copy-ClarkStream $source $target $Limit $progress }
            finally { $target.Dispose() }
            if ($length -gt 0 -and $length -ne $progress.Bytes) { throw "Файл $name загружен не полностью." }
            if ($live) { Show-ClarkDownloadProgress $progress }
            if ($isArchive) { Write-Host "$label — 100 %" }
        } finally { $reply.Dispose() }
    } finally {
        $client.Dispose()
        if ($live) { Write-Progress -Activity $label -Completed }
    }
}

function Get-ArchiveDigest([string] $ChecksumFile) {
    $file = Get-BundlePath $ChecksumFile
    if ((Get-Item -LiteralPath $file).Length -gt 1KB -or
        [IO.File]::ReadAllText($file) -cnotmatch '\A([A-Fa-f0-9]{64})  CLARK-Server\.zip(\r?\n)?\z') {
        throw 'В CLARK-Server.zip.sha256 ожидается одна сумма SHA-256 для CLARK-Server.zip.'
    }
    return $Matches[1].ToLowerInvariant()
}

function Test-ClarkArchive([string] $Archive, [string] $ChecksumFile) {
    Write-Host 'Проверка SHA-256 архива CLARK-Server.zip.'
    $digest = Get-ArchiveDigest $ChecksumFile
    $file = Get-BundlePath $Archive
    if ((Get-Item -LiteralPath $file).Length -gt 2GB -or
        (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $digest) {
        throw 'Не совпадает размер или SHA-256 архива CLARK-Server.zip.'
    }
    return $digest
}

# Сумма и ZIP могут обновиться между запросами. Обе загрузки выполняются
# заново при несовпадении суммы. В сетевом режиме старой локальной сумме не доверяем.
function Get-ClarkPackage([string] $Directory, [string] $Cache, [switch] $Offline, [switch] $NonInteractive) {
    $base = 'https://github.com/y26084670-blip/clark-editor/releases/download/server-current/'
    $name = 'CLARK-Server.zip'
    $archive = Join-Path $Directory $name
    $checksum = "$archive.sha256"
    $local = Join-Path $Cache $name
    if ($Offline) {
        [IO.File]::Copy((Get-BundlePath "$local.sha256"), $checksum)
        Copy-ClarkArchive $local $archive 'Копирование CLARK-Server.zip без сети'
        return Test-ClarkArchive $archive $checksum
    }
    for ($attempt = 1; $attempt -le 3; $attempt++) {
        try {
            Write-Host "Получение SHA-256 с GitHub и проверка локального архива (попытка $attempt из 3)."
            Receive-ClarkFile ($base + $name + '.sha256') $checksum 1KB -NonInteractive:$NonInteractive
            $expected = Get-ArchiveDigest $checksum
            if ([IO.File]::Exists($local) -and (Get-Item -LiteralPath $local -Force).Length -gt 0 -and
                (Get-FileHash -LiteralPath (Get-BundlePath $local) -Algorithm SHA256).Hash -eq $expected) {
                Copy-ClarkArchive $local $archive 'Копирование CLARK-Server.zip из кэша'
            } else {
                Receive-ClarkFile ($base + $name) $archive 2GB -NonInteractive:$NonInteractive
            }
            return Test-ClarkArchive $archive $checksum
        } catch {
            if ($attempt -eq 3) { throw }
            Write-Warning "Повторная загрузка через 2 секунды. $($_.Exception.Message)"
            [IO.File]::Delete($archive)
            [IO.File]::Delete($checksum)
            Start-Sleep -Seconds 2
        }
    }
}

function Expand-ClarkArchive([string] $Archive, [string] $Directory) {
    if ([IO.Directory]::Exists($Directory) -and (Get-ChildItem -LiteralPath $Directory -Force)) {
        throw 'Временная папка для распаковки должна быть пустой.'
    }
    [void] [IO.Directory]::CreateDirectory($Directory)
    $root = Get-BundlePath $Directory -Directory
    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $zip = [IO.Compression.ZipFile]::OpenRead($Archive)
    try {
        [long] $total = 0
        if ($zip.Entries.Count -lt 1 -or $zip.Entries.Count -gt 110000) { throw 'Недопустимое число файлов в архиве.' }
        foreach ($entry in $zip.Entries) {
            if ($entry.Length -lt 0 -or $entry.Length -gt (5GB - $total)) { throw 'Слишком большой объём распакованных файлов.' }
            $total += $entry.Length
        }
        $progress = New-ClarkProgress 'Распаковка CLARK-Server.zip' $total
        foreach ($entry in $zip.Entries) {
            $name = $entry.FullName
            if (!$name -or $name -match '^/|//|/$|[\\:*?"<>|\x00-\x1f]' -or
                ($name -split '/' -match '([. ]$|^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])([.]|$))') -or
                !$seen.Add($name)) {
                throw "Недопустимый путь ZIP: $name"
            }
            if ($entry.PSObject.Properties['ExternalAttributes'] -and
                (($entry.ExternalAttributes -band 0x410) -ne 0 -or
                 (($entry.ExternalAttributes -shr 16) -band 0xf000) -notin @(0,0x8000))) {
                throw "Недопустимый тип ZIP: $name"
            }
            $path = [IO.Path]::Combine($root, $name)
            [void] [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($path))
            $source = $entry.Open()
            try {
                $target = [IO.File]::Open($path, 'CreateNew', 'Write', 'None')
                try {
                    Copy-ClarkStream $source $target $entry.Length $progress
                    if ($target.Length -ne $entry.Length) { throw "Повреждён файл $name." }
                } finally { $target.Dispose() }
            } finally { $source.Dispose() }
        }
        Write-Host "$($progress.Label) — 100 %"
    } finally { $zip.Dispose() }
}

function Invoke-ClarkBundle {
    param([string] $Bundle, [string] $Drive, [hashtable] $Settings, [string] $Sha256,
          [switch] $CheckOnly, [switch] $Repair, [switch] $ApplyConfig, [switch] $UseCurrent,
          [switch] $NonInteractive, [switch] $SelectNetwork)

    if ($SelectNetwork -and $NonInteractive) { throw 'Для выбора сети запустите -SelectNetwork без -NonInteractive.' }
    $bundle = Get-BundlePath $Bundle -Directory
    $install = Get-BundlePath (Join-Path $bundle 'JobServer/Install-CaddyJobServer.ps1')
    foreach ($file in 'server-bundle.json', 'JobServer/JobServer.exe', 'JobServer/Update-ClarkGui.ps1',
                      'Editor/index.html', 'Editor/clark-gui.json', 'Viewer/index.html', 'Viewer/clark-gui.json') {
        [void] (Get-BundlePath (Join-Path $bundle $file))
    }
    $options = @{
        Drive      = $Drive
        CaddyExe   = Get-BundlePath (Join-Path $bundle 'Caddy/caddy.exe')
        EditorDist = Get-BundlePath (Join-Path $bundle 'Editor') -Directory
        ViewerDist = Get-BundlePath (Join-Path $bundle 'Viewer') -Directory
    }
    if ($CheckOnly) { $options.CheckOnly = $true }
    if ($Repair) { $options.Repair = $true }
    if ($ApplyConfig) { $options.ApplyConfig = $true }
    if ($Sha256) { $options.BundleSha256 = $Sha256 }
    if ($NonInteractive -or $SelectNetwork) {
        # Старые автономные комплекты не запрашивали сеть и не знали этих параметров.
        $supported = (Get-Command -Name $install -CommandType ExternalScript).Parameters
        if ($NonInteractive -and $supported.ContainsKey('NonInteractive')) { $options.NonInteractive = $true }
        if ($SelectNetwork) {
            if (!$supported.ContainsKey('SelectNetwork')) {
                throw 'Для выбора сети нужен новый комплект CLARK-Server.zip с поддержкой -SelectNetwork.'
            }
            $options.SelectNetwork = $true
        }
    }
    $auto = if ($UseCurrent) { [IO.File]::Exists($Drive + ':\CLARK-Server\.clark-root.sha256') }
            else { $Settings.certificateMode -eq 'auto' }
    if ($auto) {
        foreach ($name in 'Caddyfile.auto', 'Install-ClarkTrust.ps1') {
            $path = Join-Path $bundle "JobServer/$name"
            if (![IO.File]::Exists($path)) {
                throw "В архиве отсутствует JobServer/$name. Для автоматического HTTPS скачайте новый CLARK-Server.zip и CLARK-Server.zip.sha256 или запустите установку без -Offline."
            }
            [void] (Get-BundlePath $path)
        }
    }
    if ($UseCurrent) {
        if ($ApplyConfig) { throw 'Укажите настройки для -ApplyConfig.' }
        $options.UseCurrent = $true
        & $install @options
        return
    }

    $prefix = $bundle + [IO.Path]::DirectorySeparatorChar
    $options.DnsName = $Settings.dnsName
    # У прежнего автономного комплекта с внешним TLS такого параметра ещё нет.
    if ($auto -or [IO.File]::Exists((Join-Path $bundle 'JobServer/Caddyfile.auto'))) {
        $options.CertificateMode = $Settings.certificateMode
    }
    if ($Settings.certificateMode -eq 'external') {
        $tls = Get-BundlePath $Settings.tlsDirectory -Directory
        if ($tls -eq $bundle -or $tls.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
            throw 'Храните сертификаты и ключ в отдельной защищённой папке вне комплекта.'
        }
        $options.TlsCertificate = Get-BundlePath (Join-Path $tls 'server.pem')
        $options.TlsKey = Get-BundlePath (Join-Path $tls 'server.key')
    }
    if ($Settings.accessMode -eq 'workstation') {
        $table = Get-BundlePath $Settings.workstations
        if ($table.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
            throw 'Храните настроенную таблицу рабочих мест вне распакованного комплекта.'
        }
        if (!$auto) { [void] (Get-BundlePath (Join-Path $bundle 'JobServer/Caddyfile.workstation')) }
        $options.Workstations = $table
    } else {
        if (!$Settings.groups.Count) { throw 'Укажите хотя бы одну доменную группу.' }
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
            try { $options.ClientRootSha256 = [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-', '') }
            finally { $sha.Dispose() }
        } finally { $cert.Dispose() }
        $options.Groups = $Settings.groups
    }
    & $install @options
}

function New-PrivateFolder([string] $Path) {
    if (Test-Path -LiteralPath $Path) { throw "Служебное имя занято: $Path" }
    $acl = [Security.AccessControl.DirectorySecurity]::new()
    $acl.SetAccessRuleProtection($true, $false)
    $acl.SetOwner([Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'))
    foreach ($id in 'S-1-5-18', 'S-1-5-32-544') {
        $sid = [Security.Principal.SecurityIdentifier]::new($id)
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
            $sid, 'FullControl', 'ContainerInherit, ObjectInherit', 'None', 'Allow'))
    }
    [void] [IO.Directory]::CreateDirectory($Path, $acl)
    [void] (Get-BundlePath $Path -Directory)
    if (!(Get-Acl -LiteralPath $Path).AreAccessRulesProtected) { throw "Проверьте права на $Path." }
}

# Только для служебных копий и журналов. Права дерева CLARK-Server
# определяет администратор, сценарии SYSTEM оттуда не запускаем.
function Assert-ClarkScriptAccess([string] $Path, [switch] $Directory) {
    $target = Get-BundlePath $Path -Directory:$Directory
    $acl = Get-Acl -LiteralPath $target
    $trusted = @('S-1-5-18', 'S-1-5-32-544')
    $sid = [Security.Principal.SecurityIdentifier]
    $write = [Security.AccessControl.FileSystemRights] 'Write, Delete, DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership'
    if ($acl.GetOwner($sid).Value -notin $trusted) {
        throw "Владельцем $target должна быть группа администраторов или SYSTEM."
    }
    foreach ($rule in $acl.GetAccessRules($true, $true, $sid)) {
        if ($rule.AccessControlType -eq 'Allow' -and ($rule.FileSystemRights -band $write) -and
            $rule.IdentityReference.Value -notin $trusted) {
            throw "У посторонней учётной записи есть права записи в $target."
        }
    }
}

function Get-ClarkUpdateFolder([ValidatePattern('^[A-Za-z]$')][string] $Drive) {
    $programs = [Environment]::GetFolderPath('ProgramFiles')
    return Join-Path $programs ('CLARK-Updates-' + $Drive.ToUpperInvariant())
}

function Install-ClarkUpdateScript([string] $Script, [string] $Source) {
    $source = Get-BundlePath $Source
    $folder = Split-Path -Parent $Script
    if (!(Test-Path -LiteralPath $Folder)) { New-PrivateFolder $Folder }
    Assert-ClarkScriptAccess $Folder -Directory
    $exists = Test-Path -LiteralPath $script
    if ($exists) {
        Assert-ClarkScriptAccess $script
        if ((Get-FileHash -LiteralPath $script -Algorithm SHA256).Hash -eq
            (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash) { return }
    }

    # Оба файла берём из проверенного комплекта. Временный файл наследует
    # права служебного каталога. До полной записи прежняя копия остаётся на месте.
    $temp = Join-Path $Folder ([guid]::NewGuid().ToString('N') + '.tmp')
    try {
        [IO.File]::WriteAllBytes($temp, [IO.File]::ReadAllBytes($source))
        # У повышенного процесса владельцем нового файла может стать личная
        # учётная запись. Назначаем группу только для создаваемой служебной копии.
        $acl = [IO.File]::GetAccessControl($temp)
        $acl.SetOwner([Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'))
        [IO.File]::SetAccessControl($temp, $acl)
        Assert-ClarkScriptAccess $temp
        if ($exists) {
            [IO.File]::Replace($temp, $script, [System.Management.Automation.Language.NullString]::Value)
        } else { [IO.File]::Move($temp, $script) }
    } finally { [IO.File]::Delete($temp) }
    Assert-ClarkScriptAccess $script
}

function Set-ClarkSchedule([string] $Drive, [string] $Bundle, [hashtable] $Settings, [string] $Product) {
    $name = "CLARK $Product"
    $marker = 'CLARK / Install-ClarkServer.ps1'
    $old = Get-ScheduledTask -TaskPath '\' | Where-Object { $_.TaskName -eq $name }
    $keep = $null -eq $Settings
    if ($keep -and !$old) { return }
    if ($old -and $old.Description -ne $marker) {
        if ($keep) { return }
        throw "Задача «$name» создана вручную. Проверьте её в Планировщике Windows."
    }
    if (!$keep -and !$Settings["autoUpdate$Product"]) {
        if ($old) { Unregister-ScheduledTask -TaskName $name -TaskPath '\' -Confirm:$false }
        return
    }
    $folder = Get-ClarkUpdateFolder $Drive
    $root = $Drive + ':\CLARK-Server'
    if ($Product -eq 'GUI') {
        $source = Join-Path $Bundle 'JobServer/Update-ClarkGui.ps1'
        $parameters = "-Drive $Drive -Apply"
        $legacy = '"' + $root + '\Update-ClarkGui.ps1" ' + $parameters
    } else {
        $source = Join-Path $Bundle 'Install-ClarkServer.ps1'
        $parameters = "-ServerDrive $Drive -NonInteractive"
        $legacy = '"' + $root + '\maintenance\Install-ClarkServer.ps1" -NonInteractive'
    }
    $program = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $prefix = '-NoProfile -NonInteractive -File '
    $script = Join-Path $folder ([IO.Path]::GetFileName($source))
    $arguments = $prefix + '"' + $script + '" ' + $parameters
    if ($keep) {
        # Не переназначаем чужую установку или отредактированную команду.
        $actions = @($old.Actions)
        if ($actions.Count -ne 1 -or $actions[0].Execute -ne $program -or
            $actions[0].Arguments -notin @($arguments, ($prefix + $legacy))) { return }
    }
    if ($Product -eq 'Server' -and
        !(Get-Command -Name $source -CommandType ExternalScript).Parameters.ContainsKey('ServerDrive')) {
        # Автономный архив более старого выпуска не умеет выбирать диск сервера.
        $source = $PSCommandPath
    }
    Install-ClarkUpdateScript $script $source
    if ($keep -and $actions[0].Arguments -eq $arguments) { return }
    $action = New-ScheduledTaskAction -Execute $program -Argument $arguments
    if ($keep) {
        # Меняем только действие, сохраняя триггеры и отключённые задачи.
        [void] (Set-ScheduledTask -TaskName $name -TaskPath '\' -Action $action)
        Write-Host "Сохранено расписание «$name». Сценарий перенесён в $folder."
        return
    }
    $at = [DateTime]::ParseExact($Settings.updateTime, 'HH:mm', [Globalization.CultureInfo]::InvariantCulture)
    if ($Product -eq 'Server') { $at = $at.AddMinutes(30) }
    $trigger = New-ScheduledTaskTrigger -Daily -At $at
    [void] (Register-ScheduledTask -TaskName $name -TaskPath '\' -Description $marker -Action $action -Trigger $trigger -User 'SYSTEM' -RunLevel Highest -Force)
    Write-Host "Задача «$name» настроена на $($at.ToString('HH:mm'))."
}

# Пишем локальную пару только после проверки. При ошибке второй операции
# восстанавливаем первый файл. Установка от состояния кэша не зависит.
function Save-ClarkPackage([string] $Directory, [string] $Cache) {
    $zip = 'CLARK-Server.zip'
    $saved = @()
    try {
        foreach ($name in $zip, "$zip.sha256") {
            $source = Join-Path $Directory $name
            $destination = Join-Path $Cache $name
            if (Test-Path -LiteralPath $destination) {
                [void] (Get-BundlePath $destination)
                [IO.File]::Replace($source, $destination, "$source.bak")
            } else {
                [IO.File]::Move($source, $destination)
            }
            $saved += $name
        }
    } catch {
        foreach ($name in $saved) {
            $destination = Join-Path $Cache $name
            $backup = Join-Path $Directory "$name.bak"
            if ([IO.File]::Exists($backup)) {
                [IO.File]::Replace($backup, $destination, [System.Management.Automation.Language.NullString]::Value)
            } else { [IO.File]::Delete($destination) }
        }
        throw
    }
}

function Resolve-ClarkSettings([string] $Folder, [switch] $NonInteractive, [switch] $CheckOnly, [switch] $Current) {
    $file = Join-Path $Folder 'server-install.json'
    if (Test-Path -LiteralPath $file) {
        $data = Read-ClarkSettings $file -AsObject
        $settings = ConvertTo-ClarkSettings $data
        # Установщик 1.2 сохранял пример DNS раньше, чем проверял наличие TLS.
        # Не переключаем явно выбранный режим и не затрагиваем даже неполную пару.
        $tls = Join-Path $Folder $settings.tlsDirectory
        if (!$Current -and $settings.accessMode -eq 'workstation' -and !$data.PSObject.Properties['certificateMode'] -and
            $settings.certificateMode -eq 'external' -and !(Test-Path -LiteralPath (Join-Path $tls 'server.pem')) -and
            !(Test-Path -LiteralPath (Join-Path $tls 'server.key'))) {
            if ($NonInteractive) {
                throw "В $file укажите certificateMode auto для автоматического HTTPS или подготовьте server.pem и server.key в $tls."
            }
            $dns = $settings.dnsName
            if ($dns -eq 'clark.school.local') {
                $dns = Get-ClarkComputerName
                if (!(Test-ClarkDnsName $dns)) { $dns = Request-ClarkDnsName }
            }
            do {
                $choice = ([string] (Read-Host "В прежних настройках нет сертификатов. Перейти на автоматический HTTPS для $dns (Enter) или оставить внешний сертификат (external)")).Trim()
            } until ($choice -in @('', 'auto', 'external'))
            if ($choice -ne 'external') {
                $data.dnsName = $dns
                Add-Member -InputObject $data -NotePropertyName certificateMode -NotePropertyValue auto
                $settings = ConvertTo-ClarkSettings $data
                if (!$CheckOnly) { Save-ClarkSettings $file $data -Migrate }
            }
        }
    } elseif ($NonInteractive) {
        throw "Для первой установки или применения параметров подготовьте $file."
    } else {
        $settings = Request-ClarkSettings $file -CheckOnly:$CheckOnly
    }
    foreach ($name in 'tlsDirectory','workstations') {
        if ($settings.ContainsKey($name)) { $settings[$name] = Join-Path $Folder $settings[$name] }
    }
    if ($settings.certificateMode -eq 'external') {
        $files = @('server.pem', 'server.key')
        if ($settings.accessMode -eq 'domain') { $files += 'user-root.der' }
        foreach ($name in $files) {
            $path = Join-Path $settings.tlsDirectory $name
            if (![IO.File]::Exists($path)) { throw "Для certificateMode external подготовьте файл $path." }
            [void] (Get-BundlePath $path)
        }
    }
    return $settings
}

function Initialize-ClarkTable([hashtable] $Settings, [string] $Folder, [string] $Work, [switch] $Current, [switch] $CheckOnly) {
    if ($Settings.accessMode -ne 'workstation') { return }
    $table = $Settings.workstations
    if (!(Test-Path -LiteralPath $table)) {
        if ($Current -or $Settings.certificateMode -ne 'auto' -or $table -ne (Join-Path $Folder 'workstations.json')) {
            throw "Подготовьте таблицу рабочих мест $table."
        }
        if ($CheckOnly) {
            $table = Join-Path $Work 'workstations.json'
            $Settings.workstations = $table
        }
        $data = [ordered]@{
            schemaVersion = 1
            rooms = @([ordered]@{
                room = 'A101'
                lesson = 'L01'
                stations = @([ordered]@{ name = 'SERVER'; local = $true })
            })
        }
        $stream = [IO.File]::Open($table, 'CreateNew', 'Write', 'None')
        try {
            $bytes = [Text.Encoding]::UTF8.GetBytes(($data | ConvertTo-Json -Depth 6))
            $stream.Write($bytes, 0, $bytes.Length)
        } finally { $stream.Dispose() }
        Write-Host "Создана таблица $table. Пока отправлять задания в общую очередь можно только с сервера (A101, SERVER, L01)."
        return
    }
    $path = Get-BundlePath $table
    if ($Settings.certificateMode -eq 'auto') {
        if ((Get-Item -LiteralPath $path -Force).Length -gt 1MB) { throw "Слишком большая таблица $path." }
        $data = [IO.File]::ReadAllText($path) | ConvertFrom-Json
        foreach ($room in $data.rooms) {
            foreach ($station in $room.stations) {
                if ($station.PSObject.Properties['local'] -and $station.local -is [bool] -and $station.local) { return }
            }
        }
        Write-Host "В $path нет записи local:true. Начиная с версии 1.4 JobServer выделяет серверу место в первой аудитории для отправки заданий в общую очередь. Файл остаётся без изменений."
    }
}

function Export-ClarkTrust([string] $Root, [string] $Folder) {
    $file = Get-BundlePath (Join-Path $Root 'web/appsettings.json')
    $config = [IO.File]::ReadAllText($file) | ConvertFrom-Json
    if (!$config.PSObject.Properties['Caddy'] -or !$config.Caddy.PSObject.Properties['CertificateMode'] -or
        $config.Caddy.CertificateMode -ne 'auto') { return }

    $pin = Get-BundlePath (Join-Path $Root '.clark-root.sha256')
    $expected = [IO.File]::ReadAllText($pin).Trim()
    if ($expected -notmatch '\A[0-9a-f]{64}\z') { throw "Проверьте отпечаток в $pin." }
    $folder = Get-BundlePath $Folder -Directory
    foreach ($name in 'CLARK-RootCA.cer','Install-ClarkTrust.ps1') {
        $source = Get-BundlePath (Join-Path $Root $name)
        $target = Join-Path $folder $name
        $temp = Join-Path $folder ([guid]::NewGuid().ToString('N') + '.tmp')
        [IO.File]::Copy($source, $temp)
        try {
            if ($name -eq 'CLARK-RootCA.cer' -and (Get-FileHash -LiteralPath $temp -Algorithm SHA256).Hash -ne $expected) {
                throw 'Отпечаток копии CLARK-RootCA.cer не совпадает с закреплённым на сервере.'
            }
            if (Test-Path -LiteralPath $target) {
                [void] (Get-BundlePath $target)
                [IO.File]::Replace($temp, $target, [System.Management.Automation.Language.NullString]::Value)
            } else { [IO.File]::Move($temp, $target) }
        } finally { [IO.File]::Delete($temp) }
    }
    Write-Host 'Если выше выведена ссылка для клиентов, передайте её целиком по независимому доверенному каналу.'
    Write-Host 'На учебном ПК откройте ссылку или вставьте её в автономный мастер на этапе 7. Мастер проверит SHA-256 перед сохранением.'
    Write-Host "Для ручного переноса возьмите CLARK-RootCA.cer из $folder. Сверьте SHA-256 с сервером."
    Write-Host 'Для профиля браузера импортируйте проверенный сертификат. Для всех пользователей Windows скопируйте рядом Install-ClarkTrust.ps1 и выполните от администратора:'
    Write-Host ".\Install-ClarkTrust.ps1 -Sha256 $expected"
}

function Get-ClarkServerVolume([string] $Folder, [string] $ServerDrive) {
    if ($ServerDrive) {
        if ($Folder -ne (Get-ClarkUpdateFolder $ServerDrive)) {
            throw 'Параметр -ServerDrive предназначен для служебной копии Планировщика.'
        }
        Assert-ClarkScriptAccess $Folder -Directory
        Assert-ClarkScriptAccess (Join-Path $Folder 'Install-ClarkServer.ps1')
        return $ServerDrive.ToUpperInvariant() + ':\'
    }
    if ((Split-Path -Leaf $Folder) -match '^CLARK-Updates-([A-Z])$' -and
        $Folder -eq (Get-ClarkUpdateFolder $Matches[1])) {
        throw 'Для ручного запуска используйте Install-ClarkServer.ps1 из папки установки.'
    }
    return [IO.Path]::GetPathRoot($Folder)
}

function Invoke-ClarkSetup {
    param([string] $Folder, [switch] $Offline, [switch] $NonInteractive, [switch] $CheckOnly,
          [switch] $Repair, [switch] $ApplyConfig, [switch] $SelectNetwork, [string] $ServerDrive)

    if ($SelectNetwork -and $NonInteractive) { throw 'Для выбора сети запустите -SelectNetwork без -NonInteractive.' }
    if ($PSVersionTable.PSEdition -ne 'Desktop' -or ![Environment]::Is64BitProcess) {
        throw 'Требуется Windows PowerShell 5.1 x64.'
    }
    $folder = Get-BundlePath $Folder -Directory
    $volume = Get-ClarkServerVolume $folder $ServerDrive
    if ($volume -notmatch '^[A-Za-z]:\\$' -or $folder -eq $volume) {
        throw 'Поместите установщик в отдельную папку на локальном диске с clark.app.'
    }
    $drive = $volume.Substring(0,1).ToUpperInvariant()
    $disk = [IO.DriveInfo]::new($volume)
    if (!$disk.IsReady -or $disk.DriveType -ne 'Fixed' -or $disk.DriveFormat -ne 'NTFS') {
        throw 'Для установки требуется локальный стационарный диск NTFS.'
    }
    $root = Join-Path $volume 'CLARK-Server'
    $current = (Test-Path -LiteralPath (Join-Path $root 'web/appsettings.json')) -or
               (Test-Path -LiteralPath (Join-Path $root '.clark-install.json'))
    # При переходе со старого установщика возможен однократный запуск
    # новой копии из прежней maintenance на диске сервера.
    $maintenance = $ServerDrive -or ($folder -eq (Join-Path $root 'maintenance'))
    if ($maintenance) {
        if ($SelectNetwork) { throw 'Для выбора сети запустите установщик из папки администратора.' }
        if (!$current -or $ApplyConfig) { throw 'По расписанию разрешено только обновление действующей установки.' }
        $NonInteractive = $true
    } elseif ($folder -eq $root -or $folder.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Запускайте установку из отдельного каталога, например D:\ClarkServerInstall.'
    }

    Write-Host '[1/4] Проверка параметров установки.'
    $settings = $null
    if (!$current -or $ApplyConfig) {
        $settings = Resolve-ClarkSettings $folder -NonInteractive:$NonInteractive -CheckOnly:$CheckOnly -Current:$current
        Write-Host "Сервер https://$($settings.dnsName), доступ $($settings.accessMode), HTTPS $($settings.certificateMode)."
    } else {
        Write-Host 'Сохраняются действующие параметры сервера.'
    }
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $work = Join-Path $volume ('ci-' + [guid]::NewGuid().ToString('N').Substring(0,12))
    New-PrivateFolder $work
    try {
        if ($settings) { Initialize-ClarkTable $settings $folder $work -Current:$current -CheckOnly:$CheckOnly }
        Write-Host '[2/4] Получение и проверка комплекта.'
        $digest = Get-ClarkPackage $work $folder -Offline:$Offline -NonInteractive:$NonInteractive
        Write-Host '[3/4] Распаковка и чтение версий.'
        $bundle = Join-Path $work 'src'
        Expand-ClarkArchive (Join-Path $work 'CLARK-Server.zip') $bundle
        $manifest = Get-BundlePath (Join-Path $bundle 'server-bundle.json')
        $meta = [IO.File]::ReadAllText($manifest) | ConvertFrom-Json
        if ($meta.tag -cne 'server-current' -or $meta.platform -cne 'win-x64' -or
            $meta.commit -cnotmatch '\A[0-9a-f]{40}\z') {
            throw 'Ожидается комплект server-current для Windows x64.'
        }
        Write-Host "CLARK Server $($meta.jobServer), Editor $($meta.editor.version), Viewer $($meta.viewer.version). SHA-256 $digest"
        if (!$Offline -and !$CheckOnly) {
            try { Save-ClarkPackage $work $folder }
            catch { Write-Warning "Локальный архив не сохранён. $($_.Exception.Message)" }
        }
        $options = @{
            Drive = $drive
            Bundle = $bundle
            Settings = $settings
            Sha256 = $digest
            UseCurrent = $current -and !$ApplyConfig
            CheckOnly = $CheckOnly
            ApplyConfig = $ApplyConfig
            Repair = $Repair
            NonInteractive = $NonInteractive
            SelectNetwork = $SelectNetwork
        }
        if ($CheckOnly) { Write-Host '[4/4] Проверка без установки.' }
        else { Write-Host '[4/4] Проверка компонентов и установка сервера.' }
        $result = Invoke-ClarkBundle @options
        if ($result -contains 'Deferred') { return 'Deferred' }
        if (!$CheckOnly) {
            foreach ($product in 'GUI','Server') {
                try { Set-ClarkSchedule $drive $bundle $settings $product }
                catch { Write-Warning "Проверьте расписание CLARK $product. $($_.Exception.Message)" }
            }
        }
        if (!$CheckOnly -and !$maintenance -and (($settings -and $settings.certificateMode -eq 'auto') -or
            (!$settings -and [IO.File]::Exists((Join-Path $root '.clark-root.sha256'))))) {
            Export-ClarkTrust $root $folder
        }
    } finally {
        if ([IO.Directory]::Exists($work)) { [IO.Directory]::Delete($work, $true) }
    }
}

if ($MyInvocation.InvocationName -eq '.') { return }
if ($PSCmdlet.ParameterSetName -ne 'Automatic') {
    # Совместимость с ручной командой из уже распакованного архива.
    $settings = @{
        dnsName = $DnsName
        certificateMode = 'external'
        tlsDirectory = $TlsDirectory
        accessMode = $PSCmdlet.ParameterSetName
        workstations = $Workstations
        groups = $Groups
    }
    $current = !$ApplyConfig -and [IO.File]::Exists($Drive + ':\CLARK-Server\web\appsettings.json')
    $result = Invoke-ClarkBundle $PSScriptRoot $Drive $settings -CheckOnly:$CheckOnly -Repair:$Repair -ApplyConfig:$ApplyConfig -UseCurrent:$current -NonInteractive:$NonInteractive -SelectNetwork:$SelectNetwork
    if ($result -contains 'Deferred') { exit 3 }
    return $result
}

$journal = $false
try {
    if (!$CheckOnly) {
        try {
            $logs = Join-Path (Get-BundlePath $PSScriptRoot -Directory) 'logs'
            if (!(Test-Path -LiteralPath $logs)) { New-PrivateFolder $logs }
            Assert-ClarkScriptAccess $logs -Directory
            $log = Join-Path $logs ('install-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff') + '.log')
            [void] (Start-Transcript -Path $log -NoClobber)
            $journal = $true
        } catch { Write-Warning "Журнал недоступен. $($_.Exception.Message)" }
    }
    $result = Invoke-ClarkSetup -Folder $PSScriptRoot @PSBoundParameters
    if ($result -contains 'Deferred') { exit 3 }
} finally {
    if ($journal) { [void] (Stop-Transcript) }
}
