#Requires -Version 5.1
# Exercise validation, queue barriers, file switch and Windows ACLs in temporary paths.
# Services, firewall and the job API are simulated. With -CaddyExe, exercise the real certificate
# download on an ephemeral loopback port. No system services or tasks are changed.
param([string] $CaddyExe)
Set-StrictMode -Version Latest
$autoTls = $false
$freshCa = $false
$priorPin = $null
$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot '../deployment/Install-CaddyJobServer.ps1'
$errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile(
    (Resolve-Path $source).Path, [ref]$null, [ref]$errors)
if ($errors) { throw ($errors | Out-String) }
foreach ($fn in $ast.FindAll({param($n)
    $n -is [System.Management.Automation.Language.FunctionDefinitionAst]
}, $false)) {
    . ([scriptblock]::Create($fn.Extent.Text))
}
function Check($TrueValue, [string] $Label) {
    if (!$TrueValue) { throw "FAILED $Label" }
    Write-Host "PASS $Label"
}
function Reject([scriptblock] $Block, [string] $Label) {
    $rejected = $false
    try { & $Block | Out-Null } catch { $rejected = $true }
    Check $rejected $Label
}
function Put($Path, $Value) {
    [void] [IO.Directory]::CreateDirectory((Split-Path -Parent $Path))
    [IO.File]::WriteAllText($Path, $Value)
}
function ReadText($Path) { [IO.File]::ReadAllText($Path) }
$work = Join-Path ([IO.Path]::GetTempPath()) ('clark-up-' + [guid]::NewGuid().ToString('N').Substring(0,8))
$base = Join-Path $work 'CLARK-Server'
$byStation = $true
$TlsKey = Join-Path $work 'server.key'
$Workstations = Join-Path $work 'workstations.json'
$events = [Collections.Generic.List[string]]::new()
$states = [Collections.Queue]::new()
function Test-QueueIdle($Exe, $Database) {
    $events.Add('check')
    return $states.Dequeue()
}
function Stop-ClarkService([string] $Name) { $events.Add("stop-$Name") }
function Start-ClarkService([string] $Name) { $events.Add("start-$Name") }

function Read-AccessRules([string] $Path) {
    # Compare rights and inheritance, independent of automatic NTFS flag/order normalization.
    $acl = Get-Acl -LiteralPath $Path
    $rules = foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
        ($rule.IdentityReference.Value, $rule.AccessControlType, $rule.FileSystemRights,
         $rule.IsInherited, $rule.InheritanceFlags, $rule.PropagationFlags) -join '|'
    }
    return "$($acl.AreAccessRulesProtected) $(($rules | Sort-Object) -join ';')"
}

function Test-ExistingRoot([string] $Path) {
    [void] [IO.Directory]::CreateDirectory($Path)
    $account = [Security.Principal.WindowsIdentity]::GetCurrent().User
    foreach ($protected in $false, $true) {
        $acl = Get-Acl -LiteralPath $Path
        $acl.SetAccessRuleProtection($protected, $true)
        Add-DirectoryRule $acl $account 'FullControl'
        Set-Acl -LiteralPath $Path -AclObject $acl
        $before = Read-AccessRules $Path
        Initialize-ServerRoot $Path
        Check ((Read-AccessRules $Path) -ceq $before) "keep existing empty root with personal FullControl, protected=$protected"
    }
    $occupied = Join-Path $Path 'occupied'
    Put $occupied 'unrelated'
    Reject { Initialize-ServerRoot $Path } 'refuse nonempty unrelated directory'
    [IO.File]::Delete($occupied)
}

function Set-TestAccess([string] $Root) {
    # Distinct explicit rights at each level, separate from the inherited personal grant.
    $example = [Security.Principal.SecurityIdentifier]::new('S-1-5-21-37000-38000-39000-1001')
    foreach ($part in 'web','worker','caddy','www') {
        $dir = Join-Path $Root $part
        $acl = Get-Acl -LiteralPath $dir
        if ($part -eq 'web') { $acl.SetAccessRuleProtection($true, $true) }
        Add-DirectoryRule $acl $example 'ReadAndExecute'
        Set-Acl -LiteralPath $dir -AclObject $acl
    }
    $table = Join-Path $Root 'web/workstations.json'
    $acl = Get-Acl -LiteralPath $table
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($example, 'Modify', 'Allow'))
    Set-Acl -LiteralPath $table -AclObject $acl
    $expected = @{}
    foreach ($part in '.', 'web','worker','caddy','www','web/workstations.json') {
        $expected[$part] = Read-AccessRules (Join-Path $Root $part)
    }
    return $expected
}

function Check-TestAccess([string] $Root, $Expected, [string] $Phase) {
    foreach ($part in $Expected.Keys) {
        Check ((Read-AccessRules (Join-Path $Root $part)) -ceq $Expected[$part]) "keep $part ACL after $Phase"
    }
}

