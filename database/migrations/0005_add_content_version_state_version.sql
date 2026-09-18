ALTER TABLE content_version
  ADD COLUMN state_version BIGINT NOT NULL DEFAULT 0;

ALTER TABLE content_version
  ADD CONSTRAINT content_version_state_version_check CHECK (state_version >= 0);
