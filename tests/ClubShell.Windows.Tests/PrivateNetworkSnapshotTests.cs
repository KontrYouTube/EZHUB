using System.Net.NetworkInformation;
using ClubShell.Windows.Network;

namespace ClubShell.Windows.Tests;

public sealed class PrivateNetworkSnapshotTests
{
    private static NetworkAdapterObservation Adapter(string name, string description, NetworkInterfaceType type,
        OperationalStatus status, bool gateway, params string[] addresses) =>
        new(name, description, type, status, gateway, addresses);

    [Fact]
    public void Selects_physical_lan_separately_from_tailscale_and_hyperv()
    {
        var snapshot = NetworkProbe.SelectSnapshot([
            Adapter("vEthernet (Default Switch)", "Hyper-V Virtual Ethernet Adapter", NetworkInterfaceType.Ethernet, OperationalStatus.Up, true, "172.28.16.1"),
            Adapter("Tailscale", "Tailscale Tunnel", NetworkInterfaceType.Tunnel, OperationalStatus.Up, false, "100.97.172.78"),
            Adapter("Wi-Fi", "Intel Wi-Fi", NetworkInterfaceType.Wireless80211, OperationalStatus.Up, true, "192.168.10.22"),
            Adapter("Ethernet", "Realtek Gaming GbE", NetworkInterfaceType.Ethernet, OperationalStatus.Up, true, "192.168.10.24"),
            Adapter("Ethernet 2", "Disconnected Realtek", NetworkInterfaceType.Ethernet, OperationalStatus.Down, false, "192.168.1.5")]);
        snapshot.LanIpv4.Should().Be("192.168.10.24");
        snapshot.TailscaleIpv4.Should().Be("100.97.172.78");
        snapshot.Adapters.Should().Contain(a => a.Name == "vEthernet (Default Switch)" && a.Type == "other");
        snapshot.Adapters.Should().Contain(a => a.Name == "Ethernet 2" && a.Status == "down");
    }

    [Fact]
    public void Uses_wifi_gateway_when_ethernet_has_no_usable_address()
    {
        var snapshot = NetworkProbe.SelectSnapshot([
            Adapter("Ethernet", "Realtek", NetworkInterfaceType.Ethernet, OperationalStatus.Up, false, "169.254.1.8"),
            Adapter("Wi-Fi", "Intel Wi-Fi", NetworkInterfaceType.Wireless80211, OperationalStatus.Up, true, "192.168.4.123"),
            Adapter("Other VPN", "Other VPN", NetworkInterfaceType.Tunnel, OperationalStatus.Up, false, "100.90.3.4")]);
        snapshot.LanIpv4.Should().Be("192.168.4.123");
        snapshot.TailscaleIpv4.Should().BeNull();
    }

    [Fact]
    public void Unavailable_and_apipa_addresses_do_not_become_primary_addresses()
    {
        var snapshot = NetworkProbe.SelectSnapshot([
            Adapter("Ethernet", "Realtek", NetworkInterfaceType.Ethernet, OperationalStatus.Up, false, "169.254.5.6", "127.0.0.1", "0.0.0.0"),
            Adapter("Tailscale", "Tailscale Tunnel", NetworkInterfaceType.Tunnel, OperationalStatus.Down, false, "100.111.12.3")]);
        snapshot.LanIpv4.Should().BeNull();
        snapshot.TailscaleIpv4.Should().BeNull();
        snapshot.Adapters.Should().Contain(a => a.Name == "Ethernet" && a.Ipv4Addresses.Contains("169.254.5.6"));
    }
}