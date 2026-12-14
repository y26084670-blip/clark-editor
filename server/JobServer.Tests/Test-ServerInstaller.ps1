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
try {
    [void] [IO.Directory]::CreateDirectory($tls)
    foreach ($folder in 'JobServer', 'Caddy', 'Editor', 'Viewer') {
        [void] [IO.Directory]::CreateDirectory((Join-Path $bundle $folder))
    }
    [IO.File]::Copy((Join-Path $PSScriptRoot '../deployment/Install-ClarkServer.ps1'), $entry)
    [IO.File]::WriteAllText((Join-Path $bundle 'JobServer/Install-CaddyJobServer.ps1'), @'
[CmdletBinding()]
param($Drive, $DnsName, $Groups, $CaddyExe, $TlsCertificate, $TlsKey, $ClientRootSha256, $EditorDist, $ViewerDist)
[IO.File]::WriteAllText((Join-Path $PSScriptRoot 'called'), 'called')
return $PSBoundParameters
'@)
    foreach ($file in 'server-bundle.json', 'Caddy/caddy.exe', 'JobServer/JobServer.exe',
                      'JobServer/Update-ClarkGui.ps1', 'Editor/index.html', 'Editor/clark-gui.json',
                      'Viewer/index.html', 'Viewer/clark-gui.json') {
        [IO.File]::WriteAllText((Join-Path $bundle $file), 'fixture')
    }
    foreach ($file in 'server.pem', 'server.key') {
        [IO.File]::WriteAllText((Join-Path $tls $file), 'fixture')
    }
    $der = Join-Path $tls 'user-root.der'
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
    Check ($actual.Drive -eq 'D' -and $actual.DnsName -eq $params.DnsName -and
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
