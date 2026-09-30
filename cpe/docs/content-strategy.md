# CPE Content Strategy & Script Generation (Phase 1)

## Overview

The Script Generation subsystem takes an approved research brief and produces exactly one **Champion Script** from an internal pool of 2–3 generated candidate scripts.

## Core Principles

1. **One Champion Target**: The system generates multiple candidate concepts internally to evaluate quality, but selects exactly one champion script. Human operators do not write or pick between dozens of scripts.
2. **Pluggable Script Provider**: Standard interface `ScriptProvider`. Concrete implementation defaults to `GeminiScriptAdapter` (configured for Gemini 3.8 Flash High). Any LLM adapter can be swapped in without changing the strategist.
3. **No-Physical-Access Guardrail**: When `has_physical_product: false` (e.g. ULANZI MT-44 pilot):
   - Persona is strictly restricted to `informed_curator`.
   - Forbidden phrases (e.g., "saya sudah coba", "pengalaman saya", "in my experience") are actively scanned and flagged.
   - Narrative voice uses social proof and factual product specifications (e.g., "Dinilai 4.9 oleh 1000+ pembeli di Shopee").
4. **Mandatory Disclosure Compliance**: Required disclosures (e.g., "Affiliate Link" / "Tautan Afiliasi") are enforced in script narration and CTA overlays.

## Flow

```
Approved Brief
     │
     ▼
[ContentStrategist]
     │
     ├── 1. Generate Strategy (narrative voice, angle, constraints)
     │
     ├── 2. Generate 3 Candidates (internal)
     │
     ├── 3. Guardrail Filter (scan false ownership claims, verify disclosures)
     │
     └── 4. Rank & Select Champion (composite score: hook 40% + density 30% + compliance 30%)
     │
     ▼
Champion Script
```
