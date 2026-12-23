#Requires -Version 5.1
#Requires -RunAsAdministrator
<#
.SYNOPSIS
Установка и обновление CLARK для доверенного класса или домена Windows.
.DESCRIPTION
Запускать из распакованного автономного комплекта win-x64 в Windows PowerShell
5.1 x64. Нужны выпуски GUI 5.x (Editor от 5.2 для рабочих мест), Caddy и Решатель на том же диске.
Для автоматического HTTPS используйте -CertificateMode auto с -Workstations.
Для внешнего сертификата передайте цепочку и ключ в PEM. Ограничьте доступ к ключу.
Для рабочих мест передайте -Workstations с путём к таблице администратора.
Для домена нужны -Groups и -ClientRootSha256 с отпечатком корня AD CS.
При обновлении сохраняются права каталога сервера, действующая конфигурация и очередь. Для изменения настроек
явно передайте -ApplyConfig. Параметр -Repair восстанавливает недостающие службы.
Брандмауэр настраивается для локальных подсетей IPv4 и IPv6 одного интерфейса. Для повторного выбора
запустите с -SelectNetwork. В режиме -NonInteractive установщик не задаёт вопросов.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z]$')][string] $Drive,
    [Parameter(Mandatory, ParameterSetName='Domain')][Parameter(Mandatory, ParameterSetName='Workstation')][string] $DnsName,
    [Parameter(Mandatory)][string] $CaddyExe,
    [Parameter(Mandatory, ParameterSetName='Domain')][Parameter(ParameterSetName='Workstation')][string] $TlsCertificate,
    [Parameter(Mandatory, ParameterSetName='Domain')][Parameter(ParameterSetName='Workstation')][string] $TlsKey,
    [Parameter(Mandatory, ParameterSetName='Domain')][ValidatePattern('^[a-fA-F0-9]{64}$')][string] $ClientRootSha256,
    [Parameter(Mandatory, ParameterSetName='Domain')][hashtable] $Groups,
    [Parameter(Mandatory, ParameterSetName='Workstation')][string] $Workstations,
    [Parameter(Mandatory)][string] $EditorDist,
    [Parameter(Mandatory)][string] $ViewerDist,
    [Parameter(Mandatory, ParameterSetName='Current')][switch] $UseCurrent,
    [ValidateSet('auto','external')][string] $CertificateMode = 'external',
    [switch] $Repair,
    [switch] $CheckOnly,
    [switch] $ApplyConfig,
    [switch] $NonInteractive,
    [switch] $SelectNetwork,
    [ValidatePattern('^[a-fA-F0-9]{64}$')][string] $BundleSha256
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSEdition -ne 'Desktop' -or -not [Environment]::Is64BitProcess) {
    throw 'Требуется Windows PowerShell 5.1 x64.'
}

