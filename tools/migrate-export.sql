\set ON_ERROR_STOP on
\set QUIET 1
\pset tuples_only on
\pset format unaligned

-- Run only against a deliberately restored offline copy of the authorized ClubShell
-- PostgreSQL backup. Never run this script on the original database.
-- Usage (on the protected migration host):
-- psql -X -qAt -d clubshell_migrate_<label> -v club_id=<original UUID> -f tools/migrate-export.sql > offline-sensitive.json
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL TIME ZONE 'UTC';
SELECT set_config('ezhub_migration.club_id', :'club_id', true) AS selected_club \gset

DO $guard$
BEGIN
    IF current_database() !~ '^clubshell_migrate_[a-zA-Z0-9_]+$' THEN
        RAISE EXCEPTION 'Migration export requires a restored offline database named clubshell_migrate_*';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM clubs WHERE id=current_setting('ezhub_migration.club_id')::uuid AND NOT disabled) THEN
        RAISE EXCEPTION 'Selected active club missing from offline snapshot';
    END IF;
END
$guard$;

WITH selected AS (
    SELECT * FROM clubs WHERE id=current_setting('ezhub_migration.club_id')::uuid
)
SELECT jsonb_build_object(
    'format','clubshell-private-pg-1',
    'exportedAt',transaction_timestamp(),
    'club',(SELECT jsonb_build_object(
        'id',id,'name',name,'enrollment_key_hash',encode(enrollment_key_hash,'hex'),
        'settings_version',settings_version,'policy_version',policy_version,'policy_custom',policy_custom,
        'branding',coalesce(settings->'branding','{}'::jsonb),'policy',policy,'updated_at',updated_at
    ) FROM selected),
    'users',coalesce((SELECT jsonb_agg(to_jsonb(q) ORDER BY q.id) FROM (
        SELECT u.id,lower(u.username) AS username,u.password_hash,u.role,u.banned,u.deleted_at,
            u.display_name,u.created_at,u.prefs,coalesce(cp.blacklisted,false) AS blacklisted
        FROM users u JOIN selected cl ON cl.network_id=u.network_id
        LEFT JOIN client_profiles cp ON cp.club_id=cl.id AND cp.user_id=u.id
        WHERE lower(u.username) IN ('ez1','ez2','ez3','ez4','ez5','admin')
    ) q),'[]'::jsonb),
    'devices',coalesce((SELECT jsonb_agg(to_jsonb(q) ORDER BY q.id) FROM (
        SELECT p.id,p.hwid,p.name,p.machine_name,p.number,p.approved,p.deleted_at,p.maintenance,
            CASE WHEN p.approved AND p.deleted_at IS NULL AND p.hwid IS NOT NULL THEN encode(p.signing_secret,'base64') ELSE NULL END AS signing_secret,
            p.credentials_version,p.ip_address,p.mac_address,p.agent_version,p.hardware,p.last_heartbeat_at,
            p.last_heartbeat->'network' AS network,p.shell_version
        FROM pcs p JOIN selected cl ON p.club_id=cl.id
    ) q),'[]'::jsonb),
    'sessions',coalesce((SELECT jsonb_agg(to_jsonb(q) ORDER BY q.id) FROM (
        SELECT s.id,s.pc_id,s.user_id,s.started_at,s.ended_at,s.end_reason,s.state,s.private_session
        FROM sessions s JOIN selected cl ON s.club_id=cl.id
        WHERE s.private_session
    ) q),'[]'::jsonb),
    'calls',coalesce((SELECT jsonb_agg(to_jsonb(q) ORDER BY q.id) FROM (
        SELECT a.id,a.pc_id,a.user_id,a.user_name,a.category,a.source,a.at,a.received_at,
            a.status,a.acked_at,a.resolved_at
        FROM admin_calls a JOIN selected cl ON a.club_id=cl.id
    ) q),'[]'::jsonb),
    'sessionEvents',coalesce((SELECT jsonb_agg(to_jsonb(q) ORDER BY q.id) FROM (
        SELECT e.id::text AS id,e.session_id,s.pc_id,e.type,e.at
        FROM session_events e JOIN sessions s ON s.id=e.session_id JOIN selected cl ON s.club_id=cl.id
        WHERE s.private_session
    ) q),'[]'::jsonb),
    'audits',coalesce((SELECT jsonb_agg(to_jsonb(q) ORDER BY q.id) FROM (
        SELECT a.id,a.action,a.user_id,a.pc_id,a.at
        FROM audit_entries a JOIN selected cl ON a.club_id=cl.id
    ) q),'[]'::jsonb),
    'downloads',coalesce((SELECT jsonb_agg(to_jsonb(q) ORDER BY q.id) FROM (
        SELECT d.id,d.pc_id,d.pc_name,d.pc_number,d.user_id,d.username,d.session_id,
            d.file_name,d.extension,d.size_bytes,d.domain,d.lan_ipv4,d.tailscale_ipv4,d.status,
            d.created_at,d.expires_at,d.decided_at,d.consumed_at,d.decision_by,
            d.result_status,d.result_at,d.result_bytes
        FROM download_requests d JOIN selected cl ON d.club_id=cl.id
    ) q),'[]'::jsonb),
    'downloadEvents',coalesce((SELECT jsonb_agg(to_jsonb(q) ORDER BY q.id) FROM (
        SELECT e.id,e.request_id,e.at,e.action,e.actor_kind,e.actor_id
        FROM download_request_events e JOIN download_requests d ON d.id=e.request_id
        JOIN selected cl ON d.club_id=cl.id
    ) q),'[]'::jsonb),
    'archiveCounts',jsonb_build_object(
        'legacyUsers',(SELECT count(*) FROM users u JOIN selected cl ON u.network_id=cl.network_id
            WHERE lower(u.username) NOT IN ('ez1','ez2','ez3','ez4','ez5','admin')),
        'legacyCommercialSessions',(SELECT count(*) FROM sessions s JOIN selected cl ON s.club_id=cl.id WHERE NOT s.private_session),
        'games',(SELECT count(*) FROM games g JOIN selected cl ON g.club_id=cl.id),
        'launchReports',(SELECT count(*) FROM launch_reports r JOIN selected cl ON r.club_id=cl.id),
        'media',(SELECT count(*) FROM club_media m JOIN selected cl ON m.club_id=cl.id),
        'callMessages',(SELECT count(*) FROM admin_calls a JOIN selected cl ON a.club_id=cl.id WHERE a.message IS NOT NULL),
        'sessionEventDetails',(SELECT count(*) FROM session_events e JOIN selected cl ON e.club_id=cl.id WHERE e.data IS NOT NULL),
        'auditDetails',(SELECT count(*) FROM audit_entries a JOIN selected cl ON a.club_id=cl.id WHERE a.detail<>'' OR a.meta<>'{}'::jsonb)
    )
);

ROLLBACK;