# FactoryVoice — Architecture and Gemini Integration

What Gemini does, what ordinary code does, and exactly which Google products are and are not used. Statements here were checked against the source files named in each row.

> Gemini interprets and recommends; deterministic application logic validates and controls execution.

## 1. Google / Gemini components: status

| Component | Status | Evidence |
|---|---|---|
| **Gemini Live** (native-audio model `gemini-live-2.5-flash-native-audio`, region `us-central1`) via **Vertex AI** | **Implemented and deployed** | `gemini-api/gemini_live.py` uses `genai.Client(vertexai=True, …)`, audio response modality, input and output transcription. Model and location are the defaults in `gemini-api/main.py` and the deployed settings |
| **Gemini on Vertex AI** (`gemini-3.5-flash`, location `global`) for the Manager/Admin copilots | **Implemented and deployed** | `server/src/services/aiClient.ts` calls the Vertex `…:generateContent` REST endpoint with Application Default Credentials. Optional: `AI_DISABLED=true` or no project turns it off |
| **Vertex AI Search** grounding | Code exists; **not enabled** | `backend/semantic_search.py` runs only when `VERTEX_DATA_STORE_ID` is set; it is not set on the deployed service |
| **Google ADK read-only agent** | **Deployed to Agent Runtime; queried live** | `enterprise_agent/` (18 offline tests). Reasoning engine `1690266855874232320` (us-central1) called AIMS read-only tools through Gemini 3.5 Flash (global endpoint) and refused a write request |
| **Gemini Enterprise** | **App shell created; not integrated** | App `factoryvoice-operations` exists (global, Enterprise tier) but has an empty data store and no registered custom agent. Registration was attempted and rejected: no active Gemini Enterprise licence for the account |

Do not describe the project as a Gemini Enterprise deployment. The running application uses Gemini Live and Gemini on Vertex AI only.

## 2. Who does what

| Responsibility | Implemented by | Where |
|---|---|---|
| Real-time voice conversation, speech in and out | Gemini Live | `gemini-api/gemini_live.py` |
| Interpreting the operator's request (including mixed-language speech) and choosing which declared tool to call | Gemini, constrained by the system prompt and the tool schema | `backend/prompt_aims.py`, `backend/workflow.py` (`*_tool_declarations`) |
| Looking up machines, SKUs and existing records | Application code calling authenticated AIMS APIs | `backend/aims_adapter.py` |
| SKU, machine, quantity and state validation | Application code; the model cannot self-certify an ID | `backend/workflow.py`, `backend/policy.py` |
| Priority and approval rules | Deterministic policy code | `backend/policy.py` |
| Role and authorization checks | AIMS backend (`authorizeRole`) plus a role check when the session opens | `server/src/routes/*.ts`, `AimsAdapter.validate_session` |
| Stock and variance calculation | Deterministic AIMS code | `CycleCountController.ts` |
| Deciding whether the operator confirmed | A keyword classifier over the **session's own transcript**, never the model's claim | `classify_confirmation` in `backend/workflow.py` |
| Writes | Authenticated AIMS APIs with a signed confirmation token and an idempotency key | `AimsAdapter.create_*` |
| Final approval | Explicit human confirmation (a new operator utterance after the read-back, or the on-screen Confirm button), then Manager review in AIMS | `confirm_and_create_work_order`, `ui_confirm` |
| Manager/Admin summaries and advice | Gemini, advisory only, with rule-based fallback | `server/src/services/ai*.ts` |

## 3. Voice workflow (operator)

```mermaid
sequenceDiagram
    participant Op as Operator (browser)
    participant FV as FactoryVoice server (FastAPI)
    participant G as Gemini Live (Vertex AI)
    participant A as AIMS API
    Op->>FV: WebSocket + AIMS JWT + language + flow
    FV->>A: GET /api/auth/me (role must match the flow)
    A-->>FV: user, role
    Op->>G: speech (via FV)
    G->>FV: tool call (e.g. lookup)
    FV->>A: authenticated GET
    A-->>FV: authoritative record
    FV-->>G: tool result
    G->>FV: propose_*(validated arguments)
    FV-->>G: proposal + signed token + read-back text
    G-->>Op: spoken read-back ("not saved yet")
    Op->>G: new utterance: "haan, kar do"
    G->>FV: confirm_*(proposal_id)
    Note over FV: Needs a NEW operator utterance after the read-back,<br/>classified YES from the session transcript. Else blocked.
    FV->>A: POST with signed token + idempotency key
    A-->>FV: created, or ALREADY_PROCESSED
    FV-->>G: result (never claim success on error)
    G-->>Op: spoken outcome
```

Enforced in code, not only in the prompt: a proposal cannot be confirmed before its read-back has finished, in the same turn that created it, after a decline or correction, from a different session, after a payload change, or from a replaced proposal.

## 4. Flows and tools

