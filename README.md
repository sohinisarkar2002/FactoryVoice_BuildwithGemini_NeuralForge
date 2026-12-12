# FactoryVoice — Voice-Driven Warehouse Workflows

**Build with Gemini · Team NeuralForge**

FactoryVoice is a multilingual, voice-enabled incident reporting and defective-item returns assistant integrated into the **Floor Operator Portal** of AIMS (Automated Inventory Management System).

Designed for warehouse and shop-floor operators, FactoryVoice makes operational reporting more accessible by allowing users to describe issues naturally in **English, Hindi, or Bengali**. Operators can use the voice assistant or continue using the existing manual workflows.

Powered by **Google Gemini Live**, FactoryVoice converts conversations into structured operational requests. It validates the details, checks for potential duplicates, reads back the proposed action, and submits the request to AIMS only after explicit operator confirmation.

The objective is to connect conversational AI with existing enterprise workflows while maintaining validation, accountability, and human oversight.

> **Important:** FactoryVoice is a hackathon prototype for operational reporting. It is not a safety system and does not monitor or control industrial machinery.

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

Safety model, applied everywhere:

- The AI proposes and a human confirms. Writes go through the existing role-checked endpoints, are idempotent, and are audited.
- Every feature has a deterministic rules fallback, so it still works with no model access or `AI_DISABLED=true`.
- Model output is validated and clamped. Safety keywords cannot be downgraded. Money and stock numbers are computed in code.
- "Ask FactoryVoice" has no write tools.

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

The latest full test run reported **170 passing Python tests**. The AIMS server's AI suites (`ai.test.ts`, `aiInsights.test.ts`) add 36 tests plus database-gated integration tests.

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
- The project team reports that the AIMS browser, API, Cloud SQL and FactoryVoice services are deployed and working. Repeatable end-to-end test evidence is not included here.
- The mock CMMS uses synthetic data and is unauthenticated. It is intended only for local demonstrations.
- Workflow session state is held in memory. After a dropped connection FactoryVoice restores only the operator's unconfirmed draft (read-back text, 30 minute TTL, no tokens stored); the model must re-verify the details and the operator must confirm again. Nothing is ever auto-confirmed.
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

---

## Built by Team NeuralForge

**FactoryVoice — Connecting conversational AI with warehouse operations.**

Our goal is to make operational workflows more accessible to warehouse and shop-floor operators while preserving validation, explicit confirmation and human oversight.

**Build with Gemini**
