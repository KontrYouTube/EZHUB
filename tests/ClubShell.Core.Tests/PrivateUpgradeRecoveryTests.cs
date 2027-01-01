using ClubShell.Core.Updates;

namespace ClubShell.Core.Tests;

public sealed class PrivateUpgradeRecoveryTests
{
    private static PrivateUpgradeObservation Original => new("1.0.42","1.0.42",true,true,new string('1',64),new string('a',64));
    private static PrivateUpgradeObservation Updated => Original with { AgentVersion="1.0.43",ShellVersion="1.0.43" };

    [Fact]
    public void Start_gate_requires_independent_recovery_and_fresh_authorizations()
    {
        PrivateUpgradeRecovery.CanBegin(Original,"1.0.43",true,true,true,true,true).Should().BeTrue();
        PrivateUpgradeRecovery.CanBegin(Original,"1.0.43",true,true,true,true,false).Should().BeFalse();
        PrivateUpgradeRecovery.CanBegin(Original,"1.0.43",false,true,true,true,true).Should().BeFalse();
        PrivateUpgradeRecovery.CanBegin(Original,"1.0.43",true,false,true,true,true).Should().BeFalse();
        PrivateUpgradeRecovery.CanBegin(Original,"1.0.43",true,true,false,true,true).Should().BeFalse();
        PrivateUpgradeRecovery.CanBegin(Original,"1.0.43",true,true,true,false,true).Should().BeFalse();
        PrivateUpgradeRecovery.CanBegin(Original,"1.0.41",true,true,true,true,true).Should().BeFalse();
        PrivateUpgradeRecovery.CanBegin(Original with { ShellVersion="1.0.43" },"1.0.43",true,true,true,true,true).Should().BeFalse();
    }

    [Fact]
    public void Msi_success_requires_observed_pair_and_preserved_identity()
    {
        PrivateUpgradeRecovery.ObserveResult(0,Original,"1.0.43",Updated).Should().Be(PrivateUpgradeDisposition.Verified);
        PrivateUpgradeRecovery.ObserveResult(0,Original,"1.0.43",Updated with { Connected=false }).Should().Be(PrivateUpgradeDisposition.RecoveryRequired);
        PrivateUpgradeRecovery.ObserveResult(0,Original,"1.0.43",Updated with { IdentityHash=new string('b',64) }).Should().Be(PrivateUpgradeDisposition.RecoveryRequired);
        PrivateUpgradeRecovery.ObserveResult(0,Original,"1.0.43",Updated with { ShellVersion="1.0.42" }).Should().Be(PrivateUpgradeDisposition.RecoveryRequired);
        PrivateUpgradeRecovery.ObserveResult(0,Original,"1.0.43",null).Should().Be(PrivateUpgradeDisposition.RecoveryRequired);
    }

    [Fact]
    public void Real_transaction_rollback_only_if_restored_pair_is_healthy()
    {
        PrivateUpgradeRecovery.ObserveResult(1603,Original,"1.0.43",Original).Should().Be(PrivateUpgradeDisposition.TransactionRolledBack);
        PrivateUpgradeRecovery.ObserveResult(1603,Original,"1.0.43",Original with { AgentAndShellHealthy=false }).Should().Be(PrivateUpgradeDisposition.RecoveryRequired);
        PrivateUpgradeRecovery.ObserveResult(1603,Original,"1.0.43",Updated).Should().Be(PrivateUpgradeDisposition.RecoveryRequired);
        PrivateUpgradeRecovery.ObserveResult(null,Original,"1.0.43",Original).Should().Be(PrivateUpgradeDisposition.RecoveryRequired);
        PrivateUpgradeRecovery.ObserveResult(3010,Original,"1.0.43",Updated).Should().Be(PrivateUpgradeDisposition.RecoveryRequired);
    }
}