$byStation = $PSCmdlet.ParameterSetName -eq 'Workstation'
# Earlier maintenance scripts do not pass the mode to the bundle.
if (![Environment]::UserInteractive -or [Security.Principal.WindowsIdentity]::GetCurrent().IsSystem -or
    [Environment]::GetCommandLineArgs() -contains '-NonInteractive' -or
    (Get-PSCallStack | Where-Object {
        $_.Command -eq 'Invoke-ClarkSetup' -and $_.InvocationInfo.BoundParameters -and $_.InvocationInfo.BoundParameters['NonInteractive']
    })) {
    $NonInteractive = $true
}
if ($NonInteractive -and $SelectNetwork) { throw 'Для выбора сети запустите -SelectNetwork без -NonInteractive.' }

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
    if ($byStation -and $Component -ceq 'editor' -and $gui.version -cmatch '^5\.[01]\.') {
        throw 'Для расчётов с сервера через общую очередь нужен Editor версии 5.2.0 или новее в линейке 5.x.'
    }
    $prefix = $folder.TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
    if ($base.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) -or
        ($TlsKey -and $TlsKey.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) -or
        ($byStation -and $Workstations.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase))) {
        throw 'Храните сервер, закрытый ключ и таблицу рабочих мест вне публикуемых каталогов.'
    }
    if (Get-ChildItem -LiteralPath $folder -Recurse -Force | Where-Object {
        ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        $_.Name -in @('server-install.json', 'Caddyfile', 'Caddyfile.workstation', 'Caddyfile.auto', 'Install-ClarkTrust.ps1', '.clark-root.sha256', '.clark-firewall.json', 'workstations.json', 'appsettings.json', 'web.config', '.git') -or
        $_.Extension -in @('.pem', '.key', '.pfx', '.p12', '.cer', '.crt')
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


function Read-InstallJson([string] $Path) {
    $file = Get-PlainPath $Path
    return ([IO.File]::ReadAllText($file) | ConvertFrom-Json)
}

function Assert-ServiceIdentity($Service, [string] $Name, [string] $Image) {
    if ($Service.PathName -ine $Image -or $Service.StartName -ine "NT SERVICE\$Name") {
        throw "Имя $Name занято другой службой. Проверьте путь и учётную запись."
    }
    if ($Service.State -notin 'Running','Stopped') {
        throw "Дождитесь завершения изменения состояния $Name."
    }
}

function Get-ClarkService([string] $Name) {
    $svc = Get-CimInstance -ClassName Win32_Service -Filter "Name='$Name'"
    if ($null -ne $svc) { Assert-ServiceIdentity $svc $Name $services[$Name] }
    return $svc
}

function Assert-ServerPorts($Registered) {
    # Never stop a different listener just because it uses the configured port.
    foreach ($tcp in @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue)) {
        if ($tcp.LocalPort -notin 443, 5180) { continue }
        $service = if ($tcp.LocalPort -eq 443) { 'ClarkCaddy' } else { 'ClarkJobApi' }
        $svc = $Registered[$service]
        if (!$svc -or $svc.State -ne 'Running' -or $tcp.OwningProcess -ne $svc.ProcessId) {
            throw "TCP-порт $($tcp.LocalPort) занят другим процессом."
        }
    }
}

function Test-RootPortAvailable($Registered, $Listeners) {
    $owner = $Registered['ClarkCaddy']
    foreach ($tcp in $Listeners) {
        if ($tcp.LocalPort -ne 80) { continue }
        if (!$owner -or $owner.State -ne 'Running' -or $owner.ProcessId -ne $tcp.OwningProcess) {
            return $false
        }
    }
    return $true
}

function Get-ClarkSubnet([string] $Address, [int] $PrefixLength) {
    $ip = $null
    if (![Net.IPAddress]::TryParse($Address, [ref]$ip) -or [Net.IPAddress]::IsLoopback($ip)) { return }
    $bytes = $ip.GetAddressBytes()
    if ($PrefixLength -le 0 -or $PrefixLength -ge 8 * $bytes.Length) { return }
    if ($bytes.Length -eq 4) {
        if ($bytes[0] -in 0,127 -or $bytes[0] -ge 224 -or ($bytes[0] -eq 169 -and $bytes[1] -eq 254)) { return }
    } elseif ($ip.IsIPv6Multicast -or $ip.IsIPv6LinkLocal -or $ip.IsIPv4MappedToIPv6 -or
              $ip.Equals([Net.IPAddress]::IPv6Any)) { return }
    for ($i = 0; $i -lt $bytes.Length; $i++) {
        $bits = [Math]::Min(8, [Math]::Max(0, $PrefixLength - 8 * $i))
        $bytes[$i] = [int]$bytes[$i] -band (255 -shl (8 - $bits))
    }
    return [Net.IPAddress]::new($bytes).ToString() + '/' + $PrefixLength
}

function Get-ClarkNetworks {
    $profiles = @(Get-NetConnectionProfile)
    $addresses = @(Get-NetIPAddress -AddressState Preferred)
    foreach ($nic in @(Get-NetAdapter)) {
        if ($nic.Status -ne 'Up' -or !$nic.InterfaceGuid) { continue }
        $index = $nic.ifIndex
        $matchesOnNic = @($profiles | Where-Object { $_.InterfaceIndex -eq $index })
        if ($matchesOnNic.Count -ne 1) { continue }
        $profile = $matchesOnNic[0]
        if ($profile.NetworkCategory -notin 'Private','DomainAuthenticated') { continue }
        # NetSecurity interprets InterfaceAlias as a wildcard pattern.
        $alias = [string]$nic.Name
        if (!$alias -or $alias -eq 'Any' -or [Management.Automation.WildcardPattern]::ContainsWildcardCharacters($alias)) {
            Write-Warning "Проверьте имя интерфейса «$alias». В правилах CLARK нельзя использовать шаблоны."
            continue
        }
        $id = ([guid]$nic.InterfaceGuid).ToString()
        $v4 = [ordered]@{}
        $v6 = [ordered]@{}
        $linkLocal = $false
        foreach ($ip in $addresses) {
            if ($ip.InterfaceIndex -ne $index -or $ip.SkipAsSource) { continue }
            $address = $null
            if (![Net.IPAddress]::TryParse($ip.IPAddress, [ref]$address)) { continue }
            if ($address.IsIPv6LinkLocal) {
                # fe80::/64 never identifies the classroom by itself. Bind it only
                # to the chosen adapter when that adapter actually has this prefix.
                if ($ip.PrefixLength -eq 64 -and
                    [BitConverter]::ToString($address.GetAddressBytes(),0,8) -eq 'FE-80-00-00-00-00-00-00') {
                    $linkLocal = $true
                }
                continue
            }
            $subnet = Get-ClarkSubnet $ip.IPAddress $ip.PrefixLength
            if (!$subnet) { continue }
            if ($address.AddressFamily -eq [Net.Sockets.AddressFamily]::InterNetwork) { $v4[$subnet] = $ip.IPAddress }
            else { $v6[$subnet] = $ip.IPAddress }
        }
        # One option per pair. A second subnet in either family remains a distinct choice.
        if (!$v4.Count) { $v4[''] = '' }
        if (!$v6.Count) { $v6[''] = '' }
        foreach ($four in $v4.Keys) {
            foreach ($six in $v6.Keys) {
                if (!$four -and !$six) { continue }
                [pscustomobject]@{
                    Id = $id; Alias = $alias; Network = [string]$profile.Name
                    Physical = [bool]$nic.HardwareInterface; Profile = [string]$profile.NetworkCategory
                    Address = (@($v4[$four],$v6[$six]) -ne '') -join ', '
                    Subnet = if ($four) { $four } else { $six }
                    OtherSubnet = if ($four) { $six } else { '' }
                    LinkLocal = $linkLocal
                }
            }
        }
    }
}

function Get-ClarkRuleSubnets($Network) {
    $Network.Subnet
    if ($Network.PSObject.Properties['OtherSubnet'] -and $Network.OtherSubnet) { $Network.OtherSubnet }
    if ($Network.PSObject.Properties['LinkLocal'] -and $Network.LinkLocal) { 'fe80::/64' }
}

function Select-ClarkNetwork($Candidates, $Saved, [switch] $NonInteractive, [switch] $SelectNetwork, [switch] $CheckOnly) {
    if (!$SelectNetwork -and $Saved -and $Saved.PSObject.Properties['Skip'] -and $Saved.Skip -eq $true) {
        return $Saved
    }
    if (!$Candidates.Count) {
        Write-Warning 'Нет подходящей подсети. Проверьте подключение и профиль Windows (Частная или Доменная сеть).'
        return
    }
    if (!$SelectNetwork) {
        if ($Saved) {
            # A legacy choice can name either family. Only adopt its companion when
            # unique on the same adapter. Once paired, require the same pair on updates.
            $matchesSaved = @(foreach ($item in $Candidates) {
                if ($item.Id -ne $Saved.Id -or $item.Network -cne $Saved.Network) { continue }
                $other = if ($item.PSObject.Properties['OtherSubnet']) { $item.OtherSubnet } else { '' }
                if ($Saved.PSObject.Properties['OtherSubnet']) {
                    if ($item.Subnet -eq $Saved.Subnet -and $other -eq $Saved.OtherSubnet) { $item }
                } elseif ($item.Subnet -eq $Saved.Subnet -or ($other -and $other -eq $Saved.Subnet)) {
                    $item
                }
            })
            if ($matchesSaved.Count -eq 1) { return $matchesSaved[0] }
            Write-Warning 'Сохранённая сеть класса недоступна, подсети изменились или требуется уточнить выбор.'
        } elseif ($Candidates.Count -eq 1 -and $Candidates[0].Physical) {
            return $Candidates[0]
        }
    }
    Write-Host 'Выберите интерфейс и подсети учебных ПК для брандмауэра Windows.'
    for ($i = 0; $i -lt $Candidates.Count; $i++) {
        $c = $Candidates[$i]
        $kind = if ($c.Physical) { '' } else { ', виртуальный' }
        Write-Host "[$($i + 1)] $($c.Alias)$kind · $($c.Network) ($($c.Profile)) · IP $($c.Address) · подсети $((Get-ClarkRuleSubnets $c) -join ', ')"
    }
    if ($NonInteractive -or $CheckOnly) {
        Write-Warning 'Сеть не выбрана. Запустите Install-ClarkServer.ps1 -SelectNetwork в интерактивном режиме.'
        return
    }
    Write-Host '[0] Пропустить автоматическую настройку и убрать ранее созданные правила CLARK.'
    do {
        $answer = Read-Host 'Введите номер'
        if ($null -eq $answer) { throw 'Не удалось прочитать номер интерфейса.' }
        $choice = 0
    } until ([int]::TryParse($answer, [ref]$choice) -and $choice -ge 0 -and $choice -le $Candidates.Count)
    if (!$choice) { return [pscustomobject]@{Skip=$true} }
    return $Candidates[$choice - 1]
}

function Save-ClarkNetwork([string] $Path, $Choice) {
    # Persist only the identity. Never read a firewall filter or executable path from disk.
    $data = if ($Choice.PSObject.Properties['Skip']) { @{Skip=$true} }
            else { [ordered]@{Id=$Choice.Id; Network=$Choice.Network; Subnet=$Choice.Subnet} }
    if ($Choice.PSObject.Properties['OtherSubnet'] -and $Choice.OtherSubnet) {
        $data['OtherSubnet'] = $Choice.OtherSubnet
    }
    $json = $data | ConvertTo-Json
    $existing = Test-Path -LiteralPath $Path
    if ($existing -and [IO.File]::ReadAllText((Get-PlainPath $Path)) -ceq $json) { return }
    $temp = $Path + '.' + [guid]::NewGuid().ToString('N') + '.tmp'
    try {
        [IO.File]::WriteAllText($temp, $json, [Text.UTF8Encoding]::new($false))
        if ($existing) {
            [IO.File]::Replace($temp, $Path, [Management.Automation.Language.NullString]::Value)
        } else { [IO.File]::Move($temp, $Path) }
    } finally { [IO.File]::Delete($temp) }
}

function Set-ClarkFirewallRules([string] $Program, $Network, [bool] $ServeRoot, [switch] $CheckOnly) {
    $group = 'CLARK Server'
    $ports = [ordered]@{'CLARK-HTTPS'=443; 'CLARK-RootCA'=80}
    $local = @(Get-NetFirewallRule -PolicyStore PersistentStore | Where-Object { $ports.Contains($_.Name) })
    foreach ($name in $ports.Keys) {
        $port = $ports[$name]
        $rule = $local | Where-Object { $_.Name -eq $name }
        if ($rule -and $rule.Group -ne $group) {
            Write-Warning "Правило $name принадлежит другой группе. Оно оставлено без изменений. Проверьте TCP $port в wf.msc."
            continue
        }
        try {
            if (!$Network -or ($port -eq 80 -and !$ServeRoot)) {
                if ($rule) {
                    if ($CheckOnly) { Write-Host "Брандмауэр Windows. При установке будет удалено правило $name." }
                    else {
                        Remove-NetFirewallRule -Name $name -PolicyStore PersistentStore
                        Write-Host "Брандмауэр Windows. Удалено правило $name."
                    }
                }
                continue
            }
            $subnets = [string[]]@(Get-ClarkRuleSubnets $Network)
            $params = @{
                Name=$name; PolicyStore='PersistentStore'; Enabled='True'; Direction='Inbound'
                Profile=@('Domain','Private'); Action='Allow'; Protocol='TCP'; LocalPort=$port
                Program=$Program; InterfaceAlias=$Network.Alias
                LocalAddress=$subnets; RemoteAddress=$subnets
            }
            if ($CheckOnly) {
                $action = if ($rule) { 'проверка и обновление' } else { 'создание' }
                Write-Host "Брандмауэр Windows. Планируется $action правила $name для TCP $port."
                continue
            }
            if ($rule) { Set-NetFirewallRule @params | Out-Null }
            else { New-NetFirewallRule @params -DisplayName $name -Group $group | Out-Null }
            Write-Host "Брандмауэр Windows. Правило $name настроено для TCP $port."
        } catch {
            Write-Warning "Не удалось настроить $name. Проверьте действующие правила в wf.msc. $($_.Exception.Message)"
        }
    }
}

function Test-ClarkWebPort($Filter) {
    if ($Filter.Protocol -notin 'TCP','6','Any','256') { return $false }
    foreach ($port in $Filter.LocalPort) {
        if ($port -in 'Any','80','443') { return $true }
        if ($port -match '^(\d+)-(\d+)$') {
            $lower = [int]$Matches[1]
            $upper = [int]$Matches[2]
            if (($lower -le 80 -and $upper -ge 80) -or ($lower -le 443 -and $upper -ge 443)) { return $true }
        }
    }
    return $false
}

function Show-ClarkFirewallPolicy([string] $Program, $Network, [bool] $ServeRoot, [switch] $CheckOnly) {
    foreach ($profile in @(Get-NetFirewallProfile -PolicyStore ActiveStore)) {
        if ([string]$profile.Enabled -eq 'False' -or [string]$profile.DefaultInboundAction -eq 'Allow') {
            Write-Warning "Профиль $($profile.Name) допускает более широкий доступ. Проверьте брандмауэр Windows."
        }
        if ($profile.Name -in 'Private','Domain' -and
            ([string]$profile.AllowLocalFirewallRules -eq 'False' -or [string]$profile.AllowInboundRules -eq 'False')) {
            Write-Warning "Политика профиля $($profile.Name) ограничивает применение локальных правил. Обратитесь к администратору сети."
        }
    }
    $active = @(Get-NetFirewallRule -PolicyStore ActiveStore -TracePolicyStore -Direction Inbound -Action Allow -Enabled True)
    $managed = @($active | Where-Object {
        $_.Name -in 'CLARK-HTTPS','CLARK-RootCA' -and $_.Group -eq 'CLARK Server' -and $_.PolicyStoreSourceType -eq 'Local'
    })
    if ($Network -and !$CheckOnly) {
        foreach ($name in 'CLARK-HTTPS','CLARK-RootCA') {
            if ($name -eq 'CLARK-RootCA' -and !$ServeRoot) { continue }
            if (!($managed | Where-Object { $_.Name -eq $name })) {
                Write-Warning "Правило $name не найдено среди действующих локальных разрешений. Проверьте доменную политику."
            }
        }
    }
    # Other local rules and GPO can allow traffic beyond our scope. Never change them.
    foreach ($rule in $active) {
        if ($rule -in $managed) { continue }
        $portFilter = $rule | Get-NetFirewallPortFilter
        if (!(Test-ClarkWebPort $portFilter)) { continue }
        $app = $rule | Get-NetFirewallApplicationFilter
        if ([Environment]::ExpandEnvironmentVariables([string]$app.Program) -notin 'Any',$Program) { continue }
        if ($app.PSObject.Properties['Package'] -and $app.Package -and $app.Package -ne 'Any') { continue }
        $service = $rule | Get-NetFirewallServiceFilter
        if ($service.Service -notin 'Any','ClarkCaddy') { continue }
        $addresses = $rule | Get-NetFirewallAddressFilter
        $interfaces = $rule | Get-NetFirewallInterfaceFilter
        if (!$Network -or @($addresses.RemoteAddress | Where-Object { $_ -notin @(Get-ClarkRuleSubnets $Network) }).Count -gt 0 -or
            ($interfaces.InterfaceAlias -join ',') -ne $Network.Alias -or [string]$rule.Profile -match 'Any|Public') {
            Write-Warning "Стороннее правило «$($rule.DisplayName)» ($($rule.Name), порт $($portFilter.LocalPort)) может разрешать доступ шире сети класса. Проверьте его в wf.msc."
        }
    }
}

function Sync-ClarkFirewall([string] $Root, [string] $ServerName, [bool] $ServeRoot,
                            [switch] $NonInteractive, [switch] $SelectNetwork, [switch] $CheckOnly) {
    $path = Join-Path $Root '.clark-firewall.json'
    $program = Join-Path $Root 'caddy\caddy.exe'
    $network = $null
    try {
        $saved = $null
        if ($ServerName -ine 'localhost') {
            if (!$SelectNetwork -and (Test-Path -LiteralPath $path)) {
                $saved = Read-InstallJson $path
                if (!$saved -or $saved -isnot [pscustomobject]) { throw "Некорректный файл $path." }
            }
            $candidates = @(Get-ClarkNetworks)
            $choice = Select-ClarkNetwork $candidates $saved -NonInteractive:$NonInteractive -SelectNetwork:$SelectNetwork -CheckOnly:$CheckOnly
            if ($choice) {
                if ($choice.PSObject.Properties['Skip']) {
                    Write-Host 'Автоматическая настройка пропущена. Для выбора сети запустите установщик с -SelectNetwork.'
                } else {
                    $network = $choice
                    Write-Host "Брандмауэр Windows. Интерфейс $($network.Alias), IP $($network.Address), подсети $((Get-ClarkRuleSubnets $network) -join ', '), профиль $($network.Profile)."
                }
                if (!$CheckOnly) { Save-ClarkNetwork $path $choice }
            }
        } else { Write-Host 'Для localhost входящие правила CLARK не нужны.' }
        Set-ClarkFirewallRules $program $network $ServeRoot -CheckOnly:$CheckOnly
    } catch {
        Write-Warning "Автоматическая настройка брандмауэра не завершена. Проверьте правила в wf.msc и повторите с -SelectNetwork. $($_.Exception.Message)"
    }
    try { Show-ClarkFirewallPolicy $program $network $ServeRoot -CheckOnly:$CheckOnly }
    catch { Write-Warning "Не удалось проверить все действующие правила брандмауэра. $($_.Exception.Message)" }
}

function Test-QueueIdle([string] $Exe, [string] $Database) {
    $file = Get-PlainPath $Database
    & $Exe --check-idle $file | Out-Host
    switch ($LASTEXITCODE) {
        0 { return $true }
        3 { return $false }
        default { throw 'Проверка общей очереди не выполнена. Действующий сервер сохранён.' }
    }
}

function Stop-ClarkService([string] $Name) {
    $svc = Get-ClarkService $Name
    if ($svc -and $svc.State -ne 'Stopped') {
        Stop-Service -Name $Name -ErrorAction Stop
        (Get-Service -Name $Name).WaitForStatus('Stopped', [TimeSpan]::FromSeconds(60))
    }
}

function Start-ClarkService([string] $Name) {
    $svc = Get-ClarkService $Name
    if (!$svc) { throw "Служба $Name отсутствует." }
    if ($svc.State -ne 'Running') {
        Start-Service -Name $Name -ErrorAction Stop
        (Get-Service -Name $Name).WaitForStatus('Running', [TimeSpan]::FromSeconds(45))
    }
}

function Suspend-ClarkServer([string] $Exe, [string] $Database) {
    # The first check avoids any interruption on a busy server. The second runs
    # after the HTTP host has finished accepting submissions, before stopping the worker.
    if (!(Test-QueueIdle $Exe $Database)) { return $false }
    Stop-ClarkService 'ClarkJobApi'
    if (!(Test-QueueIdle $Exe $Database)) { return $false }
    Stop-ClarkService 'ClarkJobWorker'
    Stop-ClarkService 'ClarkCaddy'
    return $true
}

function Get-GuiSource([string] $Incoming, [string] $Live, [string] $Component) {
    $file = Join-Path $Live 'clark-gui.json'
    if (!(Test-Path -LiteralPath $file)) { return $Incoming }
    $installed = Read-InstallJson $file
    $next = Read-InstallJson (Join-Path $Incoming 'clark-gui.json')
    if ($installed.component -cne $Component -or $installed.version -notmatch '\A5\.\d+\.\d+\z') {
        throw "Недопустимый манифест $file."
    }
    if ([version]$installed.version -gt [version]$next.version) {
        Write-Host "Сохраняется $Component $($installed.version)."
        return Get-GuiFolder $Live $Component
    }
    return $Incoming
}

function Move-InstallPart([string] $Source, [string] $Target) {
    if ([IO.Directory]::Exists($Source)) { [IO.Directory]::Move($Source, $Target) }
    else { [IO.File]::Move($Source, $Target) }
}

function Switch-ServerFiles($Root, $Next, $Backup, $Parts, $Journal) {
    foreach ($part in $Parts) {
        $current = Join-Path $Root $part
        $old = Join-Path $Backup $part
        $new = Join-Path $Next $part
        if (Test-Path -LiteralPath $current) {
            Move-InstallPart $current $old
            $Journal.Push(@{ Source=$old; Target=$current })
        }
        Move-InstallPart $new $current
        $Journal.Push(@{ Source=$current; Target=$new })
    }
}

function Restore-ServerFiles($Journal) {
    while ($Journal.Count -gt 0) {
        $entry = $Journal.Peek()
        Move-InstallPart $entry.Source $entry.Target
        [void] $Journal.Pop()
    }
}

# Only called for directories created by this invocation, under gui-update.lock.
# Inspect each level before descending. Never traverse a junction or remove an
# unexpected top-level entry, even if the previous tree came from an older setup.
function Remove-UpgradeTree([string] $Folder, [string[]] $Parts) {
    try {
        $root = [IO.DirectoryInfo]::new((Get-PlainPath $Folder -Directory))
        $site = Join-Path $root.FullName 'www'
        $todo = [Collections.Stack]::new()
        $checked = [Collections.Stack]::new()
        $todo.Push($root)
        while ($todo.Count) {
            $item = $todo.Pop()
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
                throw "Обнаружена ссылка: $($item.FullName)"
            }
            $checked.Push($item)
            if ($item -isnot [IO.DirectoryInfo]) { continue }
            foreach ($child in $item.GetFileSystemInfos()) {
                if (($item -eq $root -and $child.Name -notin $Parts) -or
                    ($item.FullName -eq $site -and $child.Name -notin 'clark-editor','clark-viewer')) {
                    throw "Посторонний объект: $($child.FullName)"
                }
                $todo.Push($child)
            }
        }
        while ($checked.Count) { $checked.Pop().Delete() }
    } catch {
        Write-Warning "Не удалось удалить временный каталог $Folder. $($_.Exception.Message)"
    }
}

