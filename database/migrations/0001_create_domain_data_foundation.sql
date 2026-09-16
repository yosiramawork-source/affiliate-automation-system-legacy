-- F4 Domain Data Foundation
-- UUID values are supplied by the application boundary; no database extension is required.

CREATE TABLE account (
  account_id UUID PRIMARY KEY,
  platform TEXT NOT NULL,
  external_account_reference TEXT NOT NULL,
  niche TEXT,
  audience_profile JSONB NOT NULL DEFAULT '{}'::jsonb,
  locale TEXT,
  timezone TEXT,
  policy_profile JSONB NOT NULL DEFAULT '{}'::jsonb,
  policy_version TEXT NOT NULL,
  automation_mode TEXT NOT NULL,
  maturity TEXT NOT NULL,
  status TEXT NOT NULL,
  credential_reference TEXT,
  state_version BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT account_platform_external_account_reference_key
    UNIQUE (platform, external_account_reference),
  CONSTRAINT account_id_platform_key UNIQUE (account_id, platform),
  CONSTRAINT account_audience_profile_object_check
    CHECK (jsonb_typeof(audience_profile) = 'object'),
  CONSTRAINT account_policy_profile_object_check
    CHECK (jsonb_typeof(policy_profile) = 'object'),
  CONSTRAINT account_automation_mode_check
    CHECK (automation_mode IN ('human', 'assisted', 'automated')),
  CONSTRAINT account_maturity_check
    CHECK (maturity IN ('new', 'learning', 'trusted', 'restricted', 'paused')),
  CONSTRAINT account_status_check
    CHECK (
      status IN ('onboarding', 'active', 'paused', 'retired', 'restricted', 'degraded')
    ),
  CONSTRAINT account_state_version_check CHECK (state_version >= 0)
);

CREATE TABLE product (
  product_id UUID PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT,
  brand TEXT,
  factual_attributes JSONB NOT NULL DEFAULT '{}'::jsonb,
  normalized_identity TEXT,
  lifecycle_state TEXT NOT NULL,
  state_version BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT product_factual_attributes_object_check
    CHECK (jsonb_typeof(factual_attributes) = 'object'),
  CONSTRAINT product_lifecycle_state_check
    CHECK (lifecycle_state IN ('discovered', 'enriched', 'eligible', 'ineligible', 'retired')),
  CONSTRAINT product_state_version_check CHECK (state_version >= 0)
);

CREATE TABLE offer (
  offer_id UUID PRIMARY KEY,
  product_id UUID NOT NULL,
  merchant_or_program TEXT NOT NULL,
  external_offer_id TEXT,
  commission_model JSONB NOT NULL DEFAULT '{}'::jsonb,
  link_reference TEXT,
  market TEXT,
  valid_from TIMESTAMPTZ,
  valid_until TIMESTAMPTZ,
  eligibility JSONB NOT NULL DEFAULT '{}'::jsonb,
  policy_flags JSONB NOT NULL DEFAULT '[]'::jsonb,
  lifecycle_state TEXT NOT NULL,
  state_version BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT offer_product_id_fkey
    FOREIGN KEY (product_id) REFERENCES product (product_id) ON DELETE RESTRICT,
  CONSTRAINT offer_merchant_program_external_offer_id_key
    UNIQUE (merchant_or_program, external_offer_id),
  CONSTRAINT offer_commission_model_object_check
    CHECK (jsonb_typeof(commission_model) = 'object'),
  CONSTRAINT offer_eligibility_object_check
    CHECK (jsonb_typeof(eligibility) = 'object'),
  CONSTRAINT offer_policy_flags_array_check
    CHECK (jsonb_typeof(policy_flags) = 'array'),
  CONSTRAINT offer_validity_window_check
    CHECK (valid_from IS NULL OR valid_until IS NULL OR valid_from <= valid_until),
  CONSTRAINT offer_lifecycle_state_check
    CHECK (
      lifecycle_state IN (
        'discovered',
        'validation_pending',
        'active',
        'paused',
        'expired',
        'rejected',
        'unknown'
      )
    ),
  CONSTRAINT offer_state_version_check CHECK (state_version >= 0)
);

