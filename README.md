# AVERA Console

Open-source physiological monitoring web console for AVERA wearable hardware.

## Hardware & Firmware

Firmware source code for the **Seeed Studio XIAO ESP32-C3** wearable node lives in [Avera-Firmware (`aradhya-shaswat/avera-firmware`)](https://github.com/aradhya-shaswat/avera-firmware).

- **Microcontroller:** Seeed Studio XIAO ESP32-C3 (2.4 GHz Wi-Fi + BLE 5.0 + USB CDC)
- **Sensors:** `MAX30102` (PPG / HR / SpO2 estimate), `ADXL345` (3-axis accelerometer), `TMP117` (skin-contact temperature), optional `MAX17048` fuel gauge
- **Supported Transports:**
  - **Web Bluetooth (BLE):** Chrome/Edge on desktop and Android
  - **USB Serial:** Chrome/Edge on desktop (`115200` baud)
  - **Wi-Fi (LAN):** Local HTTP + SSE (`http://<device-ip>` or `http://avera-v2-<mac4>.local`) when running on a local HTTP origin (browsers block plain HTTP LAN requests from `https://` pages as mixed content)
  - **Simulator:** Isolated client-side testing adapter (`SIM`-badged, excluded from cloud sync)

## Tech Stack

- **Framework:** Next.js 15 (App Router), React 19, TypeScript
- **Styling & UI:** Tailwind CSS 4, Radix UI, Lucide Icons, Motion, Recharts, uPlot
- **State & Validation:** Zustand, Zod
- **Storage & Auth:** Dexie (IndexedDB local persistence), Drizzle ORM, Neon Serverless PostgreSQL, Neon Auth (`@neon/auth`)
- **Testing & Tooling:** Bun, Vitest, Playwright, ESLint

## Getting Started

1. Install dependencies:

```bash
bun install
```

2. Copy `.env.example` to `.env.local` and configure Neon PostgreSQL and Neon Auth:

```bash
cp .env.example .env.local
```

| Variable | Description |
| --- | --- |
| `DATABASE_URL` | Pooled Neon PostgreSQL connection string |
| `DATABASE_URL_UNPOOLED` | Unpooled Neon PostgreSQL connection string for migrations |
| `NEON_AUTH_BASE_URL` | Neon Auth endpoint URL |
| `NEON_AUTH_COOKIE_SECRET` | Cookie signing secret (minimum 32 characters) |
| `NEON_BRANCH` | Optional Neon branch name |
| `NEXT_PUBLIC_NEON_BRANCH` | Optional client-visible branch label |
| `NEXT_PUBLIC_CLOUD_SYNC_ENABLED` | Set to `true` to enable cloud sync |

3. Apply database migrations (if setting up a fresh database):

```bash
bun run db:migrate
```

4. Start the development server:

```bash
bun run dev
```

Open `http://localhost:3000`.

## Scripts

```bash
bun run dev
bun run build
bun run start
bun run type-check
bun run lint
bun run test
bun run test:e2e
bun run db:generate
bun run db:migrate
```

## Documentation

- [`docs/architecture.md`](docs/architecture.md)
- [`docs/device-protocol.md`](docs/device-protocol.md)
- [`docs/data-format.md`](docs/data-format.md)
- [`docs/hardware-validation.md`](docs/hardware-validation.md)
- [`docs/synchronization.md`](docs/synchronization.md)