# Only the service executes this local script. Read and parse the launcher without
# invoking it, creating a task, or depending on the installing user's profile.
function New-WorkerPowerShellProbe([string] $Folder) {
    $script = @'
param([string] $LauncherPath)
$ErrorActionPreference = 'Stop'
$errors = $null
[void] [System.Management.Automation.Language.Parser]::ParseFile($LauncherPath, [ref]$null, [ref]$errors)
if ($errors) { throw ($errors | Out-String) }
[Console]::WriteLine("PowerShell $(Get-ExecutionPolicy), launcher parsed: $LauncherPath")
'@
    [IO.File]::WriteAllText((Join-Path $Folder 'Test-ClarkPowerShell.ps1'), $script, [Text.Encoding]::ASCII)
}

function Get-WorkerPowerShellResult([string] $Path, [int] $WorkerId) {
    try {
        $file = Get-PlainPath $Path
        if ((Get-Item -LiteralPath $file).Length -gt 65536) { return }
        $last = [IO.File]::ReadAllLines($file)[-1]
        if ($last -cmatch "^CLARK $WorkerId (-?[0-9]+)$") { return [int] $Matches[1] }
    } catch { return }
}

function Confirm-ClarkServer([string] $SiteName) {
    # Check the expected Windows services and the public path through TLS and
    # Caddy. Never send the proxy secret to a health-check address.
    if ($autoTls) { $SiteName = 'localhost' }
    $lastFailure = ''
    for ($i = 0; $i -lt 12; $i++) {
        try {
            foreach ($name in $services.Keys) {
                $svc = Get-ClarkService $name
                if (!$svc -or $svc.State -ne 'Running') { throw "$name не запущена." }
                if ($name -eq 'ClarkJobWorker') { $workerId = $svc.ProcessId; continue }
                $port = if ($name -eq 'ClarkCaddy') { 443 } else { 5180 }
                if (!(Get-NetTCPConnection -State Listen -LocalPort $port -OwningProcess $svc.ProcessId -ErrorAction Stop)) {
                    throw "Служба $name не слушает порт $port."
                }
            }
            $req = [Net.HttpWebRequest]::Create("https://$SiteName/api/capabilities")
            $req.Proxy = $null
            $req.AllowAutoRedirect = $false
            $req.Timeout = 5000
            $req.ReadWriteTimeout = 5000
            $res = $req.GetResponse()
            try {
                if ($res.StatusCode -ne [Net.HttpStatusCode]::OK) { throw 'Ожидается ответ HTTP 200.' }
                $reader = [IO.StreamReader]::new($res.GetResponseStream())
                try { $caps = $reader.ReadToEnd() | ConvertFrom-Json } finally { $reader.Dispose() }
            } finally { $res.Dispose() }
            $mode = if ($byStation) { 'workstation' } else { 'domain' }
            if ($caps.deployment -cne 'lan' -or $caps.accessMode -cne $mode -or
                ($caps.serverCalculationEnabled -and (!$caps.queueAvailable -or !$caps.solverAvailable))) {
                throw 'Сервер не подтвердил готовность очереди.'
            }
            if ($caps.serverCalculationEnabled) {
                # A previous heartbeat can still be fresh just after an upgrade.
                $log = Join-Path $jobs 'worker-powershell.log'
                $code = Get-WorkerPowerShellResult $log $workerId
                if ($null -eq $code -and $i -lt 11) { Start-Sleep -Seconds 1; continue }
                if ($null -eq $code) {
                    Write-Warning 'Нет результата проверки PowerShell от текущей службы ClarkJobWorker. Проверьте журнал приложений Windows.'
                } elseif ($code -ne 0) {
                    Write-Warning "ClarkJobWorker не прошла проверку PowerShell (код $code). Проверьте политику запуска и доступ к сценарию Решателя. Журнал $log"
                } else {
                    Write-Host 'ClarkJobWorker выполнила проверочный сценарий PowerShell и прочитала сценарий Решателя.'
                }
            }
            return
        } catch { $lastFailure = $_.Exception.Message }
        Start-Sleep -Seconds 1
    }
    throw "Сервер не прошёл проверку HTTPS и служб. $lastFailure"
}