CREATE TABLE research_observation (
  observation_id UUID PRIMARY KEY,
  product_id UUID,
  offer_id UUID,
  source_type TEXT NOT NULL,
  external_reference TEXT NOT NULL,
  price_amount NUMERIC(18, 4),
  stock_status TEXT,
  commission_amount NUMERIC(18, 4),
  raw_reference JSONB NOT NULL,
  observed_at TIMESTAMPTZ NOT NULL,
  mapping_confidence NUMERIC(5, 4),
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT research_observation_product_id_fkey
    FOREIGN KEY (product_id) REFERENCES product (product_id) ON DELETE RESTRICT,
  CONSTRAINT research_observation_offer_id_fkey
    FOREIGN KEY (offer_id) REFERENCES offer (offer_id) ON DELETE RESTRICT,
  CONSTRAINT research_observation_price_amount_check CHECK (price_amount IS NULL OR price_amount >= 0),
  CONSTRAINT research_observation_commission_amount_check
    CHECK (commission_amount IS NULL OR commission_amount >= 0),
  CONSTRAINT research_observation_raw_reference_object_check
    CHECK (jsonb_typeof(raw_reference) = 'object'),
  CONSTRAINT research_observation_mapping_confidence_check
    CHECK (mapping_confidence IS NULL OR mapping_confidence BETWEEN 0 AND 1)
);

CREATE TABLE selection_decision (
  selection_id UUID PRIMARY KEY,
  account_id UUID NOT NULL,
  offer_id UUID NOT NULL,
  selection_cycle_key TEXT NOT NULL,
  score NUMERIC(16, 6) NOT NULL,
  rubric_version TEXT NOT NULL,
  evidence_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
  confidence NUMERIC(5, 4) NOT NULL,
  state TEXT NOT NULL,
  reviewer_reference TEXT,
  rejection_reason TEXT,
  state_version BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT selection_decision_account_id_fkey
    FOREIGN KEY (account_id) REFERENCES account (account_id) ON DELETE RESTRICT,
  CONSTRAINT selection_decision_offer_id_fkey
    FOREIGN KEY (offer_id) REFERENCES offer (offer_id) ON DELETE RESTRICT,
  CONSTRAINT selection_decision_account_offer_cycle_key
    UNIQUE (account_id, offer_id, selection_cycle_key),
  CONSTRAINT selection_decision_id_account_offer_key
    UNIQUE (selection_id, account_id, offer_id),
  CONSTRAINT selection_decision_evidence_snapshot_array_check
    CHECK (jsonb_typeof(evidence_snapshot) = 'array'),
  CONSTRAINT selection_decision_confidence_check CHECK (confidence BETWEEN 0 AND 1),
  CONSTRAINT selection_decision_state_check
    CHECK (state IN ('candidate', 'evaluated', 'selected', 'consumed', 'rejected', 'expired', 'blocked')),
  CONSTRAINT selection_decision_state_version_check CHECK (state_version >= 0)
);

CREATE TABLE content_unit (
  content_id UUID PRIMARY KEY,
  selection_id UUID NOT NULL,
  account_id UUID NOT NULL,
  offer_id UUID NOT NULL,
  variant_key TEXT NOT NULL,
  brief JSONB NOT NULL DEFAULT '{}'::jsonb,
  audience_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  need TEXT,
  pain_point TEXT,
  desire TEXT,
  awareness_state TEXT,
  angle TEXT,
  intended_format TEXT,
  lifecycle_state TEXT NOT NULL,
  state_version BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT content_unit_selection_account_offer_fkey
    FOREIGN KEY (selection_id, account_id, offer_id)
    REFERENCES selection_decision (selection_id, account_id, offer_id)
    ON DELETE RESTRICT,
  CONSTRAINT content_unit_selection_variant_key UNIQUE (selection_id, variant_key),
  CONSTRAINT content_unit_id_account_key UNIQUE (content_id, account_id),
  CONSTRAINT content_unit_brief_object_check CHECK (jsonb_typeof(brief) = 'object'),
  CONSTRAINT content_unit_audience_snapshot_object_check
    CHECK (jsonb_typeof(audience_snapshot) = 'object'),
  CONSTRAINT content_unit_lifecycle_state_check
    CHECK (
      lifecycle_state IN (
        'planned',
        'brief_ready',
        'script_ready',
        'in_production',
        'publishable',
        'published',
        'evaluated',
        'completed',
        'needs_revision',
        'blocked',
        'cancelled'
      )
    ),
  CONSTRAINT content_unit_state_version_check CHECK (state_version >= 0)
);

