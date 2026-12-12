import asyncio
import json
import logging
import os
import sys
import time
from pathlib import Path
from urllib.parse import urlsplit

from dotenv import load_dotenv
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

# The FactoryVoice backend package (mock CMMS, adapter, workflow) lives one level above this reference app.
BASE_DIR = Path(__file__).resolve().parent
PROJECT_ROOT = BASE_DIR.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from backend.cmms_adapter import RestCmmsAdapter  # noqa: E402
from backend.aims_adapter import AimsAdapter  # noqa: E402
from backend.image_input import decode_operator_image  # noqa: E402
from backend.security import (  # noqa: E402
    configured_origin,
    is_allowed_factoryvoice_origin,
)
from backend.session_store import SessionStore, resume_note, session_key  # noqa: E402
from backend.prompt import SYSTEM_PROMPT  # noqa: E402
from backend.prompt_aims import (  # noqa: E402
    AIMS_COUNT_SYSTEM_PROMPT,
    AIMS_MANAGER_SYSTEM_PROMPT,
    AIMS_RETURN_SYSTEM_PROMPT,
    AIMS_SYSTEM_PROMPT,
)
from backend.workflow import (  # noqa: E402
    AimsCycleCountWorkflowSession,
    AimsWorkflowSession,
    AimsManagerWorkflowSession,
    AimsReturnWorkflowSession,
    WorkflowSession,
    aims_cycle_count_tool_declarations,
    aims_return_tool_declarations,
    aims_manager_tool_declarations,
    aims_tool_declarations,
    tool_declarations,
)
from gemini_live import GeminiLive  # noqa: E402

# Load environment variables
load_dotenv()

# Configure logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

# Configuration
PROJECT_ID = os.getenv("PROJECT_ID", "dark-form-515416-v4")
LOCATION = os.getenv("LOCATION", "us-central1")
MODEL = os.getenv("MODEL", "gemini-live-2.5-flash-native-audio")
# CMMS_URL = os.getenv("CMMS_URL", "http://localhost:8100")
CMMS_URL = os.getenv("CMMS_URL", "http://localhost:8100")
CMMS_MODE = os.getenv("CMMS_MODE", "aims").strip().lower()

if CMMS_MODE not in ("mock", "aims"):
    raise ValueError("CMMS_MODE must be either 'mock' or 'aims'.")

if CMMS_MODE == "aims":
    AIMS_BASE_URL = os.getenv("AIMS_BASE_URL", "").rstrip("/")
    FACTORYVOICE_CONFIRMATION_SECRET = os.getenv(
        "FACTORYVOICE_CONFIRMATION_SECRET", ""
    )
    AIMS_PARENT_ORIGIN = configured_origin(
        os.getenv("AIMS_PARENT_ORIGIN"),
        "http://localhost:5173",
    )
    FACTORYVOICE_ORIGIN = configured_origin(
        os.getenv("FACTORYVOICE_ORIGIN"),
        "http://localhost:8000",
    )
    if not AIMS_BASE_URL or not FACTORYVOICE_CONFIRMATION_SECRET:
        raise ValueError(
            "AIMS_BASE_URL and FACTORYVOICE_CONFIRMATION_SECRET are required in AIMS mode."
        )
    for setting_name, setting_value in (
        ("AIMS_BASE_URL", AIMS_BASE_URL),
        ("AIMS_PARENT_ORIGIN", AIMS_PARENT_ORIGIN),
        ("FACTORYVOICE_ORIGIN", FACTORYVOICE_ORIGIN),
    ):
        parsed_url = urlsplit(setting_value)
        if (
            parsed_url.scheme not in ("http", "https")
            or not parsed_url.netloc
            or parsed_url.username is not None
            or parsed_url.password is not None
            or parsed_url.query
            or parsed_url.fragment
            or parsed_url.path not in ("", "/")
        ):
            raise ValueError(f"{setting_name} must be an HTTP(S) origin without credentials or a path.")
        if os.getenv("NODE_ENV") == "production" and parsed_url.scheme != "https":
            raise ValueError(f"{setting_name} must use HTTPS in production.")
else:
    AIMS_PARENT_ORIGIN = ""
    FACTORYVOICE_ORIGIN = ""

# Unconfirmed voice drafts survive a dropped connection (30 min TTL, no tokens stored).
session_store = SessionStore()

