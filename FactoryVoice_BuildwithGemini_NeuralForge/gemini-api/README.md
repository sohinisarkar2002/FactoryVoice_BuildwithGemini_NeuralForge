# FactoryVoice browser app

This FastAPI app serves the FactoryVoice browser UI and streams audio to Gemini Live. In the normal `CMMS_MODE=aims`
configuration, it is embedded in the signed-in AIMS Viewer Dashboard. Confirmed incident reports go through the AIMS
API and are stored in the shared AIMS incident history.

## Run locally

Install dependencies from this directory, authenticate to Google Cloud, and configure the required values in
`.env` using `.env.example` as a reference:

```powershell
pip install -r requirements.txt
gcloud auth application-default login
python main.py
```

Start the AIMS API and client separately, set `VITE_FACTORYVOICE_URL` in the AIMS client, then launch FactoryVoice
from **AIMS Viewer → Incident Reports**. Directly opening `http://localhost:8000` in AIMS mode has no authenticated
Viewer session and cannot create incidents.

The embedded app receives the AIMS JWT through origin-checked `postMessage`, keeps it in memory, and sends it only in
the initial WebSocket authentication message. The operator chooses English, Hindi, or Bengali before connecting.

In either Viewer voice workflow, operators can also ask for an exact SKU's stock and aisle/rack/bin, their own recent
incident status/resolution-event history, and their own return-request statuses. These are read-only AIMS queries.
Inventory lookup uses a Viewer-only API projection that omits unit cost, supplier, and user audit metadata; incident
history is filtered by the authenticated reporter in AIMS, and return history uses AIMS's existing Viewer-scoped list.
In the Incident Reports workflow, a replenishment request for a verified SKU is recorded as an AIMS inventory
incident for manager review; it does not create a purchase order or change stock.

## Dashboard summaries

In the signed-in **AIMS Viewer → Incident Reports** workflow:

- The proposal panel displays the verified target, incident type, fault categories, reported operating state,
  safety concern, deterministic priority, and the exact `aiSummary` preview submitted to AIMS. After successful
  submission, the panel identifies that summary as sent.
- **Refresh summary** loads read-only aggregate incident history through the authenticated FactoryVoice WebSocket
  session. It shows counts by operator-selected language, incident type and status, fault categories, recurring
  assets, open-incident age, and recent monthly totals. Reporter names and incident descriptions are not displayed.
- The latency badge shows approximate input-transcription-event-to-first-audio latency, rolling p50/p95, and the
  share of the latest 30 replies below one second. This is a per-session estimate, not a sub-second guarantee.

The aggregate-history panel is specific to AIMS incident mode; it is not shown for defective-item return sessions or
the standalone mock demo.

## Modes

- `CMMS_MODE=aims` (default): requires `AIMS_BASE_URL` and `FACTORYVOICE_CONFIRMATION_SECRET`; saves confirmed
  reports through AIMS.
- `CMMS_MODE=mock`: optional standalone demonstration with synthetic data. It does not write to AIMS.

See the project [README](../README.md) for all settings, integration steps, testing, and deployment guidance. Never
commit `.env`, AIMS tokens, or confirmation secrets.

The repository's latest full test run completed with **170 passed**. Manual live-voice testing is reported by the
project team; a repeatable benchmark (`python -m benchmarks.run`, see the project README) now covers confirmation accuracy per language and noise condition plus backend latency; live speech-recognition accuracy still needs recorded audio.
The dashboard's AIMS summaries have not been verified against a live AIMS browser session in this test run.