function Test-NetworkDiscovery {
    $ids = @(foreach ($i in 1..5) { [guid]::NewGuid() })
    $more = $false
    function Get-NetAdapter {
        foreach ($i in 1..5) {
            [pscustomobject]@{
                InterfaceGuid = $ids[$i-1]; ifIndex = $i; Name = "LAN$i"
                Status = if ($i -eq 4) { 'Down' } else { 'Up' }; HardwareInterface = $true
            }
        }
    }
    function Get-NetConnectionProfile {
        foreach ($i in 1..5) {
            [pscustomobject]@{ InterfaceIndex=$i; Name="Room$i"; NetworkCategory=@('Private','DomainAuthenticated','Public','Private','Private')[$i-1] }
        }
    }
    function Get-NetIPAddress($AddressState) {
        Check ($AddressState -eq 'Preferred') 'only preferred addresses used'
        foreach ($i in 1..4) {
            foreach ($suffix in 10,20) {
                [pscustomobject]@{ InterfaceIndex=$i; IPAddress="10.$i.0.$suffix"; PrefixLength=24; SkipAsSource=$false }
            }
        }
        [pscustomobject]@{ InterfaceIndex=1; IPAddress='172.18.0.5'; PrefixLength=16; SkipAsSource=$true }
        [pscustomobject]@{ InterfaceIndex=1; IPAddress='fe80::a%1'; PrefixLength=64; SkipAsSource=$false }
        [pscustomobject]@{ InterfaceIndex=2; IPAddress='fe80::b'; PrefixLength=64; SkipAsSource=$true }
        [pscustomobject]@{ InterfaceIndex=5; IPAddress='fe80::1'; PrefixLength=64; SkipAsSource=$false }
        foreach ($i in 1,3,4) {
            foreach ($suffix in 'a','b') {
                [pscustomobject]@{ InterfaceIndex=$i; IPAddress="fd00:$($i)::$suffix"; PrefixLength=64; SkipAsSource=$false }
            }
        }
        if ($more) {
            [pscustomobject]@{ InterfaceIndex=1; IPAddress='fd00:9::2'; PrefixLength=64; SkipAsSource=$false }
            [pscustomobject]@{ InterfaceIndex=5; IPAddress='fd00:5::2'; PrefixLength=64; SkipAsSource=$false }
        }
    }
    $found = @(Get-ClarkNetworks)
    Check ($found.Count -eq 2 -and $found.Subnet -contains '10.1.0.0/24' -and
        $found.Subnet -contains '10.2.0.0/24') 'only active private and domain subnets, without duplicate addresses'
    $pair = $found | Where-Object { $_.Alias -eq 'LAN1' }
    $single = $found | Where-Object { $_.Alias -eq 'LAN2' }
    Check (((Get-ClarkRuleSubnets $pair) -join ',') -eq '10.1.0.0/24,fd00:1::/64,fe80::/64' -and
        @(Get-ClarkRuleSubnets $single).Count -eq 1) 'link-local only on chosen active NIC, never a separate candidate'
    Check ((Select-ClarkNetwork @($pair) $null -NonInteractive).Id -eq $pair.Id) 'one dual-stack NIC needs no choice'
    foreach ($subnet in $pair.Subnet,$pair.OtherSubnet) {
        $legacy = [pscustomobject]@{Id=$pair.Id; Network=$pair.Network; Subnet=$subnet}
        Check ((Select-ClarkNetwork $found $legacy -NonInteractive).Id -eq $pair.Id) "legacy choice $subnet gets its unique companion"
    }
    $more = $true
    $expanded = @(Get-ClarkNetworks)
    $pairs = @($expanded | Where-Object { $_.Alias -eq 'LAN1' })
    $v6 = $expanded | Where-Object { $_.Alias -eq 'LAN5' }
    Check (((Get-ClarkRuleSubnets $v6) -join ',') -eq 'fd00:5::/64,fe80::/64') 'IPv6-only network with a link-local companion'
    Check ($pairs.Count -eq 2 -and $null -eq (Select-ClarkNetwork $pairs $null -NonInteractive)) 'separate IPv6 subnets remain separate choices'
    $legacy.Subnet = $pair.Subnet
    Check ($null -eq (Select-ClarkNetwork $pairs $legacy -NonInteractive)) 'an ambiguous companion requires explicit selection'
    $path = Join-Path $work 'saved-pair.json'
    [void] [IO.Directory]::CreateDirectory($work)
    Save-ClarkNetwork $path $pair
    $saved = Read-InstallJson $path
    Check ($saved.OtherSubnet -eq $pair.OtherSubnet -and !$saved.PSObject.Properties['LinkLocal'] -and
        (Select-ClarkNetwork $pairs $saved -NonInteractive).OtherSubnet -eq $pair.OtherSubnet) 'both ordinary prefixes persisted, link-local inferred at install time'
    $changed = @($pairs | Where-Object { $_.OtherSubnet -ne $pair.OtherSubnet })
    Check ($null -eq (Select-ClarkNetwork $changed $saved -NonInteractive)) 'never silently replace the saved IPv6 companion'
}

function Test-NetworkChoice {
    Check ((Get-ClarkSubnet '192.168.53.244' 23) -eq '192.168.52.0/23') 'IPv4 subnet uses the actual prefix'
    Check ((Get-ClarkSubnet '10.7.5.203' 27) -eq '10.7.5.192/27') 'IPv4 prefix can end inside the last byte'
    Check ((Get-ClarkSubnet 'fd12:3456:789a:bcde:cdef::1' 67) -eq 'fd12:3456:789a:bcde:c000::/67') 'IPv6 subnet preserves prefix bits'
    foreach ($ip in '0.0.0.0','127.0.0.2','169.254.1.2','224.0.0.1','::','::1','fe80::1','ff02::1') {
        Check ($null -eq (Get-ClarkSubnet $ip 24)) "not a classroom source: $ip"
    }
    foreach ($prefix in -1,0,32,33) {
        Check ($null -eq (Get-ClarkSubnet '10.1.0.10' $prefix)) "exclude invalid or host-only IPv4 /$prefix"
    }
    foreach ($prefix in 0,128,129) {
        Check ($null -eq (Get-ClarkSubnet 'fd01::10' $prefix)) "exclude invalid or host-only IPv6 /$prefix"
    }

    $fakeAnswers = [Collections.Queue]::new()
    function Read-Host($Prompt) { return $fakeAnswers.Dequeue() }
    $lan = [pscustomobject]@{
        Id = [guid]::NewGuid().ToString(); Alias = 'Ethernet'; Network = 'A101'
        Subnet = '10.1.0.0/24'; Address = '10.1.0.10'; Physical = $true; Profile = 'Private'
    }
    $vpn = [pscustomobject]@{
        Id = [guid]::NewGuid().ToString(); Alias = 'VPN'; Network = 'Remote'
        Subnet = '10.5.0.0/24'; Address = '10.5.0.10'; Physical = $false; Profile = 'Domain'
    }
    $both = @($lan,$vpn)
    Check ((Select-ClarkNetwork @($lan) $null).Id -eq $lan.Id) 'single physical network selected automatically'
    Check ($null -eq (Select-ClarkNetwork @() $null -NonInteractive)) 'no candidate means no open network'
    Check ($null -eq (Select-ClarkNetwork @($vpn) $null -NonInteractive)) 'never guess a virtual interface'
    Check ($null -eq (Select-ClarkNetwork $both $null -NonInteractive)) 'unattended setup cannot guess between networks'
    Check ($null -eq (Select-ClarkNetwork $both $null -CheckOnly)) 'check only does not prompt'
    $fakeAnswers.Enqueue('2')
    Check ((Select-ClarkNetwork $both $null).Id -eq $vpn.Id -and !$fakeAnswers.Count) 'administrator can pick the second interface'
    [void] [IO.Directory]::CreateDirectory($work)
    $path = Join-Path $work '.clark-firewall.json'
    Save-ClarkNetwork $path $lan
    $saved = Read-InstallJson $path
    $keys = $saved.PSObject.Properties | ForEach-Object { $_.Name } | Sort-Object
    Check (($keys -join ',') -eq 'Id,Network,Subnet') 'save network identity without executable path or alias'
    $lan.Alias = 'Classroom'
    $lan.Address = '10.1.0.30'
    Check ((Select-ClarkNetwork @($vpn,$lan) $saved -NonInteractive).Id -eq $lan.Id) 'saved choice survives interface reorder, rename and DHCP renewal'
    foreach ($key in 'Id','Network','Subnet') {
        $changed = $saved.PSObject.Copy()
        $changed.$key = $vpn.$key
        Check ($null -eq (Select-ClarkNetwork @($lan) $changed -NonInteractive)) "saved $key mismatch prevents silent reassignment"
    }
    $fakeAnswers.Enqueue('2')
    Check ((Select-ClarkNetwork $both $saved -SelectNetwork).Id -eq $vpn.Id -and !$fakeAnswers.Count) 'explicit choice overrides a valid saved network'
    $fakeAnswers.Enqueue('0')
    $skip = Select-ClarkNetwork @($lan) $saved -SelectNetwork
    Check ($skip.Skip -and !$fakeAnswers.Count) 'operator may explicitly skip automatic firewall management'
    Save-ClarkNetwork $path $skip
    Check ((Select-ClarkNetwork @($lan) (Read-InstallJson $path) -NonInteractive).Skip) 'unattended setup respects the saved opt-out'
}