CREATE TABLE content_version (
  content_version_id UUID PRIMARY KEY,
  content_id UUID NOT NULL,
  account_id UUID NOT NULL,
  version_number INTEGER NOT NULL,
  stage TEXT NOT NULL,
  status TEXT NOT NULL,
  script_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  hook TEXT,
  cta TEXT,
  structure JSONB NOT NULL DEFAULT '{}'::jsonb,
  visual_characteristics JSONB NOT NULL DEFAULT '{}'::jsonb,
  asset_manifest JSONB NOT NULL DEFAULT '[]'::jsonb,
  production_mode TEXT NOT NULL,
  approval_result TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT content_version_content_account_fkey
    FOREIGN KEY (content_id, account_id)
    REFERENCES content_unit (content_id, account_id)
    ON DELETE RESTRICT,
  CONSTRAINT content_version_content_version_number_key UNIQUE (content_id, version_number),
  CONSTRAINT content_version_id_account_key UNIQUE (content_version_id, account_id),
  CONSTRAINT content_version_number_check CHECK (version_number > 0),
  CONSTRAINT content_version_script_data_object_check
    CHECK (jsonb_typeof(script_data) = 'object'),
  CONSTRAINT content_version_structure_object_check
    CHECK (jsonb_typeof(structure) = 'object'),
  CONSTRAINT content_version_visual_characteristics_object_check
    CHECK (jsonb_typeof(visual_characteristics) = 'object'),
  CONSTRAINT content_version_asset_manifest_array_check
    CHECK (jsonb_typeof(asset_manifest) = 'array'),
  CONSTRAINT content_version_production_mode_check
    CHECK (production_mode IN ('human', 'assisted', 'automated'))
);

CREATE TABLE publication (
  publication_id UUID PRIMARY KEY,
  account_id UUID NOT NULL,
  content_version_id UUID NOT NULL,
  platform TEXT NOT NULL,
  publish_instance_key TEXT NOT NULL,
  scheduled_at TIMESTAMPTZ,
  published_at TIMESTAMPTZ,
  mode TEXT NOT NULL,
  state TEXT NOT NULL,
  external_post_id TEXT,
  publication_url TEXT,
  attribution_key_reference TEXT,
  outcome_reason TEXT,
  state_version BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT publication_content_version_account_fkey
    FOREIGN KEY (content_version_id, account_id)
    REFERENCES content_version (content_version_id, account_id)
    ON DELETE RESTRICT,
  CONSTRAINT publication_account_platform_fkey
    FOREIGN KEY (account_id, platform) REFERENCES account (account_id, platform) ON DELETE RESTRICT,
  CONSTRAINT publication_account_content_version_instance_key
    UNIQUE (account_id, content_version_id, publish_instance_key),
  CONSTRAINT publication_id_account_key UNIQUE (publication_id, account_id),
  CONSTRAINT publication_mode_check CHECK (mode IN ('human', 'assisted', 'automated')),
  CONSTRAINT publication_state_check
    CHECK (
      state IN (
        'planned',
        'ready_to_publish',
        'awaiting_human_action',
        'publishing',
        'published',
        'tracking',
        'failed_retryable',
        'failed_terminal',
        'outcome_unknown',
        'removed_or_unavailable'
      )
    ),
  CONSTRAINT publication_state_version_check CHECK (state_version >= 0)
);

