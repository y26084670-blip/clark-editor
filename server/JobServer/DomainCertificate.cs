using System.Formats.Asn1;
using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;

[assembly: InternalsVisibleTo("JobServer.Tests")]

namespace Clark.JobServer;

public static class DomainCertificate
{
    private const string ClientAuth = "1.3.6.1.5.5.7.3.2";
    private const string SecurityExtension = "1.3.6.1.4.1.311.25.2";
    private const string ObjectSid = "1.3.6.1.4.1.311.25.2.1";
    private const string Upn = "1.3.6.1.4.1.311.20.2.3";
    private static readonly Asn1Tag OtherName = new(TagClass.ContextSpecific, 0, true);

    // Caddy verifies possession of the TLS key. Only the API validates the AD account.
    public static JobOwner? Resolve(X509Certificate2 certificate, string rootSha256, JobServerOptions options)
    {
        if (!OperatingSystem.IsWindows() || !options.Lan) return null;
        try
        {
            using var chain = new X509Chain();
            if (ReadPinnedIdentity(certificate, rootSha256, chain) is not { } account) return null;

            if (!CheckRevocation(chain, certificate, rootSha256)) return null;

            using var identity = new WindowsIdentity(account.Upn);
            if (identity.User?.Value != account.Sid) return null;
            return WindowsIdentityService.FromIdentity(identity, options);
        }
        catch (Exception ex) when (ex is System.Security.SecurityException or UnauthorizedAccessException
            or System.ComponentModel.Win32Exception or IdentityNotMappedException or CryptographicException
            or ArgumentException or InvalidOperationException or NotSupportedException)
        {
            return null;
        }
    }

    private static bool BuildPinnedChain(X509Chain chain, X509Certificate2 certificate, string rootSha256) =>
        chain.Build(certificate) && chain.ChainElements.Count > 1 &&
        chain.ChainElements[^1].Certificate.GetCertHashString(HashAlgorithmName.SHA256)
            .Equals(rootSha256, StringComparison.OrdinalIgnoreCase);

    // Only contact revocation endpoints after checking the chain against the configured CA.
    internal static bool CheckRevocation(X509Chain chain, X509Certificate2 certificate, string rootSha256)
    {
        chain.ChainPolicy.RevocationMode = X509RevocationMode.Online;
        chain.ChainPolicy.RevocationFlag = X509RevocationFlag.ExcludeRoot;
        chain.ChainPolicy.UrlRetrievalTimeout = TimeSpan.FromSeconds(4);
        return BuildPinnedChain(chain, certificate, rootSha256);
    }

    // Offline preflight. No authorization until online revocation and SID checks in Resolve.
    internal static (string Upn, string Sid)? ReadPinnedIdentity(X509Certificate2 certificate,
        string rootSha256, X509Chain chain)
    {
        try
        {
            var extensions = certificate.Extensions;
            if (rootSha256 is not { Length: 64 } ||
                extensions["2.5.29.19"] is X509BasicConstraintsExtension { CertificateAuthority: true } ||
                extensions["2.5.29.37"] is not X509EnhancedKeyUsageExtension eku ||
                !eku.EnhancedKeyUsages.Cast<Oid>().Any(oid => oid.Value == ClientAuth)) return null;

            chain.ChainPolicy.ApplicationPolicy.Add(new Oid(ClientAuth));
            chain.ChainPolicy.DisableCertificateDownloads = true;
            chain.ChainPolicy.RevocationMode = X509RevocationMode.NoCheck;
            if (!BuildPinnedChain(chain, certificate, rootSha256)) return null;

            string? sid = ReadName(extensions[SecurityExtension], ObjectSid);
            string? upn = ReadName(extensions["2.5.29.17"], Upn);
            if (sid == null || !Regex.IsMatch(sid, @"\AS-1-5-21(?:-[0-9]{1,10}){4}\z") ||
                upn is not { Length: > 2 and <= 1024 } ||
                !Regex.IsMatch(upn, @"\A[^@\s\\\p{Cc}]+(?<!\$)@[^@\s\\\p{Cc}]+\z")) return null;
            return (upn, sid);
        }
        catch (Exception ex) when (ex is AsnContentException or CryptographicException or ArgumentException)
        {
            return null;
        }
    }

    // RFC 5280 GeneralNames and MS-WCCE §2.2.2.7.7.4. Reject ambiguous attributes and trailing bytes.
    private static string? ReadName(X509Extension? extension, string oid)
    {
        if (extension == null) return null;
        var der = new AsnReader(extension.RawData, AsnEncodingRules.DER);
        var names = der.ReadSequence();
        der.ThrowIfNotEmpty();
        string? value = null;
        while (names.HasData)
        {
            if (oid == Upn && names.PeekTag() != OtherName)
            {
                names.ReadEncodedValue();
                continue;
            }
            var name = names.ReadSequence(OtherName);
            string type = name.ReadObjectIdentifier();
            var field = name.ReadSequence(OtherName);
            name.ThrowIfNotEmpty();
            if (type != oid && oid == Upn) continue;
            if (type != oid || value != null) return null;
            value = oid == ObjectSid ? Encoding.ASCII.GetString(field.ReadOctetString())
                : field.ReadCharacterString(UniversalTagNumber.UTF8String);
            field.ThrowIfNotEmpty();
        }
        return value;
    }
}
