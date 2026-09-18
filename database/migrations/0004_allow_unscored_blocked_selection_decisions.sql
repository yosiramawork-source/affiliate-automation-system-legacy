-- A blocked candidate can be historically recorded without fabricating a zero score or
-- confidence when critical research, eligibility, or risk information is unavailable.

ALTER TABLE selection_decision
  ALTER COLUMN score DROP NOT NULL,
  ALTER COLUMN confidence DROP NOT NULL;

ALTER TABLE selection_decision
  ADD CONSTRAINT selection_decision_scored_unless_blocked_check
  CHECK (
    state = 'blocked'
    OR (score IS NOT NULL AND confidence IS NOT NULL)
  );
