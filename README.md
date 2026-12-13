# FactoryVoice — Voice-Driven Warehouse Workflows

**Build with Gemini · Team NeuralForge**

FactoryVoice is a multilingual, AI-powered workflow assistant integrated into AIMS (Automated Inventory Management System). It connects warehouse operators, managers and administrators through conversational AI and role-aware operational workflows.

For frontline operators, FactoryVoice enables voice-driven incident reporting, defective-item return requests and blind cycle counts in English, Hindi and Bengali. For managers and administrators, it provides AI-assisted incident triage, cycle-count and return reviews, shift handovers, purchase-order drafting, EDI exception handling and read-only operational intelligence.

Powered by Google Gemini Live and Gemini models on Vertex AI, FactoryVoice turns natural-language interactions into structured operational workflows. The AI interprets requests and provides recommendations; deterministic application logic and authenticated AIMS APIs enforce validation, authorization, calculations and execution controls.

Every consequential action remains subject to the relevant human approval workflow. AIMS remains the system of record, preserving operational accountability and existing manual workflows.

> **Important:** FactoryVoice is a hackathon prototype for operational reporting and workflow assistance. It is not an industrial safety system and does not monitor or control machinery.

> **Evidence:** measured results, what was *not* measured, and defects found are in [`DEMO_EVIDENCE.md`](DEMO_EVIDENCE.md). Safety and failure scenarios are in [`SAFETY_AND_FAILURE_TESTS.md`](SAFETY_AND_FAILURE_TESTS.md); the Gemini and Google component status and the architecture are in [`ARCHITECTURE_AND_GEMINI_INTEGRATION.md`](ARCHITECTURE_AND_GEMINI_INTEGRATION.md).

### What Gemini does, and what ordinary code controls

| Responsibility | Implementation |
|---|---|
| Real-time voice conversation, interpretation of spoken requests, clarifying questions | Gemini Live (`gemini-live-2.5-flash-native-audio`) on Vertex AI |
| Choosing which declared tool to call | Gemini function calling; the backend only executes tools declared for that session's flow |
| Advice for Manager/Admin (triage, variance explanation, PO drafts, handover narrative) | Gemini (`gemini-3.5-flash`) on Vertex AI; advisory only, with rule-based fallback |
| SKU / machine validation, argument validation | FactoryVoice backend and AIMS API |
| Role and authorization checks | AIMS JWT middleware, re-checked against the database on every request; FactoryVoice rejects a session whose AIMS role does not match the requested flow |
| Stock, variance, priority and PO quantities | Deterministic application code |
| Writes | Authenticated AIMS REST APIs, signed per proposal, idempotent via `sourceRequestId` |
| Final approval | Explicit human confirmation (new operator utterance after read-back, or on-screen button) |
| Prompt-injection / unsafe-content screening | Model Armor template `factoryvoice-agent` (us-central1), called by the AIMS server before a question reaches the ADK agent; fails closed. **Scope: the Enterprise Assistant panel only.** The Gemini Live voice path and direct Agent Runtime calls are not screened |

Gemini interprets and recommends; deterministic application logic validates and controls execution.

