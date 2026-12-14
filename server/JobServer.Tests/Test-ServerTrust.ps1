#Requires -Version 5.1
# Generate a throwaway ECDSA CA. The system certificate store is never opened.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../deployment/Install-ClarkTrust.ps1')

function Check($Condition, $Label) {
    if (!$Condition) { throw "FAILED $Label" }
    Write-Host "PASS $Label"
}
function Reject([scriptblock] $Operation, [string] $Label) {
    try { & $Operation | Out-Null }
    catch { Write-Host "PASS $Label"; return }
    throw "Accepted $Label"
}
function To-Pem($Bytes) {
    $data = [Convert]::ToBase64String($Bytes, [Base64FormattingOptions]::InsertLineBreaks)
    return "-----BEGIN CERTIFICATE-----`r`n$data`r`n-----END CERTIFICATE-----`r`n"
}
function New-TestCertificate([bool] $Ca, [string] $Usage, [int] $From, [int] $Until) {
    $request = [Security.Cryptography.X509Certificates.CertificateRequest]::new(
        'CN=CLARK test', $key, [Security.Cryptography.HashAlgorithmName]::SHA256)
    $request.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new(
        $Ca,$Ca,1,$true))
    $request.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new(
        [Security.Cryptography.X509Certificates.X509KeyUsageFlags] $Usage, $true))
    return $request.CreateSelfSigned([DateTimeOffset]::UtcNow.AddDays($From), [DateTimeOffset]::UtcNow.AddDays($Until))
}

# This is the only access point to the LocalMachine store in the installer.
$stub = @{ data = @{}; attempts = 0; prompts = 0; input = '' }
function Set-ClarkRootStore($Certificate, $Sha256, [switch] $Remove) {
    $stub.attempts++
    if ($Remove) { $stub.data.Remove($Sha256); return $true }
    if ($stub.data.ContainsKey($Sha256)) { return $false }
    $stub.data[$Sha256] = $Certificate.Subject
    return $true
}
function Read-Host($Prompt) {
    $stub.prompts++
    return $stub.input
}
$work = Join-Path ([IO.Path]::GetTempPath()) ('ct-' + [guid]::NewGuid().ToString('N'))
[void] [IO.Directory]::CreateDirectory($work)
if ([Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT) {
    # Exercise the production crypt32 signature check in Windows PowerShell.
    $key = [Security.Cryptography.ECDsaCng]::new(256)
} else {
    $key = [Security.Cryptography.ECDsa]::Create([Security.Cryptography.ECCurve+NamedCurves]::nistP256)
    function Test-ClarkRootSignature($Certificate) {
        $file = Join-Path $work 'crt.pem'
        [IO.File]::WriteAllText($file, (To-Pem $Certificate.RawData))
        & openssl verify -check_ss_sig -CAfile $file $file 2>&1 | Out-Null
        return $LASTEXITCODE -eq 0
    }
}
$der = Join-Path $work 'CLARK-RootCA.cer'
$pem = Join-Path $work 'root.crt'
$bad = Join-Path $work 'invalid.cer'
$issued = $null
$public = $null
try {
    $issued = New-TestCertificate $true 'KeyCertSign, CrlSign' -1 1
    [IO.File]::WriteAllBytes($der, $issued.RawData)
    [IO.File]::WriteAllText($pem, (To-Pem $issued.RawData))
    $expected = (Get-FileHash -LiteralPath $der -Algorithm SHA256).Hash
    $public = Read-ClarkRootCertificate -Path $der
    Check (!$public.HasPrivateKey -and (Get-ClarkRootSha256 $public) -ceq $expected) 'read public DER and compute SHA-256'
    $fromPem = Read-ClarkRootCertificate -Path $pem
    try { Check ((Get-ClarkRootSha256 $fromPem) -ceq $expected) 'PEM and DER fingerprints match' }
    finally { $fromPem.Dispose() }

    Reject { Install-ClarkRootTrust $issued $expected } 'private key in memory'
    Reject { Install-ClarkRootTrust $public ('0' * 64) } 'incorrect fingerprint'
    Reject { Install-ClarkRootTrust $public ($expected + ' ') } 'trailing characters in fingerprint'
    Reject { Invoke-ClarkTrust $der } 'blank independent fingerprint'
    Check ($stub.prompts -eq 1 -and $stub.attempts -eq 0) 'no implicit trust, even without arguments'

    $tampered = $issued.RawData
    $tampered[-1] = $tampered[-1] -bxor 1
    [IO.File]::WriteAllBytes($bad, $tampered)
    Reject { Read-ClarkRootCertificate $bad } 'invalid self-signature'
    [IO.File]::WriteAllBytes($bad, [byte[]]($issued.RawData + @(0)))
    Reject { Read-ClarkRootCertificate $bad } 'trailing bytes in DER'
    [IO.File]::WriteAllText($bad, ((To-Pem $issued.RawData) * 2))
    Reject { Read-ClarkRootCertificate $bad } 'chain instead of one root'
    [IO.File]::WriteAllText($bad, ((To-Pem $issued.RawData) + '-----BEGIN PRIVATE KEY-----'))
    Reject { Read-ClarkRootCertificate $bad } 'extra key material'
    [IO.File]::WriteAllText($bad, ('a' * 131073))
    Reject { Read-ClarkRootCertificate $bad } 'oversize certificate'
    foreach ($case in @(
        @($false, 'DigitalSignature', -1, 1, 'leaf certificate'),
        @($true, 'DigitalSignature', -1, 1, 'CA without certificate-signing usage'),
        @($true, 'KeyCertSign', -2, -1, 'expired certificate'),
        @($true, 'KeyCertSign', 1, 2, 'not yet valid certificate')
    )) {
        $invalid = New-TestCertificate $case[0] $case[1] $case[2] $case[3]
        try { [IO.File]::WriteAllBytes($bad, $invalid.RawData) } finally { $invalid.Dispose() }
        Reject { Read-ClarkRootCertificate $bad } $case[4]
    }
    Check ($stub.attempts -eq 0) 'all malformed inputs rejected before store access'

    $added = Install-ClarkRootTrust -Certificate $public -Sha256 $expected.ToLowerInvariant()
    Check ($added -is [bool] -and $added -and $stub.data.Count -eq 1) 'server initial trust'
    $stub.input = $expected
    Invoke-ClarkTrust $der
    Check ($stub.prompts -eq 2 -and $stub.data.Count -eq 1) 'client on server must still confirm fingerprint'
    Check (!(Install-ClarkRootTrust $public $expected)) 'repeat trust leaves existing entry unchanged'
    Reject { Undo-ClarkRootTrust $public ('0' * 64) } 'rollback requires matching certificate'
    Check ($stub.data.Count -eq 1) 'wrong rollback keeps existing root'
    Undo-ClarkRootTrust -Certificate $public -Sha256 $expected
    Check (!$stub.data.Count) 'undo exact install'
    Invoke-ClarkTrust -CertificatePath $pem -Sha256 $expected
    Check ($stub.prompts -eq 2 -and $stub.data.Count -eq 1) 'unattended client with pinned SHA-256'
} finally {
    if ($public) { $public.Dispose() }
    if ($issued) { $issued.Dispose() }
    $key.Dispose()
    [IO.Directory]::Delete($work, $true)
}