CREATE TABLE performance_observation (
  metric_observation_id UUID PRIMARY KEY,
  account_id UUID NOT NULL,
  publication_id UUID,
  offer_id UUID,
  subject_type TEXT NOT NULL,
  subject_id UUID NOT NULL,
  observation_source TEXT NOT NULL,
  metric_name TEXT NOT NULL,
  metric_value NUMERIC(20, 6) NOT NULL,
  metric_unit TEXT NOT NULL,
  window_started_at TIMESTAMPTZ NOT NULL,
  window_ended_at TIMESTAMPTZ NOT NULL,
  observed_at TIMESTAMPTZ NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  attribution_quality TEXT NOT NULL,
  raw_reference JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT performance_observation_account_id_fkey
    FOREIGN KEY (account_id) REFERENCES account (account_id) ON DELETE RESTRICT,
  CONSTRAINT performance_observation_offer_id_fkey
    FOREIGN KEY (offer_id) REFERENCES offer (offer_id) ON DELETE RESTRICT,
  CONSTRAINT performance_observation_publication_account_fkey
    FOREIGN KEY (publication_id, account_id)
    REFERENCES publication (publication_id, account_id)
    ON DELETE RESTRICT,
  CONSTRAINT performance_observation_source_subject_metric_window_revision_key
    UNIQUE (
      observation_source,
      subject_type,
      subject_id,
      metric_name,
      window_started_at,
      window_ended_at,
      revision
    ),
  CONSTRAINT performance_observation_subject_check
    CHECK (
      (
        subject_type = 'account'
        AND subject_id = account_id
        AND publication_id IS NULL
        AND offer_id IS NULL
      )
      OR (
        subject_type = 'offer'
        AND subject_id = offer_id
        AND offer_id IS NOT NULL
        AND publication_id IS NULL
      )
      OR (
        subject_type = 'publication'
        AND subject_id = publication_id
        AND publication_id IS NOT NULL
        AND offer_id IS NULL
      )
    ),
  CONSTRAINT performance_observation_window_check CHECK (window_started_at <= window_ended_at),
  CONSTRAINT performance_observation_revision_check CHECK (revision > 0),
  CONSTRAINT performance_observation_attribution_quality_check
    CHECK (attribution_quality IN ('unknown', 'low', 'medium', 'high')),
  CONSTRAINT performance_observation_raw_reference_object_check
    CHECK (jsonb_typeof(raw_reference) = 'object')
);

CREATE TABLE learning_record (
  learning_id UUID PRIMARY KEY,
  account_id UUID,
  record_type TEXT NOT NULL,
  scope_type TEXT NOT NULL,
  subject_references JSONB NOT NULL DEFAULT '[]'::jsonb,
  formula_or_rule_version TEXT NOT NULL,
  evidence_references JSONB NOT NULL DEFAULT '[]'::jsonb,
  confidence NUMERIC(5, 4) NOT NULL,
  status TEXT NOT NULL,
  owner_reference TEXT NOT NULL,
  reviewer_reference TEXT,
  reviewed_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  state_version BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT learning_record_account_id_fkey
    FOREIGN KEY (account_id) REFERENCES account (account_id) ON DELETE RESTRICT,
  CONSTRAINT learning_record_type_check
    CHECK (
      record_type IN (
        'derived_metric',
        'pattern',
        'hypothesis',
        'validated_rule',
        'recommendation'
      )
    ),
  CONSTRAINT learning_record_scope_type_check
    CHECK (
      scope_type IN (
        'global',
        'account',
        'platform',
        'niche',
        'offer',
        'product_category',
        'content_pattern'
      )
    ),
  CONSTRAINT learning_record_account_scope_check
    CHECK (
      (scope_type = 'account' AND account_id IS NOT NULL)
      OR (scope_type <> 'account' AND (scope_type <> 'global' OR account_id IS NULL))
    ),
  CONSTRAINT learning_record_subject_references_array_check
    CHECK (jsonb_typeof(subject_references) = 'array'),
  CONSTRAINT learning_record_evidence_references_array_check
    CHECK (jsonb_typeof(evidence_references) = 'array'),
  CONSTRAINT learning_record_confidence_check CHECK (confidence BETWEEN 0 AND 1),
  CONSTRAINT learning_record_reviewed_before_expiry_check
    CHECK (reviewed_at IS NULL OR expires_at IS NULL OR reviewed_at <= expires_at),
  CONSTRAINT learning_record_validated_rule_review_check
    CHECK (
      record_type <> 'validated_rule'
      OR (
        reviewer_reference IS NOT NULL
        AND reviewed_at IS NOT NULL
        AND jsonb_array_length(evidence_references) > 0
      )
    ),
  CONSTRAINT learning_record_state_version_check CHECK (state_version >= 0)
);

