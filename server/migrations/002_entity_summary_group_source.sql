-- The entity list needs group_source (how an entity's group membership was
-- set) alongside the derived values, so the view is rebuilt to include it.
-- Views hold no data, so dropping and recreating one is safe.

DROP VIEW entity_summary;

CREATE VIEW entity_summary AS
SELECT e.id,
       e.campaign_id,
       e.category,
       e.name,
       e.description,
       e.status,
       e.origin,
       e.group_id,
       e.group_source,
       e.possible_duplicate_of,
       e.created_at,
       e.updated_at,
       COUNT(c.id) AS live_mention_count,
       (e.origin = 'extracted' AND COUNT(c.id) = 0) AS is_orphaned,
       -- Sortable "first appearance": earliest doc (by id), then earliest position in it.
       MIN(printf('%010d:%010d', c.document_id, c.position)) AS first_appearance,
       (SELECT COUNT(*) FROM image i WHERE i.entity_id = e.id) AS image_count
  FROM entity e
  LEFT JOIN mention m ON m.entity_id = e.id
  LEFT JOIN chunk c ON c.id = m.chunk_id AND c.removed_sync_id IS NULL
 GROUP BY e.id;