function Initialize-ServerRoot([string] $Path) {
    # Администратор мог заранее создать каталог со своими правилами наследования.
    if (Test-Path -LiteralPath $Path) {
        [void] (Get-PlainPath $Path -Directory)
        if (Get-ChildItem -LiteralPath $Path -Force | Select-Object -First 1) { throw "Каталог $Path уже занят." }
        return
    }
    $acl = [Security.AccessControl.DirectorySecurity]::new()
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($id in 'S-1-5-18', 'S-1-5-32-544') {
        Add-DirectoryRule $acl ([Security.Principal.SecurityIdentifier]::new($id)) 'FullControl'
    }
    [void] [IO.Directory]::CreateDirectory($Path, $acl)
    [void] (Get-PlainPath $Path -Directory)
}

function Test-NewAuthority([string] $Root, [bool] $PreviouslyAuto, $Previous) {
    $hasPki = Test-Path -LiteralPath (Join-Path $Root 'pki')
    $hasPin = Test-Path -LiteralPath (Join-Path $Root '.clark-root.sha256')
    if ($hasPki -and $hasPin) { return $false }
    if ($hasPki -or $hasPin -or $PreviouslyAuto -or (Test-Path -LiteralPath (Join-Path $Root 'CLARK-RootCA.cer')) -or
        ($Previous -and $Previous.PSObject.Properties['rootSha256'])) {
        throw 'Хранилище pki или отпечаток утрачены. Восстановите их из защищённой копии. Новый корень не создавался.'
    }
    return $true
}

function Read-Authority([string] $Root) {
    $folder = Join-Path $Root 'pki/pki/authorities/local'
    $key = Get-PlainPath (Join-Path $folder 'root.key')
    if ((Get-Item -LiteralPath $key -Force).Length -lt 1) { throw 'Не найден закрытый ключ корневого центра CLARK.' }
    return Read-ClarkRootCertificate -Path (Get-PlainPath (Join-Path $folder 'root.crt'))
}

function Get-AuthorityPin([string] $Root) {
    $file = Get-PlainPath (Join-Path $Root '.clark-root.sha256')
    $pin = [IO.File]::ReadAllText($file).Trim()
    $certificate = Read-Authority $Root
    try { Assert-ClarkRootHash $certificate $pin }
    finally { $certificate.Dispose() }
    return $pin
}

