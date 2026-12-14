#Requires -Version 5.1
# Временный комплект содержит только имитацию установщика. Службы, домен,
# сеть и системные хранилища сертификатов не используются.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$work = Join-Path ([IO.Path]::GetTempPath()) ('clark-' + [guid]::NewGuid().ToString('N'))
$bundle = Join-Path $work 'Тест комплекта'
$tls = Join-Path $work 'TLS'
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
      $EditorDist, $ViewerDist, $Workstations)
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
    foreach ($relative in 'TLS/server.key', 'Тест комплекта/JobServer/Caddyfile.workstation') {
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
