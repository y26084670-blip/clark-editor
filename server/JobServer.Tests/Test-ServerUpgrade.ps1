#Requires -Version 5.1
# Exercise the real validation, queue barriers and file switch. Services, ACLs
# and the HTTP endpoint are simulated; no system services or tasks are changed.
Set-StrictMode -Version Latest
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
    $gui = '{"component":"editor","version":"5.1.0","base":"/clark-editor/"}'
    Put (Join-Path $old 'index.html') 'index'
    Put (Join-Path $new 'clark-gui.json') $gui
    Put (Join-Path $old 'clark-gui.json') ($gui.Replace('5.1.0','5.10.0'))
    Check ((Get-GuiSource $new $old 'editor') -eq $old) 'never downgrade newer live GUI'
    Put (Join-Path $old 'clark-gui.json') $gui
    Check ((Get-GuiSource $new $old 'editor') -eq $new) 'reinstall same GUI version from bundle'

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
} finally {
    if ([IO.Directory]::Exists($work)) { [IO.Directory]::Delete($work, $true) }
}