function Export-Authority([string] $Next) {
    $location = if ($freshCa) { $Next } else { $base }
    $certificate = Read-Authority $location
    try {
        if ($freshCa) {
            $pin = Get-ClarkRootSha256 $certificate
            [IO.File]::WriteAllText((Join-Path $Next '.clark-root.sha256'), $pin, $utf8)
        } else { Assert-ClarkRootHash $certificate $priorPin }
        [IO.File]::WriteAllBytes((Join-Path $Next 'CLARK-RootCA.cer'), $certificate.RawData)
        # The public download directory follows the atomic caddy switch and its
        # read-only service ACL. GUI-only updates replace www independently.
        $public = [IO.Directory]::CreateDirectory((Join-Path $Next 'caddy/trust'))
        [IO.File]::WriteAllBytes((Join-Path $public.FullName 'CLARK-RootCA.cer'), $certificate.RawData)
    } finally { $certificate.Dispose() }
    Copy-Item -LiteralPath $trustScript -Destination $Next
}

function Get-RootLink([string] $ServerName, [string] $Pin, [int] $Port = 80) {
    # Test the local service, including Host filtering and the exact DER bytes.
    # Never resolve the classroom name through a proxy or follow a redirect.
    $request = [Net.HttpWebRequest]::Create("http://127.0.0.1:$Port/CLARK-RootCA.cer")
    $request.Host = $ServerName
    $request.Proxy = $null
    $request.AllowAutoRedirect = $false
    $request.Timeout = 5000
    $request.ReadWriteTimeout = 5000
    $response = $request.GetResponse()
    try {
        if ($response.StatusCode -ne [Net.HttpStatusCode]::OK -or
            $response.ContentLength -le 0 -or $response.ContentLength -gt 128KB -or
            (Get-FileHash -InputStream ($response.GetResponseStream()) -Algorithm SHA256).Hash -ine $Pin) {
            throw 'Проверьте доступность и отпечаток открытого сертификата CLARK.'
        }
    } finally { $response.Dispose() }
    return "https://y26084670-blip.github.io/clark-editor/ClarkServerInstall.html#trust=$ServerName&sha256=$Pin"
}

function Get-VerifiedRootLink([string] $ServerName, [string] $Pin) {
    try {
        $svc = Get-ClarkService 'ClarkCaddy'
        if (!(Get-NetTCPConnection -State Listen -LocalPort 80 -OwningProcess $svc.ProcessId -ErrorAction Stop)) {
            throw 'TCP 80'
        }
        return Get-RootLink $ServerName $Pin
    } catch {
        Write-Warning 'Выдача сертификата на TCP 80 не прошла проверку. Используйте ручной способ.'
        return
    }
}

function Install-ServerTrust([string] $Root, [string] $Expected) {
    $pin = Get-AuthorityPin $Root
    if ($Expected -and $Expected -ine $pin) { throw 'Во время установки изменился отпечаток корня CLARK.' }
    $export = Get-PlainPath (Join-Path $Root 'CLARK-RootCA.cer')
    $certificate = Read-ClarkRootCertificate -Path $export
    try {
        $added = Install-ClarkRootTrust -Certificate $certificate -Sha256 $pin
        return @{ Certificate = $certificate; Sha256 = $pin; Added = $added }
    } catch { $certificate.Dispose(); throw }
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

$database = "$jobs\queue.sqlite"
$marker = "$base\.clark-install.json"
$pending = "$base\.clark-setup-pending"
$resuming = $false
$installed = $false
if (Test-Path -LiteralPath $base) {
    [void] (Get-PlainPath $base -Directory)
    $installed = [bool](Get-ChildItem -LiteralPath $base -Force | Select-Object -First 1)
}
$registered = @{}
foreach ($name in $services.Keys) {
    $svc = Get-ClarkService $name
    if ($svc) { $registered[$name] = $svc }
}
# A failed first run can leave a lock file or a newly initialized
# database. A retry never clears that database and never adopts an unrelated tree.
if ($installed -and !$registered.Count -and (Test-Path -LiteralPath $pending)) {
    if ([IO.File]::ReadAllText((Get-PlainPath $pending)) -cne 'CLARK server setup' -or
        (Get-ChildItem -LiteralPath $base -Force | Where-Object { $_.Name -notin @('.clark-setup-pending','jobs','gui-update.lock') })) {
        throw 'Незавершённое переключение. Проверьте прежний и подготовленный комплекты.'
    }
    if (Test-Path -LiteralPath $jobs) {
        [void] (Get-PlainPath $jobs -Directory)
        if (Test-Path -LiteralPath $database) {
            if (!(Test-QueueIdle "$PSScriptRoot\JobServer.exe" $database)) { return 'Deferred' }
        } elseif (Get-ChildItem -LiteralPath $jobs -Force | Select-Object -First 1) {
            throw 'В каталоге jobs обнаружены данные без базы очереди.'
        }
    }
    $installed = $false
    $resuming = $true
}
if (!$installed -and ($UseCurrent -or $registered.Count -or $Repair)) {
    throw 'Не найдена действующая установка CLARK на этом диске. Проверьте службы и каталог.'
}
Assert-ServerPorts $registered
$previous = $null
$wasAuto = $false
if ($installed) {
    foreach ($dir in $web, $worker, $caddy, $jobs) { [void] (Get-PlainPath $dir -Directory) }
    [void] (Get-PlainPath $database)
    if (Test-Path -LiteralPath $www) { [void] (Get-PlainPath $www -Directory) }
    if (Test-Path -LiteralPath $marker) { $previous = Read-InstallJson $marker }
    # The 1.0/1.1 installer did not leave a marker. Recognize it by the same
    # paths, server settings and registered service identities.
    $live = Read-InstallJson "$web\appsettings.json"
    $workerConfig = Read-InstallJson "$worker\appsettings.json"
    if ($live.JobServer.Deployment -cne 'lan' -or $workerConfig.JobServer.Deployment -cne 'lan' -or
        $live.Caddy.ProxySecret -notmatch '\A[0-9a-fA-F]{64}\z' -or (!$previous -and !$registered.Count)) {
        throw 'Каталог не распознан как сервер CLARK с Caddy.'
    }
    if ($registered.Count -ne $services.Count -and !$Repair) {
        throw 'Часть служб CLARK отсутствует. Для их восстановления укажите -Repair.'
    }
    if ($live.Caddy.PSObject.Properties['CertificateMode']) {
        if ($live.Caddy.CertificateMode -cnotin 'auto','external') { throw 'Проверьте Caddy.CertificateMode.' }
        $wasAuto = $live.Caddy.CertificateMode -ceq 'auto'
    }
    if (!$ApplyConfig) {
        $UseCurrent = $true
        if ($wasAuto) {
            $CertificateMode = 'auto'
            $DnsName = $live.AllowedHosts.Split(';')[0]
            $TlsCertificate = $TlsKey = $null
        } else {
            $CertificateMode = 'external'
            $DnsName = $live.AllowedHosts
            $TlsCertificate = "$caddy\server.pem"
            $TlsKey = "$caddy\server.key"
        }
        $byStation = $null -ne $live.Caddy.PSObject.Properties['AccessMode'] -and $live.Caddy.AccessMode -ceq 'workstation'
        if ($byStation) { $Workstations = "$web\workstations.json" }
        else {
            $ClientRootSha256 = $live.Caddy.ClientRootSha256
            $Groups = @{}
            foreach ($g in $live.JobServer.Groups.PSObject.Properties) { $Groups[$g.Name] = $g.Value }
        }
        [void] (Get-PlainPath "$caddy\Caddyfile")
    } elseif ($UseCurrent) { throw 'Для -ApplyConfig нужны явные параметры.' }
}
$autoTls = $CertificateMode -eq 'auto'
if ($autoTls -and (!$byStation -or $TlsCertificate -or $TlsKey)) {
    throw 'Автоматический HTTPS доступен для рабочих мест без внешней пары PEM.'
}
$allowedHosts = if ($autoTls -and $DnsName -ine 'localhost') { "$DnsName;localhost" } else { $DnsName }
if ($UseCurrent -and $live.AllowedHosts -ine $allowedHosts) { throw 'Проверьте имена узлов в AllowedHosts.' }
$templateName = if ($autoTls) { 'Caddyfile.auto' } elseif ($byStation) { 'Caddyfile.workstation' } else { 'Caddyfile' }
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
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
$freshCa = $false
$priorPin = $null
if ($autoTls) {
    $trustScript = Get-PlainPath "$PSScriptRoot\Install-ClarkTrust.ps1"
    . $trustScript
    $freshCa = Test-NewAuthority $base $wasAuto $previous
    if (!$freshCa) {
        $priorPin = Get-AuthorityPin $base
        if ($previous -and $previous.PSObject.Properties['rootSha256'] -and $previous.rootSha256 -ine $priorPin) {
            throw 'Изменился закреплённый отпечаток корневого сертификата. Восстановите прежнее хранилище pki.'
        }
    }
} else {
    if (!$TlsCertificate -or !$TlsKey) { throw 'Укажите -TlsCertificate и -TlsKey для внешнего HTTPS.' }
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
}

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
        & "$PSScriptRoot\JobServer.exe" --check-workstations $Workstations | Out-Host
        if ($LASTEXITCODE -ne 0) { throw 'Проверьте таблицу рабочих мест. Установка отменена.' }
        $tableBytes = [IO.File]::ReadAllBytes($Workstations)
    } finally { $lock.Dispose() }
}