CREATE TABLE work_item (
  work_item_id UUID PRIMARY KEY,
  account_id UUID,
  item_type TEXT NOT NULL,
  aggregate_type TEXT NOT NULL,
  aggregate_id UUID NOT NULL,
  consumer_or_operation TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  state TEXT NOT NULL,
  priority SMALLINT NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_action_at TIMESTAMPTZ NOT NULL,
  lease_expires_at TIMESTAMPTZ,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  payload_schema_version INTEGER NOT NULL DEFAULT 1,
  policy_version TEXT,
  correlation_id UUID NOT NULL,
  causation_id UUID,
  last_error_class TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT work_item_account_id_fkey
    FOREIGN KEY (account_id) REFERENCES account (account_id) ON DELETE RESTRICT,
  CONSTRAINT work_item_consumer_operation_idempotency_key
    UNIQUE (consumer_or_operation, idempotency_key),
  CONSTRAINT work_item_state_check
    CHECK (
      state IN (
        'pending',
        'leased',
        'completed',
        'retry_scheduled',
        'awaiting_human',
        'exception',
        'cancelled'
      )
    ),
  CONSTRAINT work_item_priority_check CHECK (priority >= 0),
  CONSTRAINT work_item_attempts_check CHECK (attempts >= 0),
  CONSTRAINT work_item_payload_object_check CHECK (jsonb_typeof(payload) = 'object'),
  CONSTRAINT work_item_payload_schema_version_check CHECK (payload_schema_version > 0),
  CONSTRAINT work_item_lease_state_check
    CHECK (state <> 'leased' OR lease_expires_at IS NOT NULL)
);

CREATE TABLE activity_log (
  activity_id UUID PRIMARY KEY,
  account_id UUID,
  aggregate_type TEXT NOT NULL,
  aggregate_id UUID NOT NULL,
  activity_type TEXT NOT NULL,
  actor_type TEXT NOT NULL,
  actor_reference TEXT,
  state_from TEXT,
  state_to TEXT,
  reason_code TEXT,
  policy_version TEXT,
  confidence NUMERIC(5, 4),
  input_reference JSONB NOT NULL DEFAULT '{}'::jsonb,
  output_reference JSONB NOT NULL DEFAULT '{}'::jsonb,
  correlation_id UUID NOT NULL,
  causation_id UUID,
  effort_duration_seconds INTEGER,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT activity_log_account_id_fkey
    FOREIGN KEY (account_id) REFERENCES account (account_id) ON DELETE RESTRICT,
  CONSTRAINT activity_log_confidence_check
    CHECK (confidence IS NULL OR confidence BETWEEN 0 AND 1),
  CONSTRAINT activity_log_input_reference_object_check
    CHECK (jsonb_typeof(input_reference) = 'object'),
  CONSTRAINT activity_log_output_reference_object_check
    CHECK (jsonb_typeof(output_reference) = 'object'),
  CONSTRAINT activity_log_effort_duration_check
    CHECK (effort_duration_seconds IS NULL OR effort_duration_seconds >= 0)
);

CREATE INDEX account_status_maturity_idx ON account (status, maturity);
CREATE INDEX offer_product_state_expiry_idx ON offer (product_id, lifecycle_state, valid_until);
CREATE INDEX research_observation_source_external_observed_idx
  ON research_observation (source_type, external_reference, observed_at DESC);
CREATE INDEX selection_decision_account_state_created_idx
  ON selection_decision (account_id, state, created_at DESC);
CREATE INDEX selection_decision_offer_idx ON selection_decision (offer_id);
CREATE INDEX content_unit_account_state_idx ON content_unit (account_id, lifecycle_state);
CREATE INDEX content_version_content_stage_status_idx
  ON content_version (content_id, stage, status);
CREATE INDEX publication_account_state_scheduled_idx
  ON publication (account_id, state, scheduled_at);
CREATE INDEX performance_observation_account_observed_idx
  ON performance_observation (account_id, observed_at DESC);
CREATE INDEX performance_observation_publication_idx
  ON performance_observation (publication_id) WHERE publication_id IS NOT NULL;
CREATE INDEX performance_observation_offer_idx
  ON performance_observation (offer_id) WHERE offer_id IS NOT NULL;
CREATE INDEX learning_record_type_status_account_idx
  ON learning_record (record_type, status, account_id);
CREATE INDEX work_item_state_next_action_idx ON work_item (state, next_action_at);
CREATE INDEX work_item_account_next_action_idx ON work_item (account_id, next_action_at);
CREATE INDEX work_item_aggregate_idx ON work_item (aggregate_type, aggregate_id);
CREATE INDEX activity_log_aggregate_occurred_idx
  ON activity_log (aggregate_type, aggregate_id, occurred_at DESC);
CREATE INDEX activity_log_account_occurred_idx ON activity_log (account_id, occurred_at DESC);
CREATE INDEX activity_log_correlation_occurred_idx
  ON activity_log (correlation_id, occurred_at DESC);
