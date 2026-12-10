-- How often an open app auto-syncs a campaign's hot docs, in minutes. Set in
-- the campaign's settings; 5 minutes by default, at most once a day.
ALTER TABLE campaign
  ADD COLUMN auto_sync_minutes INTEGER NOT NULL DEFAULT 5 CHECK (auto_sync_minutes BETWEEN 1 AND 1440);
