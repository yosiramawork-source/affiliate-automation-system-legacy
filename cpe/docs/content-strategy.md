# CPE Content Strategy & Script Generation (Phase 1 & Phase 2)

## Overview

The Script Generation subsystem takes an approved research brief, enriches it with factual product truth from the database, and produces exactly one **Champion Script** from an internal pool of 15–20 generated candidates across 10 distinct marketing angles.

## Core Principles

1. **One Champion Target**: The system generates 15–20 candidate concepts internally across 10 angles, deduplicates them (Jaccard similarity < 0.65), filters them to >=10 quality-gated variations, and selects exactly one champion script using multi-factor ranking. Human operators do not write or pick between dozens of scripts.
2. **Product Truth Separation**: Facts (pricing, rating, specs, sales signals, permissible angles, and forbidden claims) are strictly assembled by `ProductTruthAssembler` from caller inputs and research signals (in-memory assembly, decoupling CPE media engine from direct database connections).
3. **Claim Validation & No-Physical-Access Guardrail**: When `has_physical_product: false`:
   - Persona is strictly restricted to `informed_curator`.
   - First-person ownership claims (e.g., "saya sudah pakai 2 tahun", "punya saya", "baru saya beli") are actively scanned and rejected by `ClaimValidator`.
   - Price contradictions (>30% variance) and unverified superlatives ("nomor 1 di dunia") are blocked.
   - Narrative voice uses social proof and factual product specifications (e.g., "Dinilai 4.9 oleh 1000+ pembeli di Shopee").
4. **10-Angle Taxonomy**:
   - `problem_solution`, `feature_deepdive`, `comparison_alternative`, `beginner_guide`, `expert_workflow`, `portability_lifestyle`, `value_roi`, `objection_handling`, `social_proof_curation`, `curiosity_hook`.
5. **Mandatory Disclosure Compliance**: Required disclosures (e.g., `#afiliasi` / "Tautan Afiliasi") are enforced in script narration and CTA overlays.

## Flow

```
Approved Brief + Input Signals (Price, Rating, Seller, Specs)
     │
     ▼
[ProductTruthAssembler]
     │
     ▼ (structured factual summary & claim constraints)
[MultiAngleCreativeEngine & ScriptProvider]
     │
     ├── 1. Generate 15–20 Multi-Angle Candidates (10 taxonomy angles)
     │
     ├── 2. Deduplication Engine (Jaccard token similarity threshold 0.65)
     │
     ├── 3. Quality Gating (Minimum 10 unique, compliant variations)
     │
     ├── 4. Claim Validation Gate (Enforce no-false-ownership, truthful pricing)
     │
     └── 5. Multi-Factor Champion Ranking:
            Score = (Hook Strength × 0.35) + (Info Density × 0.25) + (Claim Accuracy × 0.40)
     │
     ▼
Champion Script + Ranked Backup Candidates
```
