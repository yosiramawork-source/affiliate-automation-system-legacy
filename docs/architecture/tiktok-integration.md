# TikTok Developer Integration Architecture & Operational Guide

## 1. Overview & Business Workflow

Integrasi TikTok pada Affiliate Automation Engine dirancang untuk alur MVP tanpa Direct Post:
```
[CPE Video Generation / Ingestion] 
       │ MP4 video
       ▼
[Affiliate Engine Backend]
       │ POST /v2/post/publish/inbox/video/init/
       │ PUT upload_url (chunked MP4)
       ▼
[TikTok Content Posting API (Draft Flow)]
       │ Deliver to Creator Inbox
       ▼
[TikTok Mobile App - Creator Inbox]
       │ Creator review, add sound, edit caption, publish
       ▼
[TikTok Feed / Profile]
```

Jalur ini mematuhi prinsip MVP ketat:
- **Scope yang Digunakan**:
  1. `user.info.basic`: Mengambil profil dasar kreator (`open_id`, `display_name`, `avatar_url`) saat OAuth handshake.
  2. `video.upload`: Mengunggah video MP4 yang dihasilkan sistem ke inbox draft kreator untuk di-review dan dipublikasikan manual oleh kreator.
- **Produk**: `Login Kit` dan `Content Posting API`.
- **Direct Post**: Dibiarkan nonaktif. Tidak menggunakan `video.publish` atau bypass creator review.

---

## 2. Arsitektur Keamanan & Token Vault

Untuk mematuhi batasan bahwa token/secret tidak boleh disimpan di source code, Git, maupun terekspos di log:
1. **Penyimpanan Terenkripsi (Token Vault)**:
   - Path lokal: `storage/vault/` (diabaikan oleh `.gitignore`).
   - Algoritma: AES-256-GCM dengan tag autentikasi 128-bit dan IV acak 16-byte unik per enkripsi.
   - Key derivation: Scrypt/PBKDF2 dari internal secret.
   - Skema credential reference: `vault://tiktok/<open_id>`.
2. **Koneksi Akun (CQRS Model)**:
   - Tabel `account` PostgreSQL menyimpan `credential_reference` yang menunjuk ke vault.
   - Tidak ada token plaintext yang disimpan di database `account`.
   - Kolom `audience_profile` menyimpan metadata kreator (`displayName`, `avatarUrl`) yang aman untuk display.
3. **State Store CSRF**:
   - Penyimpanan `storage/oauth_states.json` dengan TTL 30 menit.
   - State cryptographic 32-byte acak satu kali pakai (one-time use), divalidasi dan langsung dihapus setelah callback berhasil.
   - **Batas Penggunaan & Deployment**:
     * Implementasi berbasis lockfile filesystem (`OAuthStateStore`) secara ketat dirancang dan didukung untuk **Single-Instance Fastify Node.js process** (fase MVP).
     * Seluruh operasi `createState` dan `consumeState` pada runtime produksi hanya dipanggil oleh thread utama Fastify di `GET /v1/auth/tiktok/authorize` dan `GET /v1/auth/tiktok/callback`.
     * Tidak ada background Worker Threads, child process, atau cluster worker di kode produksi yang mengakses file state ini.
     * Skenario multi-node / multi-container cluster tidak didukung menggunakan penyimpanan file lokal ini; jika aplikasi diskalakan secara horisontal di masa depan, state store harus dimigrasikan ke PostgreSQL conditional update.

---

## 3. Spesifikasi Endpoint

### 3.1 OAuth Handshake
- `GET /v1/auth/tiktok/authorize`
  - Parameter opsional: `accountId`, `redirectUrl`.
  - Menghasilkan state token aman dan melakukan redirect HTTP 302 ke portal otorisasi resmi TikTok.
- `GET /v1/auth/tiktok/callback`
  - Parameter query: `code`, `state`, `error`, `error_description`.
  - Memvalidasi state token.
  - Melakukan server-side token exchange ke `https://open.tiktokapis.com/v2/oauth/token/`.
  - Mengambil profil pengguna via `https://open.tiktokapis.com/v2/user/info/`.
  - Menyimpan token terenkripsi ke Token Vault.
  - Memanggil CQRS command `linkTikTokAccount` untuk mengaitkan akun kreator.
  - Menampilkan halaman konfirmasi HTML.

### 3.2 Halaman Legal TikTok Developer Web Requirement
- `GET /terms`: Terms of Service resmi Affiliate Automation.
- `GET /privacy`: Privacy Policy resmi Affiliate Automation.

### 3.3 Status Akun
- `GET /v1/auth/tiktok/accounts/:accountId/status`
  - Mengembalikan status koneksi akun (apakah terhubung, openId, display name, status token) tanpa membocorkan kredensial.

---

## 4. Content Posting API Draft Upload Adapter

Komponen: `TikTokContentPostingService` & `TikTokDraftUploadHandler`.

### 4.1 Langkah Operasional Upload:
1. **Validasi MP4**: Memeriksa keberadaan file, ukuran > 0, dan validitas header format MP4 container (`ftyp`).
2. **Pengambilan Kredensial**: Mengambil token dari `TokenVault` melalui `credential_reference`. Jika token kedaluwarsa atau mendekati kedaluwarsa, token diperbarui otomatis melalui `refreshToken`.
3. **Inisialisasi Upload**:
   - `POST https://open.tiktokapis.com/v2/post/publish/inbox/video/init/`
   - Payload:
     ```json
     {
       "source_info": {
         "source": "FILE_UPLOAD",
         "video_size": <file_size>,
         "chunk_size": <file_size>,
         "total_chunk_count": 1
       }
     }
     ```
   - Mendapatkan `publish_id` dan `upload_url`.
4. **Binary Upload**:
   - `PUT <upload_url>`
   - Headers: `Content-Range: bytes 0-<size-1>/<size>`, `Content-Type: video/mp4`.
5. **Polling Status**:
   - `POST https://open.tiktokapis.com/v2/post/publish/status/fetch/`
   - Body: `{"publish_id": "<publish_id>"}`
   - Status: `PROCESSING_UPLOAD` → `SEND_TO_USER_INBOX`.
   - Transisi state publikasi di database: `published` / `awaiting_human_action`.

---

## 5. Status Verifikasi E2E Aktual

- **TikTok Developer App**:
  - Name: `Affiliate Automation`
  - App ID: `7693316455215024136`
  - Status: Draft (tidak ditekan "Submit for review")
  - Category: `Shopping`
  - Icon: 1024x1024 PNG valid (`assets/app-icon.png`)
  - Redirect URI: `https://resent-mahogany-colony.ngrok-free.dev/v1/auth/tiktok/callback`
  - Sandbox: `Affiliate Sandbox`
- **Target Creator Account Terhubung**:
  - Nama: `Rizky Reza a`
  - Handle: `rizky.reza.a`
  - OpenID: `-000BGHz7s-57zHS9Akowc7IE5RYH2IFY6Iz`
  - PostgreSQL Account ID: `477b429e-79f0-44e2-9a05-8c279e3cee1a`
- **E2E Video Draft Upload**:
  - Test Video: Vertical MP4 720x1280 4 detik (H.264/AAC)
  - Publish ID: `v_inbox_file~v2.7693921658171852808`
  - Final TikTok Status: `SEND_TO_USER_INBOX` (Terkonfirmasi masuk ke TikTok app inbox kreator)
