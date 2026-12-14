using System.Formats.Asn1;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using Clark.JobServer;

internal static class DomainCertificateTests
{
    private const string User = "anna@school.local";
    private const string Sid = "S-1-5-21-555-666-777-1001";
    private const string ClientAuth = "1.3.6.1.5.5.7.3.2";

    public static void Run()
    {
        var now = DateTimeOffset.UtcNow;
        using var rootKey = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var authority = new CertificateRequest("CN=CLARK test CA", rootKey, HashAlgorithmName.SHA256);
        authority.CertificateExtensions.Add(new X509BasicConstraintsExtension(true, false, 0, true));
        authority.CertificateExtensions.Add(new X509KeyUsageExtension(X509KeyUsageFlags.KeyCertSign, true));
        using var root = authority.CreateSelfSigned(now.AddDays(-3), now.AddDays(3));
        string pin = root.GetCertHashString(HashAlgorithmName.SHA256);
        using var leafKey = ECDsa.Create(ECCurve.NamedCurves.nistP256);

        X509Certificate2 Issue(byte[]? sid, string? upn = User, string? eku = ClientAuth,
            bool expired = false, bool duplicateUpn = false)
        {
            var request = new CertificateRequest("CN=CLARK test", leafKey, HashAlgorithmName.SHA256);
            if (eku != null)
                request.CertificateExtensions.Add(new X509EnhancedKeyUsageExtension(
                    new OidCollection { new Oid(eku) }, false));
            if (upn != null)
            {
                var names = new SubjectAlternativeNameBuilder();
                names.AddEmailAddress("contact@school.local");
                names.AddUserPrincipalName(upn);
                if (duplicateUpn) names.AddUserPrincipalName("boris@school.local");
                request.CertificateExtensions.Add(names.Build());
            }
            if (sid != null)
                request.CertificateExtensions.Add(new X509Extension("1.3.6.1.4.1.311.25.2", sid, false));
            return request.Create(root, now.AddDays(-2), now.AddDays(expired ? -1 : 1),
                RandomNumberGenerator.GetBytes(16));
        }

        void Check(string description, X509Certificate2 leaf, bool accept = false,
            string? expectedPin = null, bool trustIssuer = true)
        {
            using (leaf)
            using (var chain = new X509Chain())
            {
                chain.ChainPolicy.TrustMode = X509ChainTrustMode.CustomRootTrust;
                if (trustIssuer) chain.ChainPolicy.CustomTrustStore.Add(root);
                var value = DomainCertificate.ReadPinnedIdentity(leaf, expectedPin ?? pin, chain);
                if (accept ? value != (User, Sid) : value != null)
                    throw new InvalidOperationException(description);
                Console.WriteLine($"PASS certificate: {description}");
                if (accept)
                {
                    // This test CA has no CRL or OCSP endpoint. A valid chain alone cannot grant access.
                    if (DomainCertificate.CheckRevocation(chain, leaf, pin))
                        throw new InvalidOperationException("Unknown revocation status accepted");
                    Console.WriteLine("PASS certificate: unknown revocation status denied");
                }
            }
        }

        byte[] der = SecurityExtension(Sid);
        Check("valid AD CS SID and SAN UPN", Issue(der), accept: true, expectedPin: pin.ToLowerInvariant());
        Check("wrong root fingerprint", Issue(der), expectedPin: new string('0', 64));
        Check("untrusted CA even with a matching fingerprint", Issue(der), trustIssuer: false);
        Check("expired certificate", Issue(der, expired: true));
        Check("no explicit client EKU", Issue(der, eku: null));
        Check("server EKU only", Issue(der, eku: "1.3.6.1.5.5.7.3.1"));
        Check("missing SAN UPN", Issue(der, upn: null));
        Check("ambiguous UPN", Issue(der, duplicateUpn: true));
        Check("computer account", Issue(der, upn: "pc01$@school.local"));
        Check("missing security extension", Issue(null));
        Check("wrong object SID type", Issue(SecurityExtension(Sid, "1.3.6.1.4.1.311.25.2.2")));
        Check("non-domain SID", Issue(SecurityExtension("S-1-5-18")));
        Check("extra SID data", Issue([.. der, 0]));
        Check("truncated DER", Issue(der[..^1]));
    }

    private static byte[] SecurityExtension(string sid, string oid = "1.3.6.1.4.1.311.25.2.1")
    {
        var writer = new AsnWriter(AsnEncodingRules.DER);
        var tag = new Asn1Tag(TagClass.ContextSpecific, 0, true);
        using (writer.PushSequence())
        using (writer.PushSequence(tag))
        {
            writer.WriteObjectIdentifier(oid);
            using (writer.PushSequence(tag))
                writer.WriteOctetString(Encoding.ASCII.GetBytes(sid));
        }
        return writer.Encode();
    }
}
