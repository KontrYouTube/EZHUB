using System.Security.Cryptography;
using System.Text;
using ClubShell.Contracts.Commands;
using ClubShell.Contracts.Serialization;
using ClubShell.Core.Security;
using ClubShell.Core.Updates;

namespace ClubShell.Core.Tests;

public sealed class PrivateReleaseTrustTests
{
    private static readonly DateTimeOffset Now = DateTimeOffset.Parse("2026-12-27T00:00:00Z");
    private static PrivateReleaseManifest Valid(RSA key, byte[] bytes) => new(1,"1.0.43","agent","stable",bytes.Length,
        Signing.Sha256Hex(bytes),Convert.ToBase64String(key.SignData(bytes,HashAlgorithmName.SHA256,RSASignaturePadding.Pss)),
        PrivateReleaseTrust.ChunkSize,[Signing.Sha256Hex(bytes)],Now.AddMinutes(-1),Now.AddDays(30),
        Signing.Sha256Hex(key.ExportSubjectPublicKeyInfo()),"Test");
    private static PrivateReleaseEnvelope Sign(RSA key, PrivateReleaseManifest m)
    {
        var raw = JsonDefaults.SerializeToUtf8Bytes(m);
        return new(Signing.Sha256Hex(raw),Convert.ToBase64String(raw),Convert.ToBase64String(key.SignData(raw,HashAlgorithmName.SHA256,RSASignaturePadding.Pss)),false);
    }

    [Fact]
    public void Embedded_publisher_matches_exact_pin()
    {
        using RSA key = Signing.LoadRsaPublicKey(PrivateReleaseTrust.PublicKeyPem);
        Signing.Sha256Hex(key.ExportSubjectPublicKeyInfo()).Should().Be(PrivateReleaseTrust.PublisherKeyId);
    }

    [Fact]
    public void Second_publisher_is_pinned_and_requires_the_old_signed_transition()
    {
        using var old = PrivateReleaseTrust.OpenPinnedPublisher(PrivateReleaseTrust.PublisherKeyId, "1.0.48");
        Signing.Sha256Hex(old.ExportSubjectPublicKeyInfo()).Should().Be(PrivateReleaseTrust.PublisherKeyId);
        Action rejected = () => PrivateReleaseTrust.OpenPinnedPublisher(PrivateReleaseTrust.SecondaryPublisherKeyId, "1.0.48");
        rejected.Should().Throw<InvalidDataException>();
        using var second = PrivateReleaseTrust.OpenPinnedPublisher(PrivateReleaseTrust.SecondaryPublisherKeyId, "1.0.49");
        Signing.Sha256Hex(second.ExportSubjectPublicKeyInfo()).Should().Be(PrivateReleaseTrust.SecondaryPublisherKeyId);
        Action unknown = () => PrivateReleaseTrust.OpenPinnedPublisher(new string('f', 64), "1.0.50");
        unknown.Should().Throw<InvalidDataException>();
    }

    [Fact]
    public async Task Authenticated_release_and_both_package_checks()
    {
        using RSA key=RSA.Create(2048);
        var bytes=Encoding.UTF8.GetBytes("synthetic MSI payload");
        var m=Valid(key,bytes);
        var verified=PrivateReleaseTrust.Verify(Sign(key,m),key,"1.0.42",Now);
        PrivateReleaseTrust.VerifyChunk(verified,0,bytes).Should().BeTrue();
        PrivateReleaseTrust.VerifyChunk(verified,0,[1,2,3]).Should().BeFalse();
        var path=Path.GetTempFileName();
        try
        {
            await File.WriteAllBytesAsync(path,bytes);
            (await PrivateReleaseTrust.VerifyPackageAsync(verified,path,key,CancellationToken.None)).Should().BeTrue();
            bytes[0] ^= 1;
            await File.WriteAllBytesAsync(path,bytes);
            (await PrivateReleaseTrust.VerifyPackageAsync(verified,path,key,CancellationToken.None)).Should().BeFalse();
        }
        finally { File.Delete(path); }
    }

    [Theory]
    [InlineData("1.0.41")]
    [InlineData("1.0.42")]
    [InlineData("1.0.43-beta")]
    [InlineData("01.0.43")]
    public void Reject_downgrade_and_nonstable_versions(string v)
    {
        using RSA key=RSA.Create(2048);
        var envelope=Sign(key,Valid(key,[1]) with { Version=v });
        Action call=()=>PrivateReleaseTrust.Verify(envelope,key,"1.0.42",Now);
        call.Should().Throw<InvalidDataException>();
    }

    [Fact]
    public void Reject_modified_untrusted_expired_oversized_and_wrong_component()
    {
        using RSA key=RSA.Create(2048);
        using RSA wrong=RSA.Create(2048);
        var m=Valid(key,[1]);
        var correct=Sign(key,m);
        Action altered=()=>PrivateReleaseTrust.Verify(correct with { ReleaseId = new string('a',64) },key,"1.0.42",Now);
        altered.Should().Throw<InvalidDataException>();
        Action untrusted=()=>PrivateReleaseTrust.Verify(correct,wrong,"1.0.42",Now);
        untrusted.Should().Throw<InvalidDataException>();
        foreach(var bad in new[]{m with {ExpiresAt=Now.AddMinutes(-1)},m with {Size=PrivateReleaseTrust.MaximumSize+1},m with {Component="shell"},m with {Channel="beta"},m with {ChunkSha256=[]},m with {PublisherKeyId=new string('a',64)}})
        {
            Action check=()=>PrivateReleaseTrust.Verify(Sign(key,bad),key,"1.0.42",Now);
            check.Should().Throw<InvalidDataException>();
        }
    }

    [Fact]
    public void Reject_signed_but_ambiguous_or_extra_properties()
    {
        using RSA key=RSA.Create(2048);
        var raw=JsonDefaults.SerializeToUtf8Bytes(Valid(key,[1]));
        var json=Encoding.UTF8.GetString(raw);
        foreach(var suffix in new[]{",\"mandatory\":true}",",\"version\":\"1.0.44\"}"})
        {
            var bytes=Encoding.UTF8.GetBytes(json[..^1]+suffix);
            var envelope=new PrivateReleaseEnvelope(Signing.Sha256Hex(bytes),Convert.ToBase64String(bytes),Convert.ToBase64String(key.SignData(bytes,HashAlgorithmName.SHA256,RSASignaturePadding.Pss)),true);
            Action check=()=>PrivateReleaseTrust.Verify(envelope,key,"1.0.42",Now);
            check.Should().Throw<InvalidDataException>();
        }
    }

    [Fact]
    public void Expired_local_baseline_only_matches_current_version_and_cannot_be_offered_as_update()
    {
        using RSA key=RSA.Create(2048);
        var m=Valid(key,[1]) with { Version="1.0.42", PublishedAt=Now.AddDays(-20),ExpiresAt=Now.AddDays(-1) };
        var seed=Sign(key,m);
        PrivateReleaseTrust.VerifyInstalledBaseline(seed,key,"1.0.42",Now).Version.Should().Be("1.0.42");
        Action wrongBaseline=()=>PrivateReleaseTrust.VerifyInstalledBaseline(seed,key,"1.0.43",Now);
        wrongBaseline.Should().Throw<InvalidDataException>();
        Action asTarget=()=>PrivateReleaseTrust.Verify(seed,key,"1.0.41",Now);
        asTarget.Should().Throw<InvalidDataException>();
    }
}