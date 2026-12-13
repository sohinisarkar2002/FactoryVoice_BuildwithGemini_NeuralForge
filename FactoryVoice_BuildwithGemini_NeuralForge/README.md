# FactoryVoice

**Voice-first warehouse incident reporting and defective-item returns inside AIMS.** An operator can report a MACHINE,
SKU, warehouse LOCATION, or OTHER issue, or request a return for any verified SKU, in English, Hindi, or Bengali.
Gemini Live reads the proposal back and submits it only after explicit confirmation.

Built for the *Build with Google Gemini* hackathon (team NeuralForge).

> **AIMS integration mode is available.** With `CMMS_MODE=aims`, FactoryVoice uses the signed-in AIMS operator's JWT
> and reports MACHINE, SKU, LOCATION, and OTHER incidents through AIMS' authenticated incident API, and defective-item
> returns through AIMS' return-request API. `CMMS_MODE=mock` remains available for the standalone synthetic demo.
> FactoryVoice reports incidents; it is **not a safety system** and never controls machinery.

---

## Contents

1. [The problem](#the-problem)
2. [What it does](#what-it-does)
3. [How a report flows](#how-a-report-flows)
4. [Architecture](#architecture)
5. [Safety and transaction design](#safety-and-transaction-design)
6. [Quick start](#quick-start)
7. [Configuration](#configuration)
8. [Using the dashboard](#using-the-dashboard)
9. [Demo scenarios](#demo-scenarios)
10. [Agent tools](#agent-tools)
11. [Mock CMMS API](#mock-cmms-api)
12. [Data model](#data-model)
13. [Testing](#testing)
14. [Security and privacy](#security-and-privacy)
15. [Measuring value](#measuring-value)
16. [Known limitations](#known-limitations)
17. [Path to production](#path-to-production)
18. [Repository layout](#repository-layout)
19. [Credits](#credits)

---

## The problem

On a shop floor, a machine fault usually starts as a spoken sentence: "M-12 is overheating and making a strange noise."
Turning that into a maintenance ticket is slow and error-prone:

- The operator has to stop work, find a terminal or a supervisor, and key the report in by hand.
- Machine IDs get misheard or mistyped, so tickets land on the wrong asset.
- Several people report the same fault, and planners end up with duplicate tickets.
- Reports arrive in the operator's own language, mixed with English technical terms, over machine noise.
- Retries and double submissions create extra tickets, and nobody can tell afterwards who approved what.

FactoryVoice takes the spoken report and carries it through to a committed, auditable work order, with a human involved
only where judgement or approval is needed.

## What it does

| Capability | How it is delivered |
|---|---|
| Real-time voice in and out | Gemini Live API native audio, streamed over a WebSocket |
| Interruptions and corrections | The operator can barge in or correct themselves. The proposal is rebuilt from the latest version |
| Bengali, Hindi, English, code-switched speech | Native-audio model plus a prompt tuned for Hinglish and Banglish |
| Tool and API calling | Declared tools call a CMMS REST API through an adapter |
| Multi-step orchestration | verify, check duplicates, propose, read back, confirm, create, approve, undo |
| Exception handling | Unknown ID, unclear audio, duplicate ticket, decommissioned machine, CMMS outage, declined or corrected proposal |
| Human in the loop | Supervisor approval for URGENT tickets and CRITICAL machines. A handoff tool for everything else. The agent can never approve |
| Transaction safety | Spoken read-back, signed confirmation token, idempotency key, atomic transaction, undo |
| Workflow visibility | Dashboard with state stepper, action timeline, per-tool and end-to-end latency, live CMMS view, audit trail |
| Resume after a pause | Say "Hello" while the microphone and live connection remain active; Gemini continues with the current context and does not send unsolicited reminders |
| Multimodal camera & video stream | Real-time video frames and attached photos inspected for asset tags and visual surface defect classification |
| Incident classification and summary | The dashboard shows pending and submitted incident fields plus the deterministic `aiSummary` preview sent to AIMS |
| Incident analytics | An AIMS incident dashboard panel displays read-only monthly counts, repeated assets, status age, reported fault categories, and operator-selected language |
| Enterprise Grounding (Vertex AI Search) | Grounded retrieval across enterprise data stores, SOPs, and manuals with citations and fallback local semantic ranking |
| Cross-lingual Semantic Deduplication | Multi-lingual vector concept similarity catches duplicate incidents across Hindi, Bengali, Hinglish, and English |
| Autonomous Diagnostic Triage | Infers failure modes (bearing fatigue, hydraulic leak, thermal runaway), required technician skills, and downtime |
| OSHA / LOTO Safety Protocol Agent | Enforces Lockout/Tagout isolation protocols, PPE gear requirements, and evacuation perimeter safety |
| Spare Parts Allocation Agent | Automatically queries compatible spare part inventory (bearings, belts, seals, fuses) and soft-reserves units |
| Smart Dispatch & SLA Routing | Routes tickets to specialized technicians (Electrical, Hydraulics, Automation, Millwright) with response SLA windows |
| Proposal Compliance Reflection | Autonomous self-reflection verifying ticket completeness and safety alignment prior to confirmation |
| Noise handling | Browser echo cancellation, noise suppression and auto-gain, a built-in factory-noise generator for testing, repeat-on-doubt behaviour and a text fallback |

In AIMS mode, AIMS's existing incident and return APIs and PostgreSQL database are the system of record. Warehouse location incidents use a free-text aisle/rack/bin target, including locations not registered in AIMS. The EDI file drop handles purchase orders, not maintenance work orders. The academic procedure corpus is a local, shared demo resource with no per-user access control; do not add confidential site documents to it.

## Alignment with the problem statement and challenge

| Challenge capability | Current implementation and validation |
|---|---|
| Native, natural voice interaction | Gemini Live streams audio over a WebSocket; the team reports completing manual live voice tests. The UI shows approximate per-turn latency, rolling p50/p95, and the share of the last 30 replies under one second; it does not guarantee sub-second response. |
| Indic languages and code-switching | English, Hindi, Bengali, Hinglish and Banglish are supported. AIMS analytics can aggregate incidents by operator-selected language. Manual testing has been completed by the team; per-language accuracy scores are not yet recorded here. |
| Tool calling and multi-step actions | The agent verifies a target, checks for duplicates, prepares and reads back a proposal, then creates it through the mock CMMS or authenticated AIMS adapter after confirmation. |
| Exceptions and human judgment | Unknown targets, duplicates, unclear input, backend failures, urgent work and approval/handoff paths are handled without the model approving its own actions. |
| Transaction safety and correction | Explicit confirmation, exact-payload signing, idempotency, rejection/correction and undo are implemented and covered by automated workflow tests. |
| Workflow visibility | The dashboard exposes workflow steps, action history, returned status/IDs, incident classification, the AIMS summary preview, aggregate history analytics and approximate latency. |
| Acoustic resilience | Browser audio processing, a synthetic noise control, repeat-on-doubt behavior and text input are available. Team voice testing is complete, but repeatable noise/accuracy benchmarks are not published. |
| Commercial viability | The project identifies automation, time, error, latency and cost-per-transaction measures. Baselines, measured ROI and unit economics remain to be collected. |

### Readiness snapshot

- **Core prototype:** The voice-to-confirmed-action workflow, mock CMMS, authenticated AIMS adapter, exception paths, and human approval/handoff flows are implemented.
- **Automated validation:** The latest full suite (13 Dec 2026, commit `283bca7` plus uncommitted changes) completed with 260 passing tests: 170 pre-existing plus 84 in `tests/test_evidence.py` and `tests/test_enterprise_agent.py`. See `../DEMO_EVIDENCE.md`. This validates workflow and adapter behavior, not live model accuracy.
- **Voice flows:** Three confirm-before-write flows share one gateway: incident reports, defective-item returns, and blind cycle counts (`?flow=incident|return|count`). The count flow never reads the system stock aloud.
- **Manual voice validation:** The team reports testing multilingual/code-switched input, unclear/noisy input, and spoken corrections or interruptions. A repeatable test log and quantitative results are not included in this repository.
- **AIMS dashboard:** Proposal classification/summary and read-only incident-history analytics are visible in the signed-in AIMS incident workflow. A live AIMS browser session was not validated as part of this test run.
- **Business case and production readiness:** ROI/unit economics, objective acoustic/latency benchmarks, production deployment, and environment-specific Cloud SQL behavior remain to be evidenced or verified.

## How a report flows

```mermaid
sequenceDiagram
  autonumber
  actor Op as Operator
  participant App as Voice app
  participant G as Gemini Live
  participant WF as Workflow gateway
  participant C as Mock CMMS
  actor Sup as Supervisor

  Op->>G: "M-12 mein overheating ho rahi hai"
  G->>WF: lookup_machine("M-12")
  WF->>C: GET /machines/M-12
  C-->>G: VERIFIED (CNC Lathe 12, Machining Bay 1)
  G->>WF: check_open_work_orders(M-12, OVERHEATING)
  WF->>C: POST /work-orders/search
  C-->>G: NO_MATCH
  G->>WF: propose_work_order(...)
  WF->>C: POST /work-orders/prepare
  C-->>G: PREPARED + read-back text + signed token
  G-->>Op: spoken read-back, asks yes or no
  Op->>G: "haan kar do"
  G->>WF: confirm_and_create_work_order
  WF->>WF: new operator utterance after read-back? clear yes?
  WF->>C: POST /work-orders (Idempotency-Key, token)
  C-->>G: CREATED WO-00043
  G-->>Op: "Work order WO-00043 is created"
  Note over C,Sup: URGENT or CRITICAL tickets stop at PENDING_APPROVAL
  Sup->>C: Approve or Reject in the CMMS panel
```

## Architecture

```mermaid
flowchart LR
  Op[Operator mic or text] -->|WebSocket, PCM audio| App[Voice app<br/>plain-js-python-sdk-demo-app-main/main.py<br/>port 8000]
  App <-->|Gemini Live, tool calls| G[Gemini Live API<br/>Vertex AI]
  App --> WF[WorkflowSession<br/>backend/workflow.py]
  WF --> AD[CmmsAdapter<br/>backend/cmms_adapter.py]
  AD -->|REST, Idempotency-Key| CM[Mock CMMS API<br/>backend/cmms_api.py<br/>port 8100]
  CM --> DB[(SQLite<br/>database/factory.db)]
  Dash[Dashboard] -->|poll, supervisor decisions| CM
  App -->|state, tool calls, latency| Dash
```

| Component | Responsibility |
|---|---|
| Operator interface | Browser microphone, text fallback, live transcript, workflow state |
| Gemini Live session | Understands speech, asks clarifying questions, speaks the read-back, requests tools |
| Workflow gateway (`workflow.py`) | Validates every tool call and enforces ordering and confirmation rules in code |
| CMMS adapter (`cmms_adapter.py`) | A stable interface: in-process for tests, REST for the running app |
| Mock CMMS (`cmms_api.py`, `cmms_service.py`) | Machine registry, ticket store, policy rules, idempotent creation |
| Persistence and audit | SQLite tables for machines, work orders, idempotency keys and audit events |
| Dashboard | Shows verified facts, the pending proposal, results, supervisor actions and the audit trail |

The voice app never touches the database. It talks to the CMMS only through the adapter, which is what makes the CMMS
replaceable and testable without Gemini.

## Safety and transaction design

The model is treated as an untrusted caller. These rules are enforced in code, so they hold even if the model
misbehaves or mishears:

1. **Machine facts come from the backend.** A machine ID can only be used after the CMMS returned `VERIFIED` in the
   current session. IDs are normalised for case and whitespace only. Prefixes and digits are never guessed.
2. **Duplicate check before proposal.** The workflow refuses to build a proposal until open tickets for that machine
   were checked. A similar open ticket blocks creation until the operator says the problem is different. The CMMS
   repeats the check at create time as a last line of defence.
3. **Confirmation gate.** The model cannot confirm in the same turn as the read-back. A fresh operator utterance must
   classify as a clear yes in English, Hindi or Bengali, in native script or Roman script. Silence, noise or "hmm" is
   not a yes. Any hint of "no" or "wait" wins and fails safe. The on-screen Confirm button is the alternative.
4. **Signed, exact-payload confirmation.** `prepare` returns an HMAC token bound to the exact payload. Creating a ticket
   with a changed payload or a missing token is refused.
5. **Idempotent create.** Each confirmed payload gets a stable idempotency key, backed by unique constraints in the
   database and an atomic transaction. Retries, double clicks and concurrent submits return the same work order.
6. **Policy, not the model, sets priority and approval.** Priority, approval requirements and ticket state come from
   rules in [`backend/policy.py`](backend/policy.py).
7. **No false success.** The ticket ID the agent speaks comes only from the CMMS response. Any failure becomes an
   explicit error, with no partial write.
8. **Undo and audit.** The operator can cancel the ticket created in the session. Every step is written to the audit
   trail.

## Quick start

### Prerequisites

- Python 3.12
- A Google Cloud project with the Vertex AI API enabled, and the Google Cloud CLI
- A browser with microphone access (Chrome recommended)

### Run FactoryVoice in AIMS mode

```powershell
pip install -r gemini-api\requirements.txt
gcloud auth application-default login

# Copy gemini-api\.env.example to gemini-api\.env and configure AIMS/Vertex AI values first.
cd gemini-api
python main.py
```

Start the AIMS API and Vite client as well, and set `VITE_FACTORYVOICE_URL` in the AIMS client environment. Open the
Incident Reports tab in the signed-in AIMS Viewer and launch FactoryVoice there; direct standalone access has no AIMS
JWT and cannot create incidents.

## Configuration

The AIMS-connected browser app is `gemini-api`. Copy [`gemini-api/.env.example`](gemini-api/.env.example) to
`gemini-api/.env` and set its AIMS and Gemini values. The standalone mock demo has separate settings.

| Variable | Default | Purpose |
|---|---|---|
| `CMMS_MODE` | `aims` | `aims` uses the AIMS API; `mock` runs the synthetic demo |
| `AIMS_BASE_URL` | none, required in AIMS mode | Base URL of the AIMS API |
| `AIMS_PARENT_ORIGIN` | `http://localhost:5173` | Exact origin of the AIMS Viewer app; used for the authenticated iframe handoff |
| `FACTORYVOICE_ORIGIN` | `http://localhost:8000` | Exact origin serving the FactoryVoice page and WebSocket |
| `FACTORYVOICE_CONFIRMATION_SECRET` | none, required in AIMS mode | Private signing secret for proposals; do not commit it |
| `PROJECT_ID` | none, required | Google Cloud project ID for Vertex AI |
| `LOCATION` | `us-central1` | Vertex AI region. Keep it aligned with the model's supported region |
| `MODEL` | `gemini-live-2.5-flash-native-audio` | Gemini Live model. Change it only after testing |
| `PORT` | `8000` | Voice app port |

## AIMS integration

1. Apply the AIMS server migration with `npm run migration:run` from
   `Automated_INV_Mgmt_System/fullstack-app/server` after setting its `DATABASE_URL`.
2. Set `VITE_FACTORYVOICE_URL=http://localhost:8000` in the AIMS client environment and configure
   `gemini-api/.env` with `CMMS_MODE=aims`, the AIMS API URL, the exact AIMS and FactoryVoice origins, a private
   confirmation secret, and the required Vertex AI credentials.
3. Start the AIMS API, AIMS client, and FactoryVoice app. Open FactoryVoice from the Viewer Dashboard's Incident
   Reports tab; its JWT is sent to the embedded page via origin-checked `postMessage` and held in memory only.
4. Choose English, Hindi, or Bengali. FactoryVoice searches relevant open AIMS incidents, prepares a read-back, and
   sends a create request only after a fresh explicit voice confirmation or the on-screen Confirm action.

Manual reports and confirmed voice reports use `/api/orders/incidents`; duplicate checks use the authenticated open
incident endpoint and include incidents from other reporters. In the Viewer Returns tab, manual entry and a separate
FactoryVoice return flow both create manager-inspectable requests through `/api/rma`; the voice flow verifies any exact
SKU, reads back quantity and reason, and uses an idempotency key. AIMS remains the only incident and return database.

## Using the dashboard

- **Voice panel.** Start Mic, a live input meter, and **Factory noise**. The noise button plays synthetic machine-shop
  noise through the speakers so you can test with it. Use speakers, not headphones.
- **Conversation.** A live transcript and a text input, used when speech is not practical.
- **Workflow state.** A five-step stepper (Report, Machine verified, Duplicate check, Read-back and confirm, Work
  order) and a banner that says whether anything has been written.
- **Verified facts and proposal.** What the CMMS confirmed, any duplicate warning, the pending ticket with **Confirm**
  and **Reject** buttons, the incident classification and exact summary preview sent to AIMS, the committed ticket ID,
  and any human handoff.
- **AIMS incident history summary.** In incident mode, **Refresh summary** loads read-only aggregate counts by
  selected operator language, incident type and status, as well as fault categories, recurring assets, open age and
  recent monthly counts. It does not display reporter names or incident descriptions.
- **Agent actions.** A timeline of every tool call with status and duration, interruptions, human-involved steps, and
  approximate end-to-end reply latency. The latency badge summarizes rolling p50/p95 and the share of the last 30
  replies under one second. Expand "raw" on a row to see the exact arguments and result.
- **Mock CMMS live view.** Counters, work orders with supervisor **Approve** and **Reject**, the audit trail, and
  **Reset demo data**.

## Demo scenarios

| # | Say (or type) | Expected result |
|---|---|---|
| 1 | "M-12 mein overheating ho rahi hai aur awaaz bhi ajeeb hai" then "haan kar do" | M-12 verified, no duplicate, read-back, `WO-00043` created with priority HIGH |
| 2 | During the read-back: "nahi nahi, machine band hai" | The interruption is logged, the proposal is rebuilt as STOPPED, nothing was written early |
| 3 | "M-99 par problem hai" | NOT_FOUND. The agent asks you to repeat the ID and does not guess |
| 4 | "M-101 e noise hochhe" (Bengali) | The existing `WO-00042` is surfaced and no duplicate is created |
| 5 | "M-105 mein dhuan nikal raha hai" | Safety escalation. Any ticket goes to `PENDING_APPROVAL` until a supervisor approves it |
| 6 | Turn on Factory noise and repeat scenario 1 | The agent asks for repetition rather than guessing |
| 7 | "Undo, galti ho gayi" | The ticket becomes `CANCELLED` |
| 8 | Press Confirm instead of speaking | Same result as a spoken yes |

Seed data: machines M-12, M-101 to M-105 (M-105 is CRITICAL) and M-106 (decommissioned), plus three existing tickets,
`WO-00040` to `WO-00042`. The next new ticket is `WO-00043`. **Reset demo data** restores this state.

## Agent tools

Gemini can act only through these tools, declared in [`backend/workflow.py`](backend/workflow.py).

| Tool | Purpose | Enforced precondition |
|---|---|---|
| `lookup_machine` | Verify an ID against the registry | None |
| `check_open_work_orders` | Find open tickets that may duplicate the fault | Machine verified |
| `propose_work_order` | Build the ticket and the read-back text. Writes nothing | Machine verified, duplicate check done, no unresolved duplicate |
| `confirm_and_create_work_order` | Create the ticket the operator confirmed | A new operator utterance after the read-back that is a clear yes, or the on-screen button |
| `undo_last_work_order` | Cancel the ticket created in this session | A ticket exists and is still OPEN or PENDING_APPROVAL |
| `get_work_order_status` | Read a ticket's current state | None |
| `request_human_handoff` | Escalate to a supervisor or planner | None |
| `diagnose_root_cause` | Multi-variable root-cause analysis, failure mode inference, and estimated downtime | Machine ID and symptoms |
| `evaluate_safety_protocol` | OSHA / LOTO safety rules, required PPE, evacuation radius, emergency escalation | Symptoms |
| `lookup_spare_parts` | Search spare parts catalog by machine compatibility, SKU, or category | None |
| `reserve_spare_parts` | Soft-reserve replacement components from warehouse inventory for a work order | Valid SKU |
| `recommend_dispatch` | Assign technician specialty (Electrical, Mechanical, Hydraulics, Automation) and SLA window | Machine ID |
| `verify_proposal_compliance` | Autonomous reflection checking proposal completeness and safety rules before confirmation | Proposal prepared |

## Mock CMMS API

Served by [`backend/cmms_api.py`](backend/cmms_api.py). Interactive docs at `/docs`.

| Method and path | Purpose |
|---|---|
| `GET /health` | Liveness, with a flag that it is a mock on synthetic data |
| `GET /machines`, `GET /machines/{id}` | Registry listing and verification. 404 if not found |
| `POST /work-orders/search` | Open tickets on a machine that look like a given fault |
| `POST /work-orders/prepare` | Validate and normalise a ticket without writing it. Returns priority, approval need and a signed token |
| `POST /work-orders` | Create. Requires the `Idempotency-Key` header and the confirmation token |
| `GET /work-orders`, `GET /work-orders/{ref}` | List and read tickets |
| `POST /work-orders/{ref}/decision` | Supervisor approve or reject |
| `POST /work-orders/{ref}/cancel` | Cancel an OPEN or PENDING_APPROVAL ticket |
| `GET /audit-events`, `POST /audit-events` | Read and append audit events |
| `GET /metrics` | Counters used by the dashboard |
| `POST /admin/reset` | Re-seed the synthetic data (demo only) |

Domain outcomes use HTTP codes: `201` created, `200` replay of an earlier create, `403` invalid confirmation, `404`
not found, `409` duplicate or idempotency conflict, `422` validation error.

## Data model

SQLite, created by [`database/init_db.py`](database/init_db.py).

```mermaid
erDiagram
  machines ||--o{ work_orders : has
  work_orders ||--o| idempotency_keys : "created by"
  work_orders ||--o{ work_order_notes : has
  work_orders ||--o{ audit_events : "logged in (by id)"
```

| Table | Purpose |
|---|---|
| `machines` | Asset registry: ID, name, department, location, status, criticality |
| `work_orders` | Tickets: description, categories, state, priority, approval fields, language, source request ID |
| `idempotency_keys` | Maps a confirmed create request to the one ticket it produced, with a payload hash |
| `audit_events` | Trace of lookups, checks, confirmations, creations, approvals and handoffs |
| `work_order_notes` | Reserved for future use. Nothing writes to it yet |

Key guards: `source_request_id` is unique, the idempotency key is a primary key, and `state`, `priority`, machine
`status` and `criticality` are check-constrained. `audit_events` deliberately has no foreign keys, so it can record
lookups of IDs that do not exist.

## Testing

```powershell
python -m pytest -q
```

260 automated tests, with no network or Gemini credentials needed. Latest verified run (13 Dec 2026): **260 passed**. If `pytest` cannot import the package, run `python -m pytest FactoryVoice_BuildwithGemini_NeuralForge/tests -q` from the repository root.

| Area | What is verified |
|---|---|
| Machine ID verification | Case and whitespace, unknown ID, wrong prefix, missing digits, never guessed |
| Duplicate detection | Open, closed, and similar-but-different tickets |
| Confirmation gate | Same-turn confirm blocked, noise is not a yes, declines and corrections never create, English, Hindi and Bengali replies |
| Idempotency | Replay, key reused with a different payload, 8 concurrent submits create one ticket, retry after a lost response |
| Payload integrity | Missing, invalid or mismatched confirmation token refused |
| Human steps | Approval flow, no double decision, undo rules, handoff logging |
| Failure handling | Injected database failure gives no partial write and no false success. CMMS down never reports success |
| REST layer | Status codes, header requirements, adapter behaviour including an unreachable server |
| AIMS and extensions | Authenticated adapter behavior, location incidents, return requests, blind cycle counts, analytics, image input and procedure search |

Automated tests do not exercise Gemini Live audio. The project team reports completing manual live voice tests,
including multilingual/code-switched input, unclear/noisy input, and spoken corrections or interruptions. This
manual testing has not yet been published as a repeatable benchmark with run counts, latency percentiles, or
per-language accuracy scores.

## Security and privacy

What exists today:

- Secrets stay out of the repo: `.env` and credential files are git-ignored, and `.env.example` holds placeholders only.
- Confirmation tokens are HMAC-signed over the exact payload.
- Audio is streamed to Gemini and not stored by FactoryVoice. Full transcripts live in memory for the session only. Audit rows keep
  short snippets, up to 200 characters, of what the operator said when confirming or declining.
- Mock-mode seed data is synthetic and flagged as such in the UI. AIMS mode reads and writes authenticated AIMS records.

What a real deployment would need that is **not** in this prototype:

- Authentication and role-based access for operators and supervisors. The prototype has none, and the supervisor
  Approve and Reject buttons are open to anyone who can open the dashboard.
- Authenticated, access-controlled CMMS APIs. Today CORS allows any origin and `/admin/reset` is open.
- A data-retention and consent policy for voice data, and a review of whether audit snippets are acceptable.
- Rate limiting, TLS, and secret management for the signing key and Google Cloud credentials.

## Measuring value

No business-impact figures are claimed yet, because none have been measured. The prototype produces the evidence
needed to measure them:

| Metric | Source |
|---|---|
| Reports completed end to end | Audit events `WORK_ORDER_CREATED` over sessions started |
| Automation rate | Share of reports completed without a human handoff |
| Duplicates blocked, unknown IDs refused | `/metrics` counters |
| Time per report, voice versus manual | Time 10 or more real reports each way |
| Response latency | Dashboard badge, labelled **"est. latency"**: server-side time from the latest input-transcription event to the first model audio byte, with the backend tool time shown separately (the remainder is model plus network). Rolling p50/p95 and under-one-second share for the last 30 replies. It is not end-to-end workflow time, and AIMS submission time is not timestamped separately |
| Cost per transaction | Vertex AI audio and token cost per session from billing, divided by tickets created |
| Language and noise robustness | Scripted Bengali, Hindi, English and mixed runs, clean versus noisy, scoring ID capture and wrong guesses |

When reporting ROI, show the assumptions and the baseline measurement next to every number.

`benchmarks/roi.py` turns those measurements into time saved and cost per task. It has no default values: fill
`benchmarks/timing_log.csv` (columns `task,method,seconds,completed,errors`; `method` is `manual` or `voice`) with at least
10 timed reports per method, then run:

```
python -m benchmarks.roi --log benchmarks/timing_log.csv --cloud-cost-per-session <from billing> \
    --hourly-cost <your figure> --reports-per-day <your figure> --working-days <your figure>
```

The script refuses to run if any input or either method's rows are missing, and it flags samples under 10. The log is
currently empty, so **no ROI figure exists yet**.

## Benchmark

```
python -m benchmarks.run                              # classifier accuracy + backend tool latency (offline)
python -m benchmarks.run --transcripts my.jsonl       # add word error rate from your own recorded transcripts
FACTORYVOICE_LATENCY_LOG=lat.jsonl python gemini-api/main.py   # then: python -m benchmarks.run --latency-log lat.jsonl
```

It writes `benchmarks/results/report.json` and `report.md` and exits non-zero on any **false accept** (a NO or unclear reply
read as YES) or if backend p95 exceeds 50 ms. What it covers: the production confirmation guard over a fixed
English/Hindi/Bengali/Hinglish/Banglish corpus (56 replies) split into clean, noisy and ambiguous replies; backend tool latency against a stub AIMS; WER and live
voice latency from files you supply. What it does not cover: live speech recognition accuracy needs real recorded audio, so
`transcripts.sample.jsonl` is only an illustrative format example, not a measured result.

## Known limitations

- Mock mode uses synthetic SQLite data. AIMS mode uses the authenticated AIMS API and does not write mock incidents; production Cloud SQL behavior still requires environment-specific verification.
- Live voice behavior depends on the model. The project team has manually tested live voice flows, but does not yet
  publish a repeatable benchmark for language accuracy, interruption handling, field noise, or end-to-end latency.
  Noise reduction is partial, so the agent asks for repetition and offers a text fallback.
- Confirmation by voice relies on the speech transcript. A garbled "yes" returns "unclear" and the agent asks again,
  which is safe but can be slower.
- Duplicate detection combines rules (shared fault category or text overlap) with a lightweight concept-based semantic
  match (`backend/semantic_search.py`), not embedding-based search. It can miss or over-match unusual descriptions,
  and surfaces candidates rather than merging tickets.
- Latency shown is approximate, measured from the server's input-transcription event to the first model-audio byte; it is not end-to-end network latency or a sub-second guarantee. The dashboard's distribution covers only the latest 30 replies in the current session.
- Workflow state is held in memory, but an *unconfirmed* draft survives a dropped connection: its read-back text is kept
  in `database/sessions.db` (override with `FACTORYVOICE_SESSION_DB`, TTL `FACTORYVOICE_SESSION_TTL_SECONDS`, default 30 min),
  keyed by a hash of the AIMS user id and flow. No tokens or transcripts are stored. On reconnect the model re-verifies the
  details and the operator must confirm again; nothing is auto-confirmed. Committed records and the audit trail survive.
- AIMS mode requires an authenticated Viewer JWT. Mock mode is a local demonstration and does not provide production identity or access controls.

## Path to production

1. Implement a real connector (SAP PM, IBM Maximo or similar) behind `CmmsAdapter`, using each system's own
   idempotency and duplicate mechanisms.
2. Add authentication, roles and per-site access control, plus a proper supervisor approval interface.
3. Move to managed storage and persist workflow sessions so a dropped call can resume.
4. Replace the concept-based duplicate matching with embedding-based semantic matching, keeping the confirm-before-merge policy.
5. Turn the completed manual voice tests into a repeatable evaluation on real shop-floor audio across languages and
   devices; report accuracy, clarification outcomes and end-to-end latency, and assess headset or push-to-talk capture.
6. Add observability (structured logs, tracing, latency histograms) and an evaluation set that runs on every change.
7. Complete a security, privacy and safety review with the operations team.

## Repository layout

```
backend/
  cmms_api.py        Mock CMMS REST API (FastAPI, port 8100)
  cmms_service.py    Ticket logic: prepare, idempotent create, approve, cancel, metrics
  cmms_adapter.py    CmmsAdapter interface with in-process and REST implementations
  workflow.py        Per-session gateway: tool declarations, gates, confirmation, undo, handoff
  policy.py          Priority, approval and duplicate rules
  idempotency.py     Payload hashing, signed confirmation tokens
  audit.py           Audit trail
  prompt.py          System instruction for the Gemini agent
  schemas.py         Request models
database/
  init_db.py         Schema, synthetic seed data, reset
tests/               260 pytest tests
benchmarks/          repeatable accuracy / noise / latency benchmark (python -m benchmarks.run)
gemini-api/
  main.py            FastAPI entry point, AIMS auth handoff and Gemini Live WebSocket
  gemini_live.py     Gemini Live session handler
  frontend/          Embedded incident UI, audio capture, image handling and styles
knowledge/
  warehouse_operator_incident_playbook.md
```

## Credits

The voice transport (`gemini_live.py`, the WebSocket server skeleton and the audio frontend) is adapted from Google's
Gemini Live API plain-JS Python SDK demo app. FactoryVoice adds the workflow gateway, mock CMMS, policy and safety
layer, dashboard and tests. Built with the Gemini Live API on Vertex AI, FastAPI and SQLite.
