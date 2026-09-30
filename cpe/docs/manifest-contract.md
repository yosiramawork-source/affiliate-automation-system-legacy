# CPE Artifact Manifest Contract (Phase 4)

## Overview

The CPE Manifest Builder compiles all output artifacts into the exact schema required by the Affiliate Engine command `recordProductionResult` (`src/application/production/asset-manifest.ts`).

## Contract Specification

Every item in `assetManifest` must satisfy:

- `storageKey` (string): Relative object key (e.g. `content-versions/<id>/<sha16>.mp4`). Must not start with `/` or contain `://` or `?`.
- `sha256` (string): Lowercase 64-character hexadecimal SHA256 digest.
- `byteSize` (number): Positive integer.
- `contentType` (string): Valid MIME type (`video/mp4`, `audio/mpeg`, etc.).
- `sourceType` (string): strictly mapped to `"assisted_production"` (for FLOW_MANUAL, AUTO_AI & ASSISTED_AI) or `"human_upload"` (for HUMAN mode).
- `rightsReference` (optional string): Internal provenance and rights metadata tracking.

## Duplicate Prevention

The manifest enforces set uniqueness across both `storageKey` and `sha256`.
