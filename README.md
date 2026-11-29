# FactoryVoice

Voice-first agentic workflow for factory maintenance. An operator reports a machine fault by voice in Bengali,
Hindi, English or a mix. A Gemini Live agent verifies the machine, checks for duplicate tickets, reads the ticket back,
and creates a work order only after explicit confirmation. Urgent tickets and tickets on critical machines go to a
human supervisor for approval.

> **Honest status.** The CMMS is a **mock** REST service and all factory data is **synthetic**. No real SAP PM, IBM
> Maximo or plant system is connected. The CMMS adapter boundary
> ([`backend/cmms_adapter.py`](backend/cmms_adapter.py)) is where an authorised connector would be added later.
> FactoryVoice reports and routes maintenance requests. It is not a safety system and does not control machinery.

## Hackathon brief mapping

| Brief item | Where it lives |
|---|---|
| Target user and setting | Shop-floor operators at noisy machines, phone or kiosk, with a text fallback |
| Operational friction | Fault reports are verbal, duplicated, mis-transcribed and re-keyed into a CMMS by hand |
| Native audio, interruptions, code-switching | Gemini Live native audio. Barge-in is shown in the action log. The prompt covers Hinglish and Banglish ([`backend/prompt.py`](backend/prompt.py)) |
| Tool and API calling | 7 declared tools ([`backend/workflow.py`](backend/workflow.py)) call the CMMS REST API through the adapter |
| Multi-step orchestration | verify, duplicate check, propose, read-back, confirm, create, approve, undo |
| Exception handling | NOT_FOUND ID, unclear audio, duplicate ticket, decommissioned machine, CMMS down, correction, decline |
| Human in the loop | Supervisor approval for URGENT or CRITICAL tickets. Human handoff tool. The agent can never approve |
| Transaction safety | Spoken read-back, HMAC confirmation token, idempotency key, atomic transaction, undo |
| Workflow visibility | Dashboard: state stepper, action timeline with per-tool and end-to-end latency, live CMMS and audit view |
| Acoustic resilience | Browser echo-cancel, noise-suppress and auto-gain. Built-in factory-noise generator. Repeat-on-doubt rule. Text fallback |

## Architecture

```mermaid
flowchart LR
  Op[Operator mic / text] -->|WebSocket PCM| App[Voice app main.py]
  App <-->|Gemini Live, tool calls| G[Gemini Live API on Vertex AI]
  App --> WF[WorkflowSession: gates, proposal, confirmation]
  WF --> AD[CmmsAdapter]
  AD -->|REST + Idempotency-Key| CM[Mock CMMS FastAPI :8100]
  CM --> DB[(SQLite: machines, work_orders, idempotency_keys, audit_events)]
  Dash[Dashboard] -->|poll + supervisor decisions| CM
  App -->|state, tool calls, latency| Dash
```

Safety rules are enforced in deterministic code, not only in the prompt:

1. A machine ID is usable only after the backend returned `VERIFIED` in this session.
2. The duplicate check is mandatory before a proposal. An open similar ticket blocks creation until the operator says
   it is a different problem.
3. The model cannot confirm in the same turn as the read-back. A fresh operator utterance must classify as a clear
   yes (English, Hindi or Bengali, native script or Roman). Any hint of "no" or "wait" fails safe. The on-screen
   Confirm button is the alternative.
4. `create_work_order` needs an HMAC token bound to the exact payload and a stable idempotency key. Retries return the
   original work-order ID. Concurrent double-submits create exactly one.
5. The ticket ID the agent speaks comes only from the CMMS response.

## Run it

```powershell
pip install -r requirements.txt
gcloud auth application-default login            # Vertex AI credentials
copy .env.example plain-js-python-sdk-demo-app-main\.env   # then edit PROJECT_ID

# terminal 1: mock CMMS
python database/init_db.py --reset
uvicorn backend.cmms_api:app --port 8100

# terminal 2: voice app + dashboard
cd plain-js-python-sdk-demo-app-main
python main.py                                   # http://localhost:8000
```

Use Chrome with speakers (not headphones) if you want the built-in "Factory noise" button to reach the mic.

**Entry points.** You run two processes. `plain-js-python-sdk-demo-app-main/main.py` is the application you open in the
browser (voice app, dashboard, Gemini Live). `backend/cmms_api.py` is the mock CMMS it calls over REST. Start the CMMS
first.

## Demo script (about 4 minutes)

1. **Happy path, code-switched.** "M-12 mein overheating ho rahi hai aur awaaz bhi ajeeb hai." The agent verifies M-12,
   finds no duplicate, reads back and asks. Say "haan kar do". The dashboard shows `WO-00043`.
2. **Interruption and correction.** While the agent reads back, interrupt: "nahi nahi, machine band hai". The log
   shows Barge-in, the proposal is rebuilt as STOPPED, and nothing was written.
3. **Exception: unknown ID.** "M-99 par problem hai." The agent says NOT_FOUND and refuses to guess. The audit trail
   shows the refused lookup.
4. **Duplicate.** "M-101 e noise hochhe" in Bengali. The agent finds `WO-00042` and does not create a new ticket.
5. **Human in the loop.** "M-105 mein dhuan nikal raha hai" (smoke on a critical machine). The agent hands off with
   urgency. If a ticket is created it goes to `PENDING_APPROVAL`. Approve it as the supervisor in the CMMS panel.
6. **Noise.** Switch on Factory noise and repeat step 1. Watch for clarification rather than guessing.
7. **Undo.** "Undo, galti ho gayi." The ticket becomes `CANCELLED`.
8. Point to the latency badge, the action timeline, the metrics and the audit trail.

## Tests

```powershell
python -m pytest -q
```

The 63 tests cover ID verification (case, whitespace, wrong prefix, missing digits), duplicate rules (open, closed,
similar-but-different), confirmation gating (yes, no, correction, noise, multilingual), idempotency (replay, key
conflict, concurrent submits, timeout-after-commit retry), approval and undo, failure injection (no partial write, no
false success), REST status codes and the adapter.

## Measured vs claimed

- **Measured now:** the automated tests above. The latency badge is a server-side approximation from end of operator
  speech to first agent audio byte.
- **Not measured yet:** accuracy on real noisy recordings, per-language word-error rates, real time saved per ticket.
  Record these during the noise and language test runs (plan Phase 7) before putting numbers on slides.
- **Not claimed:** perfect noise cancellation, a live CMMS integration, or production readiness.

## Layout

```
backend/        mock CMMS (FastAPI), policy rules, adapter, workflow gateway, prompt
database/       schema, synthetic seed, reset
tests/          pytest suite
plain-js-python-sdk-demo-app-main/   Gemini Live reference app, extended (main.py, gemini_live.py, frontend/)
```
