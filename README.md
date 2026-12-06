# FactoryVoice — Voice-Driven Warehouse Workflows

**Build with Gemini · NeuralForge**

FactoryVoice is a voice-first prototype for reporting warehouse incidents and requesting defective-item returns from the AIMS (Automated Inventory Management System) Viewer. Operators can speak in English, Hindi, or Bengali. Gemini Live interprets the request, and the application validates and reads back a proposed action before it submits anything.

FactoryVoice reports operational issues; it is **not a safety system** and does not monitor or control machinery. This repository contains a hackathon prototype, not a production-certified service.

## What is in this repository

This workspace contains the FactoryVoice application and the AIMS application it integrates with:

```text
.
├── README.md
├── FactoryVoice_BuildwithGemini_NeuralForge/
│   ├── backend/       # Workflow, AIMS/CMMS adapters, policies, mock API
│   ├── gemini-api/    # FastAPI voice app, Gemini Live transport, browser UI
│   ├── knowledge/     # Sample warehouse incident playbook
│   ├── tests/         # FactoryVoice Python tests
│   └── README.md      # Detailed FactoryVoice architecture and demo guide
└── Automated_INV_Mgmt_System/
    └── fullstack-app/
        ├── client/    # React/Vite AIMS Viewer
        └── server/    # Node/Express API, migrations, tests
```

The `backend` directory is a Python package shared by `gemini-api/main.py`: it contains the adapters, workflow and policy logic imported by the voice app. Keep it alongside `gemini-api` inside the FactoryVoice project. The app adds the FactoryVoice project root to Python's module path when it starts.

## Current capabilities

- Real-time audio conversations through Gemini Live, with text input as a fallback.
- Incident reports for machine, SKU, location, and other warehouse issues; defective-item return requests for verified SKUs.
- Explicit read-back and confirmation before submission, duplicate checks, idempotency, and audited workflow steps.
- Authenticated AIMS mode that uses the signed-in Viewer user's JWT and writes through AIMS APIs.
- Optional mock mode with synthetic data for local demonstrations; it does not write to AIMS.
- Read-only incident-history summaries in the AIMS incident workflow.
- Optional photo assistance and search over the included sample incident playbook.

For the detailed workflow, demo scenarios, API behavior, and known limitations, see the [FactoryVoice project guide](FactoryVoice_BuildwithGemini_NeuralForge/README.md). For AIMS setup and scripts, see the [AIMS full-stack guide](Automated_INV_Mgmt_System/fullstack-app/README.md).

## Run FactoryVoice locally

### Requirements

- Python 3.12 (as specified by the FactoryVoice project guide).
- Google Cloud CLI and a Google Cloud project with Vertex AI access for Gemini Live.
- Application Default Credentials with permission to use Vertex AI.
- For the integrated experience: the AIMS API, AIMS Viewer, and a configured AIMS database.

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

Edit `gemini-api\.env` and set the AIMS API URL, the exact AIMS and FactoryVoice browser origins, and a private `FACTORYVOICE_CONFIRMATION_SECRET`. The example file lists the primary settings; the table below also documents optional settings. `AIMS_BASE_URL` and `FACTORYVOICE_CONFIRMATION_SECRET` are required when `CMMS_MODE=aims`; `PROJECT_ID` selects the Vertex AI project. Do not commit `.env` or real credentials.

Start the AIMS server and client using their own setup instructions. Configure the AIMS client with `VITE_FACTORYVOICE_URL=http://localhost:8000`, then start FactoryVoice from its project directory:

```powershell
Set-Location .\gemini-api
python main.py
```

Open FactoryVoice from the signed-in AIMS Viewer, under **Incident Reports** or **Return Requests**. In AIMS mode, opening FactoryVoice directly does not provide the authenticated Viewer session needed to submit requests.

The same voice app can also be launched from its directory with `python main.py` as in the error report: `main.py` adds its parent FactoryVoice directory to `sys.path` before importing `backend`. If `ModuleNotFoundError: No module named 'backend'` persists, confirm that `backend\__init__.py` exists one level above `gemini-api` and that you are running the expected copy of `main.py`.

