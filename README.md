# NEXORA

**AI e-commerce automation platform** for online shops. One place to run Shopify orders, Meta ads, customer messaging, AI support and automations.

Powered by **[Axoraweb Solutions](https://axorawebsolutions.com/)**

---

## Features

- **Orders (Shopify):** order sync, order status, order confirmation by WhatsApp
- **Meta Ads:** campaigns, results, creating ads, spending limits
- **Messaging:** WhatsApp (Cloud API or a linked phone), Messenger and Instagram in one inbox
- **AI support:** answers customers from your own knowledge base (OpenAI, Claude or Gemini)
- **AI assistant:** ask questions about your business in plain language
- **Automations:** ready-made and custom workflows, business hours, run history
- **Analytics and reports:** sales, costs, net profit, ad performance, exports
- **Notifications:** in-app alerts for orders, messages and problems
- **Security:** saved API keys encrypted, sessions, audit log
- **Desktop app:** opens NEXORA from your server or from this computer (local mode)

## Tech stack

| Part | Technology |
|---|---|
| Frontend | Next.js 16, React, Tailwind CSS (static export) |
| Backend | NestJS on Node.js 22: API + background worker |
| Database | MySQL 8.4 with Prisma (the job queue also lives in MySQL, no Redis) |
| Desktop | Tauri 2 |
| Deployment | Docker Compose, Caddy (automatic HTTPS), daily backups |

## Project structure

```
nexora/
├─ .github/        CI workflows
├─ apps/
│  ├─ web/         Frontend
│  ├─ server/      Backend (API + worker)
│  └─ desktop/     Desktop app
├─ packages/
│  ├─ db/          Database schema and migrations
│  ├─ shared/      Shared types and API contract
│  ├─ ui/          UI components
│  └─ vault/       Encryption of saved keys
├─ infra/          Docker, deploy, backup and restore scripts
├─ docs/api/       API reference (OpenAPI)
└─ scripts/        Development tools
```

## Getting started (development)

Requirements: **Node.js 22.13+** and **Docker** (for MySQL).

```bash
npm install
npm run db:up                                  # MySQL 8.4 on 127.0.0.1:3306
cp apps/server/.env.example apps/server/.env
npm run cli -- generate-master-key             # paste the result into NEXORA_MASTER_KEY in apps/server/.env
npm run dev                                    # starts everything
```

Open **http://localhost:3100** and create the owner account. `npm run dev` runs the API (port 4000), the worker and the web app together, and applies new database migrations. It never deletes data.

Run all checks (types, lint, tests, builds):

```bash
npm run check
```

## Deploy on a VPS

Needs a VPS with Docker, a domain pointing to the server, and ports 80 and 443 open.

```bash
git clone https://github.com/ourswebsolutions-ux/nexora.git && cd nexora
cp infra/docker/.env.example infra/docker/.env  # fill in domain, passwords and keys
sudo infra/scripts/deploy.sh
```

To update later, run `git pull && sudo infra/scripts/deploy.sh`. It backs up the data first, then applies migrations and checks health.

- `sudo infra/scripts/status.sh` shows what is running and when the last backup was taken.
- `sudo infra/scripts/restore.sh <backup>` restores a backup.

## Security

- API keys and tokens entered in NEXORA are stored encrypted. Keep `NEXORA_MASTER_KEY` safe: saved keys can't be read without it.
- `.env` files are never committed. Use the `.env.example` files as templates.

---

© 2026 **Axoraweb Solutions**. All rights reserved.
Website: [axorawebsolutions.com](https://axorawebsolutions.com/) · Email: [info@axorawebsolutions.com](mailto:info@axorawebsolutions.com)
