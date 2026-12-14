#Requires -Version 5.1
#Requires -RunAsAdministrator
<#
.SYNOPSIS
Устанавливает доверие к проверенному корню CLARK в Windows для всего компьютера.
.DESCRIPTION
Сохраните рядом CLARK-RootCA.cer с сервера. Получите SHA-256 отдельно от файла
у администратора. Используется отпечаток DER, в том числе при чтении PEM.
На сервере эти же функции вызывает установщик. Передавать закрытые ключи нельзя.
#>
[CmdletBinding()]
param(
    [string] $CertificatePath = (Join-Path $PSScriptRoot 'CLARK-RootCA.cer'),
    [string] $Sha256
)

function Get-ClarkRootSha256 {
    param([Parameter(Mandatory)] [Security.Cryptography.X509Certificates.X509Certificate2] $Certificate)
    $hash = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($hash.ComputeHash($Certificate.RawData)).Replace('-', '') }
    finally { $hash.Dispose() }
}

# A chain builder can treat an existing trust anchor as valid without checking
# the signature on the root itself. Verify its signature with its own public key.
function Test-ClarkRootSignature($Certificate) {
    if (!('Clark.TrustNative' -as [type])) {
        Add-Type -Namespace Clark -Name TrustNative -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("crypt32.dll", ExactSpelling=true)]
public static extern bool CryptVerifyCertificateSignatureEx(
    System.IntPtr provider, uint encoding, uint subjectType, System.IntPtr subject,
    uint issuerType, System.IntPtr issuer, uint flags, System.IntPtr extra);

[System.Runtime.InteropServices.DllImport("crypt32.dll", ExactSpelling=true, SetLastError=true)]
public static extern bool CertAddCertificateContextToStore(
    System.IntPtr store, System.IntPtr certificate, uint disposition, System.IntPtr result);
'@
    }
    # X509_ASN_ENCODING, CRYPT_VERIFY_CERT_SIGN_SUBJECT_CERT / ISSUER_CERT.
    return [Clark.TrustNative]::CryptVerifyCertificateSignatureEx(
        [IntPtr]::Zero, 1, 2, $Certificate.Handle, 2, $Certificate.Handle, 0, [IntPtr]::Zero)
}

function Assert-ClarkRootCertificate($Certificate) {
    if ($Certificate.HasPrivateKey) { throw 'Нужен только открытый сертификат корневого центра CLARK.' }
    $now = [DateTime]::UtcNow
    if ($now -lt $Certificate.NotBefore.ToUniversalTime() -or $now -ge $Certificate.NotAfter.ToUniversalTime()) {
        throw 'Проверьте срок действия корневого сертификата CLARK и время компьютера.'
    }
    $basic = $Certificate.Extensions['2.5.29.19']
    $usage = $Certificate.Extensions['2.5.29.15']
    if (!$basic -or !$basic.CertificateAuthority -or !$usage -or
        !($usage.KeyUsages -band [Security.Cryptography.X509Certificates.X509KeyUsageFlags]::KeyCertSign)) {
        throw 'Сертификат не разрешает подпись других сертификатов.'
    }
    if ([Convert]::ToBase64String($Certificate.SubjectName.RawData) -cne
        [Convert]::ToBase64String($Certificate.IssuerName.RawData) -or !(Test-ClarkRootSignature $Certificate)) {
        throw 'Неверная подпись корневого сертификата CLARK.'
    }
}