function Test-FirewallRules {
    if ($PSVersionTable.PSEdition -eq 'Desktop') {
        # Check the real NetSecurity parameter sets without writing to the system firewall.
        Import-Module NetSecurity -Scope Local
        foreach ($command in 'New-NetFirewallRule','Set-NetFirewallRule') {
            $sets = (Get-Command -Name $command -Module NetSecurity).ParameterSets
            $valid = @($sets | Where-Object {
                $names = $_.Parameters.Name
                $required = @('Name','Enabled','PolicyStore','Direction','Action','Protocol','LocalPort',
                    'Profile','Program','InterfaceAlias','LocalAddress','RemoteAddress')
                if ($command -eq 'New-NetFirewallRule') { $required += @('DisplayName','Group') }
                !($required | Where-Object { $_ -notin $names })
            })
            Check ($valid.Count -gt 0) "NetSecurity supports required filters for $command"
        }
    }
    Check (Test-ClarkWebPort @{ Protocol='TCP'; LocalPort=@('22','440-445') }) 'range includes HTTPS'
    Check (Test-ClarkWebPort @{ Protocol='Any'; LocalPort='Any' }) 'unrestricted ports include both web ports'
    Check (!(Test-ClarkWebPort @{ Protocol='UDP'; LocalPort='443' })) 'UDP is not TCP'
    Check (!(Test-ClarkWebPort @{ Protocol='TCP'; LocalPort='5180' })) 'internal API port is not a public web port'
    # All NetSecurity commands are local stubs, including when run as an administrator.
    $fakeFirewall = @{}
    function Get-NetFirewallRule($PolicyStore, $Name) {
        if ($PolicyStore -ne 'PersistentStore') { throw 'Expected local rules only' }
        $fakeFirewall.Values | Where-Object { !$Name -or $_.Name -in $Name }
    }
    function New-NetFirewallRule($Name,$DisplayName,$Group,$PolicyStore,$Enabled,$Profile,$Direction,$Action,
                                 $Protocol,$Program,$InterfaceAlias,$RemoteAddress,$LocalAddress,$LocalPort) {
        if ($Group -ne 'CLARK Server' -or !$DisplayName) { throw 'Expected a named CLARK rule' }
        $fakeFirewall.Add($Name,[pscustomobject](@{} + $PSBoundParameters))
    }
    function Set-NetFirewallRule($Name,$PolicyStore,$Enabled,$Profile,$Direction,$Action,
                                 $Protocol,$Program,$InterfaceAlias,$RemoteAddress,$LocalAddress,$LocalPort) {
        if ($fakeFirewall[$Name].Group -ne 'CLARK Server') { throw 'Cannot change a foreign rule' }
        foreach ($key in $PSBoundParameters.Keys) { $fakeFirewall[$Name].$key = $PSBoundParameters[$key] }
    }
    function Remove-NetFirewallRule($Name,$PolicyStore) {
        if ($PolicyStore -ne 'PersistentStore' -or $fakeFirewall[$Name].Group -ne 'CLARK Server') { throw 'Unsafe removal' }
        $fakeFirewall.Remove($Name)
    }
    $exe = 'D:\CLARK-Server\caddy\caddy.exe'
    $nic = [pscustomobject]@{ Alias='Ethernet'; Subnet='10.1.0.0/24'; Profile='Private' }
    Set-ClarkFirewallRules $exe $nic $true -CheckOnly
    Check (!$fakeFirewall.Count) 'check only creates no firewall rules'
    Set-ClarkFirewallRules $exe $nic $true
    Check ($fakeFirewall.Count -eq 2 -and $fakeFirewall['CLARK-HTTPS'].LocalPort -eq 443 -and
        $fakeFirewall['CLARK-RootCA'].LocalPort -eq 80) 'only HTTPS and public root ports'
    foreach ($rule in $fakeFirewall.Values) {
        Check ($rule.PolicyStore -eq 'PersistentStore' -and $rule.Enabled -eq 'True' -and
            (($rule.Profile | Sort-Object) -join ',') -eq 'Domain,Private' -and $rule.Direction -eq 'Inbound' -and
            $rule.Action -eq 'Allow' -and $rule.Protocol -eq 'TCP' -and $rule.Program -eq $exe -and
            $rule.InterfaceAlias -eq $nic.Alias -and $rule.RemoteAddress -eq $nic.Subnet -and
            $rule.LocalAddress -eq $nic.Subnet) "restricted inbound rule $($rule.Name)"
    }
    $dual = [pscustomobject]@{Alias='Ethernet';Subnet='10.1.0.0/24';OtherSubnet='fd00:1::/64';LinkLocal=$true}
    Set-ClarkFirewallRules $exe $dual $true
    foreach ($rule in $fakeFirewall.Values) {
        Check (($rule.LocalAddress -join ',') -eq '10.1.0.0/24,fd00:1::/64,fe80::/64' -and
            ($rule.RemoteAddress -join ',') -eq ($rule.LocalAddress -join ',') -and
            $rule.InterfaceAlias -eq 'Ethernet' -and $rule.Protocol -eq 'TCP' -and
            $rule.Profile -notcontains 'Public') "same NIC and dual-stack filters on $($rule.Name)"
    }
    $dual.OtherSubnet = ''
    Set-ClarkFirewallRules $exe $dual $true
    Check (($fakeFirewall['CLARK-HTTPS'].RemoteAddress -join ',') -eq '10.1.0.0/24,fe80::/64') 'IPv4 and link-local without a routed IPv6 prefix'
    $nic.Alias = 'Classroom'; $nic.Subnet = '10.9.0.0/24'
    Set-ClarkFirewallRules $exe $nic $false -CheckOnly
    Check ($fakeFirewall.Count -eq 2 -and $fakeFirewall['CLARK-HTTPS'].InterfaceAlias -eq 'Ethernet') 'check only does not update or remove rules'
    Set-ClarkFirewallRules $exe $nic $false
    Check ($fakeFirewall.Count -eq 1 -and $fakeFirewall['CLARK-HTTPS'].InterfaceAlias -eq $nic.Alias -and
        ($fakeFirewall['CLARK-HTTPS'].RemoteAddress -join ',') -eq $nic.Subnet) 'reconfigure HTTPS and remove stale IPv6 and public root rule'
    $fakeFirewall['CLARK-RootCA'] = [pscustomobject]@{ Name='CLARK-RootCA'; Group='Other' }
    Set-ClarkFirewallRules $exe $nic $true
    Set-ClarkFirewallRules $exe $null $false
    Check ($fakeFirewall.Count -eq 1 -and $fakeFirewall['CLARK-RootCA'].Group -eq 'Other') 'no network removes only installer-owned rules'
    $fakeFirewall.Clear()
    function Get-ClarkNetworks { $exampleNetwork }
    function Show-ClarkFirewallPolicy {}
    $exampleNetwork = [pscustomobject]@{
        Id=[guid]::NewGuid().ToString(); Alias='Classroom'; Network='A101'; Subnet='10.1.0.0/24'
        Address='10.1.0.10'; Physical=$true; Profile='Private'
    }
    $serverFolder = Join-Path $work 'network-test'
    [void] [IO.Directory]::CreateDirectory($serverFolder)
    $choiceFile = Join-Path $serverFolder '.clark-firewall.json'
    Sync-ClarkFirewall $serverFolder 'CLASS-PC' $true -CheckOnly
    Check (!$fakeFirewall.Count -and ![IO.File]::Exists($choiceFile)) 'preview leaves no rules or network file'
    Sync-ClarkFirewall $serverFolder 'CLASS-PC' $true -NonInteractive
    Check ($fakeFirewall.Count -eq 2 -and $fakeFirewall['CLARK-HTTPS'].Program -eq
        (Join-Path $serverFolder 'caddy\caddy.exe')) 'bind to the installed proxy, not the staging directory'
    $exampleNetwork.Subnet = '10.5.0.0/24'
    Sync-ClarkFirewall $serverFolder 'CLASS-PC' $true -NonInteractive
    Check (!$fakeFirewall.Count -and (Read-InstallJson $choiceFile).Subnet -eq '10.1.0.0/24') 'scheduled update cannot switch subnets'
    $exampleNetwork.Subnet = '10.1.0.0/24'
    Sync-ClarkFirewall $serverFolder 'CLASS-PC' $false -NonInteractive
    Check ($fakeFirewall.Count -eq 1 -and $fakeFirewall.ContainsKey('CLARK-HTTPS')) 'restore saved network without certificate download'
    Sync-ClarkFirewall $serverFolder 'localhost' $false -NonInteractive
    Check (!$fakeFirewall.Count) 'local-only installation needs no incoming rules'
}

