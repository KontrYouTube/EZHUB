-- Add one shared task assignee, preserving historical plans without an assigned developer.
ALTER TABLE update_plans ADD COLUMN assignee TEXT CHECK(assignee IS NULL OR assignee IN ('anton','alfred'));
CREATE INDEX IF NOT EXISTS update_plans_active_assignee ON update_plans(status,assignee);
-- Backfill active tasks in balanced order and bump revisions so stale editors cannot silently overwrite.
WITH ranked AS MATERIALIZED (
 SELECT id,ROW_NUMBER() OVER(ORDER BY CASE status WHEN 'inProgress' THEN 0 ELSE 1 END,created_at,id) AS position
 FROM update_plans WHERE status IN ('planned','inProgress') AND assignee IS NULL
)
UPDATE update_plans
SET assignee=(SELECT CASE WHEN position % 2=1 THEN 'anton' ELSE 'alfred' END FROM ranked WHERE ranked.id=update_plans.id),
 revision=revision+1
WHERE id IN (SELECT id FROM ranked);