function Read-ClarkRootCertificate {
    param([Parameter(Mandatory)] [string] $Path)
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
    if ($item.PSProvider.Name -ne 'FileSystem' -or $item.PSIsContainer -or
        ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Укажите обычный файл открытого сертификата CLARK.'
    }
    $stream = [IO.File]::Open($item.FullName, 'Open', 'Read', 'Read')
    try {
        if ($stream.Length -lt 1 -or $stream.Length -gt 128KB) { throw 'Неверный размер файла корневого сертификата.' }
        $reader = [IO.BinaryReader]::new($stream)
        try { $bytes = $reader.ReadBytes([int]$stream.Length) } finally { $reader.Dispose() }
    } finally { $stream.Dispose() }

    # Accept a single DER certificate or a single PEM block, never PFX, a
    # concatenated chain, a key or any trailing data. Parse the same bytes we trust.
    if ($bytes[0] -ne 0x30) {
        $pem = [Text.Encoding]::ASCII.GetString($bytes)
        if ($pem -cnotmatch '\A\s*-----BEGIN CERTIFICATE-----\s+([A-Za-z0-9+/=\s]+)-----END CERTIFICATE-----\s*\z') {
            throw 'В файле ожидается один открытый корневой сертификат PEM или DER.'
        }
        try { $bytes = [Convert]::FromBase64String($Matches[1]) }
        catch { throw 'Повреждён блок PEM корневого сертификата.' }
    }
    if ([Security.Cryptography.X509Certificates.X509Certificate2]::GetCertContentType($bytes) -ne
        [Security.Cryptography.X509Certificates.X509ContentType]::Cert) {
        throw 'Ожидается один сертификат X.509 без закрытого ключа.'
    }
    $cert = [Security.Cryptography.X509Certificates.X509Certificate2]::new($bytes)
    try {
        if ([Convert]::ToBase64String($bytes) -cne [Convert]::ToBase64String($cert.RawData)) {
            throw 'В файле корневого сертификата есть лишние данные.'
        }
        Assert-ClarkRootCertificate $cert
        return $cert
    } catch { $cert.Dispose(); throw }
}

function Assert-ClarkRootHash($Certificate, [string] $Sha256) {
    if ($Sha256 -notmatch '\A[a-fA-F0-9]{64}\z' -or (Get-ClarkRootSha256 $Certificate) -ine $Sha256) {
        throw 'SHA-256 не совпадает. Получите у администратора отпечаток из 64 шестнадцатеричных знаков по независимому каналу. Доверие не изменено.'
    }
}

function Set-ClarkRootStore($Certificate, $Sha256, [switch] $Remove) {
    $store = [Security.Cryptography.X509Certificates.X509Store]::new('Root', 'LocalMachine')
    try {
        $store.Open([Security.Cryptography.X509Certificates.OpenFlags]'ReadWrite, OpenExistingOnly')
        # CERT_STORE_ADD_NEW never replaces an existing entry. Only the process
        # that actually added the certificate can record a pending rollback.
        if (!$Remove -and [Clark.TrustNative]::CertAddCertificateContextToStore(
            $store.StoreHandle, $Certificate.Handle, 1, [IntPtr]::Zero)) { return $true }
        foreach ($known in $store.Certificates) {
            if ((Get-ClarkRootSha256 $known) -ieq $Sha256) {
                if ($Remove) { $store.Remove($known); return $true }
                return $false
            }
        }
        if ($Remove) { return $false }
        throw 'Не удалось добавить корневой сертификат в Cert:\LocalMachine\Root. Проверьте права администратора и политики Windows.'
    } finally { $store.Close() }
}

function Install-ClarkRootTrust {
    param([Parameter(Mandatory)] [Security.Cryptography.X509Certificates.X509Certificate2] $Certificate,
          [Parameter(Mandatory)] [AllowEmptyString()] [string] $Sha256)
    Assert-ClarkRootHash $Certificate $Sha256
    Assert-ClarkRootCertificate $Certificate
    return Set-ClarkRootStore $Certificate $Sha256
}

# Only called by the server installer when this attempt added the exact root.
function Undo-ClarkRootTrust {
    param([Parameter(Mandatory)] [Security.Cryptography.X509Certificates.X509Certificate2] $Certificate,
          [Parameter(Mandatory)] [AllowEmptyString()] [string] $Sha256)
    Assert-ClarkRootHash $Certificate $Sha256
    [void] (Set-ClarkRootStore $Certificate $Sha256 -Remove)
}

function Invoke-ClarkTrust([string] $CertificatePath, [string] $Sha256) {
    $root = Read-ClarkRootCertificate -Path $CertificatePath
    try {
        if (!$Sha256) {
            $Sha256 = Read-Host 'Введите SHA-256 с экрана сервера или от администратора по независимому каналу (64 знака)'
        }
        if (Install-ClarkRootTrust -Certificate $root -Sha256 $Sha256) {
            Write-Host 'Доверие к корневому сертификату CLARK установлено.'
        } else {
            Write-Host 'Корневой сертификат CLARK уже находится в доверенных.'
        }
        Write-Host "SHA-256 $($Sha256.ToUpperInvariant())"
    } finally { $root.Dispose() }
}

if ($MyInvocation.InvocationName -eq '.') { return }
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT -or ![Environment]::Is64BitProcess) {
    throw 'Запустите Windows PowerShell 5.1 x64 от имени администратора.'
}
Invoke-ClarkTrust -CertificatePath $CertificatePath -Sha256 $Sha256