function Test-FirewallPolicy {
    function Get-NetFirewallProfile { }
    function Get-NetFirewallRule {
        [pscustomobject]@{Name='foreign'; DisplayName='Test rule'; Profile='Any'; Group='other'}
    }
    function Get-NetFirewallPortFilter { [pscustomobject]@{Protocol='TCP'; LocalPort='443'} }
    function Get-NetFirewallApplicationFilter { [pscustomobject]@{Program=$otherProgram} }
    function Get-NetFirewallServiceFilter { [pscustomobject]@{Service='Any'} }
    function Get-NetFirewallAddressFilter { [pscustomobject]@{RemoteAddress='Any'} }
    function Get-NetFirewallInterfaceFilter { [pscustomobject]@{InterfaceAlias='Any'} }
    $exe = 'D:\CLARK-Server\caddy\caddy.exe'
    $nic = [pscustomobject]@{ Alias='Ethernet'; Subnet='10.1.0.0/24' }
    $otherProgram = 'Any'
    $report = @(Show-ClarkFirewallPolicy $exe $nic $true -CheckOnly 3>&1)
    Check ($report.Count -eq 1 -and $report[0].ToString().Contains('foreign')) 'warn about overlapping global allow rule'
    $otherProgram = 'C:\Other\server.exe'
    $report = @(Show-ClarkFirewallPolicy $exe $nic $true -CheckOnly 3>&1)
    Check (!$report.Count) 'ignore program-specific rule for an unrelated executable'
}

