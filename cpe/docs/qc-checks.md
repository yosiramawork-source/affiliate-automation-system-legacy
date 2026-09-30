# CPE Automated Quality Control Checks (Phase 3 & Hardening)

## Quality Gates

Before any rendered video is presented to an operator for Human QC or accepted for publication, it must pass 9 automated checks:

1. `file_exists`: Rendered output file exists on disk.
2. `content_type_valid`: Format is valid `video/mp4`.
3. `byte_size_valid`: File size is >= 1KB and <= 100MB.
4. `duration_valid`: Duration is strictly within short-form bounds (15–60 seconds).
5. `resolution_valid`: Video dimensions are exactly 1080x1920 (9:16 vertical).
6. `audio_present`: Real audio stream verified via `ffprobe -select_streams a:0` (AAC / stereo / valid audio codec). Video files missing audio or silent containers fail this gate.
7. `disclosure_present`: Affiliate disclosure overlay (`#afiliasi`) is present for >= 3 seconds.
8. `sha256_verified`: Deterministic 64-hex SHA256 checksum is computed and matches storage record.
9. `render_integrity`: Overall file and container integrity confirmed.
