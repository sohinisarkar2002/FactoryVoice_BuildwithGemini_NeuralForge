# Automated Inventory Management System (AIMS)
## Final Project Report

**Course:** App Dev Lab / CS4010
**Student:** Sohini Sarkar
**Student ID:** 21f2001369
**Term:** T22026_cs4010
**Project Domain:** Warehouse Inventory, Order Intake, and Fulfillment Management
**Report Date:** September 2026 (Final Submission)

---

## 📌 Submission & Project Links

| Resource | Link / Reference | Description |
|---|---|---|
| **GitHub Repository** | `https://github.com/sohinisarkar2002/Automated_Inventory_Management_System_IITM` | Complete version-controlled source code (Client + Server + Migrations) |
| **Demo Video (Google Drive)** | `[Insert your Demo Video Google Drive URL here]` | 6–8 min comprehensive technical demonstration covering all 3 roles & workflows |
| **AI Declaration & Quantification Document** | `https://drive.google.com/file/d/1MMKYBdB_EUAQ4MQkHZUCEzItUipTOv5g/view?usp=sharing` | AI Usage Quantification Guidelines compliance document |
| **Demo Test Cases (Google Drive)** | [View Document](https://drive.google.com/file/d/170kYNS7AgeZ1r9sBvxeJAfCJd9HDIqMT/view?usp=sharing) | Comprehensive demo test cases covering all roles, workflows, and edge cases |

---

## 1. Executive Summary

The Automated Inventory Management System (AIMS) is a production-grade, full-stack warehouse inventory and fulfillment platform built using Node.js, Express 5, PostgreSQL, TypeORM, React 18, TypeScript, JWT authentication, Redis caching, and WebSocket push events.

AIMS provides a strictly controlled workflow from external order intake to warehouse floor execution:

```text
External ERP / e-commerce system
        |
        | Shared order file (.txt / .json)  OR  REST integration API
        v
AIMS EDI order intake, validation, and idempotency check
        |
        v
Admin sign-off (or auto-approve if quantity ≤ per-SKU threshold)
        |
        v
Manager release — stock reservation, pick task creation
        |
        v
Viewer claims and completes pick task
        |
        v
Stock decrement, PICK_FULFILLMENT OUT movement, outgoing confirmation manifest
```

The system prevents direct and unaudited stock manipulation. All stock changes occur through validated `IN`, `OUT`, or `TRANSFER` movements or through completion of an approved pick task. PostgreSQL and TypeORM maintain relational integrity and constraints; pessimistic row-level locks protect every transactional write from concurrent race conditions.

The project includes the following production-grade operational features:

- Three-tier RBAC enforced entirely at the API layer.
- EDI file intake with quarantine dead-letter queue.
- Idempotent external REST order intake with `Idempotency-Key` support.
- Auto-approve threshold per SKU to bypass Admin queue for small orders.
- Inline SKU creation from the EDI queue when an unknown product arrives.
- Persistent low-stock alerts with auto-PO drafting and SMTP email support.
- Demand forecasting — 30-day rolling average daily consumption and projected stockout date.
- Full goods-receipt transaction on Purchase Order fulfillment.
- Return merchandise authorization (RMA) with RESTOCKED / DAMAGED_SCRAPPED resolution.
- Cycle counts with variance reconciliation and stock adjustment.
- Floor incident reporting with targeted resolution notifications.
- Analytics dashboard — KPI cards, top-5 SKU velocity, 14-day throughput, stock snapshot.
- In-app notification bell with role-scoped and user-scoped delivery.
- JWT-protected WebSocket push events for realtime dashboard updates.
- Optional Redis caching with transparent PostgreSQL fallback.
- Global Axios 401 interceptor for automatic session expiry handling.
- Swagger / OpenAPI interactive documentation.
- Liveness and database-readiness health endpoints.
- Image/file upload with UUID-based filenames and MIME/size restrictions.
- CSV inventory export (full filtered set or multi-select subset).
- Graceful shutdown on SIGINT/SIGTERM.
- Reproducible database seed and automated backend integration tests.
- Soft deletion with full audit history retention.

---

## 2. Problem Statement

Warehouses that depend on spreadsheets or disconnected systems are vulnerable to inaccurate stock counts, untracked adjustments, duplicate order fulfillment, slow replenishment decisions, and unclear responsibility for inventory changes.

Typical risks include:

- Phantom inventory — the system says stock exists although it is not physically available.
- Negative stock caused by invalid or simultaneous OUT operations.
- No reliable record of who changed what, when, and where.
- Orders released without verifying current or already-reserved stock.
- Inbound order files blocked or lost due to malformed payloads.
- Malformed external payloads not being safely isolated from valid ones.
- Low stock discovered only after a manual review cycle.
- Users seeing controls or data outside their defined responsibilities.

AIMS addresses these problems by centralizing warehouse data in PostgreSQL, enforcing API-level authorization, separating administrative approval from operational release, maintaining location-level balances, reserving inventory before picking, and creating immutable auditable records for every stock activity.

### 2.1 Research / problem question

**How can a local full-stack warehouse system safely accept external B2B orders, enforce multi-role approval, maintain accurate stock across locations, and provide auditable fulfillment without allowing unauthorized or duplicate operations?**

### 2.2 Target users

1. **Admin** — system administrator and governance owner.
2. **Inventory Manager** — operational inventory and fulfillment manager.
3. **Viewer / Floor Operator** — warehouse worker responsible for inspection, picking, and incident reporting.
4. **External system** — ERP, e-commerce, or client order source submitting orders through a shared folder or integration API.

---

## 3. Project Objectives

The project objectives were to:

- Build a clear backend / frontend separation with TypeScript throughout.
- Use PostgreSQL and TypeORM entities to create the database schema programmatically.
- Implement JWT authentication and API-level RBAC across all protected routes.
- Provide at least three meaningful user roles with purpose-built dashboards.
- Model inventory, locations, movements, orders, fulfillment, suppliers, purchase orders, RMAs, cycle counts, incidents, notifications, and audit logs.
- Support search, filtering, pagination, and sorting.
- Prevent invalid stock states and direct stock edits.
- Build a persistent Admin → Manager → Viewer order pipeline.
- Support external order ingestion via file drop and REST API with failure quarantine.
- Give each role a purpose-built, role-aware dashboard with live badge counts.
- Provide operational features reflective of a real warehouse environment.

---

## 4. Requirement Compliance Summary

| ADL requirement | AIMS implementation | Status |
|---|---|---|
| Node.js with Express | Modular TypeScript Express 5 REST API | Completed |
| PostgreSQL | TypeORM PostgreSQL DataSource using `DATABASE_URL` | Completed |
| TypeORM programmatic schema | Entity classes, decorators, relations, constraints, indexes | Completed |
| React frontend | Vite React 18 TypeScript SPA | Completed |
| JWT authentication | Login creates signed 8-hour JWT; middleware verifies it | Completed |
| Minimum three roles | Admin, Manager, Viewer | Completed |
| API-level RBAC | `authenticateToken` and `authorizeRole` on all protected routes | Completed |
| Minimum three meaningful entities | 15+ domain entities | Completed |
| Core entity fields | Item: name, description, timestamps, category, stock, media, ownership, coordinates | Completed |
| Relational database design | 15 entities with FK relations, unique keys, check constraints | Completed |
| Backend validation | Request validation on auth, items, locations, movements, orders, uploads, integrations | Completed |
| Database integrity | Unique keys, check constraints, indexes, foreign keys, soft-delete | Completed |
| Role-specific UX | Separate Admin, Manager, and Viewer dashboards with fixed left sidebar | Completed |
| Loading / error / empty states | Dashboard state handling and toast / error feedback throughout | Completed |
| Search / filtering | Keyword, category, pagination, sorting with full-SKU badge map | Completed |
| Media support | Image URL plus authenticated local image upload with UUID filenames | Completed |
| External order workflow | Shared-folder EDI + integration REST intake with idempotency | Completed |
| Low-stock enhancement | Persistent alerts, duplicate suppression, auto-PO, SMTP, auto-resolve | Completed |
| Redis enhancement | Optional inventory cache with graceful PostgreSQL fallback | Implemented when configured |
| Analytics dashboard | KPI cards, velocity chart, throughput chart, stock snapshot chart | Completed |
| Demand forecasting | 30-day rolling average → projected stockout date | Completed |
| RMA / cycle counts / incidents | Full workflows with stock reconciliation and notifications | Completed |
| WebSocket realtime | 9 push event types, JWT-authenticated | Completed |
| OpenAPI / Swagger | Interactive documentation at `/api/docs` | Completed |
| Graceful shutdown | SIGINT/SIGTERM handler for watcher, WS, HTTP, DB | Completed |
| Automated tests | Integration test suite via Vitest + Supertest | Completed |

---

## 5. System Architecture

### 5.1 Architecture Diagram (Mermaid)

```mermaid
flowchart TB
    subgraph ClientLayer ["Client Layer (React 18 + TypeScript + Vite)"]
        A1["Admin Dashboard"]
        A2["Manager Dashboard"]
        A3["Viewer Dashboard"]
        A4["In-App Notification Bell & Live Badges"]
        A5["Axios Client (Global 401 Interceptor + JWT in sessionStorage)"]
    end

    subgraph APILayer ["API & Security Gateway (Express 5 + Node.js)"]
        B1["Security Middleware (Helmet, CORS, Rate-Limiter)"]
        B2["Auth Pipeline (authenticateToken -> authorizeRole)"]
        B3["REST Controllers & Business Domain Services"]
        B4["WebSocket Gateway (ws - JWT Authenticated Push)"]
        B5["EDI Order File Watcher (fs.watch + MD5 Hash Idempotency)"]
    end

    subgraph StorageLayer ["Persistence, Cache & Messaging Layer"]
        C1[("PostgreSQL Database (14+ TypeORM Entities with Row-Level Locking)")]
        C2[("Redis Cache (Optional Inventory / KPI Cache)")]
        C3["Local Filesystem (incoming_orders, quarantine, outgoing_confirmations, uploads)"]
        C4["Nodemailer SMTP Service (Low-Stock Alert Email Dispatcher)"]
    end

    %% Client to API
    A1 & A2 & A3 -->|HTTP/REST with Bearer JWT| B1
    B1 --> B2 --> B3
    A4 & A5 <-->|WebSocket Full-Duplex Events| B4
    B3 -.->|Publish Real-Time Events| B4

    %% API to Persistence
    B3 <-->|TypeORM Transactions & SELECT FOR UPDATE| C1
    B3 <-->|Get / Set Cached Feeds| C2
    B3 -->|Send Low-Stock Emails| C4
    B5 <-->|Read / Move / Quarantine Files| C3
    B5 -->|Persist Inbound Orders & Quarantine Logs| C1
    B3 -->|Write Manifests & Upload Files| C3
```

### 5.2 Textual Architectural Component Breakdown

```text
+----------------------------------+      REST / WebSocket      +----------------------------------+
|   React 18 SPA (Vite + Tailwind) | <-----------------------> |   Express 5 REST API (TypeScript) |
|   Admin Dashboard                |                            |   Routes / Controllers            |
|   Manager Dashboard              |                            |   Middleware (CORS, Helmet,       |
|   Viewer Dashboard               |                            |   Rate-limit, JWT, RBAC)          |
|   Notification Bell (15 s poll)  |                            |   Services / Repositories        |
|   Redux Toolkit + React Router   |                            +----------------+-----------------+
|   Axios + sessionStorage JWT     |                                             |
+----------------------------------+                  +---------------------------+------------------+
                                                      |                                             |
                                               PostgreSQL / TypeORM                           Filesystem
                                               Users, Items, Locations                       incoming_orders/
                                               Movements, Orders, Tasks                      archive/
                                               Suppliers, POs, RMAs                          rejected/
                                               Cycle Counts, Incidents                       quarantine/
                                               Alerts, Notifications                         outgoing/
                                               Audit Logs, Quarantine Logs                   uploads/
                                                      |
                                          +-----------+-----------+
                                          |                       |
                                     Redis (optional)       Nodemailer SMTP
                                     Inventory cache        Low-stock emails
                                     (TTL, fallback)        (optional)
```

### 5.2 Backend request flow

1. Express receives the request.
2. Rate limiting (2 000 req / 15 min), CORS, Helmet, and JSON parsing are applied.
3. Authentication middleware verifies the JWT where required.
4. Authorization middleware checks the role via `authorizeRole`.
5. Controller validates the input and calls repositories / services.
6. TypeORM queries PostgreSQL inside a transaction where required.
7. Sensitive stock operations acquire pessimistic write locks via raw `SELECT … FOR UPDATE` (TypeORM 1.x lock + soft-delete bug workaround).
8. Controller returns a structured HTTP response.
9. Committed domain events are broadcast over authenticated WebSocket connections.
10. Redis cache is invalidated where applicable.

### 5.3 Frontend flow

1. User opens `/`, which redirects to `/login`.
2. Login calls the API and stores JWT / user identity in `sessionStorage`.
3. The role determines the dashboard route (`/admin`, `/manager`, `/viewer`).
4. `ProtectedRoute` prevents a wrong-role user from viewing a dashboard.
5. Dashboards poll REST APIs every 10 seconds for authoritative data.
6. WebSocket push events trigger an immediate fresh API read rather than acting as a second data store.
7. Global Axios 401 interceptor clears `sessionStorage` and redirects to `/login` on token expiry.

---

## 6. Technology Stack and Justification

### Backend

| Technology | Version | Purpose |
|---|---|---|
| Node.js | ≥ 18 | Server runtime — async I/O, filesystem, WebSocket |
| Express | 5 | REST API routing, middleware composition |
| TypeORM | 1.x | ORM — entity mapping, relations, transactions, locks |
| PostgreSQL | — | Relational persistence, constraints, indexes |
| TypeScript | — | Compile-time safety across all backend code |
| jsonwebtoken | — | Stateless JWT creation and verification |
| bcrypt | — | Password hashing (cost 10 registration, 12 reset) |
| Helmet | — | Secure HTTP headers |
| express-rate-limit | — | Request throttling (2 000 req / 15 min) |
| ws | — | WebSocket server, push events |
| Nodemailer | — | SMTP low-stock email alerts |
| Multer | — | Multipart image upload (≤ 5 MB, UUID filenames) |
| Redis (`ioredis`) | — | Optional inventory response cache |
| swagger-ui-express | — | Interactive OpenAPI documentation |
| Vitest + Supertest | — | Backend integration test suite |

### Frontend

| Technology | Version | Purpose |
|---|---|---|
| React | 18 | Component-based role dashboards |
| Vite | — | Development server and production bundler |
| TypeScript | — | Type-safe component and API contract code |
| Redux Toolkit | — | Global auth state management |
| React Router v6 | — | Protected routes, role-based navigation |
| Axios | — | API calls, bearer token injection, 401 interceptor |
| Tailwind CSS | — | Utility-first responsive UI |
| Recharts | 3.9.x | Analytics charts (bar, line) |
| Lucide React | — | Consistent interface icons |
| React Hot Toast | — | Operation feedback toasts |

---

## 7. Database Design

### 7.1 Complete entity model

| Entity | Table | Key fields |
|---|---|---|
| `User` | `users` | uuid, email (unique), name, passwordHash, role, approvalStatus, passwordResetTokenHash, passwordResetTokenExpiresAt |
| `Item` | `items` | uuid, sku (unique), name, description, category, imageUrl, stockLevel, reorderPoint, unitCost, autoApproveThreshold, reservedQuantity, aisle, rack, bin, preferredSupplier (FK), createdByUser, lastUpdatedByUser, deletedAt (soft-delete) |
| `Location` | `locations` | uuid, name, description |
| `InventoryBalance` | `inventory_balances` | uuid, item (FK), location (FK), quantity — unique (item, location) |
| `StockMovement` | `stock_movements` | uuid, movementType (IN/OUT/TRANSFER), quantity, reasonCode, item (FK), location (FK), targetLocation (FK nullable), user (FK) |
| `Supplier` | `suppliers` | uuid, name, contactEmail, leadTimeDays |
| `Order` | `orders` | uuid, orderRef (unique), idempotencyKey (unique), clientName, targetSku, itemName, category, quantity, priority (HIGH/NORMAL), status, fileSource, adminApprovedBy (FK), managerApprovedBy (FK), slaDeadline |
| `PickTask` | `pick_tasks` | uuid, order (FK), status (PENDING/IN_PROGRESS/COMPLETED), assignedTo (FK nullable), completedBy (FK nullable) |
| `QuarantineLog` | `quarantine_logs` | uuid, fileName, errorReason, rawPayload, resolved |
| `LowStockAlert` | `low_stock_alerts` | uuid, item (FK), stockLevel, reorderPoint, status (OPEN/RESOLVED), emailSentAt, emailError |
| `PurchaseOrder` | `purchase_orders` | uuid, item (FK), supplier (FK nullable), suggestedQty, status (DRAFT/SENT/FULFILLED), notes |
| `Incident` | `incidents` | uuid, item (FK), reportedBy (FK), message, status (PENDING_REVIEW/RESOLVED) |
| `RMA` | `rmas` | uuid, item (FK), reportedBy (FK), quantity, reason, status (PENDING_INSPECTION/RESTOCKED/DAMAGED_SCRAPPED), resolutionNote |
| `CycleCount` | `cycle_counts` | uuid, item (FK), submittedBy (FK), reviewedBy (FK nullable), physicalCount, systemCount, variance, notes, status (SUBMITTED/APPROVED/REJECTED), reviewNote |
| `Notification` | `notifications` | uuid, targetRole (nullable), targetUserId (nullable), type, message, read |
| `AuditLog` | `audit_logs` | uuid, action, entityType, entityId, user (FK nullable), details (JSONB) |

All schemas are auto-created by TypeORM `synchronize: true` — no manual SQL or migration files required for development.

### 7.2 Relationship summary

```mermaid
erDiagram
    USER ||--o{ ITEM : creates
    USER ||--o{ ITEM : updates
    USER ||--o{ STOCK_MOVEMENT : performs
    USER ||--o{ INCIDENT : reports
    USER ||--o{ ORDER : approves
    USER ||--o{ CYCLE_COUNT : submits
    USER ||--o{ RMA : files
    ITEM ||--o{ STOCK_MOVEMENT : has
    ITEM ||--o{ INVENTORY_BALANCE : stored_at
    ITEM ||--o{ LOW_STOCK_ALERT : triggers
    ITEM ||--o{ PURCHASE_ORDER : replenished_by
    ITEM ||--o{ INCIDENT : concerns
    ITEM ||--o{ RMA : returned_via
    ITEM ||--o{ CYCLE_COUNT : counted_in
    LOCATION ||--o{ INVENTORY_BALANCE : contains
    LOCATION ||--o{ STOCK_MOVEMENT : source_or_target
    ORDER ||--o{ PICK_TASK : generates
    SUPPLIER ||--o{ ITEM : preferred_for
    SUPPLIER ||--o{ PURCHASE_ORDER : fulfils
```

### 7.3 Constraints and indexes

- Unique User email.
- Unique Item SKU.
- Unique Order reference and idempotency key.
- Unique Item / Location InventoryBalance pair.
- Item `stockLevel`, `reservedQuantity`, and `reorderPoint` cannot be negative.
- Movement and order quantities must be positive integers.
- Role, movement type, order priority / status, task status, incident status, PO status, RMA status, and cycle count status all use `@Check` enum constraints.
- Indexes on Item name / category, Order status, PickTask status, Movement type / timestamp, and alert item / status.
- Soft-deleted Items excluded automatically via TypeORM `@DeleteDateColumn`.

---

## 8. Role-Based Access Control

### 8.1 Role capabilities

| Capability | Admin | Manager | Viewer |
|---|:---:|:---:|:---:|
| View inventory / search / filter / export | ✅ | ✅ | ✅ |
| Create / update inventory items | ✅ | ✅ | ❌ |
| Soft-delete inventory items | ✅ | ❌ | ❌ |
| Manage warehouse locations | ✅ | ✅ | ❌ |
| Record IN / OUT / TRANSFER movements | ✅ | ✅ | ❌ |
| Upload item images | ✅ | ✅ | ❌ |
| Approve / reject incoming EDI orders | ✅ | ❌ | ❌ |
| Inline SKU creation from EDI queue | ✅ | ❌ | ❌ |
| Manage quarantine dead-letter queue | ✅ | ❌ | ❌ |
| Manage suppliers and purchase orders | ✅ | ✅ | ❌ |
| Advance PO to FULFILLED (goods receipt) | ✅ | ✅ | ❌ |
| View / manage low-stock alerts | ✅ | ✅ | ❌ |
| Release Admin-approved orders | ❌ | ✅ | ❌ |
| Claim and complete pick tasks | ❌ | ❌ | ✅ |
| Submit floor incident reports | ❌ | ❌ | ✅ |
| Resolve incidents | ✅ | ✅ | ❌ |
| File RMA returns | ❌ | ❌ | ✅ |
| Resolve RMAs | ✅ | ✅ | ❌ |
| Submit cycle counts | ❌ | ❌ | ✅ |
| Review / approve cycle counts | ✅ | ✅ | ❌ |
| View audit trail | ✅ | ✅ | ❌ |
| Approve / reject pending user accounts | ✅ | ❌ | ❌ |
| View analytics dashboard | ✅ | ❌ | ❌ |
| Demand forecast per SKU | ✅ | ✅ | ❌ |

All role checks are enforced at the **API layer** via `authorizeRole` middleware. Removing or bypassing frontend code does not grant any additional access.

---

## 9. Authentication and Account Lifecycle

### 9.1 Registration

The first user may register only as Admin. All subsequent registrations start as `PENDING` and require Admin approval. This prevents privilege escalation through self-registration.

### 9.2 Login

The server normalizes the email, compares the password with bcrypt, creates an 8-hour JWT (id, email, role), and returns the token with sanitized user identity.

### 9.3 Password recovery

- Forgot-password requests return a generic response (no account enumeration).
- A random token is generated; only its SHA-256 hash is stored with a 30-minute expiry.
- Token is single-use — hash and expiry are cleared on successful reset.
- In development the raw token is returned in the response body (no SMTP required for demo).
- Production must deliver the reset link by email and never return the raw token.

### 9.4 Session management

- JWTs stored in `sessionStorage` — each browser tab is an independent session.
- Closing a tab clears the token immediately.
- F5 refresh keeps the session alive.
- Global Axios 401 interceptor automatically clears `sessionStorage` and redirects to `/login` when a token expires mid-session.

---

## 10. Main Business Workflows

### 10.1 Stock movement

1. Admin or Manager selects item, location, movement type, quantity, and reason code.
2. API validates input (positive integer, valid type, location exists).
3. Item and InventoryBalance rows are locked with `SELECT … FOR UPDATE`.
4. Available source stock is checked (including reserved quantity for OUT).
5. Item `stockLevel` and location balance updated atomically in one transaction.
6. Immutable `StockMovement` record created.
7. Low-stock evaluation runs post-commit.
8. Redis cache invalidated.
9. `stock-movement` WebSocket event broadcast.

### 10.2 Transfer

- Source and target locations must exist and differ.
- Source balance decremented, target balance incremented.
- Global `stockLevel` unchanged.
- Transfer captured in `StockMovement` with `targetLocation`.

### 10.3 Order pipeline

```text
AWAITING_ADMIN  →  (Admin approve)  →  AWAITING_MANAGER
                →  (Admin reject)   →  REJECTED

AWAITING_MANAGER  →  (Manager release)  →  RELEASED
                  →  (Admin/Manager reject)  →  REJECTED

RELEASED  →  (Viewer picks)  →  COMPLETED
```

- SLA deadlines set at Admin approval: HIGH = 4 hours, NORMAL = 24 hours.
- Auto-approve: if `quantity ≤ item.autoApproveThreshold`, order skips Admin queue directly to `AWAITING_MANAGER`.
- Manager release atomically increments `reservedQuantity` and creates a `PickTask`.
- Viewer claims task atomically (only the claiming Viewer can advance it).
- Pick completion: stock decremented, reservation released, `PICK_FULFILLMENT` OUT movement recorded, outgoing confirmation manifest generated.

### 10.4 EDI intake and quarantine

- File watcher polls `incoming_orders/` every 5 seconds (`.txt` and `.json`).
- Valid files parsed and persisted as `AWAITING_ADMIN` orders.
- Malformed files (missing fields, bad JSON) moved to `quarantine/` immediately — valid files behind them are never blocked.
- Admin sees quarantine panel with raw payload, exact error, and resolution workflow.
- Re-queue moves file back to `incoming_orders/`; file watcher picks it up within 5 seconds.
- Dismiss marks the log resolved without moving the file (audit record retained).

### 10.5 Inline SKU creation from EDI queue

- When Admin approves an order whose `targetSku` does not exist, backend returns `400`.
- Frontend intercepts this and opens an inline modal pre-filled with SKU and category from the order.
- Admin fills item details; on submit: `POST /api/items` creates the item, then `POST /api/orders/:id/approve` (with `skipSkuCheck = true`) approves the order.
- 400 ms deliberate delay between calls ensures DB write is committed before re-approval.

### 10.6 Low-stock alerts and auto-PO

- Rule: `stockLevel < reorderPoint` (strictly less than).
- On trigger: OPEN alert created, Manager and Admin notified, SMTP attempted if configured, DRAFT PurchaseOrder auto-created if item has a `preferredSupplier`.
- Auto-PO formula: `suggestedQty = max(1, reorderPoint × 2 − stockLevel)`.
- Duplicate suppression: no second OPEN alert while one is already active.
- Auto-resolve: when stock recovers to `≥ reorderPoint` an OPEN alert is closed automatically.

### 10.7 Purchase order goods receipt

- PO status: `DRAFT → SENT → FULFILLED`.
- On FULFILLED: `stockLevel` incremented, location balance updated, `IN` movement (reason `RECEIVING`) created, audit log written, low-stock alert re-evaluated — all in one transaction.
- Optional `receivedQty` parameter; defaults to `suggestedQty`.

### 10.8 Cycle counts

1. Viewer submits physical count for an item.
2. System snapshots `systemCount` and computes `variance = physicalCount − systemCount`.
3. Manager notified via bell and WebSocket.
4. Manager / Admin approves or rejects.
5. Approval with non-zero variance: stock adjusted inside transaction, location balance updated, `CYCLE_COUNT` movement created, low-stock re-evaluated, cache invalidated.
6. Submitting Viewer receives `CYCLE_COUNT` result notification.

### 10.9 RMA returns

- Viewer files return with item, quantity, and reason — no immediate stock impact.
- Manager / Admin resolves:
  - `RESTOCKED`: stock incremented, low-stock re-evaluated.
  - `DAMAGED_SCRAPPED`: loss recorded, no stock change.

### 10.10 Floor incident reporting

- Viewer files incident → Manager receives `INCIDENT_FILED` notification.
- Manager resolves with optional note → specific filing Viewer receives `INCIDENT_RESOLVED` notification.

---

## 11. External Integration Design

### 11.1 Shared-folder interface

```text
server/incoming_orders/
  *.txt  or  *.json   ← external systems drop files here
  archive/            ← approved order files
  rejected/           ← rejected order files
  quarantine/         ← malformed files (retained as audit record)
```

TXT format:
```
ORDERREF: ERP-FILE-1001
CLIENT: ABC Retail
SKU: DEMO-LAPTOP-001
NAME: Demo Laptop
CATEGORY: Electronics
QTY: 2
PRIORITY: HIGH
```

JSON format:
```json
{
  "orderRef": "ERP-JSON-1002",
  "clientName": "ABC Retail",
  "sku": "DEMO-LAPTOP-001",
  "stock": 2,
  "priority": "HIGH"
}
```

### 11.2 REST integration interface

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
- Replaying the same `Idempotency-Key` returns `200` with `replayed: true` and the original order ID.
- Response includes `autoApproved: boolean`.

---

## 12. API Overview

### Authentication and account management

| Method | Endpoint | Roles | Purpose |
|---|---|---|---|
| POST | `/api/auth/register` | Public / Admin | Account creation |
| POST | `/api/auth/login` | Public | JWT creation |
| POST | `/api/auth/forgot-password` | Public | Start password recovery |
| POST | `/api/auth/reset-password` | Public | Consume reset token |
| GET | `/api/auth/pending-users` | Admin | List pending accounts |
| PATCH | `/api/auth/pending-users/:id` | Admin | Approve / reject account |

### Inventory and locations

| Method | Endpoint | Roles | Purpose |
|---|---|---|---|
| GET | `/api/items` | All | Search / filter / page / sort |
| GET | `/api/items/categories` | All | Live category list |
| GET | `/api/items/lookup?code=` | All | Scanner SKU lookup |
| GET | `/api/items/export.csv` | All | Filtered or selected CSV |
| GET | `/api/items/:id/forecast` | Admin, Manager | Demand forecast |
| POST | `/api/items` | Admin, Manager | Create item |
| PUT | `/api/items/:id` | Admin, Manager | Update metadata |
| DELETE | `/api/items/:id` | Admin | Soft delete |
| GET | `/api/locations` | All | List locations |
| POST | `/api/locations` | Admin, Manager | Create location |
| PUT | `/api/locations/:id` | Admin, Manager | Update location |
| DELETE | `/api/locations/:id` | Admin | Delete location |
| GET | `/api/movements` | All | Audit movements |
| POST | `/api/movements` | Admin, Manager | Record movement |

### Order pipeline

| Method | Endpoint | Roles | Purpose |
|---|---|---|---|
| GET | `/api/orders/incoming` | Admin | List AWAITING_ADMIN orders |
| POST | `/api/orders/:id/approve` | Admin | Approve order |
| POST | `/api/orders/:id/reject` | Admin | Reject order |
| GET | `/api/orders/manager-queue` | Manager | List AWAITING_MANAGER orders |
| POST | `/api/orders/:id/release` | Manager | Reserve stock, create pick task |
| GET | `/api/orders/pick-tasks` | Viewer | List active pick tasks |
| POST | `/api/orders/pick-tasks/:id/claim` | Viewer | Claim task atomically |
| PATCH | `/api/orders/pick-tasks/:id` | Viewer | Advance task status |
| GET | `/api/orders/pipeline-status` | Manager, Viewer | Counts only (no order details) |
| GET | `/api/orders/incidents` | All | View incidents |
| POST | `/api/orders/incidents` | Viewer | File incident |
| PATCH | `/api/orders/incidents/:id/resolve` | Admin, Manager | Resolve incident |
| GET | `/api/orders/quarantine` | Admin | List quarantine entries |
| POST | `/api/orders/quarantine/:id/retry` | Admin | Re-queue quarantined file |
| DELETE | `/api/orders/quarantine/:id` | Admin | Dismiss quarantine log |

### Suppliers, POs, RMAs, cycle counts

| Method | Endpoint | Roles | Purpose |
|---|---|---|---|
| GET/POST | `/api/suppliers` | Admin | List / create suppliers |
| PUT/DELETE | `/api/suppliers/:id` | Admin | Update / delete supplier |
| GET | `/api/purchase-orders` | Admin, Manager | List POs |
| POST | `/api/purchase-orders` | Admin, Manager | Create manual PO |
| PATCH | `/api/purchase-orders/:id` | Admin, Manager | Advance PO status |
| GET/POST | `/api/rma` | All / Viewer | List / file RMAs |
| PATCH | `/api/rma/:id/resolve` | Admin, Manager | Resolve RMA |
| GET/POST | `/api/cycle-counts` | All / Viewer | List / submit counts |
| PATCH | `/api/cycle-counts/:id/review` | Admin, Manager | Approve / reject count |

### Notifications, analytics, integration

| Method | Endpoint | Roles | Purpose |
|---|---|---|---|
| GET | `/api/notifications` | All | Last 50 notifications |
| PATCH | `/api/notifications/mark-read` | All | Mark one or all read |
| GET | `/api/analytics` | Admin | KPIs, charts, inventory value |
| GET | `/api/low-stock-alerts` | Admin, Manager | Open alerts |
| POST | `/api/low-stock-alerts/evaluate-all` | Admin, Manager | Force re-evaluate all items |
| GET | `/api/audit-logs` | Admin, Manager | Last 500 audit events |
| POST | `/api/integrations/orders` | Integration key | External order intake |
| POST | `/api/uploads/item-image` | Admin, Manager | Upload item image |
| GET | `/api/health/live` | Public | Liveness probe |
| GET | `/api/health/ready` | Public | Readiness probe |
| GET | `/api/docs` | Public | Swagger UI |
| GET | `/api/openapi.json` | Public | OpenAPI document |
| WS | `/ws?token=<JWT>` | Authenticated | Realtime push channel |

---

## 13. Data Integrity and Security

### Backend validation

- Required fields checked on all endpoints.
- Email format, password minimum length, positive integer quantities enforced.
- `stockLevel` is immutable via item PUT — rejected with `400`.
- Transfer requires different source and target locations.
- Duplicate SKU, order reference, and idempotency key blocked by unique constraints.
- Upload restricted to JPEG / PNG / WEBP / GIF, ≤ 5 MB, UUID-based filename.
- Integration API requires `X-Integration-Key` header and `Idempotency-Key`.

### Concurrency protection

All five transactional write controllers (`OrderController`, `StockMovementController`, `PurchaseOrderController`, `CycleCountController`, `RMAController`) use the same pattern:

1. Acquire row lock via raw `tx.query('SELECT … FOR UPDATE', [id])`.
2. Re-hydrate entity via plain `tx.findOne` (no lock option).

This pattern works around two TypeORM 1.x bugs: (1) combining `lock` with `relations` generates broken SQL; (2) using `lock` on an entity with `@DeleteDateColumn` can generate an invalid `FOR UPDATE` query.

### Security measures

- CORS restricted to `CLIENT_ORIGIN`.
- Helmet sets CSP, HSTS, X-Frame-Options, and other security headers.
- Rate limiting: 2 000 requests per 15-minute window per IP.
- JWT stateless, 8-hour expiry; `Authorization: Bearer <token>` required.
- Global 401 interceptor auto-redirects to `/login` on token expiry.
- bcrypt cost factor 10 (registration) / 12 (password reset).
- Password reset token stored only as SHA-256 hash; never in plaintext.
- Soft delete preserves history; `deletedAt` items excluded automatically.
- UUID-based filenames prevent path traversal.
- DB-level `@Check` constraints enforce non-negative stock and valid status enums.

---

## 14. Frontend Features

### Navigation

All three dashboards use a **fixed left sidebar** — sticky, colour-coded per role, live badge counts on items with pending actions. Active tab highlighted with role-colour background.

| Role | Sidebar tabs |
|---|---|
| Admin | Inventory & Metrics · EDI Approvals · EDI Quarantine · Suppliers & POs · User Approvals · Audit Trail & RMAs · Warehouse Locations · Analytics |
| Manager | Approvals & Releases · Stock Oversight · Stock Movements · Incidents, RMAs & Cycle Counts |
| Viewer | Inventory Directory · Active Pick Queue · Incident Reports · Returns · Cycle Counts |

### Admin dashboard features

- Inventory metrics cards (total items, total value, low-stock count).
- Search / filter / paginate / sort inventory table with multi-select CSV export.
- Item creation, editing, soft-deletion, image upload.
- Warehouse location CRUD (inline edit, delete blocked if balances exist).
- EDI Approvals tab: incoming orders with full-SKU stock badges, approve / reject, inline SKU creation modal.
- EDI Quarantine tab: expandable cards with raw payload, error reason, re-queue / dismiss.
- Suppliers and Purchase Orders management.
- User Approvals tab: pending accounts, approve / reject.
- Audit trail and RMA resolution.
- Analytics dashboard: lazy-loaded KPI cards, velocity chart, throughput chart, stock snapshot chart.
- Low-stock alert panel.

### Manager dashboard features

- AWAITING_MANAGER order queue with SLA countdown and release action.
- Stock Oversight: low-stock panel + inventory table with demand forecast column.
- Stock Movements: log IN / OUT / TRANSFER form with reason codes + full movement audit trail.
- Incidents, RMAs, and Cycle Counts panel with resolution actions.

### Viewer dashboard features

- Read-only inventory directory with SKU scan, QR generation, bin-locator coordinates.
- Pick-list and blind-audit CSV export.
- Active pick queue: Claim → In Progress → Complete workflow.
- Floor incident report submission.
- RMA return filing.
- Cycle count physical count submission.
- Pipeline awareness banners showing orders pending at Admin and Manager tiers.

### Notification bell

- Polls every 15 seconds. Unread badge capped at "9+".
- Optimistic mark-all-read (state updates before API call; reverts on failure; no re-fetch race condition).
- 10 distinct notification types routed by role and / or specific `userId`.

### In-app notification types

| Type | Triggered by |
|---|---|
| `LOW_STOCK` | `evaluateLowStock` fires |
| `ORDER_APPROVED` | Admin approves or auto-approve fires |
| `ORDER_RELEASED` | Manager releases to floor |
| `PO_DRAFTED` | Auto-PO created on low-stock |
| `RMA_RESOLVED` | Manager resolves RMA |
| `INCIDENT_FILED` | Viewer files incident (sent to MANAGER) |
| `INCIDENT_RESOLVED` | Manager resolves incident (sent to filing Viewer) |
| `USER_APPROVAL_REQUIRED` | New registration request (sent to ADMIN) |
| `USER_ACCOUNT_REVIEWED` | Admin reviews registration (sent to applicant) |
| `CYCLE_COUNT` | Viewer submits cycle count (sent to MANAGER) |

### WebSocket push events

| Event | Triggered by |
|---|---|
| `stock-movement` | Any IN / OUT / TRANSFER committed |
| `order-updated` | Order status changes |
| `low-stock-opened` | New low-stock alert created |
| `low-stock-resolved` | Alert auto-resolved |
| `po-drafted` | Auto-PO created |
| `incident-filed` | Viewer files incident |
| `incident-resolved` | Manager resolves incident |
| `cycle-count-submitted` | Viewer submits count |
| `cycle-count-reviewed` | Manager / Admin reviews count |

---

## 15. Testing and Verification

### Automated commands

```powershell
cd fullstack-app/server
npm run build             # TypeScript compilation
npm run test:integration  # Vitest + Supertest integration tests (11/11 pass with TEST_DATABASE_URL set)
npm run seed              # Reproducible demo data
npm run migration:run     # Apply pending schema migrations (production deployments)
npm run migration:show    # Show applied/pending migration status

cd ../client
npm run build             # Vite production bundle
npm run lint              # ESLint (zero warnings / errors)
```

### Latest verification status (September 2026)

- Backend TypeScript build: ✅ passed (`npx tsc --noEmit` — zero errors).
- Frontend TypeScript build: ✅ passed (`npx tsc --noEmit` — zero errors).
- Client ESLint: ✅ passed — zero errors, zero warnings.
- Integration test suite: ✅ **11/11 pass** — credentials updated; `TEST_DATABASE_URL` and `INTEGRATION_API_KEY` configured in `server/.env`.
- TypeORM migrations: ✅ baseline `InitialSchema` migration registered — `migration:show` confirms `[X] InitialSchema1788594802836`.
- Seed credentials corrected across all files (see Section 15d below).
- Three backend defects corrected after endpoint health review (see Section 15b).
- Four engineering improvements in Session 2 (see Section 15c).

### Recommended live evidence

1. Admin, Manager, and Viewer login (three separate browser tabs using `sessionStorage` isolation).
2. Admin provisioning Manager and Viewer accounts from User Approvals tab.
3. Item creation with SKU, category, reorder point, unit cost, aisle / rack / bin, image upload.
4. Search / filter / pagination / sort / CSV export.
5. IN, OUT, and TRANSFER movements with reason codes.
6. Low-stock alert appearing automatically after an OUT movement below reorder point.
7. Auto-drafted Purchase Order appearing in Suppliers & POs tab.
8. External order file dropped into `incoming_orders/` appearing in Admin EDI queue within 5 seconds.
9. Admin approval and Manager release with SLA countdown.
10. Viewer claiming and completing pick task; stock decremented in inventory.
11. Quarantine entry from a malformed file; re-queue and recovery.
12. Inline SKU creation modal triggered by an order with an unknown SKU.
13. Cycle count submitted by Viewer, approved by Manager, variance reconciled.
14. RMA filed and resolved as RESTOCKED; stock incremented.
15. Floor incident filed and resolved; targeted notification delivered to Viewer.
16. Analytics dashboard KPI cards, charts, and Refresh button.
17. Demand forecast panel on item detail expand.
18. Viewer 403 response on an Admin endpoint (e.g. `GET /api/orders/incoming`).
19. Swagger UI at `http://localhost:4000/api/docs` and health endpoints.
20. Password reset complete flow (forgot → token → reset → login).
21. WebSocket event triggering dashboard refresh across two open sessions.

---

## 16. Local Setup and Reproducibility

### Prerequisites

- Node.js ≥ 18
- PostgreSQL running with `aims_db` database created
- Redis optional
- Optional SMTP server (`npx maildev` for local testing — no Docker required)

### Environment

Copy `fullstack-app/.env.example` to `fullstack-app/server/.env` and set:

```env
PORT=4000
DATABASE_URL=postgres://postgres:password@127.0.0.1:5432/aims_db
JWT_SECRET=replace_with_a_long_random_secret
CLIENT_ORIGIN=http://localhost:5173
UPLOAD_DIR=./uploads
INTEGRATION_API_KEY=replace_with_a_long_external_system_key
ALERT_EMAILS=admin@aims.com,manager@aims.com
SMTP_HOST=localhost
SMTP_PORT=1025
REDIS_URL=redis://127.0.0.1:6379
```

### Run

```powershell
cd fullstack-app/server
npm install
npm run seed
npm run dev

# In a separate terminal:
cd fullstack-app/client
npm install
npm run dev
```

Open `http://localhost:5173`.

### Seed credentials

The seed creates `admin@aims.com`, `manager@aims.com`, and `viewer@aims.com`.
Set `AIMS_ADMIN_PASSWORD`, `AIMS_MANAGER_PASSWORD`, and `AIMS_VIEWER_PASSWORD`
in `server/.env` before running the seed. Use unique, strong passwords and do
not commit the environment file.

The seed creates two warehouse locations, seven inventory items (three pre-seeded below reorder point with OPEN alerts and DRAFT POs), and ten pre-built order files in `server/incoming_orders/`.

---

## 17. Limitations and Known Constraints

1. TypeORM `synchronize: true` (local dev only) — production uses `migration:run` via the new migration infrastructure.
2. No server-side token revocation — JWT expiry is the only invalidation mechanism.
3. `sessionStorage` means login does not persist across browser restarts (by design for the course demo).
4. Reset token is returned in the response body in non-production (`NODE_ENV !== production`).
5. Single shared `INTEGRATION_API_KEY` — production should use per-client rotated credentials or HMAC / OAuth2.
6. File ingestion is synchronous on the main Node.js process — a dedicated worker / queue is appropriate at scale.
7. Image uploads stored on local disk — object storage is required for any multi-instance deployment.
8. Rate limiting is IP-based only — per-identity rate limiting on sensitive endpoints is a production improvement.
9. TypeORM 1.x lock + soft-delete bugs require a raw SQL workaround on all five transactional controllers.
10. Analytics data freshness relies on manual Refresh — a scheduled background job would improve accuracy.

---
## 18. Future Work — Cloud-Native Architecture

The following production enhancements are planned as the next phase of development after the course submission. Each maps directly to an industry-standard cloud pattern and aligns with Google Cloud Professional Data Engineer principles.

### 18.1 Containerization — Docker and Docker Compose

**Concept:** Package the frontend (served via Nginx), backend, PostgreSQL, and Redis into immutable containers for environment parity between development, CI, and production.

**Implementation:**
- `Dockerfile` for the Express server (multi-stage: build TypeScript → minimal runtime image).
- `Dockerfile` for the React client (build with Vite → serve with Nginx).
- `docker-compose.yml` orchestrating all four services with health checks, named volumes for PostgreSQL data, and environment variable injection.

**Why it matters:** Eliminates "works on my machine" issues. Every MAANG team ships containers. Enables deployment to any cloud platform without reconfiguration.

### 18.2 CI/CD Pipeline — GitHub Actions

**Concept:** Automate build, lint, test, and (optionally) deploy on every push to `main`.

**Implementation:**
- Workflow: install → TypeScript build → ESLint → Vitest integration tests (with a PostgreSQL service container) → Docker build.
- Optional deployment step to Railway, Render, or Google Cloud Run on successful build.
- Badge on README showing pipeline status.

**Why it matters:** Demonstrates engineering discipline beyond local development. Prevents regressions from reaching the main branch.

### 18.3 Cloud Deployment — Live Public URL

**Concept:** Deploy AIMS to a managed cloud platform so it is accessible at a public URL rather than only locally.

**Options (in order of effort):**
- **Railway / Render** — free tier, managed PostgreSQL included, zero infrastructure configuration.
- **Google Cloud Run** — serverless containers, scales to zero, integrates with Cloud SQL and Secret Manager. Aligns with Google Cloud certification background.
- **AWS ECS + RDS** — Elastic Container Service with managed PostgreSQL (RDS). Standard enterprise choice.

**Why it matters:** A live URL on the README is significantly more compelling than local setup instructions during a job interview or portfolio review.

### 18.4 Object Storage for EDI Files and Uploads — AWS S3 / Google Cloud Storage

**Concept:** Replace the local `incoming_orders/` shared folder and `uploads/` directory with managed cloud object storage.

**Implementation:**
- Map `incoming_orders/` to a GCS or S3 bucket.
- Replace `fs.watch` with **GCS Object Notifications** or **S3 Event Notifications** (via SNS/SQS or EventArc) — eliminates the 5-second polling loop entirely.
- Store item images in an S3 / GCS bucket with signed URLs for time-limited access.
- Apply **Object Lifecycle Policies** to auto-archive or delete old quarantine files after a retention period.

**Why it matters:** Production cloud architectures never write to local disk on application servers (which are ephemeral in containerized deployments). This is the standard enterprise EDI ingestion pattern.

### 18.5 Managed Database with High Availability — Cloud SQL / AWS RDS

**Concept:** Migrate from a local PostgreSQL instance to a fully managed relational database service.

**Implementation:**
- **Google Cloud SQL** (PostgreSQL) or **AWS RDS** (PostgreSQL).
- Enable automated daily backups and point-in-time recovery.
- Add a **read replica** for the analytics and audit-log queries to offload reporting from the primary instance.
- Enable **multi-AZ** high availability for automatic failover.

**Why it matters:** Managed databases provide automated backups, security patching, connection pooling via PgBouncer, and HA that would take weeks to configure manually.

### 18.6 Asynchronous Queuing — Google Cloud Pub/Sub / AWS SQS

**Concept:** Move heavy or latency-sensitive workloads (email alerts, EDI file processing, CSV generation) off the main Express request thread onto a message queue.

**Implementation:**
- Publish a `low-stock-alert` event to a Pub/Sub topic or SQS queue when `evaluateLowStock` fires.
- A **Cloud Function** (GCP) or **Lambda** (AWS) subscribes to the topic and sends the SMTP email asynchronously — the main API response is not blocked.
- Move EDI file parsing to a queue-triggered function: the file drop event (from GCS/S3) triggers a function that validates, parses, and calls `POST /api/integrations/orders` on the main API.

**Why it matters:** Decouples I/O-bound operations from the request cycle. Standard pattern in high-throughput order management systems.

### 18.7 Serverless File Processing — Cloud Functions / AWS Lambda

**Concept:** Replace the always-on `fs.watch` loop with event-driven serverless functions triggered by object storage events.

**Implementation:**
- GCS Trigger or S3 Event Notification fires a Cloud Function / Lambda on new file upload.
- Function validates the file, extracts order fields, and calls the AIMS integration API with `X-Integration-Key`.
- Failed validations publish to a dead-letter Pub/Sub topic or SQS DLQ (replacing the local quarantine folder).

**Why it matters:** Serverless eliminates idle compute cost, scales automatically with file volume, and provides built-in retry and dead-letter queue semantics.

### 18.8 API Gateway

**Concept:** Place a managed API Gateway in front of the Express backend for edge-level concerns.

**Implementation:**
- **Google Cloud API Gateway** or **AWS API Gateway** handles SSL termination, request routing, and edge-level rate limiting.
- API key validation for the `POST /api/integrations/orders` endpoint moved to the gateway — the backend never sees an invalid key.
- Gateway enforces per-consumer quotas (different rate limits for different ERP clients).
- Request / response logging at the gateway layer feeds into Cloud Logging / CloudWatch.

**Why it matters:** Standard enterprise pattern for exposing backend services. Separates infrastructure concerns (TLS, throttling, API versioning) from application logic.

### 18.9 Secret Management — Google Secret Manager / AWS Secrets Manager

**Concept:** Replace `.env` files with a centralized, auditable, access-controlled secret store.

**Implementation:**
- Store `JWT_SECRET`, `DATABASE_URL`, `INTEGRATION_API_KEY`, and SMTP credentials in Secret Manager.
- Application fetches secrets at startup using the Cloud SDK — no plaintext credentials in environment files or container images.
- Secret rotation (e.g. database password rotation) is automated with zero application downtime.
- All secret access is logged and auditable.

**Why it matters:** `.env` files are a security risk in shared environments. Secret Manager is the production standard for credential management on GCP and AWS.

### 18.10 Structured Logging and Observability

**Concept:** Replace `console.log` with a production-grade logging and observability stack.

**Implementation:**
- **Winston** or **Pino** for structured JSON logs with log levels (`info`, `warn`, `error`) and correlation IDs.
- Logs shipped to **Google Cloud Logging** or **AWS CloudWatch Logs**.
- **Cloud Monitoring** / **CloudWatch** metrics: request latency, error rate, database connection pool usage, queue depth.
- **Cloud Trace** / **AWS X-Ray** for distributed tracing across API, database, and queue calls.

**Why it matters:** Observability is a first-class engineering concern. Without structured logs and metrics, diagnosing production incidents is guesswork.

### 18.11 Kubernetes Deployment — GKE / EKS

**Concept:** Deploy the containerized stack to a managed Kubernetes cluster for auto-scaling and self-healing.

**Implementation:**
- `k8s/deployment.yaml` for the Express server with `livenessProbe` (`/api/health/live`) and `readinessProbe` (`/api/health/ready`) — both already implemented in AIMS.
- `HorizontalPodAutoscaler` to scale Express pods during high order volume (e.g. flash sales).
- Nginx Ingress Controller for routing and TLS termination.
- ConfigMap for non-sensitive environment variables; Kubernetes Secrets (backed by Secret Manager) for credentials.

**Why it matters:** Kubernetes is the industry standard for running containerized workloads at scale. The health endpoints already in AIMS are designed precisely for this integration.

---

## 19. Conclusion

AIMS satisfies all core ADL project requirements and goes substantially beyond them through production-grade engineering decisions:

- Full-stack TypeScript separation between React 18 and Express 5.
- PostgreSQL and TypeORM programmatic relational modelling across 15+ entities.
- JWT authentication and server-side RBAC across 60+ REST endpoints.
- Three role-specific dashboards with fixed sidebar navigation and live badge counts.
- Meaningful `Item` entity with ownership, category, coordinates, media, forecasting, and cost.
- Validated and transactional inventory operations with pessimistic locking and TypeORM bug workarounds.
- Three-tier order pipeline with auto-approve, SLA deadlines, and inline SKU creation.
- EDI intake via file drop and REST API with quarantine dead-letter queue and idempotency.
- Full operational feature set: RMA, cycle counts, incidents, low-stock alerts, auto-PO, demand forecasting, analytics.
- WebSocket push events, in-app notifications, Redis caching, SMTP alerts, Swagger docs, health probes, graceful shutdown, and automated tests.

The project demonstrates not only the required technologies but also the reasoning needed to protect business state, enforce role responsibilities, integrate external systems, handle concurrency safely, and make the application explainable during a technical interview.

**Submission references:**

- `fullstack-app/README.md` — setup, architecture, and feature documentation.
- `fullstack-app/server/incoming_orders/` — ten pre-built demo order files.
- `http://localhost:4000/api/docs` — interactive Swagger UI (when running locally).