function Test-RootDownload([string] $Config, [string] $Site) {
    # Run only the production HTTP block. Never bind 80, 443 or an external interface.
    Add-Type -AssemblyName System.Net.Http
    $probe = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    try { $probe.Start(); $port = $probe.LocalEndpoint.Port } finally { $probe.Stop() }
    $http = $Config.Substring($Config.IndexOf('# CLARK HTTP ROOT'))
    $siteHeader = ':80 {'
    Check ($http.Contains($siteHeader)) 'classroom HTTP listener present'
    $http = $http.Replace($siteHeader, ":$port {`n    bind 127.0.0.1")
    $http = "{`n    admin off`n    persist_config off`n    auto_https off`n}`n`n$http"
    $info = [Diagnostics.ProcessStartInfo]::new($CaddyExe, 'run --config - --adapter caddyfile')
    $info.UseShellExecute = $false
    $info.RedirectStandardInput = $true
    $info.RedirectStandardError = $true
    $server = [Diagnostics.Process]::Start($info)
    try {
        $diagnostics = $server.StandardError.ReadToEndAsync()
        $bytes = [Text.Encoding]::UTF8.GetBytes($http)
        $server.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
        $server.StandardInput.Close()
        $handler = [Net.Http.HttpClientHandler]::new()
        $handler.AllowAutoRedirect = $false
        $handler.UseProxy = $false
        $client = [Net.Http.HttpClient]::new($handler)
        try {
            $client.Timeout = [TimeSpan]::FromSeconds(5)
            $client.BaseAddress = [Uri] "http://127.0.0.1:$port/"
            $client.DefaultRequestHeaders.Host = 'CLASS-PC'
            $client.DefaultRequestHeaders.Add('Origin', 'https://y26084670-blip.github.io')
            $reply = $null
            for ($attempt = 0; $attempt -lt 30; $attempt++) {
                if ($server.HasExited) { throw "Caddy did not start: $($diagnostics.GetAwaiter().GetResult())" }
                try { $reply = $client.GetAsync('/CLARK-RootCA.cer').GetAwaiter().GetResult(); break }
                catch { if ($attempt -eq 29) { throw }; Start-Sleep -Milliseconds 100 }
            }
            try {
                $expected = [IO.File]::ReadAllBytes((Join-Path $Site 'CLARK-RootCA.cer'))
                $actual = $reply.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()
                Check ([int]$reply.StatusCode -eq 200 -and
                    [Convert]::ToBase64String($actual) -ceq [Convert]::ToBase64String($expected)) 'HTTP serves exactly the exported DER'
                Check ($reply.Headers.GetValues('Access-Control-Allow-Origin') -contains '*' -and
                    $reply.Headers.CacheControl.NoStore -and $reply.Content.Headers.ContentType.MediaType -eq 'application/pkix-cert') 'public root CORS, cache and content type'
            } finally { $reply.Dispose() }
            $fingerprint = Get-AuthorityPin $Site
            $url = Get-RootLink 'CLASS-PC' $fingerprint $port
            Check ($url -ceq "https://y26084670-blip.github.io/clark-editor/ClarkServerInstall.html#trust=CLASS-PC&sha256=$fingerprint") 'installer link binds host and exported SHA-256'
            Reject { Get-RootLink 'CLASS-PC' ('0' * 64) $port } 'no client link if served certificate differs from pin'
            Put (Join-Path $Site 'caddy/trust/other.txt') 'not public'
            foreach ($target in 'GET /', 'GET /api/capabilities', 'GET /clark-editor/', 'GET /other.txt', 'GET /CLARK-RootCA.cer?extra=1',
                     'GET /CLARK-RootCA.cer/', 'GET /pki/pki/authorities/local/root.key', 'GET /Install-ClarkTrust.ps1',
                     'POST /CLARK-RootCA.cer', 'HEAD /CLARK-RootCA.cer', 'GET /CLARK-RootCA.cer foreign.example') {
                $method, $path, $hostOverride = $target.Split(' ')
                $request = [Net.Http.HttpRequestMessage]::new([Net.Http.HttpMethod]::new($method), $path)
                try {
                    if ($hostOverride) { $request.Headers.Host = $hostOverride }
                    $reply = $client.SendAsync($request).GetAwaiter().GetResult()
                    try {
                        Check ([int]$reply.StatusCode -eq 404 -and !$reply.Headers.Contains('Access-Control-Allow-Origin')) "no HTTP access or redirect for $target"
                    } finally { $reply.Dispose() }
                } finally { $request.Dispose() }
            }
        } finally { $client.Dispose() }
    } finally {
        if (!$server.HasExited) { $server.Kill() }
        [void] $server.WaitForExit(5000)
        $server.Dispose()
    }
}

function Test-WorkerPowerShell {
    $dir = Join-Path $work 'worker check'
    $launcher = Join-Path $dir 'Invoke-ClarkSolver.ps1'
    $log = Join-Path $dir 'worker-powershell.log'
    Put $launcher "throw 'The probe must never invoke this launcher'"
    New-WorkerPowerShellProbe $dir
    $probe = Join-Path $dir 'Test-ClarkPowerShell.ps1'
    & $probe -LauncherPath $launcher
    Put $launcher 'if ('
    Reject { & $probe -LauncherPath $launcher } 'worker probe detects invalid launcher syntax'
    [IO.File]::Delete($launcher)
    Reject { & $probe -LauncherPath $launcher } 'worker probe detects missing launcher'
    Check ($null -eq (Get-WorkerPowerShellResult $log 715)) 'no result before service startup'
    Put $log "output before result`r`nCLARK 715 0`r`n"
    Check ((Get-WorkerPowerShellResult $log 715) -ceq 0) 'current worker completed the PowerShell probe'
    Check ($null -eq (Get-WorkerPowerShellResult $log 716)) 'stale worker result ignored'
    Put $log 'CLARK 716 1'
    Check ((Get-WorkerPowerShellResult $log 716) -ceq 1) 'worker PowerShell failure is reported'
}

