# CPE Automated Quality Control Checks (Phase 3 & Hardening)

## Quality Gates

Before any rendered video is presented to an operator for Human QC or accepted for publication, it must pass 9 automated checks:

1. `file_exists`: Rendered output file exists on disk.
2. `content_type_valid`: Format is valid `video/mp4`.
3. `byte_size_valid`: File size is >= 1KB and <= 100MB.
4. `duration_valid`: Duration is strictly within short-form bounds (15–60 seconds).
5. `resolution_valid`: Video dimensions are exactly 1080x1920 (9:16 vertical).
6. `audio_present`: Real audio stream verified via `ffprobe -select_streams a:0` (AAC / stereo / valid audio codec). Inspection is fail-secure: ffprobe failure or missing audio stream causes gate FAILURE (blocking failure). Silent bypass is strictly prohibited.
7. `disclosure_present`: Affiliate disclosure overlay (`#afiliasi` / "Tautan Afiliasi") is present for >= 3 seconds in timeline metadata and physically burned into video pixels via FFmpeg `drawtext` filter with dark border contrast.
8. `sha256_verified`: Deterministic 64-hex SHA256 checksum is computed and matches storage record.
9. `render_integrity`: Overall file and container integrity confirmed.

## Idempotency Guardrail

The pipeline integrates `FileIdempotencyStore` to prevent accidental duplicate renders or prepare runs. Identical job executions with the same `content_version_id`, `attempt`, and execution phase are rejected with an `Idempotency violation` error. Retry attempts must advance the attempt number.
