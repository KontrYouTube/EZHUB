using ClubShell.Agent.Ipc.Handlers;
using ClubShell.Contracts.Errors;
using ClubShell.Contracts.Ipc;

namespace ClubShell.Agent.Tests;

public sealed class IndividualDownloadDisabledTests
{
    [Fact]
    public async Task Legacy_individual_request_is_refused_without_contacting_any_server()
    {
        Func<Task> call = () => DownloadHandlers.IndividualDownloadDisabled();
        (await call.Should().ThrowAsync<IpcException>()).Which.Error.Code.Should().Be(ErrorCode.Forbidden);
    }
}
