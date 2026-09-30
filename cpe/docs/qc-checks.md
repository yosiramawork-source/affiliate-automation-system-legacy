# CPE Automated Quality Control Checks (Phase 3)

## Quality Gates

Before any rendered video is presented to an operator for Human QC, it must pass 9 automated checks:

1. `file_exists`: Rendered output file exists on disk.
2. `content_type_valid`: Format is valid `video/mp4`.
3. `byte_size_valid`: File size is >= 1KB and <= 100MB.
4. `duration_valid`: Duration is strictly within short-form bounds (15–60 seconds).
5. `resolution_valid`: Video dimensions are exactly 1080x1920 (9:16 vertical).
6. `audio_present`: AAC stereo audio track is present.
7. `disclosure_present`: Affiliate disclosure overlay is present for >= 3 seconds.
8. `sha256_verified`: Deterministic 64-hex SHA256 checksum is computed and validated.
9. `render_integrity`: Overall file integrity confirmed.