| Flow (`?flow=`) | Session class | Role required | Writes |
|---|---|---|---|
| `incident` | `AimsWorkflowSession` | Viewer | Incident |
| `return` | `AimsReturnWorkflowSession` | Viewer | Return request |
| `count` | `AimsCycleCountWorkflowSession` | Viewer | Blind cycle count (physical count only) |
| `manager` | `AimsManagerWorkflowSession` | Manager | Review decisions, after the same read-back and confirmation gate |

The system prompt for each flow carries the same mixed-language and noisy-speech rules (`CODE_SWITCHING_RULES`).

## 5. Blind cycle count

The Viewer's count is submitted without the system stock. The count flow's tool set is only `lookup_count_sku`, `propose_cycle_count` and `confirm_and_create_cycle_count`. `lookup_count_sku` returns just the item id, SKU and name (`AimsAdapter.lookup_item`), and the stock-returning `lookup_inventory_stock` tool is **not** in that flow's tool mapping. A sentinel-value test confirms the stock figure appears nowhere the model or the UI state can see. AIMS stores the count, computes the variance, and the Viewer API returns `systemCount` and `variance` as `null` until a Manager reviews. A Manager sees both and approves or rejects; approval changes stock in AIMS.

## 6. Read-only Enterprise agent (deployed to Agent Runtime; not registered in Gemini Enterprise)

A separate Python package, `enterprise_agent/`, built with Google ADK. It exposes five GET-only summaries (incidents, low stock, returns, order pipeline, cycle counts awaiting review). `AimsReadClient` has a single `get` method and an allowlist of five paths, so a write is structurally impossible rather than just discouraged. It does not replace Gemini Live and does not change AIMS. See `enterprise_agent/README.md` for the run and deploy steps and for what is unverified.

It deliberately has no write tools: Enterprise chat cannot perform the spoken read-back-then-confirm gate that protects FactoryVoice's writes.

## 6a. In-AIMS Enterprise Operations Assistant (proxy to the deployed ADK agent)

Manager and Admin dashboards have an **Enterprise Assistant** tab. It is not a new chatbot: it calls the already-deployed read-only ADK agent (reasoning engine `1690266855874232320`) through `POST /api/ai/enterprise-agent` on the AIMS server.

| Property | Implementation |
|---|---|
| Credential handling | The browser never receives a Google credential. The AIMS server calls Agent Runtime with its own service account (`aims-api-run`, `roles/aiplatform.user`). |
| Role enforcement | Route allows Manager and Admin only; a Viewer receives 403 (covered by `api.integration.test.ts`). The agent reads AIMS as the `fv-agent` Manager service account through five GET-only tools. |
| What the UI shows | The answer, tools called, each tool result (collapsible), the asking role, and the model reported by the agent. |
| Refusals | Write requests (for example "Delete all low stock alerts") reach the agent, which has no write tool, so it answers read-only. |
| Audit | Each call writes an `ENTERPRISE_AGENT_QUERY` audit row: user, role, question (first 200 chars), outcome and tool names. |
| Error handling | If the agent is unconfigured the server returns 503; if it is unreachable it returns 502 with a generic message and writes an audit row with outcome `ERROR`. |
| Model Armor | Every question is screened with Model Armor (template `factoryvoice-agent`, us-central1: prompt-injection/jailbreak, harmful content, malicious URLs, sensitive data) **before** it reaches the agent. A match returns HTTP 400 and the agent is never called. If screening is configured but fails, the request fails closed (HTTP 502). Each outcome is audited (`BLOCKED_BY_MODEL_ARMOR`, `SCREENING_ERROR`, `screened: true`). Scope: this covers the in-AIMS panel only. The FactoryVoice Gemini Live voice path and a direct call to the Agent Runtime endpoint are **not** screened by it. |
| Not done | This panel is not Gemini Enterprise registration. |
## 7. Data and state

| Item | Where it lives | Caveat |
|---|---|---|
| Incidents, returns, counts, audit history | AIMS PostgreSQL (system of record) | |
| AIMS JWT | Held by the adapter for the session; not logged | 8-hour expiry |
| Unconfirmed voice draft (read-back text only, no tokens) | Local SQLite file on the Cloud Run instance, 30-minute TTL | **Not durable**: instances restart and scale independently, so a reconnect may land on an instance that has no draft. A draft is never auto-confirmed |
| Mock-mode CMMS | Local SQLite | Demo only; supports undo. AIMS mode has no undo: the operator is told to contact a supervisor, which preserves the audit trail |

## 8. Known limits

- No live microphone session was run for this evidence; speech recognition, noise, echo and barge-in behaviour are unmeasured.
- Handoff to a human is recorded locally and does not send a supervisor notification.
- Services were redeployed on 13 Dec 2026 with `--clear-base-image` (aims-api) and unchanged env vars and secrets. Keep using `--update-env-vars` (not `--set-env-vars`, which replaces the managed set).
- Latency shown in the UI is labelled "est. latency": the latest transcript chunk to the first audio byte, server-side. It is not end-to-end workflow time.
- See [`SAFETY_AND_FAILURE_TESTS.md`](SAFETY_AND_FAILURE_TESTS.md) and [`DEMO_EVIDENCE.md`](DEMO_EVIDENCE.md) for what was tested and what was not.