# Optional: append one JSON line per voice turn for `python -m benchmarks.run --latency-log`.
LATENCY_LOG = os.getenv("FACTORYVOICE_LATENCY_LOG", "").strip()

# Initialize FastAPI
app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=[FACTORYVOICE_ORIGIN] if FACTORYVOICE_ORIGIN else ["*"],
    # Authentication is a Bearer token sent explicitly, never a cross-origin cookie.
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Serve static files
app.mount("/static", StaticFiles(directory=str(BASE_DIR / "frontend")), name="static")


@app.get("/")
async def root():
    return FileResponse(str(BASE_DIR / "frontend" / "index.html"))


@app.get("/config")
async def config():
    """Non-secret settings the dashboard needs."""
    # return {"cmms_url": CMMS_URL, "model": MODEL, "location": LOCATION}
    return {
        "cmms_mode": CMMS_MODE,
        "cmms_url": CMMS_URL if CMMS_MODE == "mock" else None,
        "parent_origin": AIMS_PARENT_ORIGIN or None,
        "model": MODEL,
        "location": LOCATION,
    }


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    """WebSocket endpoint for Gemini Live."""
    origin = websocket.headers.get("origin")
    if CMMS_MODE == "aims" and not is_allowed_factoryvoice_origin(
        origin,
        FACTORYVOICE_ORIGIN,
    ):
        await websocket.close(code=1008, reason="Origin not allowed.")
        return
    await websocket.accept()

    logger.info("WebSocket connection accepted")

    if CMMS_MODE == "aims":
        try:
            auth_message = await asyncio.wait_for(websocket.receive_json(), timeout=10)
        except (asyncio.TimeoutError, WebSocketDisconnect, ValueError):
            await websocket.close(code=1008, reason="AIMS authentication is required.")
            return
        token = auth_message.get("token") if isinstance(auth_message, dict) and auth_message.get("type") == "auth" else None
        language = auth_message.get("language") if isinstance(auth_message, dict) else None
        workflow_mode = auth_message.get("flow", "incident") if isinstance(auth_message, dict) else None
        if (
            not isinstance(token, str)
            or not token.strip()
            or len(token) > 8192
            or language not in ("English", "Hindi", "Bengali")
            or workflow_mode not in ("incident", "return", "count", "manager")
        ):
            await websocket.close(code=1008, reason="AIMS authentication is required.")
            return
        adapter = AimsAdapter(
            base_url=AIMS_BASE_URL,
            token=token.strip(),
            confirmation_secret=FACTORYVOICE_CONFIRMATION_SECRET,
            expected_role="MANAGER" if workflow_mode == "manager" else "VIEWER",
        )
        # The adapter owns the session token for outbound AIMS calls. Drop the
        # transient WebSocket message and local reference as soon as possible.
        auth_message.clear()
        token = None
        authentication = await asyncio.get_running_loop().run_in_executor(
            None, adapter.validate_session
        )
        if authentication.get("status") != "OK":
            adapter.close()
            await websocket.send_json({"type": "error", "error": "AIMS authentication failed. Sign in again."})
            await websocket.close(code=1008, reason="AIMS authentication failed.")
            return
        workflow = {
            "incident": AimsWorkflowSession,
            "return": AimsReturnWorkflowSession,
            "count": AimsCycleCountWorkflowSession,
            "manager": AimsManagerWorkflowSession,
        }[workflow_mode](adapter)
        workflow.language = language
        include_undo = False
        system_instruction = {
            "incident": AIMS_SYSTEM_PROMPT,
            "return": AIMS_RETURN_SYSTEM_PROMPT,
            "count": AIMS_COUNT_SYSTEM_PROMPT,
            "manager": AIMS_MANAGER_SYSTEM_PROMPT,
        }[workflow_mode]
        aims_tools = {
            "incident": aims_tool_declarations,
            "return": aims_return_tool_declarations,
            "count": aims_cycle_count_tool_declarations,
            "manager": aims_manager_tool_declarations,
        }[workflow_mode]()
        await websocket.send_json({"type": "auth_ok"})
    else:
        workflow = None
        include_undo = True
        system_instruction = SYSTEM_PROMPT

    audio_input_queue = asyncio.Queue()
    video_input_queue = asyncio.Queue()
    text_input_queue = asyncio.Queue()

    # Session resume: key is a hash of the AIMS user id and flow, so a reconnect finds
    # only that user's own unconfirmed draft. Never auto-confirmed.
    draft_key = session_key(getattr(adapter, "user_id", None), workflow_mode) if CMMS_MODE == "aims" else None
    draft_saved = False

    def persist_draft():
        nonlocal draft_saved
        if not draft_key:
            return
        try:
            proposal = workflow.snapshot().get("proposal")
            if proposal and not proposal.get("confirmed"):
                session_store.save(draft_key, workflow_mode, proposal.get("kind"), proposal.get("readback", ""))
                draft_saved = True
            elif draft_saved or (proposal and proposal.get("confirmed")):
                session_store.clear(draft_key)
                draft_saved = False
        except Exception as exc:
            logger.warning("Unable to persist the voice draft (%s).", type(exc).__name__)

    resumed_draft = None
    if draft_key:
        try:
            resumed_draft = session_store.load(draft_key)
        except Exception as exc:
            logger.warning("Unable to load the voice draft (%s).", type(exc).__name__)

    # One workflow session per voice connection; Gemini can only act through these declared tools.
    # workflow = WorkflowSession(RestCmmsAdapter(CMMS_URL))
    if CMMS_MODE != "aims":
        adapter = RestCmmsAdapter(CMMS_URL)
        workflow = WorkflowSession(adapter)

    # Latency probe: last operator transcript chunk -> first model audio byte (server-side, approximate).
    latency = {"last_user_ts": None, "tools_ms": 0}
    async def send_state():
        persist_draft()
        try:
            await websocket.send_json({"type": "state", "state": workflow.snapshot()})
        except Exception:
            pass

    async def audio_output_callback(data):
        if latency["last_user_ts"] is not None:
            ms = round((time.perf_counter() - latency["last_user_ts"]) * 1000)
            tools_ms = latency["tools_ms"]
            latency["last_user_ts"] = None
            latency["tools_ms"] = 0
            workflow.note_model_activity()
            if LATENCY_LOG:
                try:
                    with open(LATENCY_LOG, "a", encoding="utf-8") as handle:
                        handle.write(json.dumps({"ms": ms, "tools_ms": tools_ms, "flow": workflow_mode if CMMS_MODE == "aims" else "mock"}) + "\n")
                except OSError:
                    logger.warning("Unable to write the latency log.")
            await websocket.send_json(
                {"type": "latency", "ms": ms, "tools_ms": tools_ms}
            )
        await websocket.send_bytes(data)

    async def audio_interrupt_callback():
        # The event queue handles the JSON message, but we might want to do something else here
        pass

    gemini_client = GeminiLive(
        project_id=PROJECT_ID,
        location=LOCATION,
        model=MODEL,
        input_sample_rate=16000,
        # tools=[{"function_declarations": tool_declarations()}],
        # tool_mapping=workflow.tool_mapping(),
        # system_instruction=SYSTEM_PROMPT,
        tools=[{"function_declarations": (
            aims_tools
            if CMMS_MODE == "aims"
            else tool_declarations(include_undo=include_undo)
        )}],
        tool_mapping=workflow.tool_mapping(
            include_undo=include_undo
        ),
        system_instruction=system_instruction,
    )

    async def handle_ui_action(action: str):
        loop = asyncio.get_running_loop()
        if action == "ui_summarize_incident_history":
            if CMMS_MODE != "aims" or workflow_mode != "incident":
                result = {
                    "status": "ERROR",
                    "message": "AIMS incident history is available only in the incident dashboard.",
                }
                elapsed_ms = 0
            else:
                started = time.perf_counter()
                result = await loop.run_in_executor(
                    None,
                    workflow.summarize_incident_history,
                )
                elapsed_ms = round((time.perf_counter() - started) * 1000)
            await websocket.send_json(
                {
                    "type": "tool_call",
                    "name": "summarize_incident_history",
                    "args": {},
                    "result": result,
                    "ms": elapsed_ms,
                }
            )
            return

        if action == "ui_confirm":
            result = await loop.run_in_executor(None, workflow.ui_confirm)
            note = (
                "System: the operator pressed the on-screen Confirm button. Backend result: "
                + json.dumps(result, default=str)
                + " Tell the operator the outcome using only this result."
            )
        else:
            result = await loop.run_in_executor(None, workflow.ui_reject)
            if draft_key:
                session_store.clear(draft_key)
            note = (
                "System: the operator pressed Reject on screen; the proposal was discarded and nothing was "
                "written. Ask what they want to change."
            )
        await websocket.send_json(
            {
                "type": "tool_call",
                "name": f"[ui] {action}",
                "args": {},
                "result": result,
                "ms": 0,
            }
        )
        await send_state()
        await text_input_queue.put(note)

    async def receive_from_client():
        try:
            while True:
                message = await websocket.receive()

                if message.get("bytes"):
                    await audio_input_queue.put(message["bytes"])
                elif message.get("text"):
                    text = message["text"]
                    try:
                        payload = json.loads(text)
                    except json.JSONDecodeError:
                        payload = None

                    if isinstance(payload, dict):
                        kind = payload.get("type")
                        if kind in ("auth", "auth_ok"):
                            continue
                        if kind == "image":
                            try:
                                image_data = decode_operator_image(
                                    payload.get("data"),
                                    payload.get("mime_type"),
                                )
                            except ValueError as error:
                                await websocket.send_json(
                                    {"type": "error", "error": str(error)}
                                )
                                continue
                            await video_input_queue.put(image_data)
                            language = workflow.language or "English"
                            await text_input_queue.put(
                                "System: The operator attached a temporary incident photo. In "
                                f"{language}, describe only clearly visible details. Do not infer the "
                                "cause, severity, safety, machine identity, or SKU from the image. Ask "
                                "the operator to verify observations and identifiers. Do not call tools "
                                "based only on the image."
                            )
                            continue
                        if kind in (
                            "ui_confirm",
                            "ui_reject",
                            "ui_summarize_incident_history",
                        ):
                            asyncio.create_task(handle_ui_action(kind))
                            continue
                        if "text" in payload:
                            text = str(payload["text"])
                            if not payload.get("hidden"):
                                workflow.note_user_text(text)
                                workflow.note_turn_boundary()
                                latency["last_user_ts"] = time.perf_counter()

                    await text_input_queue.put(text)
        except WebSocketDisconnect:
            logger.info("WebSocket disconnected")
        except Exception as e:
            # Avoid logging user content, request details, or credentials from
            # exception messages received while handling an untrusted socket.
            logger.error("Error receiving from client (%s).", type(e).__name__)

    receive_task = asyncio.create_task(receive_from_client())

    async def run_session():
        async for event in gemini_client.start_session(
            audio_input_queue=audio_input_queue,
            video_input_queue=video_input_queue,
            text_input_queue=text_input_queue,
            audio_output_callback=audio_output_callback,
            audio_interrupt_callback=audio_interrupt_callback,
        ):
            if event:
                etype = event.get("type")
                if etype == "user":
                    workflow.note_user_text(event["text"])
                    latency["last_user_ts"] = time.perf_counter()
                elif etype == "gemini":
                    workflow.note_model_activity()
                elif etype == "turn_complete":
                    workflow.note_assistant_turn_complete()
                elif etype == "interrupted":
                    workflow.note_turn_boundary()
                elif etype == "tool_call":
                    latency["tools_ms"] += event.get("ms", 0)

                # Forward events (transcriptions, etc) to client
                await websocket.send_json(event)

                if etype in ("tool_call", "turn_complete"):
                    await send_state()

    try:
        await send_state()
        if resumed_draft:
            await websocket.send_json({"type": "resumed", "readback": resumed_draft["readback"]})
            await text_input_queue.put(resume_note(resumed_draft))
        await run_session()
    except Exception as e:
        # SDK exceptions can include request metadata. Keep details out of logs
        # and return a generic failure to the browser.
        logger.error("Gemini session failed (%s).", type(e).__name__)
        try:
            await websocket.send_json(
                {"type": "error", "error": "Voice session failed. Please reconnect."}
            )
        except Exception:
            pass
    finally:
        receive_task.cancel()
        await asyncio.gather(receive_task, return_exceptions=True)
        if CMMS_MODE == "aims":
            try:
                await asyncio.get_running_loop().run_in_executor(None, adapter.close)
            except Exception:
                logger.warning("Unable to close the AIMS API client cleanly.")
        # Ensure websocket is closed if not already
        try:
            await websocket.close()
        except Exception:
            pass


if __name__ == "__main__":
    import uvicorn

    port = int(os.getenv("PORT", 8000))
    uvicorn.run(app, host="localhost", port=port)