try {
    Test-WorkerPowerShell
    Test-NetworkDiscovery
    Test-NetworkChoice
    Test-FirewallRules
    Test-FirewallPolicy
    $svc = [pscustomobject]@{ State='Running'; StartName='NT SERVICE\ClarkJobApi'; PathName='D:\CLARK-Server\web\JobServer.exe --caddy' }
    Assert-ServiceIdentity $svc 'ClarkJobApi' $svc.PathName
    Reject { Assert-ServiceIdentity $svc 'ClarkJobApi' 'foreign.exe' } 'foreign service path is rejected'
    Reject { Assert-ServiceIdentity $svc 'ClarkCaddy' $svc.PathName } 'foreign service identity is rejected'

    $states.Enqueue($false)
    Check (!(Suspend-ClarkServer 'stub' 'stub') -and ($events -join ',') -eq 'check') 'active queue leaves all services running'
    $events.Clear()
    $states.Enqueue($true); $states.Enqueue($false)
    Check (!(Suspend-ClarkServer 'stub' 'stub') -and ($events -join ',') -eq 'check,stop-ClarkJobApi,check') 'last-second upload never stops worker'
    $events.Clear()
    $states.Enqueue($true); $states.Enqueue($true)
    Check ((Suspend-ClarkServer 'stub' 'stub') -and ($events -join ',') -eq
        'check,stop-ClarkJobApi,check,stop-ClarkJobWorker,stop-ClarkCaddy') 'queue barrier before worker stop'

    $old = Join-Path $work 'Editor'
    $new = Join-Path $work 'Incoming'
    $gui = '{"component":"editor","version":"5.2.0","base":"/clark-editor/"}'
    Put (Join-Path $old 'index.html') 'index'
    Put (Join-Path $new 'clark-gui.json') $gui
    Put (Join-Path $old 'clark-gui.json') ($gui.Replace('5.2.0','5.10.0'))
    Check ((Get-GuiSource $new $old 'editor') -eq $old) 'never downgrade newer live GUI'
    Put (Join-Path $old 'clark-gui.json') $gui
    Check ((Get-GuiSource $new $old 'editor') -eq $new) 'reinstall same GUI version from bundle'
    Put (Join-Path $old 'clark-gui.json') ($gui.Replace('5.2.0','5.1.0'))
    Check ((Get-GuiSource $new $old 'editor') -eq $new) 'replace live 5.1 Editor with queue-aware 5.2'

    $test = Join-Path $work 'switch'
    $target = Join-Path $test 'live'
    $staged = Join-Path $test 'stage'
    $saved = Join-Path $test 'saved'
    [void] [IO.Directory]::CreateDirectory($saved)
    Put (Join-Path $target 'web/old') 'old'
    Put (Join-Path $target 'Update-ClarkGui.ps1') 'prior'
    Put (Join-Path $staged 'web/new') 'new'
    Put (Join-Path $staged 'Update-ClarkGui.ps1') 'next'
    $history = [Collections.Stack]::new()
    Reject { Switch-ServerFiles $target $staged $saved @('web','Update-ClarkGui.ps1','missing') $history } 'failed move after two replacements'
    Check ((ReadText (Join-Path $target 'web/new')) -eq 'new') 'new tree installed before failure'
    Restore-ServerFiles $history
    Check ((ReadText (Join-Path $target 'web/old')) -eq 'old' -and
        (ReadText (Join-Path $target 'Update-ClarkGui.ps1')) -eq 'prior' -and $history.Count -eq 0) 'reverse journal restores files and directories'

    $services = [ordered]@{ ClarkJobWorker='worker'; ClarkJobApi='api'; ClarkCaddy='proxy' }
    $registered = @{}
    foreach ($name in $services.Keys) { $registered[$name] = [pscustomobject]@{ State='Running' } }
    $installed = $true
    $UseCurrent = $true
    $Repair = $false
    $DnsName = 'class.example'
    $jobs = Join-Path $base 'jobs'
    $database = Join-Path $jobs 'queue.sqlite'
    $windowsAcl = [Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT
    if ($windowsAcl) {
        Test-ExistingRoot $base
        $keys = Join-Path $work 'private-key-test'
        [void] [IO.Directory]::CreateDirectory($keys)
        $sid = [Security.Principal.SecurityIdentifier]::new('S-1-5-19')
        New-WorkstationAdminKey $keys $sid
        $keyFile = Join-Path $keys 'workstation-admin.key'
        $acl = Get-Acl -LiteralPath $keyFile
        $rules = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])
        $allowed = @('S-1-5-18','S-1-5-32-544',$sid.Value,[Security.Principal.WindowsIdentity]::GetCurrent().User.Value)
        Check ((ReadText $keyFile) -cmatch '^[0-9A-F]{64}$' -and $acl.AreAccessRulesProtected -and
            !($rules | Where-Object { $_.IsInherited -or $_.IdentityReference.Value -notin $allowed }) -and
            ($rules | Where-Object { $_.IdentityReference.Value -eq $sid.Value -and
                ($_.FileSystemRights -band [Security.AccessControl.FileSystemRights]::ReadData) })) 'admin key private ACL and API read grant'
        Reject { New-WorkstationAdminKey $keys $sid } 'never overwrite an existing key in staging'
    }
    else { function Copy-ServerAccess($Root, $Next) {} }
    $fixtures = @('web/appsettings.json','worker/appsettings.json','caddy/server.pem','caddy/server.key',
                  'caddy/Caddyfile','web/workstations.json')
    foreach ($file in $fixtures) { Put (Join-Path $base $file) $file }
    Put (Join-Path $base 'web/old') '1.1.0'
    Put (Join-Path $base 'www/clark-editor/index.html') 'old'
    Put (Join-Path $base 'www/clark-viewer/index.html') 'old'
    Put (Join-Path $base 'Update-ClarkGui.ps1') 'old'
    Put $database 'jobs'
    Put (Join-Path $jobs 'registrations.sqlite') 'profiles'
    Put (Join-Path $jobs 'queue.sqlite-wal') 'wal'
    Put (Join-Path $jobs 'result.txt') 'calculation'
    Put (Join-Path $base 'maintenance/admin') 'private'
    $legacy = Join-Path $base 'bak-0123cafe'
    Put (Join-Path $legacy 'web/old') 'prior'
    Put (Join-Path $base 'www-bak-1234abcd/keep') 'prior GUI'
    function Test-TemporaryCopies([string] $Phase) {
        $dirs = @(Get-ChildItem -LiteralPath $base -Directory -Force | Where-Object {
            $_.Name -match '^(bak|www-bak|n|g)-' })
        Check ($dirs.Count -eq 2 -and (ReadText (Join-Path $legacy 'web/old')) -eq 'prior' -and
            (ReadText (Join-Path $base 'www-bak-1234abcd/keep')) -eq 'prior GUI') "$Phase leaves only pre-existing copies"
    }
    if ($windowsAcl) { $initialAccess = Set-TestAccess $base }
    function Copy-ClarkPrograms($Next) {
        foreach ($file in $fixtures) { Put (Join-Path $Next $file) $file }
        Put (Join-Path $Next 'web/new') '1.2.0'
        Put (Join-Path $Next 'www/clark-editor/index.html') 'new'
        Put (Join-Path $Next 'www/clark-viewer/index.html') 'new'
        Put (Join-Path $Next 'Update-ClarkGui.ps1') 'new'
        Put (Join-Path $Next '.clark-install.json') 'state'
        if ($autoTls) {
            Put (Join-Path $Next 'Install-ClarkTrust.ps1') 'helper'
            Put (Join-Path $Next 'CLARK-RootCA.cer') 'public'
            if ($freshCa) {
                Put (Join-Path $Next 'pki/private') 'original'
                Put (Join-Path $Next '.clark-root.sha256') ('A' * 64)
            }
        }
    }
    function Set-ServerPermissions($Next) {}
    function Confirm-ClarkServer($SiteName) {
        if (!(Test-Path -LiteralPath (Join-Path $backup 'worker/appsettings.json'))) {
            throw 'Temporary backup missing before health check'
        }
        if ($failHealth) { throw 'simulated health failure' }
    }
    $failHealth = $true
    $events.Clear()
    $states.Enqueue($true); $states.Enqueue($false)
    $result = Invoke-ServerUpgrade
    Check ($result -eq 'Deferred' -and $events.Contains('start-ClarkJobApi') -and
        !$events.Contains('stop-ClarkJobWorker')) 'late upload restores API and defers update'
    Test-TemporaryCopies 'Deferred update'
    $events.Clear()
    foreach ($i in 1..4) { $states.Enqueue($true) }
    $message = ''
    try { Invoke-ServerUpgrade } catch { $message = $_.Exception.Message }
    Check ($message -eq 'simulated health failure') "failed health check rolled back ($message)"
    Check ((ReadText (Join-Path $base 'web/old')) -eq '1.1.0' -and
        !(Test-Path -LiteralPath (Join-Path $base '.clark-install.json'))) 'previous unmarked installation restored'
    if ($windowsAcl) { Check-TestAccess $base $initialAccess 'rollback' }
    Test-TemporaryCopies 'Successful rollback'
    Check (($events | Where-Object { $_ -eq 'start-ClarkJobApi' }).Count -eq 2) 'API restarted after rollback'
    $states.Enqueue($true); $states.Enqueue($true)
    $failHealth = $false
    Invoke-ServerUpgrade
    Check ((ReadText (Join-Path $base 'web/new')) -eq '1.2.0' -and
        (ReadText (Join-Path $base 'www/clark-editor/index.html')) -eq 'new') 'upgraded binaries and website'
    Test-TemporaryCopies 'Successful upgrade'
    if ($windowsAcl) { Check-TestAccess $base $initialAccess 'upgrade' }
    Check ((ReadText (Join-Path $jobs 'registrations.sqlite')) -eq 'profiles') 'keep registrations across upgrade and rollback'
    Check ((ReadText $database) -eq 'jobs' -and (ReadText (Join-Path $jobs 'queue.sqlite-wal')) -eq 'wal' -and
        (ReadText (Join-Path $jobs 'result.txt')) -eq 'calculation') 'preserve jobs, WAL and results'
    Check ((ReadText (Join-Path $base 'web/workstations.json')) -eq 'web/workstations.json' -and
        (ReadText (Join-Path $base 'maintenance/admin')) -eq 'private') 'preserve lesson and private maintenance data'
    foreach ($file in $fixtures) { Put (Join-Path $staged $file) $file }
    Put (Join-Path $staged 'web/workstations.json') 'different lesson'
    Reject { Assert-SettingsUnchanged $staged } 'detect a concurrent lesson change'

    $autoTls = $true
    $freshCa = $true
    $UseCurrent = $false
    $caDir = Join-Path $base 'pki'
    $pinPath = Join-Path $base '.clark-root.sha256'
    Check (Test-NewAuthority $base $false $null) 'only a new site can create a CA'
    Reject { Test-NewAuthority $base $true $null } 'lost CA cannot silently rotate'
    Reject { Test-NewAuthority $base $false ([pscustomobject]@{rootSha256='prior'}) } 'retained CA marker prevents rotation'
    Put $pinPath ('B' * 64)
    Reject { Test-NewAuthority $base $false $null } 'partial CA state'
    [IO.File]::Delete($pinPath)
    $template = [IO.File]::ReadAllText((Join-Path $PSScriptRoot '../deployment/Caddyfile.auto'))
    $DnsName = 'localhost'
    $text = New-SiteConfig ('0' * 64)
    Check ($text.Contains('https://localhost {') -and !$text.Contains('https://localhost,') -and
        $text.Contains('skip_install_trust') -and !$text.Contains(':80 {')) 'one localhost site and explicit trust management'
    $DnsName = 'CLASS-PC'
    $text = New-SiteConfig ('0' * 64)
    Check ($text.Contains('https://CLASS-PC, https://localhost {') -and !$text.Contains('__BASE__')) 'classroom and local aliases'
    $manual = New-SiteConfig ('0' * 64) -ServeRoot $false
    Check (!$manual.Contains(':80 {') -and $manual.Contains('https://CLASS-PC')) 'manual mode keeps the TLS site'
    $upgraded = New-SiteConfig ('0' * 64) -Current ($manual.Replace("`r`n","`n")) -ServeRoot $true
    Check ($upgraded.Replace("`r`n","`n").TrimEnd() -ceq $text.Replace("`r`n","`n").TrimEnd()) 'add HTTP to the stock pre-upgrade configuration'
    Check ((New-SiteConfig ('0' * 64) -Current $text -ServeRoot $false).TrimEnd() -ceq $manual.TrimEnd()) 'revert to manual mode if port becomes unavailable'
    $previousHttp = $text.Replace('remote_ip private_ranges fe80::/64', 'remote_ip private_ranges')
    Check ($previousHttp -cne $text -and
        (New-SiteConfig ('0' * 64) -Current $previousHttp) -ceq $text) 'add link-local root delivery to the previous stock HTTP site'
    Check ((New-SiteConfig ('0' * 64) -Current $previousHttp -ServeRoot $false) -ceq $manual) 'remove previous stock HTTP site if port is unavailable'
    $customHttp = $previousHttp.Replace('remote_ip private_ranges','remote_ip 10.1.0.0/24')
    Check ($customHttp -cne $previousHttp -and (New-SiteConfig ('0' * 64) -Current $customHttp) -ceq $customHttp) 'preserve custom HTTP address restrictions'
    $custom = $manual.Replace('header X-Content-Type-Options nosniff', 'header X-Custom-Site yes')
    Check ($custom -cne $manual -and (New-SiteConfig ('0' * 64) -Current $custom -ServeRoot $true) -ceq $custom) 'preserve operator configuration'
    Put (Join-Path $staged 'web/workstations.json') 'web/workstations.json'
    Put (Join-Path $staged 'caddy/Caddyfile') $upgraded
    Put (Join-Path $base 'caddy/Caddyfile') $manual
    Assert-SettingsUnchanged $staged $manual
    Put (Join-Path $base 'caddy/Caddyfile') $custom
    Reject { Assert-SettingsUnchanged $staged $manual } 'detect concurrent edits during stock Caddy upgrade'
    Put (Join-Path $base 'caddy/Caddyfile') 'caddy/Caddyfile'
    $proxy = @{ ClarkCaddy = @{ State = 'Running'; ProcessId = 123 } }
    $own = [pscustomobject]@{ LocalPort=80; OwningProcess=123 }
    $other = [pscustomobject]@{ LocalPort=80; OwningProcess=456 }
    Check (Test-RootPortAvailable @{} @()) 'available port 80 on first install'
    Check (Test-RootPortAvailable $proxy @($own)) 'current Caddy can rebind port 80'
    Check (!(Test-RootPortAvailable $proxy @($own,$other))) 'foreign HTTP listener requires manual mode'
    if ($CaddyExe) {
        # Use the actual Caddy storage layout and root. Keep the system store untouched.
        $trustScript = (Resolve-Path (Join-Path $PSScriptRoot '../deployment/Install-ClarkTrust.ps1')).Path
        . $trustScript
        $utf8 = [Text.UTF8Encoding]::new($false)
        if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
            function Test-ClarkRootSignature($Certificate) {
                $pem = Join-Path $work 'test-root.pem'
                $certText = [Convert]::ToBase64String($Certificate.RawData, [Base64FormattingOptions]::InsertLineBreaks)
                [IO.File]::WriteAllText($pem, "-----BEGIN CERTIFICATE-----`n$certText`n-----END CERTIFICATE-----`n")
                & openssl verify -check_ss_sig -CAfile $pem $pem 2>&1 | Out-Null
                return $LASTEXITCODE -eq 0
            }
        }
        $testStore = @{ present = $false }
        function Set-ClarkRootStore($Certificate, $Sha256, [switch] $Remove) {
            $changed = $testStore.present -eq $Remove.IsPresent
            $testStore.present = !$Remove
            return $changed
        }
        Assert-ConfiguredTls
        Check (!(Test-Path -LiteralPath $caDir)) 'check only creates no keys'
        $tmp = Join-Path $work 'site'
        $config = $text.Replace($base.Replace('\','/'), $tmp.Replace('\','/'))
        Test-CaddyConfig $CaddyExe $config
        Export-Authority $tmp
        $pin = Get-AuthorityPin $tmp
        Check ($pin -ceq (Get-FileHash -LiteralPath (Join-Path $tmp 'CLARK-RootCA.cer') -Algorithm SHA256).Hash) 'real public export and DER pin'
        Test-RootDownload $config $tmp
        foreach ($attempt in 1,2) {
            $entry = Install-ServerTrust $tmp $pin
            try { Check ($entry.Added -eq ($attempt -eq 1)) "idempotent trust $attempt" }
            finally { $entry.Certificate.Dispose() }
        }
        Test-CaddyConfig $CaddyExe $config
        Check ((Get-AuthorityPin $tmp) -ceq $pin) 'repeated Caddy provisioning keeps the root'
        Reject { Install-ServerTrust $tmp ('0' * 64) } 'unexpected root switch'
        Put (Join-Path $tmp '.clark-root.sha256') ('0' * 64)
        Reject { Get-AuthorityPin $tmp } 'modified pin refused'
        Put (Join-Path $tmp '.clark-root.sha256') $pin
        [IO.File]::Delete((Join-Path $tmp 'pki/pki/authorities/local/root.key'))
        Reject { Get-AuthorityPin $tmp } 'missing private key refused'
    }
    function Install-ServerTrust($Root, $Expected) {
        $events.Add('trust')
        return @{ Certificate = [IO.MemoryStream]::new(); Sha256 = 'A' * 64; Added = $newTrust }
    }
    function Undo-ClarkRootTrust($Certificate, $Sha256) { $events.Add('undo') }
    $failHealth = $true
    foreach ($newTrust in $true,$false) {
        $events.Clear()
        foreach ($i in 1..4) { $states.Enqueue($true) }
        Reject { Invoke-ServerUpgrade } 'failed auto TLS health check'
        Check ($events.Contains('trust') -and $events.IndexOf('trust') -lt $events.IndexOf('start-ClarkJobWorker') -and
            $events.Contains('undo') -eq $newTrust -and !(Test-Path -LiteralPath $caDir) -and !(Test-Path -LiteralPath $pinPath)) 'rollback only additions made during this switch'
    }
    $failHealth = $false
    $newTrust = $true
    $states.Enqueue($true); $states.Enqueue($true)
    Invoke-ServerUpgrade
    Check (!(Test-NewAuthority $base $true $null) -and (ReadText (Join-Path $base 'CLARK-RootCA.cer')) -eq 'public') 'first CA switched with public export'
    $newTrust = $false
    $freshCa = $false
    $UseCurrent = $true
    $fixtures = @($fixtures | Where-Object { $_ -notmatch '\.(pem|key)$' })
    $states.Enqueue($true); $states.Enqueue($true)
    Invoke-ServerUpgrade
    Check ((ReadText (Join-Path $caDir 'private')) -eq 'original' -and (ReadText $pinPath) -eq ('A' * 64) -and
        !(Test-Path -LiteralPath (Join-Path $base 'caddy/server.key'))) 'reuse CA without external key files'
    Test-TemporaryCopies 'Repeated TLS upgrade'

    $scratch = Join-Path $work 'test-cleanup'
    Put (Join-Path $scratch 'web/keep') 'check first'
    $link = Join-Path $scratch 'web/junction'
    $kind = if ($windowsAcl) { 'Junction' } else { 'SymbolicLink' }
    [void] (New-Item -ItemType $kind -Path $link -Target $jobs)
    try {
        Remove-UpgradeTree $scratch @('web') 3>$null
        Check ((ReadText (Join-Path $scratch 'web/keep')) -eq 'check first' -and
            (ReadText $database) -eq 'jobs') 'check for nested links before deleting any file'
    } finally {
        if ($windowsAcl) { [IO.Directory]::Delete($link) } else { [IO.File]::Delete($link) }
    }

    # An unexpected file must remain intact. Failure to clean a backup is not
    # grounds for rolling back the verified application.
    Put (Join-Path $base 'www/custom.txt') 'private'
    $states.Enqueue($true); $states.Enqueue($true)
    $messages = @(Invoke-ServerUpgrade 3>&1)
    $retained = @(Get-ChildItem -LiteralPath $base -Directory -Filter 'bak-*' | Where-Object { $_.FullName -ne $legacy })
    Check ($retained.Count -eq 1 -and ($messages -join ' ').Contains($retained[0].FullName) -and
        (ReadText (Join-Path $retained[0].FullName 'www/custom.txt')) -eq 'private' -and
        !(Test-Path -LiteralPath (Join-Path $base 'www/custom.txt'))) 'warn about retained folder without rolling back'

    # A new job prevents the reverse switch. Preserve both sides and identify
    # their matching paths so an administrator can distinguish them from old copies.
    Put (Join-Path $base 'web/before-failure') 'old'
    $failHealth = $true
    $states.Enqueue($true); $states.Enqueue($true); $states.Enqueue($false)
    $message = ''
    try { Invoke-ServerUpgrade } catch { $message = $_.Exception.Message }
    $stage = @(Get-ChildItem -LiteralPath $base -Directory -Filter 'n-*')
    Check ($stage.Count -eq 1) 'unfinished rollback keeps its staging folder'
    $saved = Join-Path $base ('bak-' + $stage[0].Name.Substring(2))
    Check ($message.Contains('simulated health failure') -and $message.Contains($stage[0].FullName) -and
        $message.Contains($saved) -and (ReadText (Join-Path $saved 'web/before-failure')) -eq 'old' -and
        (ReadText (Join-Path $jobs 'result.txt')) -eq 'calculation' -and
        (ReadText (Join-Path $caDir 'private')) -eq 'original') 'busy queue preserves rollback files, CA and results'
} finally {
    if ([IO.Directory]::Exists($work)) { [IO.Directory]::Delete($work, $true) }
}
