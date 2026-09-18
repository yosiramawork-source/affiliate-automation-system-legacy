-- F11 research MVP is account-scoped. Existing F4 rows, if any, remain readable but
-- cannot be backfilled safely without their original account context. NOT VALID constraints
-- therefore enforce the new invariant for every new write while preserving upgrade safety.

ALTER TABLE research_observation
  ADD COLUMN account_id UUID;

ALTER TABLE research_observation
  ADD CONSTRAINT research_observation_account_id_fkey
  FOREIGN KEY (account_id) REFERENCES account (account_id) ON DELETE RESTRICT
  NOT VALID;

ALTER TABLE research_observation
  ADD CONSTRAINT research_observation_account_required
  CHECK (account_id IS NOT NULL)
  NOT VALID;

CREATE INDEX research_observation_account_observed_idx
  ON research_observation (account_id, observed_at DESC);
