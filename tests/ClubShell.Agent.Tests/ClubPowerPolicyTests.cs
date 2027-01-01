using ClubShell.Agent.Power;

namespace ClubShell.Agent.Tests;

public sealed class ClubPowerPolicyTests
{
    [Theory]
    [InlineData(true,true,true,true)]
    [InlineData(false,true,true,false)]
    [InlineData(true,false,true,false)]
    [InlineData(true,true,false,false)]
    [InlineData(false,false,false,false)]
    public void Only_enrolled_private_club_service_may_set_ac_idle_policy(bool club, bool enrolled, bool system, bool expected)
    {
        Assert.Equal(expected, ClubPowerPolicy.Applies(club,enrolled,system));
    }
}
