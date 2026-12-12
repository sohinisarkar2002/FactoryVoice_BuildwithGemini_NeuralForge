 Automated Inventory Management System (AIMS)

> **A production-grade, full-stack warehouse operations platform** built end-to-end as a solo project - demonstrating distributed system design, enterprise workflow patterns, and real-world engineering decisions across 800+ lines of documentation, 15+ entities, and 60+ REST endpoints.

[![React](https://img.shields.io/badge/React_18-SPA-61DAFB?logo=react&logoColor=white)](https://react.dev)
[![Node.js](https://img.shields.io/badge/Node.js_%2B_Express_5-REST_API-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Relational_DB-4169E1?logo=postgresql&logoColor=white)](https://postgresql.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-Strict-3178C6?logo=typescript&logoColor=white)](https://typescriptlang.org)
[![Redis](https://img.shields.io/badge/Redis-Optional_Cache-DC382D?logo=redis&logoColor=white)](https://redis.io)
[![WebSocket](https://img.shields.io/badge/WebSocket-Realtime_Push-010101)](https://developer.mozilla.org/en-US/docs/Web/API/WebSockets_API)

---

## Why this project stands out

| Engineering decision | What it demonstrates |
|---|---|
| **3-tier RBAC order pipeline** enforced at the API layer via middleware | Removing frontend code cannot bypass permissions — zero trust on the client |
| **Pessimistic row-level locking** on every stock mutation | Concurrent picks cannot double-decrement; TypeORM 1.x lock + soft-delete bug worked around with raw `SELECT … FOR UPDATE` |
| **EDI quarantine dead-letter queue** | Malformed files are isolated instantly so valid files behind them are never blocked — the enterprise poison-message pattern |
| **Idempotent external API intake** (`Idempotency-Key` header) | Replay-safe: same key returns the original order with `replayed: true`, no duplicate ever created |
| **Inline SKU creation from EDI queue** | Admin creates a new item and approves the order in one modal interaction — zero context switch |
| **Full goods-receipt transaction on PO fulfilment** | One PATCH: increments stock, updates location balance, writes audit log, re-evaluates low-stock alert — atomically |
| **Auto-approve threshold** per SKU | Orders below the threshold bypass Admin review entirely and jump directly to the Manager queue |
| **Demand forecasting endpoint** | 30-day rolling average daily consumption → projected stockout date, colour-coded in both dashboards |
| **WebSocket push + polling hybrid** | Stock changes propagate within 5 s without manual refresh; polling is a graceful fallback if WS drops |
| **Global 401 interceptor** | A single Axios interceptor covers all 60+ endpoints — expired JWTs auto-redirect to login across all three dashboards |
| **Graceful shutdown** (SIGINT/SIGTERM) | File watcher, WebSocket server, HTTP server, and DB pool all close cleanly — production-container safe |
| **Swagger / OpenAPI docs** | Every endpoint documented and interactively testable at `/api/docs` |

---

## Architecture at a glance

```
┌──────────────────────────────────┐       ┌─────────────────────────────────────────────┐
│   React 18 SPA  (Vite + Tailwind)│       │   Express 5 REST API  (Node.js + TypeScript) │
│                                  │       │                                             │
│  Admin Dashboard                 │       │  ┌────────────┐   ┌─────────────────────┐  │
│  Manager Dashboard      ◄────────┼──────►│  │ JWT + RBAC │   │  EDI File Watcher   │  │
│  Viewer Dashboard                │       │  │ middleware  │   │  (fs.watch, 5 s)    │  │
│  Notification Bell (15 s poll)   │       │  └────────────┘   └─────────────────────┘  │
│                                  │  WS   │  ┌────────────┐   ┌─────────────────────┐  │
│  Redux Toolkit · React Router v6 │◄─────►│  │ TypeORM 1x │   │  WebSocket Server   │  │
│  Axios · sessionStorage JWT      │       │  │ PostgreSQL  │   │  (ws library)       │  │
└──────────────────────────────────┘       │  └────────────┘   └─────────────────────┘  │
                                           │  ┌────────────┐   ┌─────────────────────┐  │
                                           │  │   Redis    │   │  Nodemailer SMTP     │  │
                                           │  │ (optional) │   │  (low-stock email)   │  │
                                           │  └────────────┘   └─────────────────────┘  │
                                           └─────────────────────────────────────────────┘
```

---

## Feature surface — 30-second scan

<details>
<summary><strong>🔐 Auth &amp; Security</strong></summary>

- JWT stateless auth · 8-hour expiry · bcrypt cost 10/12
- Single-use password-reset tokens — SHA-256 hashed, 30-min TTL, never stored in plaintext
- CORS · Helmet (CSP, HSTS, X-Frame-Options) · express-rate-limit (2 000 req / 15 min)
- Global Axios 401 interceptor auto-clears `sessionStorage` and redirects to `/login`
- Soft-delete preserves audit history · DB-level `@Check` constraints enforce non-negative stock

</details>

<details>
<summary><strong>📦 Inventory &amp; Stock</strong></summary>

- Full CRUD: search, category filter, pagination, sort · per-item image upload (Multer, UUID filename, ≤ 5 MB)
- `stockLevel` is immutable via item PUT — all changes go through typed `StockMovement` records (IN / OUT / TRANSFER + 7 reason codes)
- `reservedQuantity` tracks in-flight picks · effective available = `stock − reserved`
- Per-location `InventoryBalance` · pessimistic write locks prevent race conditions
- CSV export — full filtered set or multi-select subset · 13 columns, properly escaped
- Demand forecast: 30-day rolling average daily OUT → projected stockout date

</details>

<details>
<summary><strong>🔄 Order Pipeline (5 statuses, 3 tiers)</strong></summary>

- `AWAITING_ADMIN → AWAITING_MANAGER → RELEASED → COMPLETED` (or `REJECTED`) — forward-only state machine
- SLA deadlines: HIGH = 4 h, NORMAL = 24 h from Admin approval · informational, non-blocking
- Auto-approve threshold per SKU bypasses Admin queue for small-quantity orders
- Viewer claims pick task atomically — only the claiming Viewer can advance it (no double-picks)
- Pick completion decrements stock, releases reservation, records `PICK_FULFILLMENT` OUT movement in one transaction

</details>

<details>
<summary><strong>📡 EDI &amp; External Integration</strong></summary>

- File watcher polls `incoming_orders/` every 5 s · `.txt` and `.json` both supported
- Quarantine dead-letter queue: bad files isolated immediately, good files never blocked
- Admin quarantine panel: raw payload, exact error, re-queue / dismiss — full resolution workflow documented in UI
- External API: `POST /api/integrations/orders` with `X-Integration-Key` + `Idempotency-Key`
- Inline SKU creation modal triggered when an unknown SKU arrives from EDI

</details>

<details>
<summary><strong>📊 Analytics &amp; Alerts</strong></summary>

- Real-time low-stock alerts with duplicate suppression · auto-draft Purchase Orders on alert fire
- Auto-PO formula: `suggestedQty = max(1, reorderPoint × 2 − stockLevel)`
- Analytics dashboard: 4 KPI cards · top-5 SKU velocity bar chart · 14-day order throughput line chart · stock snapshot bar chart
- Lazy-loaded analytics tab — `GET /api/analytics` fires only on first open
- Optional email alerts via Nodemailer (works with `npx maildev` — zero Docker required)

</details>

<details>
<summary><strong>🏭 Warehouse Operations</strong></summary>

- Warehouse locations CRUD · per-location inventory balances · aisle / rack / bin coordinates per item
- Cycle counts: Viewer submits physical count → variance computed → Manager approves → stock reconciled atomically + CYCLE_COUNT movement
- RMA returns: `RESTOCKED` increments stock + re-evaluates alerts · `DAMAGED_SCRAPPED` writes off cleanly
- Floor incident reports: Manager proposes a resolution → original Viewer confirms or reopens the same incident with feedback
- Purchase orders: DRAFT → SENT → FULFILLED · full goods-receipt transaction (stock + balance + audit + low-stock re-eval)

</details>

<details>
<summary><strong>🔔 Realtime &amp; Notifications</strong></summary>

- WebSocket push (`ws`) authenticated via JWT query param · 9 distinct push event types
- In-app notification bell: 15-second poll · unread badge (capped at 9+) · optimistic mark-all-read (no re-fetch race condition)
- Role-scoped and user-scoped notification routing
- `sessionStorage`-based sessions: two tabs can run Admin and Viewer simultaneously — useful for live demos

</details>

---
# Automated Inventory Management System (AIMS)

Full-stack inventory management application built with **React** (frontend) and **Express / TypeORM / PostgreSQL** (backend). Three distinct roles â€” Admin, Manager, Viewer â€” each see a purpose-built dashboard with strictly enforced API-level RBAC.

---

## Technology stack

| Layer | Technology | Purpose |
|---|---|---|
| Frontend | React 18 + Vite | SPA, role-aware dashboards |
| Styling | Tailwind CSS | Utility-first responsive UI |
| State / routing | Redux Toolkit, React Router v6 | Global auth state, protected routes |
| Charts | Recharts | Dashboard data visualisation |
| HTTP client | Axios | API calls with JWT header injection |
| Backend | Node.js + Express 5 | REST API server |
| ORM | TypeORM 1.x | Programmatic schema with production migrations |
| Database | PostgreSQL | Relational persistence, constraints |
| Auth | JWT (jsonwebtoken) + bcrypt | Stateless authentication, hashed passwords |
| Cache | Redis (optional) | Short-lived inventory response cache |
| Realtime | ws (WebSocket) | Push events to dashboards |
| Email | Nodemailer + maildev | Low-stock alerts |
| File intake | Node.js `fs.watch` | EDI shared-folder order ingestion |
| Media | Multer | Item image uploads (â‰¤ 5 MB) |
| Security | Helmet, express-rate-limit | HTTP hardening, request throttling |
| API docs | swagger-ui-express | Interactive OpenAPI documentation |

---

## Roles and responsibilities

| Role | Key capabilities |
|---|---|
| **Admin** | Full CRUD on items, locations, and suppliers; approve/reject incoming EDI orders and user-account requests; manage quarantine dead-letter queue; view audit trail and low-stock alerts; upload images; advance purchase order status; analytics dashboard; create warehouse locations. **Gemini copilots:** AI purchase-order drafting, EDI quarantine fixer, and *Ask FactoryVoice* (read-only natural-language questions) |
| **Manager** | Create and update inventory; record stock movements (IN/OUT/TRANSFER) with reason codes; release Admin-approved orders to the warehouse floor; resolve floor incidents and RMAs; review and approve cycle counts; view audit trail and low-stock alerts; advance purchase orders. **Gemini copilots:** incident triage, cycle-count variance explainer, RMA disposition suggestion |
| **Viewer** | Read-only inventory directory with bin locator; claim and complete pick tasks; submit floor incident reports; file RMA returns; submit cycle count physical counts (manually or by voice through FactoryVoice); export pick lists and blind-audit sheets; scan barcodes/QR codes |

All role checks are enforced at the **API layer** via `authorizeRole` middleware â€” removing frontend code does not bypass permissions.

### Gemini copilots (`/api/ai/*`)

The AI is advisory only: it proposes, a human confirms, and writes go through the existing role-checked endpoints. Each feature has a deterministic rules fallback, model output is validated and clamped, and stock and money figures are computed in code. Configure it in `server/.env`:

| Variable | Purpose |
|---|---|
| `AI_PROJECT_ID` (or `PROJECT_ID` / `GOOGLE_CLOUD_PROJECT`) | Google Cloud project for Vertex AI. Unset means rules fallbacks only |
| `AI_LOCATION` | Vertex AI location (optional, default `global`) |
| `AI_MODEL` | Gemini model (optional, default `gemini-3.5-flash`) |
| `AI_DISABLED` | `true` forces the rules fallbacks |
| `DAILY_DIGEST_HOUR` | Hour of day, 0-23 (server time), at which a `DAILY_DIGEST` notification is sent to each role. Unset means no scheduled digests; the dashboard digest card still works on demand |

Role insights added on top of the copilots (all `GET`, advisory, with rules fallbacks): `/api/ai/handover` (Manager, Admin), `/api/ai/items/:id/forecast-insight` (Manager, Admin), `/api/ai/suppliers/insights` (Admin), `/api/ai/my-nudges` (Viewer) and `/api/ai/digest` (all roles). `/api/ai/handover?narrative=false` skips the model call and returns counts only; the voice assistant uses it.

Authentication uses Application Default Credentials; on Cloud Run, grant the service account the Vertex AI User role. `GET /api/ai/status` reports whether the model is configured. The cycle-count voice flow needs the migration `1797300000000-FactoryVoiceCycleCounts` (`npm run migration:run`).

---

## Run locally

### Prerequisites
- Node.js â‰¥ 18
- PostgreSQL running with a database created (`aims_db` by default)
- Redis (optional â€” application works without it)

### Steps

```bash
# 1. Copy and configure environment
cp .env.example server/.env
# Edit server/.env: set DATABASE_URL, JWT_SECRET

# 2. Install dependencies
cd server && npm install
cd ../client && npm install

# 3. Seed demo data (creates users, locations, suppliers, items, inventory balances, alerts, purchase orders)
cd server && npm run seed

# 4. Start backend (port 4000)
npm run dev

# 5. Start frontend (port 5173) in a new terminal
cd ../client && npm run dev
```

Open `http://localhost:5173`.

### Demo credentials

`npm run seed` creates three local demo accounts, one per role:

| Role | Email |
|---|---|
| Admin | `admin@aims.com` |
| Manager | `manager@aims.com` |
| Viewer | `viewer@aims.com` |

The seed passwords are defined in `server/src/scripts/seed.ts`; change them before any non-demo deployment. Credentials for the deployed hackathon demo are provided in the Build with Google Gemini submission notes.

> The first account registered on an empty database must be `ADMIN` and is approved automatically. Every subsequent self-registration must select a role and remains **PENDING** until an existing Admin approves or rejects it in the **User Approvals** tab. All Admins receive an in-app notification for new requests.

### Build verification

Run the production builds before a demo or deployment:

```bash
cd server && npm run build
cd ../client && npm run build
```

Both builds pass in the current project state.

---

## Seeded inventory

After `npm run seed` the following items, suppliers, and alerts exist:

| SKU | Name | Stock | Reorder | Preferred Supplier | Status |
|---|---|---|---|---|---|
| `DEMO-LAPTOP-001` | Demo Laptop | 25 | 10 | TechSupply Co. | In stock |
| `DEMO-SUPPLY-001` | Demo Office Supplies | 5 | 10 | Office World Ltd. | **Low â€” OPEN alert + DRAFT PO** |
| `DEMO-MONITOR-001` | Demo 4K Monitor | 18 | 5 | TechSupply Co. | In stock |
| `DEMO-KBD-001` | Demo Mechanical Keyboard | 30 | 8 | TechSupply Co. | In stock |
| `DEMO-HEADSET-001` | Demo Wireless Headset | 12 | 5 | TechSupply Co. | In stock |
| `DEMO-TONER-001` | Demo Printer Toner | 3 | 8 | Office World Ltd. | **Low â€” OPEN alert + DRAFT PO** |
| `DEMO-MOUSE-001` | Demo Wireless Mouse | 4 | 10 | TechSupply Co. | **Low â€” OPEN alert + DRAFT PO** |

The seed script calls `evaluateLowStock` for every seeded item, so the three pre-seeded low-stock items already have **OPEN alerts and auto-drafted DRAFT Purchase Orders** immediately after seeding â€” no manual action needed.

---

## Demo order files â€” the 10-order scenario

Ten pre-built files live in `server/incoming_orders/`. Drop the server into dev mode (`npm run dev`) and the file watcher picks them up automatically within seconds. Open the Admin dashboard â†’ **EDI Ingestion & Approvals** tab.

The stock-badge shown on each order row in the Admin approval queue now reads from a **full SKU map** (all inventory, not just the current paginated page) so badges are always accurate.

### Group A â€” In-stock and SKU-not-found orders (4 files)

| File | Order ref | Target SKU | Qty | Priority | Expected stock badge | Intended action |
|---|---|---|---|---|---|---|
| `ORD-NEW-MONITOR-001.txt` | `ORD-NEW-MONITOR-001` | `DEMO-MONITOR-001` | 3 | HIGH | ðŸŸ¢ In Stock (18) | **Admin: Approve** â†’ goes to Manager queue |
| `ORD-NEW-KBD-001.txt` | `ORD-NEW-KBD-001` | `DEMO-KBD-001` | 5 | NORMAL | ðŸŸ¢ In Stock (30) | **Admin: Approve** â†’ goes to Manager queue |
| `ORD-NEW-HEADSET-001.txt` | `ORD-NEW-HEADSET-001` | `PHANTOM-HEADSET-X9` | 2 | HIGH | â¬œ SKU Not Found | **Admin: Reject** â€” SKU does not exist in inventory |
| `DEMO-PENDING-LAPTOP-001.txt` | `DEMO-PENDING-LAPTOP-001` | `DEMO-LAPTOP-001` | 2 | HIGH | ðŸŸ¢ In Stock (25) | **Admin: Approve** â†’ goes to Manager queue |

### Group B â€” Low-stock orders (5 files) â€” target items already below reorder point

| File | Order ref | Target SKU | Qty | Priority | Expected stock badge | Why it demonstrates low-stock |
|---|---|---|---|---|---|---|
| `ORD-LOWSTOCK-SUPPLY-001.txt` | `ORD-LOWSTOCK-SUPPLY-001` | `DEMO-SUPPLY-001` | 4 | HIGH | ðŸ”´ Low Stock (5 avail) | Stock 5, reorder 10 â€” already below reorder |
| `ORD-LOWSTOCK-TONER-001.txt` | `ORD-LOWSTOCK-TONER-001` | `DEMO-TONER-001` | 2 | HIGH | ðŸ”´ Low Stock (3 avail) | Stock 3, reorder 8 â€” already below reorder |
| `ORD-LOWSTOCK-MOUSE-001.txt` | `ORD-LOWSTOCK-MOUSE-001` | `DEMO-MOUSE-001` | 3 | NORMAL | ðŸ”´ Low Stock (4 avail) | Stock 4, reorder 10 â€” already below reorder |
| `ORD-LOWSTOCK-LAPTOP-001.txt` | `ORD-LOWSTOCK-LAPTOP-001` | `DEMO-LAPTOP-001` | 30 | HIGH | ðŸ”´ Low Stock (25 avail) | Qty 30 requested, only 25 in stock |
| `DEMO-PENDING-SUPPLIES-001.txt` | `DEMO-PENDING-SUPPLIES-001` | `DEMO-SUPPLY-001` | 1 | NORMAL | ðŸ”´ Low Stock (5 avail) | Stock 5, reorder 10 â€” already below reorder |

When the Manager releases and the Viewer completes the pick for any laptop order, stock drops further and an automatic `LowStockAlert` is created and a DRAFT Purchase Order is auto-drafted.

### Group C â€” Quarantine-destined files (3 files) â€” each has a deliberate defect

| File | Defect | What happens |
|---|---|---|
| `QUAR-MISSING-ORDERREF.txt` | No `ORDERREF:` field | Parser throws â†’ file moves to `incoming_orders/quarantine/`, DB row in `quarantine_logs` |
| `QUAR-BAD-JSON-001.json` | Truncated JSON (missing closing `}`) | `JSON.parse` throws â†’ quarantined with exact SyntaxError message |
| `QUAR-MISSING-SKU-001.txt` | No `SKU:` field | Validation throws â†’ quarantined with field-level error message |

---

## What to do with quarantined orders

When a file lands in `incoming_orders/quarantine/` the Admin sees it in the **EDI Error Quarantine** tab. Each entry is a clickable card that expands to reveal:
- the exact file name
- the exact error reason (e.g. `SyntaxError: Unexpected token`, or `Order file must contain ORDERREF, SKUâ€¦`)
- the full raw file payload in a syntax-highlighted terminal panel
- the timestamp
- a contextual hint banner: **"Create SKU first"** is shown when the error reason mentions a missing SKU

A built-in **Resolution Workflow** callout at the top of the tab explains the three-step decision:
1. **Missing SKU** â†’ go to Inventory tab, create the item, then Re-queue.
2. **Bad format** â†’ fix the file on disk, then Re-queue.
3. **Unrecoverable** â†’ Dismiss.

### Two actions are available

#### Re-queue (fix then retry)
1. Note the error reason shown in the quarantine panel.
2. Open the file from `incoming_orders/quarantine/` and fix the defect.
3. Click **Re-queue for Ingestion** in the expanded entry.
   - The backend moves the file from `incoming_orders/quarantine/` back to `incoming_orders/`.
   - The `QuarantineLog` row is marked `resolved = true` and disappears from the panel.
   - The file watcher picks it up on the next poll (within 5 seconds).
   - If the fix was correct, the order appears in the Admin approval queue as `AWAITING_ADMIN`.
   - If it still fails, a new quarantine log is created â€” the cycle repeats.

#### Dismiss (discard permanently)
1. Click **Dismiss Log** in the expanded entry.
   - The `QuarantineLog` row is marked `resolved = true` and disappears from the panel.
   - The physical file stays in `incoming_orders/quarantine/` as an audit record.
   - No order is ever created.

### Why this matters (the enterprise pattern)
Without quarantine isolation, a single malformed file would cause the watcher to throw on every 5-second poll, blocking all subsequent valid files. AIMS isolates the bad payload immediately on first failure so good files behind it are processed without interruption.

---

## Order pipeline visibility (role-aware)

The three-tier approval workflow enforces strict data visibility:

- **Admin** sees all `AWAITING_ADMIN` orders in the EDI tab. Count matches DB exactly.
- **Manager** cannot access the Admin queue at all (`GET /api/orders/incoming` returns 403). The Approvals tab shows an amber banner: *"N orders currently pending with Admin"* so the Manager knows work is incoming without seeing order details. The Manager's own queue (`/api/orders/manager-queue`) shows only `AWAITING_MANAGER` orders.
- **Viewer** cannot see either Admin or Manager queues. The Pick Queue tab shows two informational banners â€” *"N orders pending Admin approval"* and *"N orders pending Manager release"* â€” giving full pipeline awareness with zero access to order details above their tier.

The `GET /api/orders/pipeline-status` endpoint (MANAGER + VIEWER only) powers both banners. It returns only counts.

---

## Complete entity model

| Entity | Table | Key fields |
|---|---|---|
| `User` | `users` | uuid, email (unique), name, passwordHash, role, approvalStatus, passwordResetTokenHash, passwordResetTokenExpiresAt |
| `Item` | `items` | uuid, sku (unique), name, description, category, imageUrl, stockLevel, reorderPoint, unitCost, autoApproveThreshold, reservedQuantity, aisle, rack, bin, preferredSupplier (FK), createdByUser, lastUpdatedByUser, deletedAt (soft-delete) |
| `Location` | `locations` | uuid, name |
| `InventoryBalance` | `inventory_balances` | uuid, item (FK), location (FK), quantity â€” unique (item, location) |
| `StockMovement` | `stock_movements` | uuid, movementType (IN/OUT/TRANSFER), quantity, reasonCode, item (FK), location (FK), targetLocation (FK nullable), user (FK) |
| `Supplier` | `suppliers` | uuid, name, contactEmail, leadTimeDays |
| `Order` | `orders` | uuid, orderRef (unique), idempotencyKey (unique), clientName, targetSku, itemName, category, quantity, priority (HIGH/NORMAL), status (AWAITING_ADMIN / AWAITING_MANAGER / RELEASED / COMPLETED / REJECTED), fileSource, adminApprovedBy (FK), managerApprovedBy (FK), slaDeadline |
| `PickTask` | `pick_tasks` | uuid, order (FK), status (PENDING/IN_PROGRESS/COMPLETED), assignedTo (FK nullable), completedBy (FK nullable) |
| `QuarantineLog` | `quarantine_logs` | uuid, fileName, errorReason, rawPayload, resolved |
| `LowStockAlert` | `low_stock_alerts` | uuid, item (FK), stockLevel, reorderPoint, status (OPEN/RESOLVED), emailSentAt, emailError |
| `PurchaseOrder` | `purchase_orders` | uuid, item (FK), supplier (FK nullable), suggestedQty, status (DRAFT/SENT/FULFILLED), notes |
| `Incident` | `incidents` | uuid, item/machine target, reporter, message, source, status, resolution and reporter-confirmation history |
| `RMA` | `rmas` | uuid, item (FK), reportedBy (FK), quantity, reason, status (PENDING_INSPECTION/RESTOCKED/DAMAGED_SCRAPPED), resolutionNote |
| `CycleCount` | `cycle_counts` | uuid, item (FK), submittedBy (FK), reviewedBy (FK nullable), physicalCount, systemCount, variance, notes, status (SUBMITTED/APPROVED/REJECTED), reviewNote |
| `Notification` | `notifications` | uuid, targetRole (nullable), targetUserId (nullable), type, message, read |
| `AuditLog` | `audit_logs` | uuid, action, entityType, entityId, user (FK nullable), details (JSONB) |

Local development and test environments use TypeORM `synchronize`; production uses `synchronize: false` and must apply the versioned migrations with `npm run migration:run`.

---

## Key API flows

### Authentication
- `POST /api/auth/register` â€” create account; first account must be ADMIN; subsequent accounts start as PENDING.
- `POST /api/auth/login` â€” returns JWT (8-hour expiry) and user identity.
- `POST /api/auth/forgot-password` â€” issues single-use reset token (30 min). Token returned in response body in non-production.
- `POST /api/auth/reset-password` â€” consumes token, updates password hash, clears token. Single-use enforced.
- `GET /api/auth/pending-users` (Admin) â€” list PENDING account requests.
- `PATCH /api/auth/pending-users/:id` (Admin) â€” approve or reject a pending account.

### Items
- `GET /api/items` â€” search, category filter, pagination, sorting. Supports `search`, `category`, `page`, `limit`, `sortBy`, `sortOrder`.
- `GET /api/items/categories` â€” live sorted, deduplicated category list from DB. Used by all dashboards' category filter dropdowns.
- `GET /api/items/lookup?code=` â€” exact case-insensitive SKU lookup (scanner endpoint).
- `GET /api/items/export.csv` â€” filtered inventory as escaped CSV. Supports `?ids=uuid1,uuid2,â€¦` for selective export. Soft-deleted items excluded.
- `GET /api/items/:id/forecast` (Admin/Manager) â€” 30-day rolling average daily OUT rate and projected stockout date.
- `POST /api/items` (Admin/Manager) â€” create item with unitCost, autoApproveThreshold, preferredSupplierId, aisle/rack/bin coordinates.
- `PUT /api/items/:id` (Admin/Manager) â€” update item metadata. `stockLevel` changes via movements only.
- `DELETE /api/items/:id` (Admin) â€” soft-delete; historical movements retained.

### Stock movements
- `POST /api/movements` â€” IN/OUT/TRANSFER with pessimistic locking. Prevents negative stock and same-location transfers. Supports optional `reasonCode` (RECEIVING / SALE / DAMAGED / RETURN / CYCLE_COUNT / PICK_FULFILLMENT / ADJUSTMENT).
- `GET /api/movements` â€” all movements for audit trail.

### Order pipeline
- `GET /api/orders/incoming` (Admin) â€” triggers file watcher poll, returns only current `AWAITING_ADMIN` DB rows.
- `POST /api/orders/:id/approve` (Admin) â€” validates SKU exists, transitions to `AWAITING_MANAGER`, sets SLA deadline, moves file to `archive/`, notifies Manager.
- `POST /api/orders/:id/reject` (Admin) â€” transitions to `REJECTED`, moves file to `rejected/`.
- `GET /api/orders/manager-queue` (Manager) â€” returns `AWAITING_MANAGER` orders.
- `POST /api/orders/:id/release` (Manager) â€” reserves stock atomically, creates `PickTask`, generates outgoing confirmation file.
- `GET /api/orders/pick-tasks` (Viewer) â€” returns PENDING + IN_PROGRESS tasks.
- `POST /api/orders/pick-tasks/:id/claim` (Viewer) â€” atomically claim an unassigned task.
- `PATCH /api/orders/pick-tasks/:id` (Viewer) â€” advance task status; COMPLETED decrements stock, releases reservation, creates OUT movement with `PICK_FULFILLMENT` reason.
- `GET /api/orders/pipeline-status` (Manager + Viewer) â€” returns `{ pendingWithAdmin, pendingWithManager? }` counts only.
- `GET /api/orders/incidents` (all authenticated) â€” floor incidents with item and reporter.
- `POST /api/orders/incidents` (Viewer) â€” file new incident; notifies MANAGER.
- `PATCH /api/orders/incidents/:id/resolve` (Admin/Manager) â€” mark the fix as ready for reporter confirmation; notifies the original Viewer.
- `PATCH /api/orders/incidents/:id/review-resolution` (original reporting Viewer) â€” confirm resolution or return the same incident to `PENDING_REVIEW` with feedback.
- `GET /api/orders/quarantine` (Admin) â€” unresolved quarantine logs.
- `POST /api/orders/quarantine/:id/retry` (Admin) â€” moves file back to root, marks log resolved.
- `DELETE /api/orders/quarantine/:id` (Admin) â€” dismisses log without moving file.

### Suppliers and purchase orders
- `GET /api/suppliers` (Admin/Manager) — list suppliers.
- `POST /api/suppliers` (Admin) — create a supplier.
- `PUT/DELETE /api/suppliers/:id` (Admin) — update and delete suppliers.
- `GET /api/purchase-orders` (Admin/Manager) â€” all POs including auto-drafted ones.
- `POST /api/purchase-orders` (Admin/Manager) â€” create manual PO.
- `PATCH /api/purchase-orders/:id` (Admin/Manager) â€” advance PO status: DRAFT â†’ SENT â†’ FULFILLED. **Transitioning to FULFILLED** accepts an optional `receivedQty` (defaults to `suggestedQty`) and runs a full goods-receipt transaction: increments `stockLevel`, updates location balance, creates an IN stock movement (reason: `RECEIVING`), writes an audit entry, and re-evaluates the low-stock alert. 409 if already fulfilled.

### Returns, cycle counts, notifications
- `GET/POST /api/rma` â€” file and list RMA return requests.
- `PATCH /api/rma/:id/resolve` (Admin/Manager) â€” resolve as RESTOCKED (adjusts stock) or DAMAGED_SCRAPPED.
- `GET/POST /api/cycle-counts` â€” list and submit physical cycle counts.
- `PATCH /api/cycle-counts/:id/review` (Admin/Manager) â€” approve (reconciles variance) or reject.
- `GET /api/notifications` â€” last 50 notifications for caller's role + userId.
- `PATCH /api/notifications/mark-read` â€” mark one or all notifications read.

### Integration and analytics
- `POST /api/integrations/orders` â€” external API intake with `X-Integration-Key` + `Idempotency-Key`. Returns `autoApproved` flag.
- `GET /api/analytics` (Admin) â€” top 5 movers, 14-day order throughput, stock snapshot, total inventory value, IN/OUT movement breakdown.
- `GET /api/low-stock-alerts` (Admin/Manager) â€” open alerts with item, stock level, reorder point, email status.
- `POST /api/low-stock-alerts/evaluate-all` (Admin/Manager) â€” force-evaluate every active item; creates any missing OPEN alerts immediately; returns `{ evaluated, openAlerts, alerts[] }`.
- `GET /api/audit-logs` (Admin/Manager) â€” last 500 audit events.
- `PATCH /api/purchase-orders/:id` â€” `{ status: 'FULFILLED', receivedQty: N }` triggers a full goods-receipt transaction: increments `stockLevel`, updates location balance, creates IN movement (reason `RECEIVING`), writes audit log, re-evaluates low-stock alert.
- `GET /api/health/live` + `GET /api/health/ready` â€” liveness and readiness probes.
- `GET /api/docs` â€” Swagger UI. `GET /api/openapi.json` â€” OpenAPI document.

---

## Auto-approve orders

When an incoming order's quantity is at or below a per-item `autoApproveThreshold`, the order bypasses the Admin queue entirely and transitions directly to `AWAITING_MANAGER`:

- `maybeAutoApprove(order)` is called immediately after persisting every new order (file drop or integration API).
- SLA deadline is set (HIGH priority = 4 hours, NORMAL = 24 hours).
- An `ORDER_AUTO_APPROVED` audit entry is written and a Manager notification is sent.
- The integration API response includes `autoApproved: boolean` so the external caller knows whether human review was skipped.
- Null threshold means auto-approve is disabled for that item.

---

## Low-stock alert system

Stock changes (IN/OUT movements, completed pick tasks, and item creation) are evaluated against each item's `reorderPoint` after the transaction commits. The rule is strict `stockLevel < reorderPoint` (items exactly at the point are not considered low):

- If `stockLevel < reorderPoint` and no OPEN alert exists â†’ create alert, notify MANAGER and ADMIN roles, send email if SMTP configured, auto-draft a `PurchaseOrder` if the item has a `preferredSupplier`.
- If `stockLevel >= reorderPoint` and an OPEN alert exists â†’ auto-resolve it.
- Duplicate suppression: no second OPEN alert is created while one is already active for the same item.
- **Auto-PO formula:** `suggestedQty = max(1, reorderPoint Ã— 2 âˆ’ stockLevel)`.
- `npm run seed` calls `evaluateLowStock` for every seeded item so the three pre-seeded low-stock items already have OPEN alerts and DRAFT POs after seeding.

The Manager dashboard includes a dedicated **Open Low-Stock Alerts** panel in the Stock Oversight tab. The Admin dashboard shows the same panel in the Inventory tab.

### Email setup

| Mode | Configuration |
|---|---|
| No email (default) | Leave `SMTP_HOST` empty. Alert is persisted; preview is logged to console. |
| Local SMTP (no Docker needed) | Run `npx maildev` (requires Node.js). Listen SMTP on `localhost:1025`, web UI at `http://localhost:1080`. Set `SMTP_HOST=localhost`, `SMTP_PORT=1025`, `SMTP_SECURE=false`. |
| Real SMTP | Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, `ALERT_EMAILS`. |

---

## Inventory value and analytics

The `GET /api/analytics` endpoint (Admin only) returns:

- **Top movers** â€” top 5 SKUs by total OUT quantity in the last 30 days.
- **Order throughput** â€” daily completed-order counts over the last 14 days (zero-padded for chart).
- **Stock snapshot** â€” current stock level, reorder point, and unit cost per item.
- **Total inventory value** â€” `sum(stockLevel Ã— unitCost)` for all items with a cost set.
- **Movement breakdown** â€” total IN vs. OUT units in the last 30 days.

The `InventoryMetrics` component on the Admin and Manager dashboards shows a live **Inventory Value** card (in â‚¹) when at least one item has a `unitCost` set. The subtitle "X of Y items priced" was removed â€” the card shows only the label and total value.

---

## Demand forecasting

`GET /api/items/:id/forecast` (Admin/Manager) computes:

- `avgDailyOut` â€” rolling 30-day average daily OUT quantity.
- `daysRemaining` â€” `floor(stockLevel / avgDailyOut)` (null if no outbound history).
- `stockOutDate` â€” projected date when stock reaches zero.
- `currentStock` and `reorderPoint` for context.

**Where it appears:**
- **Admin** â€” forecast removed from the inventory table column. Click any item name to open the detail expand panel, which shows days remaining (colour-coded), estimated stockout date, and avg daily consumption.
- **Manager** â€” `Est. Days Left` column retained in the inventory table with a native tooltip (hover to see stockout date and daily rate). Full forecast also in the new item detail expand panel.

---

## Inventory multi-select and CSV export

The Admin inventory table supports per-row and header checkbox selection:

- Selection persists across page navigation using a `Set<string>` (item IDs).
- **Export All** â€” full filtered inventory matching current search/category.
- **Export N Selected** â€” sends `?ids=uuid1,uuid2,â€¦`, downloads `aims-inventory-selection.csv`.
- CSV columns: SKU Â· Name Â· Category Â· Description Â· Stock Level Â· Reserved Qty Â· Reorder Point Â· Unit Cost Â· Aisle Â· Rack Â· Bin Â· Created By Â· Updated At.
- CSV values are properly escaped (quotes, commas, line breaks).

---

## Cycle counts

Viewers submit physical counts against a specific SKU:

1. Viewer submits `POST /api/cycle-counts` with `itemId` and `physicalCount`.
2. System records `systemCount` snapshot and calculates `variance = physicalCount âˆ’ systemCount`.
3. Manager is notified via bell and receives `cycle-count-submitted` realtime event.
4. Manager/Admin reviews via `PATCH /api/cycle-counts/:id/review` with `APPROVED` or `REJECTED`.
5. Approving a non-zero variance adjusts item stock inside a transaction, updates the location balance, records an IN/OUT movement with reason `CYCLE_COUNT`, re-evaluates low stock, and invalidates the cache.
6. The submitting Viewer is notified of the decision.

---

## Return merchandise authorisation (RMA)

Viewers file returns via `POST /api/rma` with item, quantity, and reason. Manager/Admin resolve via `PATCH /api/rma/:id/resolve`:

- `RESTOCKED` â€” stock is incremented; `evaluateLowStock` is called; realtime event published.
- `DAMAGED_SCRAPPED` â€” no stock change; item is written off.

---

## Floor incident reporting

Viewers file floor incidents via `POST /api/orders/incidents`. A Manager's resolution request moves the same incident to `AWAITING_VIEWER_CONFIRMATION`; it is not closed until the original reporting Viewer confirms. If the Viewer reports that the issue remains, the same incident returns to `PENDING_REVIEW` with their feedback—no duplicate work order is created. `resolutionHistory` records each manager and reporter decision.

---

## Admin inline SKU creation from the EDI queue

When the Admin clicks **Admin Sign-Off** on an order whose `targetSku` does not exist in inventory, the backend returns `400`. Instead of failing silently, the Admin dashboard intercepts this error and opens an **inline SKU Create & Auto-Approve** modal:

- **Pre-filled context** â€” the SKU slug and category hint from the order are pre-populated.
- **Full item form** inside the modal: SKU (read-only), item name (\*), category with datalist autocomplete (\*), description, initial stock level (\*), reorder point, unit cost, and optional aisle/rack/bin coordinates.
- On submit: the item is created via `POST /api/items` and the order is immediately re-approved via `POST /api/orders/:id/approve` (with `skipSkuCheck = true` to prevent a second modal).
- A 400 ms deliberate delay between the two calls ensures the database write is committed before the approval re-checks the SKU.
- On failure at either step a descriptive toast is shown; the modal stays open so the Admin can correct the form without losing their input.

This closes the common real-world scenario where an order arrives for a newly-introduced product that has not yet been added to the inventory master.

---

## Dashboard navigation (left sidebar)

All three role dashboards use a **fixed left sidebar** for navigation instead of a top tab bar. The sidebar is sticky (scrolls with the viewport), colour-coded per role, and shows live badge counts on items with pending actions.

| Role | Sidebar colour | Items |
|---|---|---|
| Admin | Slate/blue (`#f8fafc`) | Inventory & Metrics Â· EDI Approvals Â· EDI Quarantine Â· Suppliers & POs Â· User Approvals Â· Audit Trail & RMAs Â· Warehouse Locations Â· Analytics |
| Manager | Emerald (`#f0fdf4`) | Approvals & Releases Â· Stock Oversight Â· **Stock Movements** Â· Incidents, RMAs & Cycle Counts |
| Viewer | Sky-blue (`#f0f9ff`) | Inventory Directory Â· Active Pick Queue Â· Incident Reports Â· Returns Â· Cycle Counts |

Active item is highlighted with a role-colour background fill. Badge counts update in real time alongside the rest of the dashboard polling.

---

## Warehouse locations management (Admin)

The **Warehouse Locations** tab (Admin sidebar) provides a self-service directory of warehouse zones used when logging stock movements.

- **Create**: enter a location name (required) and optional description; click **Add Location** â†’ `POST /api/locations`.
- **List**: table shows all existing locations with name, description, and created date.
- **Edit (inline)**: click the âœ Edit button on any row to open an inline edit form; update name and/or description; click **Save** â†’ `PUT /api/locations/:id` (ADMIN + MANAGER). Cancel discards changes.
- **Delete**: Admin clicks the ðŸ—‘ Delete button â†’ `DELETE /api/locations/:id` (ADMIN only). Blocked with `409 Conflict` if any `InventoryBalance` records reference the location â€” prevents orphaning stock data.
- The same locations appear in the **Warehouse Zone** dropdown inside the Log Movement modal.
- Backed by `GET /api/locations`, `POST /api/locations`, `PUT /api/locations/:id`, and `DELETE /api/locations/:id`.

---

## Analytics dashboard (Admin)

The **Analytics** sidebar item (Admin dashboard) provides a live performance summary powered by `GET /api/analytics`. The panel is loaded lazily â€” data is fetched only the first time the Analytics tab is opened, not on dashboard boot.

- **KPI cards (4)**: Total Inventory Value (â‚¹), Total Items, Total Movements (30 days), and Inventory Turnover ratio.
- **Top 5 SKU velocity chart**: horizontal bar chart showing the five highest-volume SKUs by outbound movement quantity over the last 30 days (Recharts `BarChart`).
- **14-day order throughput**: line chart with zero-filled day buckets showing completed orders per day over the past two weeks (Recharts `LineChart`).
- **Stock snapshot**: horizontal bar chart of all items' current stock level vs. reorder point; bars coloured red when `stockLevel < reorderPoint` and green otherwise (Recharts `BarChart` with `Cell`).
- All charts use `recharts ^3.9.2` (already in `client/package.json` â€” no install required).

---

## In-app notification system

The `NotificationBell` component polls every 15 seconds. Unread count shown as a red badge (capped at "9+"). "Mark all read" applies immediately (optimistic UI) â€” state updates before the API call and reverts on failure. The success path does **not** re-fetch from the server after marking read, eliminating a race condition where the re-fetch could return stale data and overwrite the optimistic state.

**Implementation details:** Three root causes were fixed across two sessions:
1. **Server (S11)** â€” `UPDATE notifications SET read = true` failed because `read` is a PostgreSQL reserved word. Fixed by double-quoting: `UPDATE notifications SET "read" = true WHERE id = ANY($1)`.
2. **Client (S11)** â€” sending `null` as body with `Content-Type: application/json` caused Express's body parser to leave `req.body` as `undefined`. Fixed by sending `{}` instead.
3. **Client (S12)** â€” the re-fetch called after a successful PATCH could return data before the server committed the update, reverting the optimistic state. Fixed by removing the re-fetch from the success path entirely.

| Type | Icon | Triggered by |
|---|---|---|
| `LOW_STOCK` | 🔴 | `evaluateLowStock` fires (sent to MANAGER and ADMIN) |
| `ORDER_APPROVED` | ✅ | Admin approves or auto-approve fires (sent to MANAGER) |
| `ORDER_RELEASED` | 📦 | Manager releases order to floor (sent to VIEWER) |
| `RMA_RESOLVED` | 🔧 | Manager resolves an RMA (written to audit trail) |
| `INCIDENT_FILED` | ⚠️ | Viewer files incident (sent to MANAGER) |
| `INCIDENT_RESOLUTION_CONFIRMATION_REQUIRED` | 🕒 | Manager requests reporter confirmation (sent to original Viewer) |
| `INCIDENT_RESOLUTION_CONFIRMED` | ✔️ | Original Viewer confirms the fix (sent to MANAGER) |
| `INCIDENT_REOPENED` | ↩️ | Original Viewer reports that the issue remains (sent to MANAGER) |
| `USER_APPROVAL_REQUIRED` | 🔔 | New registration request (sent to ADMIN) |
| `USER_ACCOUNT_REVIEWED` | ✔️ | Admin reviews registration (sent to applicant by userId) |
| `CYCLE_COUNT` | 📊 | Viewer submits or Manager reviews a cycle count |

> **Note:** `PO_DRAFTED` appears as an icon in the client notification bell's icon map but is **not** sent as an in-app notification — only a `po-drafted` WebSocket event is broadcast. Auto-PO creation is visible in the Purchase Orders list.

---

## External system integration

External ERP/e-commerce systems can submit orders two ways:

### Shared folder (file drop)
Drop a `.txt` or `.json` file into `server/incoming_orders/`. The watcher detects it within 5 seconds.

**TXT format:**
```
ORDERREF: ERP-FILE-1001
CLIENT: ABC Retail
SKU: DEMO-LAPTOP-001
NAME: Demo Laptop
CATEGORY: Electronics
QTY: 2
PRIORITY: HIGH
```

**JSON format:**
```json
{
  "orderRef": "ERP-JSON-1002",
  "clientName": "ABC Retail",
  "sku": "DEMO-LAPTOP-001",
  "stock": 2,
  "priority": "HIGH"
}
```

Required fields: `ORDERREF` (or `orderRef`), `SKU` (or `sku`), and a positive integer `QTY`/`STOCK`. Missing any causes immediate quarantine.

### API (system-to-system)
```http
POST http://localhost:4000/api/integrations/orders
X-Integration-Key: <INTEGRATION_API_KEY from .env>
Idempotency-Key: <unique-per-request UUID>
Content-Type: application/json

{
  "orderRef": "ERP-10045",
  "clientName": "ABC Retail",
  "targetSku": "DEMO-LAPTOP-001",
  "quantity": 5,
  "priority": "HIGH"
}
```

- `409` for duplicate `orderRef`.
- Replaying the same `Idempotency-Key` returns `200` with `replayed: true` and the original order ID â€” no duplicate created.
- Response includes `autoApproved: boolean`.

---

## Authentication and media

- `/login` is the landing page.
- `/register` â€” role selection required. First account must be ADMIN; subsequent registrations start as PENDING.
- `/forgot-password` â€” see full flow below.
- `/reset-password` consumes the token; single-use enforced (token cleared on use). New password and confirm-password fields both have show/hide toggles.
- Admins and Managers upload item images via `POST /api/uploads/item-image` (multipart field `file`). Max 5 MB; JPEG/PNG/WEBP/GIF only. Stored in `UPLOAD_DIR`, served at `/uploads`. Filenames are UUID-based to prevent path traversal.

---

## Forgot password â€” complete flow

| Step | Page | What happens |
|---|---|---|
| 1 | `/forgot-password` | User enters email â†’ `POST /api/auth/forgot-password` |
| 2 | Server | Generates a 32-byte random token; stores its SHA-256 hash + 30-minute expiry on the User row |
| 3 | Response | Since `NODE_ENV !== production`, the **raw token is returned in the JSON response body** â€” no SMTP required for the course demo |
| 4 | UI | A green success panel appears with a clickable **"Continue to password reset"** link; the URL already contains `?token=â€¦` pre-filled |
| 5 | `/reset-password?token=â€¦` | Token auto-populates from the query param; user enters new password + confirm |
| 6 | Server | Hashes the incoming token, looks up the matching User, checks expiry, bcrypt-hashes the new password (cost 12), clears token fields |
| 7 | | Redirects to `/login` with a green success message |

**Security properties:** The token itself is never stored â€” only its SHA-256 hash is persisted. Single-use: the hash and expiry are set to `null` on successful reset. Replaying the same token after reset returns `400 This password reset link is invalid or expired`.

---

## Show / hide password toggle

Every password field across all auth pages has an `Eye` / `EyeOff` (lucide-react) button absolutely positioned inside the input on the right side:

| Page | Fields |
|---|---|
| `/login` | Password (1 toggle) |
| `/register` | Password + Confirm password (2 independent toggles) |
| `/reset-password` | New password + Confirm new password (2 independent toggles) |
| `/forgot-password` | No password fields â€” nothing to toggle |

The eye button has `tabIndex={-1}` so it does not interrupt the keyboard Tab flow, and `aria-label` switches between `"Show password"` / `"Hide password"` for screen-reader accessibility. Each field's toggle is independent â€” revealing one does not reveal the other.

---

## Analytics dashboard â€” data freshness

The Analytics tab is **lazy-loaded** â€” `GET /api/analytics` fires only the first time the tab is opened, not on dashboard boot. On a freshly seeded database (no orders completed, no pick tasks fulfilled yet):

- **Top Movers** â€” shows "No outbound movements recorded in the last 30 days" empty state.
- **Order Throughput** â€” LineChart renders with 14 days all at count 0 (flat line at zero). This is correct; zero days are always shown so the X-axis is continuous.
- **Stock Snapshot** â€” shows all 7 seeded items with correct stock levels and colour-coded bars immediately (does not require any pipeline activity).

A blue informational note at the top of the tab explains this and prompts users to run the full pipeline (seed â†’ approve â†’ release â†’ pick) to generate real velocity and throughput data. The **Refresh** button re-fetches live at any time.

---

## Session scope (sessionStorage)

The app uses `sessionStorage` â€” not `localStorage`. This means:

- Each **browser tab** is an independent session â€” two tabs can be logged in as different roles simultaneously (useful for demo: Admin in Tab 1, Viewer in Tab 2).
- **Closing the tab** clears the token immediately â€” no persistent login across browser restarts.
- **F5 refresh** keeps the session alive (operators do not lose their work on accidental refresh).
- The global 401 interceptor handles token expiry cleanly (see Session expiry section above).

---

## Session expiry and the global 401 interceptor

JWTs have an **8-hour expiry**. When a token expires while a dashboard is open, every API polling call returns `401 Access denied`. Previously all `catch { /* silent */ }` blocks swallowed the error, leaving the dashboard completely blank with no message.

**Fix (Session 18):** A global Axios response interceptor was added to [`client/src/api.ts`](client/src/api.ts):

```ts
api.interceptors.response.use(
  response => response,
  error => {
    if (axios.isAxiosError(error) && error.response?.status === 401) {
      if (window.location.pathname !== '/login') {
        sessionStorage.removeItem('token');
        sessionStorage.removeItem('user');
        window.location.href = '/login';
      }
    }
    return Promise.reject(error);
  }
);
```

- Covers **all three dashboards** and every future endpoint automatically â€” no per-endpoint handling needed.
- Clears `sessionStorage` before redirecting so stale identity data is not reused.
- Does not redirect if already on `/login` (prevents redirect loops on login page itself).
- **What to do when dashboards go blank:** log out and log back in. After this fix the redirect happens automatically.

---

## Security

- **CORS** â€” only `CLIENT_ORIGIN` domain(s) accepted.
- **Helmet** â€” sets secure HTTP headers (CSP, HSTS, X-Frame-Options, etc.).
- **Rate limiting** â€” 2000 requests per 15-minute window per IP on all `/api` routes (raised from 300 in S10; the original limit was silently exhausted by dev-mode polling, causing blank dashboards with no visible error).
- **JWT** â€” stateless, 8-hour expiry. `Authorization: Bearer <token>` required on all protected routes.
- **Global 401 interceptor** â€” expired or invalid JWTs now trigger an automatic redirect to `/login` instead of silently blanking the dashboard (see section above).
- **Password hashing** â€” bcrypt with cost factor 10 (registration) / 12 (password reset). No plaintext ever stored.
- **Pessimistic locking** â€” `stockLevel` and `reservedQuantity` changes use `LockMode.PESSIMISTIC_WRITE` to prevent race conditions.
- **DB constraints** â€” `@Check` decorators enforce non-negative stock, valid status enums, positive quantities at the database level.
- **Soft delete** â€” items are never permanently removed; `deletedAt` is set and TypeORM excludes them automatically.
- **Safe file handling** â€” uploaded images stored with UUID filenames; original filename never used in path construction.

---

## Utility scripts

```bash
# Seed demo users, locations, suppliers, and items
npm run seed

# Clear all AWAITING_ADMIN orders from the database (run once after stale test data)
npm run clean:orders

# Run integration test suite (requires TEST_DATABASE_URL in server/.env)
npm run test:integration

# Build TypeScript to dist/
npm run build
```

---

## API documentation and operations

| Resource | URL |
|---|---|
| Swagger UI | `http://localhost:4000/api/docs` |
| OpenAPI JSON | `http://localhost:4000/api/openapi.json` |
| Liveness | `GET /api/health/live` |
| Readiness | `GET /api/health/ready` |
| Realtime WebSocket | `ws://localhost:4000/ws?token=<JWT>` |

---

## Redis cache

If `REDIS_URL` is configured, filtered inventory responses are cached with a short TTL. Redis failures are silently treated as cache misses â€” PostgreSQL remains the source of truth and the application runs normally without Redis.

---

## Realtime WebSocket

Connect to `ws://localhost:4000/ws?token=<JWT>` to receive real-time push events. Unauthenticated connections are closed immediately.

| Event | Triggered by |
|---|---|
| `stock-movement` | Any IN/OUT/TRANSFER committed |
| `order-intake` | New external integration order accepted |
| `order-approved` | Admin approves an order (manual or auto-approve) |
| `order-released` | Manager releases an order to the floor |
| `pick-claimed` | Viewer claims a pick task |
| `pick-completed` | Viewer completes a pick task (order COMPLETED) |
| `low-stock-opened` | New low-stock alert created |
| `low-stock-resolved` | Alert auto-resolved when stock recovers |
| `po-drafted` | Auto-PO created on low-stock |
| `incident-filed` | Viewer files a floor incident |
| `incident-awaiting-viewer-confirmation` | Manager requests reporter confirmation |
| `incident-resolution-confirmed` | Original reporter confirms the fix |
| `incident-reopened` | Original reporter reports the issue remains |
| `cycle-count-submitted` | Viewer submits a physical count |
| `cycle-count-reviewed` | Manager/Admin reviews a count |

---

## Graceful shutdown

On `SIGINT` / `SIGTERM`: file watcher timers and `fs.watch` handles stop, the WebSocket server closes, the HTTP server stops accepting connections, and the database connection is released cleanly.

---

## Environment variables reference

| Variable | Default | Description |
|---|---|---|
| `PORT` | `4000` | HTTP server port |
| `DATABASE_URL` | â€” | PostgreSQL connection string |
| `JWT_SECRET` | â€” | Secret for signing JWTs |
| `CLIENT_ORIGIN` | `*` | CORS allowed origin(s) |
| `UPLOAD_DIR` | `./uploads` | Directory for uploaded item images |
| `INTEGRATION_API_KEY` | â€” | Key for `X-Integration-Key` header |
| `ALERT_EMAILS` | â€” | Comma-separated recipient addresses for low-stock emails |
| `SMTP_HOST` | â€” | SMTP server hostname |
| `SMTP_PORT` | `587` | SMTP server port |
| `SMTP_USER` | â€” | SMTP username (optional) |
| `SMTP_PASSWORD` | â€” | SMTP password (optional) |
| `SMTP_SECURE` | `false` | Use TLS for SMTP |
| `SMTP_FROM` | `aims-alerts@localhost` | Email sender address |
| `REDIS_URL` | â€” | Redis connection string (optional) |
| `TEST_DATABASE_URL` | â€” | Separate DB for integration test suite |

---

## Assumptions

The following assumptions were made during design and implementation. They are documented here for clarity when evaluating or extending the system.

### Roles and access

- Exactly **three fixed roles** exist: `ADMIN`, `MANAGER`, and `VIEWER`. Role selection is made at registration; there is no role-upgrade path after account creation.
- The **first account** registered on an empty database must be `ADMIN` and is approved automatically. All subsequent registrations start in `PENDING` status and require Admin approval.
- A `VIEWER` cannot create, edit, or delete inventory items. All stock changes attributable to a Viewer happen exclusively through the pick-task completion workflow (which records a `PICK_FULFILLMENT` OUT movement automatically).
- `MANAGER` and `VIEWER` cannot access Admin-only endpoints even if they know the URL â€” role checks are enforced at the API layer via `authorizeRole` middleware.
- **Manual stock movements (IN/OUT/TRANSFER) are a Manager-only responsibility.** The `POST /api/movements` endpoint accepts both `ADMIN` and `MANAGER` at the API level, but the Admin dashboard does not expose the Log Stock Movement UI â€” it is intentionally restricted to the Manager dashboard. This reflects the real-world enterprise division: Admin governs the system (user approvals, EDI intake, quarantine), Manager operates the warehouse floor (stock adjustments, order releases, goods receipt, RMA resolution).
- The **Admin dashboard** is read-only for stock levels: it shows the inventory directory, low-stock alerts, and the movement audit trail â€” but does not have controls to manually adjust stock. The Admin can modify item metadata (name, category, unit cost, reorder point, etc.) but not `stockLevel` directly.

### Order pipeline

- An order can only move forward through statuses: `AWAITING_ADMIN â†’ AWAITING_MANAGER â†’ RELEASED â†’ COMPLETED` (or `REJECTED` at any pre-release stage). There is no backward transition.
- **SLA deadlines** are calculated from the moment the Admin approves an order: HIGH priority = 4 hours, NORMAL priority = 24 hours. SLA is informational only â€” breaching it does not block the workflow.
- The **auto-approve threshold** per item (`autoApproveThreshold`) allows orders with quantity â‰¤ threshold to bypass Admin approval and go directly to `AWAITING_MANAGER`. A null threshold disables auto-approve for that item.
- **One pick task per order**: when a Manager releases an order, exactly one `PickTask` is created. A Viewer claims and completes it, which decrements stock and marks the order `COMPLETED`.
- A Viewer must claim a task before they can start or complete it. Only the claiming Viewer can transition their own task to `IN_PROGRESS` and then `COMPLETED`. This prevents concurrent double-picks on the same task.
- Pick completion requires the task to be in `IN_PROGRESS` status. The three-step flow (Claim â†’ Start Picking â†’ Mark Completed) is enforced at the API level.

### Inventory and stock

- `stockLevel` is a non-negative integer. All stock changes go through either the `StockMovement` controller (Admin/Manager manual adjustments) or the pick-task completion transaction (Viewer). Direct edits to `stockLevel` via the item update endpoint are blocked (`400`).
- `reservedQuantity` tracks stock set aside for RELEASED orders that have not yet been picked. It is incremented on Manager release and decremented on Viewer pick completion. The effective available stock for new releases is `stockLevel âˆ’ reservedQuantity`.
- **InventoryBalance** records per-location stock. When a pick completes or a movement is logged, the system picks the location balance with enough stock to cover the quantity. If no single location has sufficient stock, the operation is rejected (`400 No single warehouse location has enough stock`).
- Items are **soft-deleted** (`deletedAt` timestamp). They are excluded from inventory queries and CSV exports but their historical movement records are retained for audit purposes.

### Low-stock alerts

- The rule is strictly `stockLevel < reorderPoint`. An item at exactly the reorder point is **not** considered low.
- Only one OPEN alert exists per item at a time (duplicate suppression). A new alert is only created after the previous one is resolved (either manually or by stock recovering above the reorder point).
- When a low-stock alert fires and the item has a `preferredSupplier`, a DRAFT `PurchaseOrder` is auto-created with `suggestedQty = max(1, reorderPoint Ã— 2 âˆ’ stockLevel)`.

### External order intake (EDI / file watcher)

- The file watcher polls `server/incoming_orders/` every 5 seconds. Only `.txt` and `.json` files are processed.
- Required fields for `.txt` orders: `ORDERREF`, `SKU`, `QTY` (positive integer). For `.json` orders: `orderRef`, `sku`, `stock` (or `quantity`). Missing any required field quarantines the file immediately.
- **Idempotency** is enforced on both the file path (duplicate `orderRef` hits a unique DB constraint) and the integration API (`Idempotency-Key` header). A replay returns the original order with `replayed: true`.
- Files that successfully parse are kept in `incoming_orders/` (not moved) until Admin action. Approved orders are moved to `incoming_orders/archive/`; rejected to `incoming_orders/rejected/`. Malformed files go to `incoming_orders/quarantine/`.
- The file watcher does **not** scan sub-directories (`archive/`, `rejected/`, `quarantine/`) to prevent re-processing already-handled files.

### Cycle counts

- Only Viewers submit cycle counts. Only Managers and Admins can review (approve or reject) them.
- The `systemCount` snapshot is taken at the time the Viewer submits â€” it is a point-in-time capture of `item.stockLevel`, not a live value.
- Approving a count with variance â‰  0 creates a `CYCLE_COUNT`-reason stock movement and adjusts `stockLevel` accordingly. The `InventoryBalance` for the first location (oldest by `createdAt`) is updated.
- A cycle count cannot be reviewed twice â€” attempting to review an already-approved or rejected count returns `409`.

### Returns (RMA)

- Any Viewer can file an RMA for any item. The filed return has no immediate stock impact â€” it stays `PENDING_INSPECTION` until a Manager or Admin resolves it.
- `RESTOCKED` resolution increments `stockLevel` by the returned quantity and re-evaluates low-stock alerts. `DAMAGED_SCRAPPED` records the loss with no stock change.

### Warehouse locations

- At least one warehouse location must exist for pick-task completion, cycle-count approval, and PO fulfilment to work. The system uses the **oldest location** (by `createdAt`) as the fallback when no specific location balance is targeted.
- The seed script creates two locations: `Receiving Dock` and `Warehouse A - Section 1`. All seeded item balances are assigned to `Warehouse A - Section 1`.

### Authentication and sessions

- JWTs are stateless with an 8-hour expiry. There is no server-side session store or token revocation. Logging out clears the token from `sessionStorage` on the client. When the JWT expires while a dashboard is open, the global Axios interceptor in `client/src/api.ts` automatically clears the session and redirects to `/login`.
- Password reset tokens are single-use and expire after 30 minutes. The token is returned in the response body in non-production environments (no SMTP required for development testing).
- Bcrypt cost factor 10 is used at registration; 12 is used at password reset.

### Frontend and UI

- All three dashboards use polling (every 10 seconds) as the primary data-freshness mechanism, supplemented by WebSocket push events for immediate realtime updates.
- The Viewer's inventory directory shows 5 items per page. The pick queue resolves item names only from the currently loaded page; if the target SKU is on a different page, the name column is blank but the SKU and all workflow buttons work correctly.
- Currency amounts are displayed in **â‚¹ (Indian Rupee)** â€” no currency conversion is performed; all values are stored as-is.
- Rate limiting is set to **2000 requests per 15-minute window per IP** to accommodate dashboard polling without hitting the cap in normal use.
- The **Manager dashboard has four sidebar tabs**: Approvals & Releases (order queue + POs), Stock Oversight (low-stock panel + inventory table), Stock Movements (log movement form + full audit trail), and Incidents, RMAs & Cycle Counts. The audit badge counts pending RMAs + submitted cycle counts + pending incidents.
- If the server restarts while a dashboard is open, `sessionStorage` tokens remain valid (same `JWT_SECRET`). However, the dashboard will show blank data until the user logs out and logs back in, because polling calls accumulate errors silently and do not auto-re-authenticate.

### Infrastructure

- Redis is **optional**. If `REDIS_URL` is not set or Redis is unavailable, all inventory queries are served from PostgreSQL with no application error.
- TypeORM `synchronize: true` is used only outside production. Production runs with `synchronize: false`; apply committed TypeORM migrations before deploying schema changes.
- The integration test suite requires a separate `TEST_DATABASE_URL` to avoid polluting the development database.
- **TypeORM 1.x known bugs (two patterns):** (1) Combining `lock: { mode: 'pessimistic_write' }` with `relations: { ... }` in the same `findOne` call generates broken SQL. (2) Using `lock` on an entity with `@DeleteDateColumn` (soft-delete) can generate an invalid `FOR UPDATE` query due to the injected soft-delete filter. Both bugs affect `Item` (which has `@DeleteDateColumn`) and `InventoryBalance` (which has relations). The workaround applied uniformly across all five transactional write controllers (`OrderController`, `StockMovementController`, `PurchaseOrderController`, `CycleCountController`, `RMAController`) is: acquire the row lock via a raw `tx.query('SELECT ... FOR UPDATE', [id])`, then re-hydrate the entity using a plain `tx.findOne` with no lock option.

---

