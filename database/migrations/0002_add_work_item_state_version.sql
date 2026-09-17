ALTER TABLE work_item
  ADD COLUMN state_version BIGINT NOT NULL DEFAULT 0,
  ADD CONSTRAINT work_item_state_version_check CHECK (state_version >= 0);