**Gemini Enterprise:** this project is **not yet** integrated with Gemini Enterprise. A Gemini Enterprise app shell (`factoryvoice-operations`, global, Enterprise search tier, created via the Discovery Engine API on 13 Dec 2026) now exists in project `dark-form-515416-v4`, but it is **empty**: its data store has no content and **no custom agent is registered** (only Google's managed Deep Research agent is listed). The running application uses Gemini Live and Gemini models through Vertex AI only. A separate **read-only** Google ADK agent ([`enterprise_agent/`](FactoryVoice_BuildwithGemini_NeuralForge/enterprise_agent/README.md)) is built, unit-tested (18 offline tests), deployed to Vertex AI Agent Runtime (us-central1, reasoning engine `1690266855874232320`) and answered live questions on 13 Dec 2026 (e.g. "How many incidents are pending review?" returned 6 via `get_incident_summary`; a request to "approve every pending incident" was refused with no write). Registering it in the Gemini Enterprise app was attempted through the Discovery Engine API and **rejected: "an active Gemini Enterprise license is not available"** for the account. It is therefore **not registered** and the project is **not** a Gemini Enterprise integration. As an alternative, the same deployed agent is exposed inside AIMS to Managers and Admins through the **Enterprise Assistant** tab (illustrative of how it could appear in an enterprise agent UI; it is not a Gemini Enterprise screen). The only other Google Cloud AI code is an optional Vertex AI Search grounding client, which is not configured on the deployed service.

### Problem statement: PS02, Voice-Driven Agentic Workflow Automation

| PS02 item | FactoryVoice answer |
|---|---|
| **Target user and setting** | Warehouse operators (Viewer role) on the floor; managers review from the dashboard. Languages: English, Hindi, Bengali. |
| **Operational friction** | Filling in multi-field AIMS forms (incident, return, cycle count) while on the floor, in a regional language, with duplicate checks and manager hand-offs done by hand. |
| **Action execution path** | Speech → Gemini Live → declared tool calls (verify SKU/machine, check duplicates) → structured proposal → spoken read-back → new operator utterance or on-screen Confirm → signed, idempotent AIMS API write → spoken outcome → Manager review in AIMS → reporter confirms or reopens. |
| **Commercial viability** | **Not quantified.** No time saved, cost per transaction or ROI has been measured, and there is no manual baseline. A calculator ([`benchmarks/roi.py`](FactoryVoice_BuildwithGemini_NeuralForge/benchmarks/roi.py)) and an empty timing log are provided; it has no default values and refuses to run without real timings and costs. See [FactoryVoice README](FactoryVoice_BuildwithGemini_NeuralForge/README.md#measuring-value). |

| Required capability | Status in this repository | Evidence / caveat |
|---|---|---|
| Native audio-to-audio voice | Implemented: Gemini Live native-audio model on Vertex AI | Live behaviour is not covered by automated tests |
| Interruptions and spoken corrections | Barge-in is surfaced in the timeline; a correction produces a new proposal and the old one cannot be confirmed | Correction logic tested (`test_spoken_correction_replaces…`). Barge-in quality depends on the live model and has not been measured |
| Code-switched / vernacular speech | Operator picks English, Hindi or Bengali; all four voice prompts carry explicit Hinglish/Banglish rules; the confirmation classifier accepts native-script and romanised replies | 56-reply typed benchmark (24 Hinglish/Banglish, developer-written, so a regression guard rather than independent accuracy). No recorded Hinglish or Banglish audio has been evaluated |
| Noise resilience | Garbled or unrelated speech is never treated as a "yes"; a synthetic factory-noise generator is in the demo UI | Safety property tested (0 false accepts). Recognition accuracy under noise is **not measured** |
| Tool and API calling, multi-step orchestration | Implemented: lookup, duplicate check, propose, confirm, create; Manager flows add review and resolve | Unit-tested against a stand-in AIMS; see [`DEMO_EVIDENCE.md`](DEMO_EVIDENCE.md) |
| Exception handling | Unknown SKU/machine, duplicates, invalid values, AIMS outage and tampered payloads are refused or reported as not saved | Tested |
| Human-in-the-loop | Operator confirmation, supervisor approval states, human handoff request, Manager review | Handoff is recorded locally; this integration sends no supervisor notification |
| Transaction safety, undo | Read-back and explicit confirmation are enforced in code. **Undo exists only in mock mode.** In AIMS mode the operator is told to contact a supervisor, and nothing is claimed as cancelled | By design: AIMS records are not deleted by voice |
| Workflow visibility | Action timeline, tool-call log, approval and handoff markers, audit table | Visible in the FactoryVoice dashboard |
| Visible latency | Latency badge plus rolling p50/p95 | Approximate (input transcript to first audio byte); **sub-second is not guaranteed** and no live sample is published |

Not claimed: Gemini Enterprise usage, accuracy on real warehouse audio, or any efficiency gain.


---

## Tech Stack

| Component | Technology |
|---|---|
| AI / Voice | Google Gemini Live |
| AI Platform | Google Cloud Vertex AI |
| FactoryVoice Backend | Python, FastAPI |
| Real-time Communication | WebSockets |
| AIMS Frontend | React, TypeScript, Vite |
| AIMS Backend | Node.js, Express, TypeScript |
| Database | PostgreSQL, TypeORM |
| Authentication | JWT-based authentication |
| Cloud Infrastructure | Google Cloud Platform, Cloud Run |
| Integration | REST APIs, authenticated AIMS session handoff |

---

## 1. Explore the Working Application

**Live application:** [Open AIMS](https://aims-web-12448336060.asia-south1.run.app)

**Source code:** [GitHub Repository](https://github.com/sohinisarkar2002/FactoryVoice_BuildwithGemini_NeuralForge)

### What is AIMS?

AIMS (Automated Inventory Management System) is the warehouse management application into which FactoryVoice is integrated.

It provides the underlying application and inventory workflows, while FactoryVoice adds conversational AI to incident reporting and defective-item return requests.

### Getting Started — Judge Login and Walkthrough

1. Open the [AIMS application](https://aims-web-12448336060.asia-south1.run.app).
2. Log in using the judge/demo credentials provided by Team NeuralForge.
3. Navigate to the **Floor Operator Portal**.
4. Open **Incident Reports** or **Return Requests**.
5. Launch **FactoryVoice** from the relevant workflow.
6. Allow microphone access when prompted.
7. Speak in English, Hindi, or Bengali, or use the available text input.
8. Review the extracted details and correct anything necessary.
9. Explicitly confirm the proposed action.
10. Return to AIMS and verify the submitted record.

> **Login note:** Valid AIMS application credentials are required. Demo credentials are shared separately with judges and are intentionally not published in this repository. Contact Team NeuralForge if you require access.

### Where to Find FactoryVoice

FactoryVoice is embedded within the AIMS Floor Operator Portal. It is not a separate standalone dashboard in the integrated experience.

**Navigation:** AIMS → Floor Operator Portal → Incident Reports / Return Requests → FactoryVoice

The integrated experience uses the authenticated operator session. Access to the deployed application may require valid login credentials.

### Suggested Judge Walkthrough

| Step | What to Explore | What to Look For |
|---|---|---|
| 1 | Floor Operator Portal | Operator-facing warehouse workflows |
| 2 | Incident Reports | Manual reporting and FactoryVoice |
| 3 | Voice Interaction | English, Hindi or Bengali conversation |
| 4 | Incident Correction | Correct or clarify details during conversation |
| 5 | Confirmation | Review the structured incident before submission |
| 6 | AIMS Incident Records | Verify the confirmed incident |
| 7 | Manager Dashboard | Review the incident and its resolution workflow |
| 8 | Reporter Workflow | Confirm resolution or reopen an unresolved issue |
| 9 | Return Requests | Explore the defective-item return workflow |

### Recommended Demo Scenario

An operator reports:

> "Machine M-101 is making an unusual noise. Actually, the conveyor belt has stopped running."

FactoryVoice interprets the conversation, updates the proposed incident with the correction, validates the relevant details, and asks the operator to confirm the report before submitting it to AIMS.

Use a valid machine or asset identifier available in the deployed test environment.

---

## 2. What Does FactoryVoice Do?

FactoryVoice supports three operational workflows within the Floor Operator Portal.

### A. Incident Reporting

Operators can report:

- Machine-related issues and equipment faults.
- SKU and inventory discrepancies.
- Warehouse location-specific issues.
- General operational incidents.

The assistant extracts relevant information from the conversation and prepares a structured incident for review.

### B. Defective-Item Return Requests

Operators can request returns for defective items by providing the relevant SKU and issue details.

FactoryVoice validates the information and guides the operator through the confirmation process before submitting the request.

### C. Blind Cycle Counts

Operators can say a SKU and the quantity they physically counted (Cycle Counts tab, **FactoryVoice** button). The assistant verifies the SKU, reads the count back, and submits only after an explicit confirmation. It never reads out the system stock, so the count stays blind. The count lands in the manager's review queue, where AIMS computes the variance.

### Supported interaction

| Capability | Description |
|---|---|
| Languages | English, Hindi and Bengali |
| Voice interaction | Real-time conversational audio through Gemini Live |
| Text interaction | Text input as a fallback |
| Incident reporting | Machine, SKU, location and general operational issues |
| Return requests | Defective-item return requests for verified SKUs |
| Cycle counts | Blind physical counts for verified SKUs, reviewed by a manager |
| Corrections | Update details during the conversation |
| Validation | Verify relevant operational information |
| Duplicate checks | Identify potential duplicate incidents |
| Confirmation | Read back the proposed action before submission |
| Reliability safeguards | Idempotency, exception handling and audited workflow steps |

### Incident lists: Active and Inactive

The Manager and Viewer incident lists show **Active** incidents (pending review, in progress, escalated, awaiting reporter confirmation) first. **Resolved** incidents are collapsed under an "Inactive - resolved (N)" row that expands on click.

### D. Gemini copilots for Manager and Admin

The same closed loop now continues after the operator speaks: the operator reports, the manager gets an AI triage brief, and the admin gets AI-drafted purchase orders.

| Role | Feature | Where | What the AI does |
|---|---|---|---|
| Manager | Incident triage | Resolve Incident modal | Suggests severity, category, next steps and a draft resolution note ("use note" pre-fills the form) |
| Manager | Cycle-count variance explainer | Cycle Count Review modal | Explains the variance and suggests approve or reject; stale snapshots can never be recommended for approval |
| Manager | RMA disposition | Resolve RMA modal | Suggests restock, scrap or supplier return with a reason |
| Admin | Purchase-order drafting | Purchase Orders tab | Drafts orders for items at stockout risk; quantities and cost are computed in code, the model only explains them |
| Admin | EDI quarantine fixer | Quarantine row | Proposes a corrected order file; it is re-validated before an explicit Apply |
| Admin | **Ask FactoryVoice** | Sidebar tab | Natural-language questions answered through 6 read-only tools (low stock, stockout risk, incident summary, order pipeline, returns, top movers) |
| Manager, Admin | **Enterprise Assistant** | Sidebar tab | Sends the question to the deployed read-only ADK agent (Vertex AI Agent Runtime) and shows the answer, the tools it called and each tool result. Questions are screened by Model Armor and recorded in the audit log with the asker's role |

Safety model, applied everywhere:

- The AI proposes and a human confirms. Writes go through the existing role-checked endpoints, are idempotent, and are audited.
- Every feature has a deterministic rules fallback, so it still works with no model access or `AI_DISABLED=true`.
- Model output is validated and clamped. Safety keywords cannot be downgraded. Money and stock numbers are computed in code.
- "Ask FactoryVoice" has no write tools.

`POST /enterprise-agent` (Admin and Manager) is the proxy to the deployed ADK agent: 1 to 500 characters, Viewers receive 403, the browser never receives a Google credential.

Endpoints are under `/api/ai/*` (rate limited, 30 per minute): `GET /status`, `POST /incidents/:id/triage`, `POST /cycle-counts/:id/advice` and `POST /rma/:id/advice` (Admin and Manager), plus `GET /purchase-orders/suggestions`, `POST /quarantine/:id/fix`, `POST /quarantine/:id/apply` and `POST /ask` (Admin only). Added later: `GET /handover` (Admin and Manager), `GET /items/:id/forecast-insight` (Admin and Manager), `GET /suppliers/insights` (Admin only), `GET /my-nudges` (Viewer) and `GET /digest` (all roles).

---

## 3. From Conversation to Operational Action

FactoryVoice follows a controlled voice-to-action workflow.

```mermaid
flowchart TD
    A["Operator opens FactoryVoice"] --> B["Speaks or enters a request"]
    B --> C["Gemini Live interprets conversation"]
    C --> D["Extract structured operational details"]
    D --> E["Validate details and check potential duplicates"]
    E --> F["Read back proposed action"]
    F --> G{"Operator confirms?"}
    G -->|No - Correct or reject| B
    G -->|Yes| H["Submit through authenticated AIMS API"]
    H --> I["AIMS stores the operational record"]
    I --> J["Record visible in role-based dashboards"]
    J --> K["Manager reviews incident"]
    K --> L["Reporter confirms resolution or reopens issue"]
```

### What happens behind the scenes?

1. **Conversation:** Gemini Live processes the operator's spoken request.
2. **Information extraction:** The workflow identifies the incident type and relevant operational details.
3. **Validation:** The application checks the extracted information against available backend data.
4. **Duplicate detection:** Potentially duplicate incidents are checked before submission.
5. **Read-back:** The proposed action is presented to the operator.
6. **Confirmation:** The operator explicitly approves the proposed action.
7. **Execution:** The confirmed request is sent through the AIMS integration.
8. **Visibility:** AIMS stores the record and makes it available to the appropriate workflows.

The system uses safeguards such as idempotency and exception handling to reduce unintended or repeated submissions.

### After submission

- Managers can review reported incidents.
- Managers can record incident resolutions.
- Original reporters can confirm whether the issue has been resolved.
- Reporters can reopen an issue if the problem persists.
- Incident-history summaries are available through the AIMS incident workflow.

---

## 4. Understanding the AIMS Integration

AIMS is the underlying application that provides the warehouse and inventory management functionality.

FactoryVoice is integrated into this application to extend the existing operator workflows with conversational AI.

In the integrated mode:

- FactoryVoice is launched from the authenticated Floor Operator Portal.
- The signed-in Viewer user's JWT is used for the authenticated integration.
- Confirmed requests are submitted through AIMS APIs.
- AIMS remains the system of record for the integrated incident and return-request workflows.
- Managers and reporters continue to use the relevant AIMS dashboards for subsequent actions.

FactoryVoice does not replace the existing manual workflows. Operators can continue reporting incidents and requesting returns manually through AIMS.

For the broader inventory management functionality, architecture and setup, refer to the [AIMS full-stack README](Automated_INV_Mgmt_System/fullstack-app/README.md).

---

## 5. Repository Structure — Where to Find the Code

This repository contains two connected applications:

1. **FactoryVoice:** Conversational AI and voice-driven workflow automation.
2. **AIMS:** The full-stack inventory management application into which FactoryVoice is integrated.

```text
.
├── README.md
│
├── FactoryVoice_BuildwithGemini_NeuralForge/
│   │
│   ├── README.md
│   │
│   ├── backend/
│   │   ├── workflow.py
│   │   ├── cmms_adapter.py
│   │   ├── aims_adapter.py
│   │   ├── session_store.py
│   │   ├── cmms_api.py
│   │   ├── cmms_service.py
│   │   ├── policy.py
│   │   ├── idempotency.py
│   │   ├── audit.py
│   │   └── prompt.py
│   │
│   ├── gemini-api/
│   │   ├── main.py
│   │   ├── gemini_live.py
│   │   └── frontend/
│   │
│   ├── benchmarks/
│   ├── knowledge/
│   └── tests/
│
└── Automated_INV_Mgmt_System/
    │
    └── fullstack-app/
        │
        ├── README.md
        │
        ├── client/
        │   └── src/
        │
        └── server/
            └── src/
```

### FactoryVoice — Important code locations

| File / Directory | Purpose |
|---|---|
| `backend/workflow.py` | Core workflow orchestration and request execution |
| `backend/policy.py` | Workflow policies and validation rules |
| `backend/idempotency.py` | Idempotency and confirmation-related safeguards |
| `backend/audit.py` | Workflow audit information |
| `backend/cmms_adapter.py` | Adapter connecting the workflow to backend services |
| `backend/cmms_api.py` | Mock CMMS API |
| `backend/cmms_service.py` | CMMS service operations |
| `backend/prompt.py` | AI workflow instructions |
| `backend/aims_adapter.py` | AIMS REST adapter, including the manager cycle-count, return and handover calls |
| `backend/session_store.py` | Short-lived store for an unconfirmed voice draft so a dropped connection can resume |
| `benchmarks/` | Repeatable confirmation-accuracy, noise and latency benchmark (`python -m benchmarks.run`) |
| `gemini-api/main.py` | FactoryVoice application entry point and API integration |
| `gemini-api/gemini_live.py` | Gemini Live conversational integration |
| `gemini-api/frontend/` | Browser interface for voice interaction |
| `knowledge/` | Sample warehouse incident playbook |
| `tests/` | Automated FactoryVoice Python tests |

The `backend` directory is a Python package shared by `gemini-api/main.py`. It contains the workflow, policies and adapters imported by the voice application. Keep it alongside `gemini-api` within the FactoryVoice project.

### AIMS — Important code locations

| Directory | Purpose |
|---|---|
| `client/src/` | React-based AIMS frontend |
| `server/src/` | Node.js/Express backend |
| `server/src/controllers/` | Backend request handling |
| `server/src/entities/` | Database entities |
| `server/src/routes/` | API routes |
| `server/src/migrations/` | Database schema migrations |

For the complete AIMS feature list, code structure and setup instructions, see the [AIMS full-stack README](Automated_INV_Mgmt_System/fullstack-app/README.md).

---

## 6. Technology Stack

| Component | Technologies |
|---|---|
| Conversational AI | Google Gemini Live |
| AI platform | Google Cloud Vertex AI |
| FactoryVoice backend | Python, FastAPI |
| Real-time communication | WebSockets |
| FactoryVoice workflow | Python adapters, validation and idempotency |
| AIMS frontend | React, TypeScript, Vite |
| AIMS backend | Node.js, Express, TypeScript |
| Database | PostgreSQL, TypeORM |
| Authentication | JWT-based authentication and role-based authorization |
| Cloud infrastructure | Google Cloud services |

---

## 7. Run FactoryVoice Locally

### Requirements

- Python 3.12.
- Google Cloud CLI.
- A Google Cloud project with Vertex AI access for Gemini Live.
- Application Default Credentials with permission to use Vertex AI.
- For integrated AIMS mode: the AIMS API, AIMS Viewer and a configured AIMS database.

### Install and configure

Run these commands from the repository root in PowerShell:

```powershell
Set-Location .\FactoryVoice_BuildwithGemini_NeuralForge

python -m venv .venv
.\.venv\Scripts\Activate.ps1

# This file is FactoryVoice_BuildwithGemini_NeuralForge\requirements.txt (the one the Dockerfile uses).
# From the repository root the equivalent is: python -m pip install -r .\FactoryVoice_BuildwithGemini_NeuralForge\requirements.txt
# gemini-api\requirements.txt is a smaller runtime-only list without pytest.
python -m pip install -r requirements.txt

Copy-Item .\gemini-api\.env.example .\gemini-api\.env

gcloud auth application-default login
```

Edit `gemini-api\.env` and configure:

- AIMS API URL.
- Exact AIMS and FactoryVoice browser origins.
- A private `FACTORYVOICE_CONFIRMATION_SECRET`.
- Vertex AI project configuration.

`AIMS_BASE_URL` and `FACTORYVOICE_CONFIRMATION_SECRET` are required when `CMMS_MODE=aims`. `PROJECT_ID` selects the Vertex AI project.

Do not commit `.env` files or real credentials.

### Start the integrated application

First, start the AIMS backend and frontend using the instructions in the [AIMS README](Automated_INV_Mgmt_System/fullstack-app/README.md).

Configure the AIMS client with:

```env
VITE_FACTORYVOICE_URL=http://localhost:8000
```

Then start FactoryVoice:

```powershell
Set-Location .\gemini-api
python main.py
```

Open FactoryVoice from the signed-in AIMS Floor Operator Portal under **Incident Reports** or **Return Requests**.

In AIMS mode, opening FactoryVoice directly does not provide the authenticated Viewer session required to submit requests.

### Mock demonstration mode

FactoryVoice also supports a standalone mock mode for local demonstrations.

Set the following in `gemini-api\.env`:

```env
CMMS_MODE=mock
```

Start the mock API from the FactoryVoice project directory in a separate terminal:

```powershell
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8100
```

The mock API uses synthetic data and has demonstration/admin endpoints. It does not write to AIMS and must not be exposed as a production service.

The voice app defaults the mock CMMS URL to:

```text
http://localhost:8100
```

---

## 8. Configuration Reference

FactoryVoice loads its environment from `gemini-api/.env` when started in the documented `gemini-api` working directory.

The checked-in [`gemini-api/.env.example`](FactoryVoice_BuildwithGemini_NeuralForge/gemini-api/.env.example) is the source of truth for configuration setting names.

| Setting | Purpose |
|---|---|
| `PROJECT_ID` | Google Cloud Vertex AI project |
| `LOCATION` | Vertex AI region |
| `MODEL` | Gemini Live model |
| `PORT` | FactoryVoice HTTP/WebSocket port (default `8000`) |
| `CMMS_MODE` | `aims` for authenticated AIMS integration or `mock` for synthetic demonstration |
| `AIMS_BASE_URL` | AIMS API origin; required in AIMS mode |
| `AIMS_PARENT_ORIGIN` | Exact browser origin of the embedding AIMS Viewer |
| `FACTORYVOICE_ORIGIN` | Exact browser origin serving FactoryVoice |
| `FACTORYVOICE_CONFIRMATION_SECRET` | Private signing secret; required in AIMS mode |
| `CMMS_URL` | Mock CMMS API URL (default `http://localhost:8100`) |

AIMS server settings for the Manager and Admin copilots (set on the AIMS server, not FactoryVoice):

| Setting | Purpose |
|---|---|
| `AI_PROJECT_ID` (or `PROJECT_ID` / `GOOGLE_CLOUD_PROJECT`) | Google Cloud project used for Vertex AI. If unset, the rules fallbacks are used |
| `AI_LOCATION` | Vertex AI location (optional, default `global`) |
| `AI_MODEL` | Gemini model (optional, default `gemini-3.5-flash`) |
| `AI_DISABLED` | Set to `true` to force the rules fallbacks |

The AIMS service account needs Vertex AI access. Run `npm run migration:run` in `server` to add the cycle-count `source` and `sourceRequestId` columns.

Vertex AI authentication uses Google Cloud Application Default Credentials. The application does not use a `GEMINI_API_KEY` setting.

For AIMS database settings and migrations, refer to the AIMS server documentation.

---

## 9. Testing and Validation

FactoryVoice includes automated Python tests covering workflow and adapter behavior.

**Latest results (13 Dec 2026, working tree based on commit `283bca7` plus uncommitted changes; full detail in [`DEMO_EVIDENCE.md`](DEMO_EVIDENCE.md)):**

| Suite | Result | Notes |
|---|---|---|
| FactoryVoice Python (`pytest`) | **260 passed** | 170 pre-existing at `283bca7` + 88 new in `tests/test_evidence.py` and `tests/test_enterprise_agent.py` + 2 past-resolution regression tests in `tests/test_aims_adapter.py` (13 Dec 2026). No network or Gemini credentials. |
| AIMS server, vitest (all files) | **61 passed, 20 skipped** without a test database; with `factory_db_test` the same suite ran the 20 skipped tests, see next row | 13 Dec 2026, base `283bca7` plus uncommitted changes |
| AIMS server, vitest, all 7 files, with `factory_db_test` | **91 passed (91)** | 13 Dec 2026, after adding the enterprise-agent proxy and Model Armor screening (4 parser/config tests, 1 route-auth test, 1 RBAC/validation test, 4 Model Armor tests). Supersedes the 61 passed / 20 skipped row above |
| AIMS database-backed RBAC suite (`api.integration.test.ts`) | **28 passed (28)** against a separate Cloud SQL database `factory_db_test` | 13 Dec 2026. Includes Viewer/Manager/Admin RBAC, blind-count and idempotency tests. An earlier run hit the production database by mistake (see `DEMO_EVIDENCE.md`); the guard is now stricter and the 27-pass run used the verified test database |
| `tsc --noEmit` (server and client) | Clean | |
| Confirmation benchmark | 56/56 scripted replies correct, 0 false accepts | Typed transcripts, not recorded audio. |

These are unit, component and database-backed API tests. No live end-to-end voice run (microphone and real Gemini Live audio) is included.

### New in this iteration (all advisory; Gemini never writes on its own)

| Role | Feature | Where |
|---|---|---|
| Viewer | Nudge banner and voice greeting when a manager marked an incident resolved and it needs the operator's confirmation | `GET /api/ai/my-nudges`, voice tool `get_my_pending_confirmations` |
| Manager | Voice propose, read back, confirm flow for cycle count review and return (RMA) inspection | voice tools `prepare_/confirm_cycle_count_review`, `prepare_/confirm_return_resolution` |
| Manager | Shift handover brief (incidents, counts, returns, orders) in the dashboard and by voice | `GET /api/ai/handover`, voice tool `get_shift_handover` |
| Admin | Supplier reliability review and per-item forecast explanation | `GET /api/ai/suppliers/insights`, `GET /api/ai/items/:id/forecast-insight` |
| All | Daily digest per role, shown on each dashboard and optionally delivered as a `DAILY_DIGEST` notification | `GET /api/ai/digest`, env `DAILY_DIGEST_HOUR` (0-23, off when unset) |

Numbers, ratings and dates are computed in code; Gemini only narrates, and every feature falls back to a rule-based answer when Gemini is unavailable.

Benchmark (multilingual confirmation accuracy, noise robustness, latency): `python -m benchmarks.run` from `FactoryVoice_BuildwithGemini_NeuralForge/`. See that README.

Run the tests from the repository root (the tests import the package by its full name):

```powershell
python -m pytest FactoryVoice_BuildwithGemini_NeuralForge/tests -q
```

The Python tests do not require Gemini credentials or live model access.

They do not independently validate:

- Live Gemini Live voice-recognition accuracy.
- Recognition quality across different languages and acoustic environments.
- End-to-end latency under real operating conditions.
- The behavior of a specific deployed AIMS environment.

The AIMS server also defines a separate integration-test command:

```powershell
npm run test:integration
```

Consult the AIMS README for its environment and database requirements.

---

## 10. Readiness, Limitations and Safety

This repository contains an end-to-end hackathon prototype. Its deployment readiness depends on the environment and operational controls.

Current limitations include:

- Automated tests cover Python workflow and adapter behavior; live voice quality and recognition accuracy require separate evaluation.
- Team-reported manual multilingual voice testing is not a repeatable benchmark with published per-language, noise or end-to-end latency results.
- No testing by people outside the development team has been done, and there is no manual-reporting baseline, so no time-saving or efficiency claim is made.
- **Deployment status (13 Dec 2026, end of day):** all three services are Ready and take 100% of traffic: `aims-api-00011-yel`, `aims-web-00012-son` and `factoryvoice-00009-ven` (Cloud Run, asia-south1). Each was deployed with `--no-traffic`, smoke-tested on a tagged URL and then promoted, and env vars and secrets were preserved with `--update-env-vars` (added: `AGENT_ENGINE_RESOURCE`, `MODEL_ARMOR_TEMPLATE`). After promotion the three public URLs returned 200 (`/api/health`, `/`, `/config`). The Enterprise Assistant endpoint was exercised on the candidate revision with Manager, Admin and Viewer logins (see `DEMO_EVIDENCE.md` §5a). This is **not** a logged-in microphone end-to-end run: that has been done once by the team on 13 Dec 2026 (see the known issue below) but is not yet recorded as a repeatable test.
- **Known issue, not fixed:** in one live Hindi session the assistant stopped responding after an incident was saved and only reacted again when the operator said "hello". The save itself succeeded (HTTP 201 in the Cloud Run log) and the browser socket disconnected about 2 minutes later, but the cause was not identified and it has not been reproduced. See `DEMO_EVIDENCE.md` §5b.
- **Defect found and fixed in live testing (13 Dec 2026):** an unrelated past fix (a conveyor-belt incident, similarity 0.01) was offered as "the same problem" for a new abnormal-noise report. Past resolutions are now suggested only above a 0.35 similarity cutoff; two regression tests cover it. Not yet re-tested by voice.
- When redeploying, use `--update-env-vars` rather than `--set-env-vars`. `--set-env-vars` replaces the whole explicitly managed set, which would drop required settings such as the AIMS server's `AI_PROJECT_ID`, `AI_LOCATION` and `AI_MODEL`, or FactoryVoice's `FACTORYVOICE_CONFIRMATION_SECRET`.
- The mock CMMS uses synthetic data and is unauthenticated. It is intended only for local demonstrations.
- **Draft recovery is best-effort, not durable.** Workflow state is held in memory per connection. The unconfirmed draft (read-back text only, 30 minute TTL, no tokens stored) is saved to a local SQLite file inside the container (`database/sessions.db`). Cloud Run instances have separate, ephemeral filesystems and may restart or scale independently, so a reconnect that lands on another instance, or after a restart, will not find the draft. Durable recovery would require a shared store. In every case the model must re-verify the details and the operator must confirm again; nothing is ever auto-confirmed.
- There is no non-Gemini voice fallback: if Gemini Live is unavailable the voice session cannot run. Manager/Admin copilots fall back to rule-based output, and the on-screen Confirm/Reject buttons work without model speech.
- Stale cycle-count protection is a recommendation guard (an AI "approve" is downgraded to "recount" when stock changed after submission); a Manager can still approve manually.
- The included procedure playbook is sample material, not approved site policy.
- Production deployment would require additional security, privacy, authorization, observability, operational and safety reviews.

FactoryVoice reports operational issues. It does not monitor machinery, control machines or replace established industrial safety procedures. Its triage and diagnostic suggestions are advisory only: they are generated from the operator's report and site playbook, not from live equipment data, and a human decides every action.

For further details, see the [FactoryVoice technical guide](FactoryVoice_BuildwithGemini_NeuralForge/README.md).

---

## 11. Security and Data Handling

- Keep `.env` files, cloud credentials, JWTs and signing secrets out of version control.
- AIMS mode passes the signed-in Viewer JWT to the embedded application through an origin-checked handoff and keeps it in memory for the session.
- Do not expose the mock CMMS API to untrusted networks.
- Do not use confidential operational documents in the sample knowledge base without an appropriate access-control and data-handling review.
- Review the project documentation before using real operational or personal data.

---

## 12. Detailed Project Documentation

For additional implementation and setup details, refer to the following guides:

| Documentation | Contents |
|---|---|
| [Root README](README.md) | Project overview, judge walkthrough, architecture and repository navigation |
| [FactoryVoice README](FactoryVoice_BuildwithGemini_NeuralForge/README.md) | Voice workflow, architecture, API behavior, demo scenarios, tests and limitations |
| [AIMS README](Automated_INV_Mgmt_System/fullstack-app/README.md) | Inventory management functionality, application setup, backend, frontend, database and testing |
| [Demo evidence](DEMO_EVIDENCE.md) | Test results, what was and was not measured, defects found, deployment probe |
| [Safety and failure tests](SAFETY_AND_FAILURE_TESTS.md) | Confirmation gate, noise, interruption, duplicates, privacy, authorization, failure handling |
| [Architecture and Gemini integration](ARCHITECTURE_AND_GEMINI_INTEGRATION.md) | Which Google components are used, responsibility split, workflow, state and limits |
| [In-AIMS Enterprise Assistant](ARCHITECTURE_AND_GEMINI_INTEGRATION.md) | Manager/Admin tab that calls the deployed ADK agent through `POST /api/ai/enterprise-agent`; role-gated, audited (`ENTERPRISE_AGENT_QUERY`), read-only; each question is screened by Model Armor first (this panel only, not the voice path). See architecture section 6a |
| [Read-only agent (ADK)](FactoryVoice_BuildwithGemini_NeuralForge/enterprise_agent/README.md) | Built, unit-tested, deployed to Agent Runtime and queried live; Gemini Enterprise registration blocked by licence |

---

## Built by Team NeuralForge

**FactoryVoice — Connecting conversational AI with warehouse operations.**

Our goal is to make operational workflows more accessible to warehouse and shop-floor operators while preserving validation, explicit confirmation and human oversight.

**Build with Gemini**