### Mock demonstration mode

Set `CMMS_MODE=mock` in `gemini-api\.env` to use the synthetic CMMS demonstration instead of AIMS. The mock API is a separate service; start it from the FactoryVoice project directory in another terminal:

```powershell
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8100
```

The mock API uses synthetic data and has demo/admin endpoints. Do not expose it as a production service. The voice app defaults the mock CMMS URL to `http://localhost:8100`.

## Run tests

From the FactoryVoice project directory, install the dependencies above and run:

```powershell
python -m pytest -q
```

The FactoryVoice Python tests do not require Gemini credentials or live model access. They do not validate live voice recognition or prove the AIMS app works against a particular deployment. The detailed guide records the project's last reported test run; run the command above to obtain a result for the checkout and environment you are using.

The AIMS server also defines a separate integration-test command (`npm run test:integration`) in its server package. Consult the AIMS guide for its environment and database requirements before running it.

## Configuration at a glance

FactoryVoice loads its environment from `gemini-api/.env` when started in the documented `gemini-api` working directory. The checked-in [`gemini-api/.env.example`](FactoryVoice_BuildwithGemini_NeuralForge/gemini-api/.env.example) is the source of truth for setting names.

| Setting | Purpose |
|---|---|
| `PROJECT_ID`, `LOCATION`, `MODEL` | Google Cloud Vertex AI project, region, and Gemini Live model |
| `PORT` | FactoryVoice HTTP/WebSocket port (default `8000`) |
| `CMMS_MODE` | `aims` for authenticated AIMS integration (default), or `mock` for the synthetic demo |
| `AIMS_BASE_URL` | AIMS API origin; required in AIMS mode |
| `AIMS_PARENT_ORIGIN` | Exact browser origin of the embedding AIMS Viewer |
| `FACTORYVOICE_ORIGIN` | Exact browser origin serving FactoryVoice |
| `FACTORYVOICE_CONFIRMATION_SECRET` | Private signing secret; required in AIMS mode |
| `CMMS_URL` | Mock CMMS API URL (default `http://localhost:8100`) |

Vertex AI authentication uses Google Cloud Application Default Credentials; the code does not use a `GEMINI_API_KEY` setting. For AIMS database settings and migrations, use the AIMS server's own documentation.

## Readiness and limitations

The repository implements the end-to-end prototype, but deployment readiness depends on the environment and operational controls. In particular:

- Automated tests cover Python workflow and adapter behavior; Gemini Live audio quality and recognition accuracy need separate live evaluation.
- Team-reported manual voice testing is not a repeatable benchmark with published per-language, noise, or end-to-end latency results.
- The project team reports that the AIMS browser, API, Cloud SQL, and FactoryVoice services are deployed and working. Repeatable end-to-end test evidence is not included here.
- The mock CMMS is synthetic and unauthenticated. It is only for local demos.
- Session workflow state is held in memory; a disconnected session cannot resume a pending proposal.
- The included procedure playbook is a sample, not approved site policy. Do not add confidential site documents without an access-control and data-handling review.
- Complete production deployment requires environment-specific security, privacy, authorization, observability, operational, and safety review.

See [Known limitations](FactoryVoice_BuildwithGemini_NeuralForge/README.md#known-limitations) and the [path to production](FactoryVoice_BuildwithGemini_NeuralForge/README.md#path-to-production) for additional detail.

## Security and data handling

- Keep `.env` files, cloud credentials, JWTs, and signing secrets out of version control.
- AIMS mode passes the signed-in Viewer JWT to the embedded app through an origin-checked handoff and keeps it in memory for the session.
- Do not expose the mock CMMS API to untrusted networks; its demo controls are not production authorization controls.
- Review the project guide's privacy notes and deployment requirements before using real operational or personal data.

## License

No license is specified for the FactoryVoice project at this workspace root. Treat FactoryVoice as all rights reserved unless its owner adds a license. The nested AIMS project has its own license; see its directory for terms that apply to that component.
