# FactoryVoice read-only agent (Google ADK)

A second way to reach AIMS data, separate from the voice app. It does **not** replace or modify Gemini Live.

## Status: deployed to Agent Runtime and queried live; NOT registered in Gemini Enterprise (licence required)

| Step | Status |
|---|---|
| Five GET-only tools over existing AIMS endpoints | Built; 18 offline tests pass (`tests/test_enterprise_agent.py`) |
| Agent definition loads in Google ADK 2.16.1 (`root_agent`, 5 tools) | Verified locally |
| Live model call (agent answering a question with Gemini) | **Done** on the deployed agent (13 Dec 2026): read-only questions answered through the tools; write requests refused |
| Deployed to Agent Runtime | **Done** (13 Dec 2026): `projects/12448336060/locations/us-central1/reasoningEngines/1690266855874232320`, display name "FactoryVoice Read-Only Agent". Live queries answered through the AIMS read tools; a write request was refused |
| Registered in a Gemini Enterprise app | **Blocked.** The Discovery Engine API returned `FAILED_PRECONDITION: an active Gemini Enterprise license is not available`. An empty app `factoryvoice-operations` exists; no custom agent is registered in it |

| Shown inside AIMS | **Done** (13 Dec 2026): Manager and Admin dashboards have an **Enterprise Assistant** tab that sends questions to this deployed agent through the AIMS server (`POST /api/ai/enterprise-agent`). It shows the answer, tools called and tool results, is role-gated and audited, and screens each question with Model Armor first. This is not a Gemini Enterprise screen |

Do not describe the project as a Gemini Enterprise integration until the registration row is done and shown live.

## Why read-only

Enterprise chat cannot perform FactoryVoice's spoken read-back-then-confirm gate. So this agent has no write tool. The guarantee is in code, not the prompt:

- `AimsReadClient` has one method, `get`, and only five allowlisted paths. Anything else raises `ReadOnlyViolation` before a request is sent.
- Tool results are summaries: no reporter names, no free-text messages, and no cycle-count system stock or variance.
- AIMS still applies its own authentication and role checks. The agent signs in with its own dedicated AIMS account (`AIMS_AGENT_EMAIL` + `AIMS_AGENT_PASSWORD`), keeps the short-lived JWT in memory only and signs in again once if it expires. No token is configured, stored or logged. The account has the Manager role because the cycle-count and low-stock endpoints require it; AIMS has no narrower read-only role, so this is the narrowest option available without changing AIMS.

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
$env:AIMS_AGENT_EMAIL = "<dedicated AIMS account>"; $env:AIMS_AGENT_PASSWORD = "<its password>"
$env:GOOGLE_GENAI_USE_VERTEXAI = "true"; $env:GOOGLE_CLOUD_PROJECT = "<project>"; $env:GOOGLE_CLOUD_LOCATION = "global"
Set-Location FactoryVoice_BuildwithGemini_NeuralForge
adk web          # then pick "enterprise_agent" and ask: "how many open low-stock alerts are there?"
```

`ENTERPRISE_AGENT_MODEL` defaults to `gemini-3.5-flash`, the model the AIMS server uses. Confirm it is available to your project and region.

## Deploy and register

Deployed (13 Dec 2026) with the commands below, staged in a temp folder so the token never enters the repository:

```powershell
pip install "google-adk" "google-cloud-aiplatform[adk,agent_engines]>=2.2,<3"
# folder "factoryvoice_readonly" = a copy of this package plus .agent_engine_config.json whose env_vars hold AIMS_BASE_URL, AIMS_AGENT_EMAIL, ENTERPRISE_AGENT_MODEL and AIMS_AGENT_PASSWORD as {"secret":"factoryvoice-agent-password","version":"latest"}. Do not use a .env for the password.
adk deploy agent_engine --project dark-form-515416-v4 --region us-central1 --display_name "FactoryVoice Read-Only Agent" factoryvoice_readonly
```

Findings from the real deployment:

- `gemini-3.5-flash` is reachable on the **global** endpoint for this project; `us-central1` returned 404 for it and for `gemini-2.5-flash`. `agent.py` therefore pins `location="global"`.
- **Secrets:** the first deployment passed a Manager JWT through `.env`, which Agent Runtime stored as a plain environment variable. That was a weakness and was fixed on 13 Dec 2026: the account was disabled (the token returned 403), the agent was redeployed with `AIMS_AGENT_PASSWORD` as a Secret Manager reference (`secret_env`, secret `factoryvoice-agent-password`, read by the Agent Runtime service agent only), and the old token no longer appears in the engine configuration. Plain env vars now hold only the AIMS URL, the account e-mail and the model name. A secret reference is injected at runtime, but the password still belongs to a reusable account: rotate it if it is ever exposed.
- Registration API call (`POST .../assistants/default_assistant/agents` with `adkAgentDefinition.provisionedReasoningEngine`) is accepted syntactically but returns `FAILED_PRECONDITION: ... an active Gemini Enterprise license is not available`. A licence must be allocated to the user (Gemini Enterprise console, then Users/licences), after which registering from the console or re-issuing the call is the remaining step.

Query the deployed agent directly (works without a Gemini Enterprise licence): `POST https://us-central1-aiplatform.googleapis.com/v1/projects/<project>/locations/us-central1/reasoningEngines/<id>:streamQuery?alt=sse` with `{"classMethod":"async_stream_query","input":{"user_id":"...","message":"..."}}`.