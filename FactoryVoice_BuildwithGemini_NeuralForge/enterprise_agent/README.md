# FactoryVoice read-only agent (Google ADK)

A second way to reach AIMS data, separate from the voice app. It does **not** replace or modify Gemini Live.

## Status: deployed to Agent Runtime and queried live; NOT registered in Gemini Enterprise (licence required)

| Step | Status |
|---|---|
| Five GET-only tools over existing AIMS endpoints | Built; 14 offline tests pass (`tests/test_enterprise_agent.py`) |
| Agent definition loads in Google ADK 2.16.1 (`root_agent`, 5 tools) | Verified locally |
| Live model call (agent answering a question with Gemini) | **Not run.** Needs Vertex AI credentials and an AIMS token |
| Deployed to Agent Runtime | **Done** (13 Dec 2026): `projects/12448336060/locations/us-central1/reasoningEngines/1690266855874232320`, display name "FactoryVoice Read-Only Agent". Live queries answered through the AIMS read tools; a write request was refused |
| Registered in a Gemini Enterprise app | **Blocked.** The Discovery Engine API returned `FAILED_PRECONDITION: an active Gemini Enterprise license is not available`. An empty app `factoryvoice-operations` exists; no custom agent is registered in it |

Do not describe the project as a Gemini Enterprise integration until the last two rows are done and shown live.

## Why read-only

Enterprise chat cannot perform FactoryVoice's spoken read-back-then-confirm gate. So this agent has no write tool. The guarantee is in code, not the prompt:

- `AimsReadClient` has one method, `get`, and only five allowlisted paths. Anything else raises `ReadOnlyViolation` before a request is sent.
- Tool results are summaries: no reporter names, no free-text messages, and no cycle-count system stock or variance.
- AIMS still applies its own authentication and role checks. Use a **dedicated Manager account** for `AIMS_AGENT_TOKEN`; JWTs expire (8 h by default), so this is demo-grade, not a production credential design.

| Tool | AIMS endpoint (GET) |
|---|---|
| `get_incident_summary` | `/api/orders/incidents` |
| `get_low_stock_alerts` | `/api/low-stock-alerts` |
| `get_return_summary` | `/api/rma` |
| `get_order_pipeline_status` | `/api/orders/pipeline-status` |
| `get_cycle_counts_awaiting_review` | `/api/cycle-counts` |

These call the existing REST endpoints, so they are not byte-for-byte the same code as the admin-only "Ask FactoryVoice" tools in `aiAsk.ts`. No AIMS code was changed.

## Run locally

```powershell
python -m venv .venv-adk; .\.venv-adk\Scripts\Activate.ps1
python -m pip install -r FactoryVoice_BuildwithGemini_NeuralForge\enterprise_agent\requirements.txt
$env:AIMS_BASE_URL = "https://<your-aims-api>.run.app"
$env:AIMS_AGENT_TOKEN = "<Manager JWT>"
$env:GOOGLE_GENAI_USE_VERTEXAI = "true"; $env:GOOGLE_CLOUD_PROJECT = "<project>"; $env:GOOGLE_CLOUD_LOCATION = "global"
Set-Location FactoryVoice_BuildwithGemini_NeuralForge
adk web          # then pick "enterprise_agent" and ask: "how many open low-stock alerts are there?"
```

`ENTERPRISE_AGENT_MODEL` defaults to `gemini-3.5-flash`, the model the AIMS server uses. Confirm it is available to your project and region.

## Deploy and register

Deployed (13 Dec 2026) with the commands below, staged in a temp folder so the token never enters the repository:

```powershell
pip install "google-adk" "google-cloud-aiplatform[adk,agent_engines]>=2.2,<3"
# folder "factoryvoice_readonly" = a copy of this package plus a .env containing AIMS_BASE_URL, AIMS_AGENT_TOKEN, ENTERPRISE_AGENT_MODEL
adk deploy agent_engine --project dark-form-515416-v4 --region us-central1 --display_name "FactoryVoice Read-Only Agent" factoryvoice_readonly
```

Findings from the real deployment:

- `gemini-3.5-flash` is reachable on the **global** endpoint for this project; `us-central1` returned 404 for it and for `gemini-2.5-flash`. `agent.py` therefore pins `location="global"`.
- **Security caveat:** `adk deploy` stores `.env` values as plain deployment environment variables on the reasoning engine, so `AIMS_AGENT_TOKEN` is readable by anyone with `aiplatform.reasoningEngines.get`. Use a dedicated low-privilege Manager account, keep the 8-hour token short-lived, and rotate it. Do not reuse a personal or Admin token.
- Registration API call (`POST .../assistants/default_assistant/agents` with `adkAgentDefinition.provisionedReasoningEngine`) is accepted syntactically but returns `FAILED_PRECONDITION: ... an active Gemini Enterprise license is not available`. A licence must be allocated to the user (Gemini Enterprise console, then Users/licences), after which registering from the console or re-issuing the call is the remaining step.

Query the deployed agent directly (works without a Gemini Enterprise licence): `POST https://us-central1-aiplatform.googleapis.com/v1/projects/<project>/locations/us-central1/reasoningEngines/<id>:streamQuery?alt=sse` with `{"classMethod":"async_stream_query","input":{"user_id":"...","message":"..."}}`.