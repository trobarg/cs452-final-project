-- document.last_synced_at is the last time the app was in sync with a doc: a
-- successful check, whether or not it found changes. (The last time a doc sent
-- updates is derived from sync_run.) Rebuild the stored value from the sync
-- history so it holds that meaning everywhere.

UPDATE document
   SET last_synced_at = (SELECT MAX(r.finished_at) FROM sync_run r
                          WHERE r.document_id = document.id AND r.status IN ('succeeded', 'skipped'));
