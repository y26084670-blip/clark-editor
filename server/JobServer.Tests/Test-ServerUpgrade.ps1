#Requires -Version 5.1
# Exercise the real validation, queue barriers and file switch. Services, ACLs
# and the HTTP endpoint are simulated; no system services or tasks are changed.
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

try {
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
    $fixtures = @('web/appsettings.json','worker/appsettings.json','caddy/server.pem','caddy/server.key',
                  'caddy/Caddyfile','web/workstations.json')
    foreach ($file in $fixtures) { Put (Join-Path $base $file) $file }
    Put (Join-Path $base 'web/old') '1.1.0'
    Put (Join-Path $base 'www/index.html') 'old'
    Put (Join-Path $base 'Update-ClarkGui.ps1') 'old'
    Put $database 'jobs'
    Put (Join-Path $jobs 'queue.sqlite-wal') 'wal'
    Put (Join-Path $jobs 'result.txt') 'calculation'
    Put (Join-Path $base 'maintenance/admin') 'private'
    function Copy-ClarkPrograms($Next) {
        foreach ($file in $fixtures) { Put (Join-Path $Next $file) $file }
        Put (Join-Path $Next 'web/new') '1.2.0'
        Put (Join-Path $Next 'www/index.html') 'new'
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
    function Confirm-ClarkServer($SiteName) { if ($failHealth) { throw 'simulated health failure' } }
    $failHealth = $true
    $events.Clear()
    $states.Enqueue($true); $states.Enqueue($false)
    $result = Invoke-ServerUpgrade
    Check ($result -eq 'Deferred' -and $events.Contains('start-ClarkJobApi') -and
        !$events.Contains('stop-ClarkJobWorker')) 'late upload restores API and defers update'
    $events.Clear()
    foreach ($i in 1..4) { $states.Enqueue($true) }
    $message = ''
    try { Invoke-ServerUpgrade } catch { $message = $_.Exception.Message }
    Check ($message -eq 'simulated health failure') "failed health check rolled back ($message)"
    Check ((ReadText (Join-Path $base 'web/old')) -eq '1.1.0' -and
        !(Test-Path -LiteralPath (Join-Path $base '.clark-install.json'))) 'previous unmarked installation restored'
    Check (($events | Where-Object { $_ -eq 'start-ClarkJobApi' }).Count -eq 2) 'API restarted after rollback'
    $states.Enqueue($true); $states.Enqueue($true)
    $failHealth = $false
    Invoke-ServerUpgrade
    Check ((ReadText (Join-Path $base 'web/new')) -eq '1.2.0' -and
        (ReadText (Join-Path $base 'www/index.html')) -eq 'new') 'upgraded binaries and website'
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
        $text.Contains('skip_install_trust')) 'one localhost site and explicit trust management'
    $DnsName = 'CLASS-PC'
    $text = New-SiteConfig ('0' * 64)
    Check ($text.Contains('https://CLASS-PC, https://localhost {') -and !$text.Contains('__BASE__')) 'classroom and local aliases'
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
} finally {
    if ([IO.Directory]::Exists($work)) { [IO.Directory]::Delete($work, $true) }
}