function Test-CaddyConfig([string] $Exe, [string] $Text, [switch] $AdaptOnly) {
    # Caddy writes informational messages to stderr even on success. Use redirected
    # streams directly so Windows PowerShell 5.1 cannot turn them into NativeCommandError.
    $action = if ($AdaptOnly) { 'adapt' } else { 'validate' }
    $info = [Diagnostics.ProcessStartInfo]::new($Exe, "$action --config - --adapter caddyfile")
    $info.UseShellExecute = $false
    $info.RedirectStandardInput = $true
    $info.RedirectStandardError = $true
    $info.RedirectStandardOutput = $true
    $proc = [Diagnostics.Process]::Start($info)
    try {
        $err = $proc.StandardError.ReadToEndAsync()
        $out = $proc.StandardOutput.ReadToEndAsync()
        $data = [Text.Encoding]::UTF8.GetBytes($Text)
        $proc.StandardInput.BaseStream.Write($data, 0, $data.Length)
        $proc.StandardInput.Close()
        if (!$proc.WaitForExit(30000)) {
            $proc.Kill()
            throw 'Время проверки Caddy истекло.'
        }
        # The diagnostics may contain fragments of a private configuration.
        if ($proc.ExitCode -ne 0) { throw 'Caddy отклонил конфигурацию или пару сертификат/ключ.' }
    } finally { $proc.Dispose() }
}

