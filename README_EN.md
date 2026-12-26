<div align="center">

[简体中文](./README.md) | **English**

# DoloPay

**Lightweight Personal QR Code Payment & Multi-Channel Approval Gateway for Indie Developers**

[![License](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Fee](https://img.shields.io/badge/Gateway%20Fee-0%25%20Direct-10B981.svg)](#)
[![Core](https://img.shields.io/badge/Default-Email%20%7C%20Feishu%20%7C%20DingTalk%20%7C%20WeCom-2563EB.svg)](#3-3-minute-out-of-the-box-setup)
[![Plugins](https://img.shields.io/badge/Plugins-UnionPay%20%7C%20EPay%20%7C%20Android-0F172A.svg)](#5-modular-plugins--pruning-guide)

**No Business License Required · 0% Gateway Fee · Direct to Your Personal Alipay / WeChat**  
Ships clean and minimal out of the box with **Email (SMTP) / Feishu / DingTalk / WeCom** one-tap signed approval pages and **SSE real-time status updates**. Advanced capabilities (UnionPay, EPay Compat, Stripe Webhook, Bark, Telegram, Android Notification Listener, Cent-Float Lock) live as modular plugins you can toggle on demand or prune cleanly.

<br />

<img src="./docs/screenshots/01-cashier.png" alt="DoloPay Personal Cashier & 6-Digit Remark Code" width="96%" />

</div>

---

## 1. Architecture: Minimal Core + Modular Plugins

Independent developers typically process a handful to a few dozen orders per day. Running an idle Android notification-listener phone adds reliability headaches and platform risk. DoloPay v3 solves this with a clean two-layer design:

- **Default Core (On Out of the Box)**:
  - **Channels**: Personal Alipay + WeChat Pay (drag-and-drop / click upload in Admin UI OR drop images into `public/qrcodes/`).
  - **Reconciliation**: Exact order amount + 6-digit remark code + **3-step checkout progress indicator** + **SSE real-time cashier updates** (automatic 3s polling fallback) + structured digital receipt upon approval.
  - **Approval Channels**: Real **Email (SMTP)**, **Feishu Custom Bot**, **DingTalk Custom Bot**, and **WeCom Custom Bot** — accordion setup with one-click test delivery; enable one or fire all concurrently.
  - **Mobile Confirmation Page**: Every notification links to a mobile-first HMAC-signed page (`/approve?orderId=...&token=...`) using two-step `GET` inspect + `POST` decide to prevent email/IM link prefetchers from auto-approving orders.
  - **Admin Console**: Interactive KPI filter cards, server-side paginated order ledger, one-click copy with Toast feedback, and a global top-right **Admin avatar menu** for rotating passwords or signing out from any tab.
  - **Persistence**: Built-in **SQLite WAL** (`node:sqlite` on Node `>= 22.5`, unlimited orders, automatic legacy JSON migration) with atomic JSON + separated secrets fallback on Node 20, plus optional **AES-256-GCM** encryption at rest via `DOLOPAY_MASTER_KEY`.
  - **Open API**: Clean `POST /api/v1/orders/create` + signed `notifyUrl` callbacks with persistent exponential-backoff retries (`10s → 30s → 2m → 10m → 30m`).
- **Modular Plugins (Collapsed & Off by Default, Toggle or Lock Anytime)**:
  - `unionpay`, `bark`, `telegram`, `epay` (MD5 EPay Compat), `stripe`, `androidListener`, `centFloat`.

---

## 2. Interface Showcase

| Personal Cashier (3-Step Progress + Exact Amount & 6-Digit Code) | Orders, Interactive KPI Cards & Paginated Ledger |
| :---: | :---: |
| <img src="./docs/screenshots/01-cashier.png" alt="Personal Cashier" width="100%" /> | <img src="./docs/screenshots/02-orders-approval.png" alt="Orders and Approval Ledger" width="100%" /> |

| Personal QR Code Setup (Drag-and-Drop, Zoom Preview & Readiness Pill) | 4-Channel Approval Accordion & Top-Right Admin Menu |
| :---: | :---: |
| <img src="./docs/screenshots/04-qrcode-setup.png" alt="Personal QR Code Setup" width="100%" /> | <img src="./docs/screenshots/05-approval-channels.png" alt="Multi-Channel Approval Setup" width="100%" /> |

### Mobile Two-Step Signed Approval Confirmation Page
Tap the signed link in Email, Feishu, DingTalk, or WeCom to verify the amount and 6-digit remark code and approve or reject in one tap:

<div align="center">
  <img src="./docs/screenshots/03-mobile-approve.png" alt="Mobile Signed Approval Confirmation Page" width="340" />
</div>

### REST Open API & Modular Plugins Center (3-State Toggle & On-Demand Config)

<img src="./docs/screenshots/06-plugins-center.png" alt="REST API and Modular Plugins Center" width="100%" />

---

## 3. 3-Minute Out-of-the-Box Setup

### Option A: Docker Compose (Recommended — Node 22 + SQLite WAL)

```bash
git clone https://github.com/zpjio/dolopay.git
cd dolopay
cp .env.example .env
# Edit .env to set PUBLIC_BASE_URL, DOLOPAY_ADMIN_PASSWORD, DOLOPAY_MASTER_KEY

docker compose up -d --build
```

Listens on `127.0.0.1:3000` by default, persists data in `dolopay_data:/data`, and includes a `/api/health` healthcheck.

### Option B: Direct Node.js (`>= 20.x`, recommended `>= 22.5`)

```bash
git clone https://github.com/zpjio/dolopay.git
cd dolopay
npm install
cp .env.example .env

npm run dev
# Or production:
npm run build && NODE_ENV=production npm start
```

> **Admin Password & Account Menu**: Set `DOLOPAY_ADMIN_PASSWORD` in `.env`, or leave it blank to set a `>= 10`-character password via the built-in first-run setup wizard (hashed with salted `scrypt`). Once signed in, use the top-right **Admin avatar dropdown** from any page to rotate your password (automatically invalidating all prior sessions) or sign out.

### Step 2: Configure Your Personal QR Codes (Pick Either Method)

Export your personal receive QR code images from Alipay and WeChat on your phone, then:

1. **Method A — Upload in Admin UI**: Open **QR Code Setup (`收款码配置`)** and drag-and-drop or upload your PNG / JPG / WebP QR images directly (persisted in `.data/qrcodes/`, with click-to-zoom scan verification).
2. **Method B — Drop into Static Folder**: Place `alipay.png` and `wechat.png` (`.jpg`/`.webp` also supported) inside `public/qrcodes/` and refresh.

### Step 3: Enable Email / Feishu / DingTalk / WeCom Approval

Set `PUBLIC_BASE_URL` (e.g. `https://pay.yourdomain.com`) in `.env` or Admin UI, then expand one or more channel accordions and click **Save & Send Test**:

- **Email (SMTP)**: Works with QQ Mail (`smtp.qq.com:465`), 163 Mail (`smtp.163.com:465`), Gmail (`smtp.gmail.com:465`), and Resend (`smtp.resend.com:465`, user `resend`), with pooled connections and DNS SSRF checks.
- **Feishu Bot**: Add a Custom Bot to your Feishu group, copy the Webhook URL (and optional signing secret), and paste into Admin UI or `FEISHU_WEBHOOK_URL` / `FEISHU_WEBHOOK_SECRET`.
- **DingTalk Bot**: Add a Custom Bot to your DingTalk group with Signing enabled (`SEC...`), and paste into Admin UI or `DINGTALK_WEBHOOK_URL` / `DINGTALK_WEBHOOK_SECRET`.
- **WeCom Bot**: Add a Custom Bot to your WeCom group and paste the Webhook URL into Admin UI or `WECOM_WEBHOOK_URL`.

---

## 4. REST Open API

Create a signed order via `POST /api/v1/orders/create` (HMAC-SHA256 over ASCII-sorted params + `&key=<AppSecret>`) and redirect the buyer to `data.cashierUrl`. Once you approve the payment on your phone, DoloPay delivers a signed `POST` webhook to your `notifyUrl` with `X-DoloPay-Signature`, `X-DoloPay-Timestamp`, `X-DoloPay-App-Id`, and `Idempotency-Key` (with automatic exponential-backoff retries on failure).

---

## 5. Modular Plugins & Pruning Guide

Toggle plugins in Admin UI (**Approval & Plugins → Modular Plugins Center**) with clear 3-state controls (Enable / Enabled / Locked by env) or configure via `.env`:

```env
# Pre-enable plugins on startup
DOLOPAY_ENABLED_PLUGINS=unionpay,epay

# Hard-disable & lock unwanted plugins
DOLOPAY_DISABLED_PLUGINS=stripe,bark,telegram
```

Available plugin IDs: `unionpay`, `bark`, `telegram`, `epay`, `stripe`, `androidListener`, `centFloat`.

---

## 6. Public Deployment Security Checklist

1. **Always Serve Behind HTTPS (Caddy / Nginx)**: Put DoloPay (`127.0.0.1:3000`) behind Caddy or Nginx + HTTPS. Production mode automatically adds CSP, HSTS, `X-Content-Type-Options`, and `X-Frame-Options` headers.
2. **Pin `PUBLIC_BASE_URL`, `DOLOPAY_ADMIN_PASSWORD`, and `DOLOPAY_MASTER_KEY`**:
   - `PUBLIC_BASE_URL` prevents Host Header Poisoning on outbound approval links.
   - `DOLOPAY_ADMIN_PASSWORD` (`>= 12` chars) prevents unauthenticated first-boot claim windows; admin login and password-change endpoints enforce progressive brute-force rate limiting and lockout protection.
   - `DOLOPAY_MASTER_KEY` (`32+` random chars) encrypts all stored SMTP/Bot/AppSecret credentials at rest using AES-256-GCM.
3. **Configure `DOLOPAY_TRUST_PROXY` Precisely**: Set to the exact reverse-proxy hop count (e.g. `1`) behind Nginx/Caddy, or `false` when exposed directly.
4. **Back Up `.data/` (or Docker Volume `/data`)**: Never commit `.env` or `.data/` to version control.

---

## 7. Tests & License

```bash
npm test
npm run lint
npm run build
```

Copyright © 2026 **zpjio**. Licensed under the [**MIT License**](./LICENSE).
