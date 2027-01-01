using Microsoft.AspNetCore.Http;

namespace ClubShell.Server.Auth;

/// <summary>Server-side boundary for commercial operations. Original database and routes are preserved for non-private deployments.</summary>
public static class PrivateClubRoutes
{
    public static bool Commercial(PathString path, string method)
    {
        var value = path.Value?.TrimEnd('/').ToLowerInvariant() ?? "";
        if (path.StartsWithSegments("/api/v1/wallet") || path.StartsWithSegments("/api/v1/admin/wallet") ||
            path.StartsWithSegments("/api/v1/admin/tariffs") || path.StartsWithSegments("/api/v1/admin/promo") ||
            path.StartsWithSegments("/api/v1/admin/shop") || path.StartsWithSegments("/api/v1/admin/shift") ||
            path.StartsWithSegments("/api/v1/admin/reports") || path.StartsWithSegments("/api/v1/admin/products") ||
            path.StartsWithSegments("/api/v1/admin/clients") || path.StartsWithSegments("/api/v1/admin/staff") ||
            path.StartsWithSegments("/api/v1/admin/club/api-key") || path.StartsWithSegments("/api/v1/admin/network") ||
            path.StartsWithSegments("/api/v1/admin/control") || value == "/api/v1/admin/quote") return true;
        if (value == "/api/v1/admin/sessions" || value == "/api/v1/admin/sessions/guest" ||
            value == "/api/v1/admin/sessions/extend" || value == "/api/v1/admin/sessions/move") return true;
        if ((value == "/api/v1/sessions" && HttpMethods.IsPost(method)) || value == "/api/v1/sessions/quote" ||
            (path.StartsWithSegments("/api/v1/sessions") && value.EndsWith("/extend", StringComparison.Ordinal))) return true;
        if (path.StartsWithSegments("/api/v1/users") && value.EndsWith("/loyalty", StringComparison.Ordinal)) return true;
        return value == "/api/v1/auth/qr/start" || value.StartsWith("/api/v1/auth/qr/", StringComparison.Ordinal);
    }
}