function New-SiteConfig([string] $Secret, [string] $Current, [bool] $ServeRoot = $true) {
    $text = $template.Replace('__HOST__', $DnsName).Replace('__BASE__', $base.Replace('\', '/')).Replace('__SECRET__', $Secret)
    if (!$autoTls) { return $text }
    $marker = $text.IndexOf('# CLARK HTTP ROOT', [StringComparison]::Ordinal)
    if ($marker -lt 0) { throw 'Проверьте шаблон Caddyfile.auto в комплекте.' }
    $https = $text.Substring(0, $marker).TrimEnd() + "`n"
    if ($DnsName -ieq 'localhost') { $https = $https.Replace("https://$DnsName, https://localhost", 'https://localhost') }
    $desired = if ($ServeRoot -and $DnsName -ine 'localhost') { $text } else { $https }
    if ($PSBoundParameters.ContainsKey('Current')) {
        # Upgrade only the stock auto site. Keep a customized Caddyfile intact.
        $existing = $Current.Replace("`r`n", "`n").TrimEnd()
        if ($existing -ceq $desired.Replace("`r`n", "`n").TrimEnd()) { return $Current }
        $stock = $text.Replace("`r`n", "`n").TrimEnd()
        $previousStock = $stock.Replace('remote_ip private_ranges fe80::/64', 'remote_ip private_ranges')
        if ($existing -cne $https.Replace("`r`n", "`n").TrimEnd() -and
            $existing -cne $stock -and $existing -cne $previousStock) { return $Current }
    }
    return $desired
}

function Assert-ConfiguredTls([bool] $ServeRoot = $true) {
    if ($autoTls) {
        # validate provisions the CA even without starting a listener.
        $test = if ($UseCurrent) { $plannedConfig } else { New-SiteConfig ('0' * 64) -ServeRoot $ServeRoot }
        Test-CaddyConfig $CaddyExe $test -AdaptOnly
        return
    }
    $test = $template.Replace('__HOST__', $DnsName).Replace('__SECRET__', ('0' * 64))
    $test = $test.Replace('__BASE__/caddy/server.pem', $TlsCertificate.Replace('\','/'))
    $test = $test.Replace('__BASE__/caddy/server.key', $TlsKey.Replace('\','/'))
    Test-CaddyConfig $CaddyExe ($test.Replace('__BASE__', $base.Replace('\','/')))
}

function Restore-QueueWorker {
    # An idle-only repair cannot drain a queue if its old worker is missing.
    # Reuse the installed code and previously assigned service SID. No file switch.
    if ($registered.ContainsKey('ClarkJobWorker') -and $registered['ClarkJobWorker'].State -eq 'Running') { return }
    [void] (Get-PlainPath "$worker\JobServer.exe")
    if (!$registered.ContainsKey('ClarkJobWorker')) {
        & $sc create ClarkJobWorker 'binPath=' $services['ClarkJobWorker'] 'obj=' 'NT SERVICE\ClarkJobWorker' 'start=' auto | Out-Host
        if ($LASTEXITCODE -ne 0) { throw 'Не удалось восстановить службу обработки очереди.' }
    }
    Start-ClarkService 'ClarkJobWorker'
    Write-Host 'Восстановлена обработка очереди прежней версией. Повторите обновление после завершения заданий.'
}
function Copy-ClarkPrograms([string] $Next) {
    foreach ($part in 'web','worker','caddy','www\clark-editor','www\clark-viewer') {
        [void] [IO.Directory]::CreateDirectory("$Next\$part")
    }
    $files = Get-ChildItem -LiteralPath $PSScriptRoot -File -Force | Where-Object {
        $_.Extension -ieq '.dll' -or $_.Name -in @('JobServer.exe', 'JobServer.deps.json', 'JobServer.runtimeconfig.json')
    }
    foreach ($file in $files) {
        $source = Get-PlainPath $file.FullName
        Copy-Item -LiteralPath $source -Destination "$Next\web"
        Copy-Item -LiteralPath $source -Destination "$Next\worker"
    }
    New-WorkerPowerShellProbe "$Next\worker"
    Copy-Item -LiteralPath "$PSScriptRoot\Update-ClarkGui.ps1" -Destination $Next
    foreach ($id in 'editor','viewer') {
        $incoming = if ($id -eq 'editor') { $EditorDist } else { $ViewerDist }
        $folder = Get-GuiSource $incoming "$www\clark-$id" $id
        Get-ChildItem -LiteralPath $folder -Force | Copy-Item -Destination "$Next\www\clark-$id" -Recurse -Force
    }
    [IO.File]::WriteAllText("$Next\www\clark-editor\clark-deployment.json", '{"deployment":"lan"}', $utf8)
    Copy-Item -LiteralPath $CaddyExe -Destination "$Next\caddy\caddy.exe"
    if (!$autoTls) {
        Copy-Item -LiteralPath $TlsCertificate -Destination "$Next\caddy\server.pem"
        Copy-Item -LiteralPath $TlsKey -Destination "$Next\caddy\server.key"
    }

    if ($UseCurrent) {
        foreach ($part in 'web','worker') {
            Copy-Item -LiteralPath "$base\$part\appsettings.json" -Destination "$Next\$part"
        }
        $config = $plannedConfig
    } else {
        $bytes = [byte[]]::new(32)
        $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
        try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
        $secret = [BitConverter]::ToString($bytes).Replace('-', '')
        $settings = Read-InstallJson "$PSScriptRoot\appsettings.json"
        $settings.JobServer.Deployment = 'lan'
        $settings.JobServer.ServerCalculationEnabled = $true
        $settings.JobServer.Groups = $Groups
        $settings | Add-Member -NotePropertyName AllowedHosts -NotePropertyValue $allowedHosts -Force
        $settings.PSObject.Properties.Remove('Caddy')
        [IO.File]::WriteAllText("$Next\worker\appsettings.json", ($settings | ConvertTo-Json -Depth 8), $utf8)
        $gateway = @{ ProxySecret = $secret }
        if ($byStation) { $gateway.AccessMode = 'workstation' }
        else { $gateway.ClientRootSha256 = $ClientRootSha256 }
        if ($autoTls) { $gateway.CertificateMode = 'auto' }
        $settings | Add-Member -NotePropertyName Caddy -NotePropertyValue $gateway
        [IO.File]::WriteAllText("$Next\web\appsettings.json", ($settings | ConvertTo-Json -Depth 8), $utf8)
        $config = New-SiteConfig $secret -ServeRoot $serveRoot
    }
    if ($byStation) { [IO.File]::WriteAllBytes("$Next\web\workstations.json", $tableBytes) }

    # Validate the staged TLS pair, even while the old files are still in service.
    $tempConfig = $config.Replace($base.Replace('\','/'), $Next.Replace('\','/'))
    # Run the bundle executable, not a copy under the administrator's server ACL.
    # Never provision a new authority when upgrading an existing one.
    Test-CaddyConfig $CaddyExe $tempConfig -AdaptOnly:($autoTls -and !$freshCa)
    if ($autoTls) { Export-Authority $Next }
    [IO.File]::WriteAllText("$Next\caddy\Caddyfile", $config, $utf8)
    $state = @{ bundleSha256 = $BundleSha256; installedUtc = [DateTime]::UtcNow.ToString('o') }
    if ($autoTls) { $state.rootSha256 = (Get-FileHash -LiteralPath (Join-Path $Next 'CLARK-RootCA.cer') -Algorithm SHA256).Hash }
    elseif ($previous -and $previous.PSObject.Properties['rootSha256']) { $state.rootSha256 = $previous.rootSha256 }
    [IO.File]::WriteAllText("$Next\.clark-install.json", ($state | ConvertTo-Json), $utf8)
}

function Copy-ServerAccess([string] $Root, [string] $Next) {
    # NTFS сохраняет права перемещаемого дерева. До переключения перенесём
    # правила действующих каталогов, затем отдельных файлов конфигурации.
    $dirs = @('web','worker','caddy','www','www\clark-editor','www\clark-viewer')
    $files = @('web\workstations.json','web\appsettings.json','worker\appsettings.json',
               'caddy\Caddyfile','caddy\server.pem','caddy\server.key')
    $access = [Security.AccessControl.AccessControlSections]::Access
    foreach ($part in ($dirs + $files)) {
        $from = Join-Path $Root $part
        $to = Join-Path $Next $part
        if (!(Test-Path -LiteralPath $from) -or !(Test-Path -LiteralPath $to)) { continue }
        $directory = $part -in $dirs
        [void] (Get-PlainPath $from -Directory:$directory)
        [void] (Get-PlainPath $to -Directory:$directory)
        $rules = (Get-Acl -LiteralPath $from).GetSecurityDescriptorSddlForm($access)
        $acl = Get-Acl -LiteralPath $to
        if ($acl.GetSecurityDescriptorSddlForm($access) -ceq $rules) { continue }
        $acl.SetSecurityDescriptorSddlForm($rules, $access)
        Set-Acl -LiteralPath $to -AclObject $acl
    }
}

# Separate from the Caddy proxy secret. Create the file with a private ACL
# before writing any key bytes, even on a volume with permissive inheritance.
# A successful binary switch rotates this key, not the approved browser profiles.
function New-WorkstationAdminKey([string] $Folder, $ApiSid) {
    $file = Join-Path $Folder 'workstation-admin.key'
    $acl = [Security.AccessControl.FileSecurity]::new()
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($id in 'S-1-5-18','S-1-5-32-544') {
        $sid = [Security.Principal.SecurityIdentifier]::new($id)
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'Allow'))
    }
    # The installer account can select this one file from a non-elevated browser.
    $operator = [Security.Principal.WindowsIdentity]::GetCurrent().User
    foreach ($sid in $ApiSid, $operator) {
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'Read', 'Allow'))
    }
    $bytes = [byte[]]::new(32)
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    $key = [Text.Encoding]::ASCII.GetBytes([BitConverter]::ToString($bytes).Replace('-', ''))
    $stream = [IO.FileStream]::new($file, [IO.FileMode]::CreateNew,
        [Security.AccessControl.FileSystemRights]::Write, [IO.FileShare]::None, 4096,
        [IO.FileOptions]::None, $acl)
    try { $stream.Write($key, 0, $key.Length) } finally { $stream.Dispose() }
}

function Set-ServerPermissions([string] $Next) {
    $setup = !$installed -or $Repair
    if ($setup) {
        $baseAcl = Get-Acl -LiteralPath $base
        $jobsAcl = Get-Acl -LiteralPath $jobs
        $solverAcl = Get-Acl -LiteralPath $solver
    }
    foreach ($name in $services.Keys) {
        $account = "NT SERVICE\$name"
        if (!$registered.ContainsKey($name)) {
            & $sc create $name 'binPath=' $services[$name] 'obj=' $account 'start=' demand | Out-Host
            if ($LASTEXITCODE -ne 0) { throw "Не удалось создать службу $name." }
            [void] $created.Add($name)
        }
        $sid = [Security.Principal.NTAccount]::new($account).Translate([Security.Principal.SecurityIdentifier])
        if ($setup) {
            $baseAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'Traverse', 'Allow'))
        }
        if ($name -eq 'ClarkCaddy') {
            Grant-DirectoryRead "$Next\caddy" $sid
            Grant-DirectoryRead "$Next\www" $sid
            if ($autoTls -and ($freshCa -or $Repair)) {
                $storage = if ($freshCa) { "$Next\pki" } else { "$base\pki" }
                $storageAcl = Get-Acl -LiteralPath $storage
                Add-DirectoryRule $storageAcl $sid 'Modify'
                [IO.Directory]::SetAccessControl($storage, $storageAcl)
            }
            continue
        }
        $code = if ($name -eq 'ClarkJobApi') { "$Next\web" } else { "$Next\worker" }
        Grant-DirectoryRead $code $sid
        if ($byStation -and $name -eq 'ClarkJobApi') { New-WorkstationAdminKey $code $sid }
        if ($setup) {
            Add-DirectoryRule $jobsAcl $sid 'Modify'
            Add-DirectoryRule $solverAcl $sid 'ReadAndExecute'
            Add-DirectoryRule $solverAcl $sid 'Write, Delete, DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership' 'Deny'
        }
    }
    if ($setup) {
        # Persist only the modified DACL. Do not assign the owner or group again.
        [IO.Directory]::SetAccessControl($base, $baseAcl)
        [IO.Directory]::SetAccessControl($jobs, $jobsAcl)
        [IO.Directory]::SetAccessControl($solver, $solverAcl)
    }
}

function Assert-SettingsUnchanged([string] $Next, [string] $OriginalConfig) {
    $paths = @('web\appsettings.json','worker\appsettings.json')
    if (!$autoTls) { $paths += @('caddy\server.pem','caddy\server.key') }
    if ($byStation) { $paths += 'web\workstations.json' }
    foreach ($file in $paths) {
        if ((Get-FileHash -LiteralPath "$base\$file" -Algorithm SHA256).Hash -ne
            (Get-FileHash -LiteralPath "$Next\$file" -Algorithm SHA256).Hash) {
            throw "Во время обновления изменился $file. Повторите запуск."
        }
    }
    if (!$OriginalConfig) { $OriginalConfig = [IO.File]::ReadAllText((Join-Path $Next 'caddy/Caddyfile')) }
    if ([IO.File]::ReadAllText((Join-Path $base 'caddy/Caddyfile')) -cne $OriginalConfig) {
        throw 'Во время обновления изменился Caddyfile. Повторите запуск.'
    }
}

function Resume-PreviousServices {
    foreach ($name in $services.Keys) {
        if ($registered.ContainsKey($name) -and $registered[$name].State -eq 'Running') {
            Start-ClarkService $name
        }
    }
}

function Invoke-ServerUpgrade([string] $OriginalConfig) {
    $parts = @('web','worker','caddy','www','Update-ClarkGui.ps1','.clark-install.json')
    $trust = $null
    if ($autoTls) {
        $parts += @('CLARK-RootCA.cer','Install-ClarkTrust.ps1')
        if ($freshCa) { $parts += @('pki','.clark-root.sha256') }
    }
    $suffix = [guid]::NewGuid().ToString('N').Substring(0,8)
    $next = Join-Path $base "n-$suffix"
    $backup = Join-Path $base "bak-$suffix"
    $journal = [Collections.Stack]::new()
    $created = [Collections.Generic.List[string]]::new()
    $safeCleanup = $true
    $ownsBackup = $false
    $paused = $false
    $starting = $false
    if ((Test-Path -LiteralPath $next) -or (Test-Path -LiteralPath $backup)) {
        throw 'Временный каталог занят. Повторите запуск.'
    }
    [void] (New-Item -ItemType Directory -Path $next)
    try {
        Copy-ClarkPrograms $next
        if ($installed) {
            # Never include jobs (including the WAL), clark.app or maintenance in a switch.
            foreach ($part in $parts) {
                $target = "$base\$part"
                if (Test-Path -LiteralPath $target) {
                    [void] (Get-PlainPath $target -Directory:($part -in 'web','worker','www','caddy','pki'))
                }
            }
            Copy-ServerAccess $base $next
            $paused = $true
            if (!(Suspend-ClarkServer "$PSScriptRoot\JobServer.exe" $database)) {
                Resume-PreviousServices
                return 'Deferred'
            }
            if ($UseCurrent) { Assert-SettingsUnchanged $next $OriginalConfig }
        }
        if (!$installed -and !(Test-Path -LiteralPath $jobs)) { [void] (New-Item -ItemType Directory -Path $jobs) }
        if ($autoTls -and $freshCa -and !(Test-NewAuthority $base $false $null)) {
            throw 'Другая установка уже создала хранилище pki. Повторите запуск.'
        }
        Set-ServerPermissions $next
        if ($installed) {
            [void] (New-Item -ItemType Directory -Path $backup)
            $ownsBackup = $true
        }
        # A stopped pipeline may enter finally without entering catch.
        $safeCleanup = $false
        Switch-ServerFiles $base $next $backup $parts $journal
        if ($autoTls) { $trust = Install-ServerTrust $base $priorPin }
        $starting = $true
        foreach ($name in $services.Keys) {
            if ($Repair -or $created.Contains($name)) {
                & $sc config $name 'start=' auto | Out-Host
                if ($LASTEXITCODE -ne 0) { throw "Не удалось настроить автозапуск $name." }
            }
            Start-ClarkService $name
        }
        Confirm-ClarkServer $DnsName
        $safeCleanup = $true
    } catch {
        $failure = $_
        $safeCleanup = $false
        try {
            if ($starting) {
                # A job can arrive as soon as the new proxy starts. Never cancel it
                # merely because the post-install HTTPS check failed.
                if ((Test-Path -LiteralPath $database) -and !(Suspend-ClarkServer "$PSScriptRoot\JobServer.exe" $database)) {
                    if ($installed) { Resume-PreviousServices } else { Start-ClarkService 'ClarkJobApi' }
                    throw 'Есть новые задания. Откат отложен до освобождения очереди.'
                }
                if (!(Test-Path -LiteralPath $database)) {
                    foreach ($name in 'ClarkCaddy','ClarkJobApi','ClarkJobWorker') { Stop-ClarkService $name }
                }
            }
            Restore-ServerFiles $journal
            if ($trust -and $trust.Added) {
                Undo-ClarkRootTrust -Certificate $trust.Certificate -Sha256 $trust.Sha256
            }
            foreach ($name in $created) {
                if (Get-ClarkService $name) {
                    & $sc delete $name | Out-Host
                    if ($LASTEXITCODE -ne 0) { throw "Проверьте службу $name." }
                }
            }
            if ($paused) { Resume-PreviousServices }
            $safeCleanup = $true
        } catch {
            $paths = if ($ownsBackup) { "$backup и $next" } else { "$base и $next" }
            throw "Ошибка установки ($($failure.Exception.Message)). Откат не завершён ($($_.Exception.Message)). Проверьте службы. Сохраните $paths до восстановления."
        }
        throw $failure
    } finally {
        if ($trust) { $trust.Certificate.Dispose() }
        if ($safeCleanup) {
            # Cleanup must never initiate a rollback after the first deletion.
            if ($ownsBackup) {
                # The active CA must never be treated as old software.
                $programs = $parts | Where-Object { $_ -notin 'pki','.clark-root.sha256' }
                Remove-UpgradeTree $backup $programs
            }
            Remove-UpgradeTree $next $parts
        }
    }
}

$utf8 = [Text.UTF8Encoding]::new($false)
$serveRoot = $false
if ($autoTls -and $DnsName -ine 'localhost') {
    try {
        $listeners = @(Get-NetTCPConnection -State Listen -ErrorAction Stop)
        $serveRoot = Test-RootPortAvailable $registered $listeners
    } catch { $serveRoot = $false }
    if (!$serveRoot) {
        Write-Warning 'TCP 80 занят или недоступен. HTTPS сохраняется. Передайте сертификат вручную или освободите порт и повторите установку.'
    }
}
$originalConfig = $plannedConfig = $null
if ($UseCurrent) {
    $originalConfig = $plannedConfig = [IO.File]::ReadAllText("$caddy\Caddyfile")
    if ($autoTls) {
        $plannedConfig = New-SiteConfig $live.Caddy.ProxySecret -Current $originalConfig -ServeRoot $serveRoot
        if ($serveRoot -and !$plannedConfig.Contains('# CLARK HTTP ROOT')) {
            $serveRoot = $false
            Write-Warning 'Сохранён нестандартный Caddyfile. Используйте ручную передачу сертификата.'
        }
    }
}
$firewallOptions = @{ Root=$base; ServerName=$DnsName; NonInteractive=$NonInteractive; SelectNetwork=$SelectNetwork }
if ($CheckOnly) {
    Assert-ConfiguredTls $serveRoot
    Sync-ClarkFirewall @firewallOptions -ServeRoot $serveRoot -CheckOnly
    if ($installed -and !(Test-QueueIdle "$PSScriptRoot\JobServer.exe" $database)) { return 'Deferred' }
    Write-Host 'Комплект, настройки и условия установки проверены. Изменения не вносились.'
    return
}
if (!$installed -and !$resuming) {
    Initialize-ServerRoot $base
    [IO.File]::WriteAllText($pending, 'CLARK server setup', $utf8)
}
$lockPath = "$base\gui-update.lock"
if (Test-Path -LiteralPath $lockPath) { [void] (Get-PlainPath $lockPath) }
$guard = [IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None')
try {
    if ($installed -and $previous -and $BundleSha256 -and $previous.bundleSha256 -eq $BundleSha256 -and
        !$Repair -and !$ApplyConfig -and $plannedConfig -ceq $originalConfig) {
        if ($autoTls) {
            $trust = Install-ServerTrust $base $priorPin
            $trust.Certificate.Dispose()
        }
        Confirm-ClarkServer $DnsName
        Write-Host 'Этот комплект уже установлен. Службы проверены.'
    } else {
        if ($installed -and !(Test-QueueIdle "$PSScriptRoot\JobServer.exe" $database)) {
            if ($Repair) { Restore-QueueWorker }
            return 'Deferred'
        }
        $result = Invoke-ServerUpgrade $originalConfig
        if ($result -eq 'Deferred') { return 'Deferred' }
    }
    if (Test-Path -LiteralPath $pending) { [IO.File]::Delete($pending) }
    # Reconcile the installed executable only after the services pass their checks,
    # including no-op upgrades. A failed or deferred switch leaves firewall state intact.
    $rootLink = $null
    if ($autoTls) {
        $rootPin = Get-AuthorityPin $base
        if ($serveRoot) { $rootLink = Get-VerifiedRootLink $DnsName $rootPin }
    }
    Sync-ClarkFirewall @firewallOptions -ServeRoot ([bool]$rootLink)
} finally { $guard.Dispose() }
if ($autoTls) {
    Write-Host "SHA-256 корня CLARK: $rootPin"
    if ($rootLink) {
        Write-Host 'После проверки доступа из сети класса передайте ссылку доверенным каналом.'
        Write-Host $rootLink
    }
    Write-Host "Файлы для рабочих мест: $base\CLARK-RootCA.cer и $base\Install-ClarkTrust.ps1"
    if ($DnsName -ine 'localhost') {
        Write-Host 'На этом ПК: https://localhost/clark-editor/ и https://localhost/clark-viewer/'
        Write-Host "Для доступа из класса проверьте, что имя $DnsName разрешается в адрес этого ПК."
    }
}
Write-Host "Editor: https://$DnsName/clark-editor/"
Write-Host "Viewer: https://$DnsName/clark-viewer/"
Write-Host "Очередь и результаты: $jobs"
if ($byStation) {
    Write-Host "Действующая таблица рабочих мест: $web\workstations.json"
    $adminHost = if ($autoTls) { 'localhost' } else { $DnsName }
    Write-Host "Панель сервера на этом ПК: https://$adminHost/api/monitor"
    Write-Host "Управление рабочими местами на этом ПК: https://$adminHost/api/registration/admin"
    Write-Host "Ключ администратора: $web\workstation-admin.key. Не передавайте его на учебные ПК."
    if ($DnsName -ine 'localhost') { Write-Host "Регистрация браузера после установки доверия: https://$DnsName/api/registration" }
}
