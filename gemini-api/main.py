import asyncio
import base64
import json
import logging
import os
import sys
import time
from pathlib import Path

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
from backend.prompt import SYSTEM_PROMPT  # noqa: E402
from backend.workflow import WorkflowSession, tool_declarations  # noqa: E402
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
CMMS_URL = os.getenv("CMMS_URL", "http://localhost:8100")

# Initialize FastAPI
app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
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
    return {"cmms_url": CMMS_URL, "model": MODEL, "location": LOCATION}


@app.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket):
    """WebSocket endpoint for Gemini Live."""
    await websocket.accept()

    logger.info("WebSocket connection accepted")

    audio_input_queue = asyncio.Queue()
    video_input_queue = asyncio.Queue()
    text_input_queue = asyncio.Queue()

    # One workflow session per voice connection; Gemini can only act through these declared tools.
    workflow = WorkflowSession(RestCmmsAdapter(CMMS_URL))

    # Latency probe: last operator transcript chunk -> first model audio byte (server-side, approximate).
    latency = {"last_user_ts": None, "tools_ms": 0}

    async def send_state():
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
        tools=[{"function_declarations": tool_declarations()}],
        tool_mapping=workflow.tool_mapping(),
        system_instruction=SYSTEM_PROMPT,
    )

    async def handle_ui_action(action: str):
        loop = asyncio.get_running_loop()
        if action == "ui_confirm":
            result = await loop.run_in_executor(None, workflow.ui_confirm)
            note = (
                "System: the operator pressed the on-screen Confirm button. Backend result: "
                + json.dumps(result, default=str)
                + " Tell the operator the outcome using only this result."
            )
        else:
            result = await loop.run_in_executor(None, workflow.ui_reject)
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
                        if kind == "image":
                            image_data = base64.b64decode(payload["data"])
                            await video_input_queue.put(image_data)
                            continue
                        if kind in ("ui_confirm", "ui_reject"):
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
            logger.error(f"Error receiving from client: {e}")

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
                elif etype in ("turn_complete", "interrupted"):
                    workflow.note_turn_boundary()
                elif etype == "tool_call":
                    latency["tools_ms"] += event.get("ms", 0)

                # Forward events (transcriptions, etc) to client
                await websocket.send_json(event)

                if etype == "tool_call":
                    await send_state()

    try:
        await send_state()
        await run_session()
    except Exception as e:
        logger.error(f"Error in Gemini session: {e}")
    finally:
        receive_task.cancel()
        # Ensure websocket is closed if not already
        try:
            await websocket.close()
        except Exception:
            pass


if __name__ == "__main__":
    import uvicorn

    port = int(os.getenv("PORT", 8000))
    uvicorn.run(app, host="localhost", port=port)
