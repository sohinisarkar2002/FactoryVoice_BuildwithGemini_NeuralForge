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

## Modes

- `CMMS_MODE=aims` (default): requires `AIMS_BASE_URL` and `FACTORYVOICE_CONFIRMATION_SECRET`; saves confirmed
  reports through AIMS.
- `CMMS_MODE=mock`: optional standalone demonstration with synthetic data. It does not write to AIMS.

See the project [README](../README.md) for all settings, integration steps, testing, and deployment guidance. Never
commit `.env`, AIMS tokens, or confirmation secrets.
