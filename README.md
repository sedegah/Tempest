# Tempest — Secure File Sharing with Self-Destruct Links

[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-f38020?style=for-the-badge&logo=cloudflare)](https://workers.cloudflare.com/)
[![Cloudflare D1](https://img.shields.io/badge/Cloudflare-D1-f38020?style=for-the-badge&logo=cloudflare)](https://developers.cloudflare.com/d1/)
[![Cloudflare R2](https://img.shields.io/badge/Cloudflare-R2-f38020?style=for-the-badge&logo=cloudflare)](https://developers.cloudflare.com/r2/)
[![Encryption](https://img.shields.io/badge/AES--256--GCM-Web%20Crypto-blue?style=for-the-badge)](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto)

**Tempest** is a privacy-first, ephemeral file-sharing platform running 100% natively on **Cloudflare Workers**, **Cloudflare D1**, **Cloudflare R2**, and **Workers Static Assets**.

**Live URL:** https://tempest-frontend.sedegahkimathi.workers.dev

---

## Features

- **AES-256-GCM Envelope Encryption**: Optional on-the-fly encryption using Web Crypto with a unique random 256-bit key and 96-bit IV per file (bound to the file ID via AAD). Each per-file key is wrapped with an HKDF-SHA256 Key Encryption Key derived from an isolated Cloudflare Worker secret (`SECRET_KEY`); only the encrypted wrapped key is stored in D1 alongside file metadata, and it is purged on expiry or final download.
- **Self-Destruct Links**: Files automatically vanish immediately after their final allowed download or when the expiry window (10 min – 7 days) is reached.
- **Password Protection**: PBKDF2-SHA256 password hashing (100,000 iterations) with HMAC-signed `HttpOnly; SameSite=Strict` session cookies and a 15-minute per-IP temporary lockout after 3 failed guesses (never destroys the file).
- **Short Links**: Clean `/s/<code>/` redirect links with inherited expiry and download limits.
- **Multi-File Uploads**: Automatic `ZIP_STORED` bundling in pure TypeScript.
- **Automated Cron Sweeper**: Built-in `*/5 * * * *` Cloudflare Cron Trigger purges expired D1 records and R2 objects (plus any orphaned objects older than 7 days).

---

## Tech Stack

- **Runtime & Hosting**: Cloudflare Workers + Workers Static Assets (`tempest-frontend`)
- **Database**: Cloudflare D1 (`tempest-db`)
- **Object Storage**: Cloudflare R2 (`tempest-fileshare`)
- **Cryptography**: Web Crypto API (AES-256-GCM, PBKDF2-SHA256, HMAC-SHA256)
- **Language**: TypeScript

---

## Local Development & Deployment

### 1. Install Dependencies
```bash
npm install
```

### 2. Configure Local Secret
Create a `.dev.vars` file:
```env
SECRET_KEY="your-local-dev-secret"
```

### 3. Build & Run Locally
```bash
npm run dev
```

### 4. Deploy to Cloudflare
```bash
npx wrangler secret put SECRET_KEY   # one-time setup
npm run deploy
```

---

## License

Distributed under the MIT License.

---

## Contact
Built by **sedegahkim** - [sedegahkim@gmail.com](mailto:sedegahkim@gmail.com)

Project Link: [https://github.com/sedegah/tempest](https://github.com/sedegah/tempest)
