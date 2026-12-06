// --- FactoryVoice dashboard logic ---

const $ = (id) => document.getElementById(id);
const statusDiv = $("status");
const authSection = $("auth-section");
const appSection = $("app-section");
const sessionEndSection = $("session-end-section");
const restartBtn = $("restartBtn");
const micBtn = $("micBtn");
const noiseBtn = $("noiseBtn");
const audioInputSelect = $("audioInputSelect");
const audioInputStatus = $("audioInputStatus");
const disconnectBtn = $("disconnectBtn");
const textInput = $("textInput");
const sendBtn = $("sendBtn");
const photoBtn = $("photoBtn");
const photoInput = $("photoInput");
const photoStatus = $("photoStatus");
const connectBtn = $("connectBtn");
const chatLog = $("chat-log");
const latencyBadge = $("latency");
const micLevel = $("micLevel");
const languageSelect = $("languageSelect");

let currentGeminiMessageDiv = null;
let currentUserMessageDiv = null;
let cmmsUrl = "http://localhost:8100";
let aimsMode = true;
let aimsToken = null;
let parentOrigin = null;
let pollTimer = null;
let noiseCtl = null;
let latencies = [];

// Keep mock-only controls unavailable until configuration explicitly selects
// mock mode. If config loading fails, the AIMS page stays fail-closed.
document.querySelectorAll(".mock-cmms-only").forEach((el) => el.classList.add("hidden"));

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const mediaHandler = new MediaHandler();
const geminiClient = new GeminiClient({
  onOpen: () => {
    statusDiv.textContent = "Connected";
    statusDiv.className = "status connected";
    authSection.classList.add("hidden");
    appSection.classList.remove("hidden");
    if (!aimsMode) startPolling();
    // Hidden kick-off so the agent greets the operator (not shown in the transcript).
    const language = languageSelect.value;
    geminiClient.sendText(
      `System: The operator selected ${language}. Greet them briefly in ${language} and ask them to describe a machine, SKU, or other warehouse incident. Use only this selected language unless they request a change.`,
      true
    );
  },
  onMessage: (event) => {
    if (typeof event.data === "string") {
      try {
        handleJsonMessage(JSON.parse(event.data));
      } catch (e) {
        console.error("Parse error:", e);
      }
    } else {
      mediaHandler.playAudio(event.data);
    }
  },
  onClose: (e) => {
    console.log("WS Closed:", e);
    statusDiv.textContent = "Disconnected";
    statusDiv.className = "status disconnected";
    showSessionEnd();
  },
  onError: (e) => {
    console.error("WS Error:", e);
    statusDiv.textContent = "Connection Error";
    statusDiv.className = "status error";
  },
});

// ------------------------------------------------------------------ messages
function handleJsonMessage(msg) {
  switch (msg.type) {
    case "interrupted":
      mediaHandler.stopAudioPlayback();
      currentGeminiMessageDiv = null;
      currentUserMessageDiv = null;
      addTimeline("interrupt", "Barge-in: operator interrupted, agent audio stopped");
      break;
    case "turn_complete":
      currentGeminiMessageDiv = null;
      currentUserMessageDiv = null;
      break;
    case "user":
      currentGeminiMessageDiv = null;
      if (currentUserMessageDiv) {
        currentUserMessageDiv.textContent += msg.text;
        chatLog.scrollTop = chatLog.scrollHeight;
      } else {
        currentUserMessageDiv = appendMessage("user", msg.text);
      }
      break;
    case "gemini":
      if (currentGeminiMessageDiv) {
        currentGeminiMessageDiv.textContent += msg.text;
        chatLog.scrollTop = chatLog.scrollHeight;
      } else {
        currentGeminiMessageDiv = appendMessage("gemini", msg.text);
      }
      break;
    case "tool_call":
      addToolCall(msg);
      break;
    case "state":
      renderState(msg.state);
      break;
    case "latency":
      recordLatency(msg);
      break;
    case "error":
      statusDiv.textContent = msg.error || "Session error";
      statusDiv.className = "status error";
      addTimeline("error", "Session error: " + msg.error);
      break;
  }
}

function appendMessage(type, text) {
  const msgDiv = document.createElement("div");
  msgDiv.className = `message ${type}`;
  msgDiv.textContent = text;
  chatLog.appendChild(msgDiv);
  chatLog.scrollTop = chatLog.scrollHeight;
  return msgDiv;
}

// ------------------------------------------------------------------ latency
function recordLatency({ ms, tools_ms }) {
  latencies.push(ms);
  if (latencies.length > 30) latencies.shift();
  const sorted = [...latencies].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const cls = ms < 1000 ? "good" : ms < 2500 ? "warn" : "bad";
  latencyBadge.className = `badge ${cls}`;
  latencyBadge.innerHTML =
    `latency: ${ms} ms` + (tools_ms ? ` <small>(tools ${tools_ms} ms)</small>` : "") + ` <small>median ${median} ms, n=${latencies.length}</small>`;
  addTimeline("latency", `Response latency ${ms} ms${tools_ms ? ` (of which backend tools ${tools_ms} ms)` : ""}`);
}

// ------------------------------------------------------------------ timeline
const TOOL_LABELS = {
  summarize_incident_history: "Summarize AIMS incident history",
  lookup_machine: "Verify machine in CMMS",
  lookup_incident_target: "Verify incident target in AIMS",
  check_open_work_orders: "Check open tickets (duplicates)",
  check_open_incidents: "Check open AIMS incidents",
  propose_work_order: "Prepare ticket + read-back",
  propose_incident: "Prepare AIMS incident + read-back",
  confirm_and_create_work_order: "Create incident (idempotent)",
  undo_last_work_order: "Undo / cancel work order",
  get_work_order_status: "Read work-order status",
  request_human_handoff: "Escalate to human",
};

function addToolCall(msg) {
  const r = msg.result || {};
  const status = r.status || "";
  const bad = ["NOT_FOUND", "BLOCKED", "ERROR", "DUPLICATE_FOUND", "NOT_CONFIRMED", "NEEDS_CLEAR_CONFIRMATION", "VALIDATION_ERROR", "CONFIRMATION_INVALID"].includes(status);
  const human = ["HANDOFF_REQUESTED", "PENDING_APPROVAL"].includes(status) || (r.work_order && r.work_order.state === "PENDING_APPROVAL");
  const label = TOOL_LABELS[msg.name] || msg.name;
  const detail = r.work_order_id ? ` &rarr; ${esc(r.work_order_id)}` : "";
  addTimeline(
    human ? "human" : bad ? "warn" : "ok",
    `<b>${esc(label)}</b> <code>${esc(status)}</code>${detail} <span class="ms">${msg.ms ?? 0} ms</span>` +
      (human ? ` <span class="tag">human involved</span>` : ""),
    true,
    JSON.stringify({ args: msg.args, result: msg.result }, null, 2)
  );
}

function addTimeline(kind, html, isHtml = false, raw = null) {
  const el = document.createElement("div");
  el.className = `tl ${kind}`;
  const time = new Date().toLocaleTimeString([], { hour12: false });
  el.innerHTML = `<span class="tl-time">${time}</span><span class="tl-body">${isHtml ? html : esc(html)}</span>`;
  if (raw) {
    const d = document.createElement("details");
    d.innerHTML = `<summary>raw</summary><pre>${esc(raw)}</pre>`;
    el.querySelector(".tl-body").appendChild(d);
  }
  $("timeline").prepend(el);
}

// ------------------------------------------------------------------ state panel
const STEP_ORDER = ["listen", "verify", "dupe", "confirm", "create"];
const STATE_TO_STEP = {
  LISTENING: 0, MACHINE_VERIFIED: 1, TARGET_VERIFIED: 1, DUPLICATE_CHECKED: 2, AWAITING_CONFIRMATION: 3,
  CREATED: 4, PENDING_APPROVAL: 4, CANCELLED: 4, HANDOFF: 0,
};
const BANNERS = {
  LISTENING: ["info", "Listening to the operator&hellip;"],
  MACHINE_VERIFIED: ["info", "Machine verified by the CMMS. Collecting fault details&hellip;"],
  TARGET_VERIFIED: ["info", "Incident category and target verified in AIMS."],
  DUPLICATE_CHECKED: ["info", "Open tickets checked. Preparing the ticket&hellip;"],
  AWAITING_CONFIRMATION: ["warn", "Waiting for the operator&rsquo;s explicit confirmation. Nothing has been written."],
  CREATED: ["good", "Work order committed by the CMMS."],
  PENDING_APPROVAL: ["human", "Work order committed &mdash; waiting for HUMAN supervisor approval."],
  CANCELLED: ["warn", "Work order cancelled (undo)."],
  HANDOFF: ["human", "Escalated to a human supervisor / planner."],
};

function renderState(s) {
  const idx = STATE_TO_STEP[s.state] ?? 0;
  document.querySelectorAll("#stepper li").forEach((li, i) => {
    li.className = i < idx ? "done" : i === idx ? "active" : "";
  });
  let [cls, text] = BANNERS[s.state] || ["info", esc(s.state)];
  if (aimsMode && s.state === "DUPLICATE_CHECKED") {
    text = "Open AIMS incidents checked. Preparing the report&hellip;";
  } else if (aimsMode && s.state === "CREATED") {
    text = "Incident saved to AIMS Incident History.";
  }
  $("stateBanner").className = `banner ${cls}`;
  $("stateBanner").innerHTML = text;

  const targets = s.verified_targets || s.verified_machines || [];
  const target = targets[targets.length - 1];
  $("machineBox").className = target ? "kv" : "kv muted";
  $("machineBox").innerHTML = target
    ? `<div><span class="tag good">VERIFIED</span> <b>${esc(target.incident_type || "MACHINE")}</b> ${esc(target.identifier || target.machine_id || "")} ${esc(target.name || target.machine_name || "")}</div>
       <div>${esc(target.location || "")} ${target.status ? `&middot; status ${esc(target.status)}` : ""}</div>`
    : "No incident target verified yet.";

  const dupKeys = Object.keys(s.duplicate_checks || {});
  const lastDup = dupKeys.length ? s.duplicate_checks[dupKeys[dupKeys.length - 1]] : null;
  $("dupBox").innerHTML = lastDup
    ? lastDup.status === "MATCHES_FOUND"
      ? `<div class="alert warn">Possible duplicate open ticket(s): <b>${esc(lastDup.matches.join(", "))}</b></div>`
      : `<div class="alert good">No matching open ticket.</div>`
    : "";

  const p = s.proposal;
  if (p && !p.confirmed) {
    $("proposalBox").innerHTML = `
      <div class="proposal">
        <div class="tag warn">PROPOSED &mdash; not yet written</div>
        <p>${esc(p.readback)}</p>
        ${p.approval_required ? `<div class="alert human">Needs supervisor approval: ${esc(p.approval_reason)}</div>` : ""}
        <div class="row">
          <button class="btn" id="uiConfirm" ${p.readback_delivered ? "" : "disabled"}>
            ${p.readback_delivered ? "Confirm" : "Wait for read-back"}
          </button>
          <button class="btn danger" id="uiReject">Reject</button>
        </div>
      </div>`;
    $("uiConfirm").onclick = () => geminiClient.sendAction("ui_confirm");
    $("uiReject").onclick = () => geminiClient.sendAction("ui_reject");
  } else {
    $("proposalBox").innerHTML = "";
  }

  const c = s.created[s.created.length - 1];
  $("createdBox").innerHTML = c
    ? `<div class="alert ${c.state === "CANCELLED" || s.state === "CANCELLED" ? "warn" : "good"}">
         ${aimsMode ? "Saved to AIMS Incident History:" : "Committed by CMMS:"} <b>${esc(c.work_order_id)}</b>
         ${c.priority ? `&middot; priority ${esc(c.priority)}` : ""}
         ${s.state === "CANCELLED" ? " &middot; CANCELLED" : ""}
       </div>`
    : "";

  $("handoffBox").innerHTML = (s.handoffs || [])
    .map((h) => `<div class="alert human"><b>Human handoff${h.urgency === "URGENT" ? " (URGENT)" : ""}:</b> ${esc(h.reason)}</div>`)
    .join("");
}

// ------------------------------------------------------------------ CMMS live view
function startPolling() {
  stopPolling();
  refreshCmms();
  pollTimer = setInterval(refreshCmms, 2000);
}
function stopPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
}

async function cmmsFetch(path, opts) {
  if (aimsMode) {
    throw new Error("Mock CMMS requests are disabled in AIMS mode.");
  }
  const r = await fetch(cmmsUrl + path, opts);
  return r.json();
}

async function refreshCmms() {
  try {
    const [wos, events, metrics] = await Promise.all([
      cmmsFetch("/work-orders?limit=30"),
      cmmsFetch("/audit-events?limit=25"),
      cmmsFetch("/metrics"),
    ]);
    renderWorkOrders(wos);
    renderAudit(events);
    renderMetrics(metrics);
  } catch (e) {
    $("metrics").innerHTML = `<span class="alert bad">Mock CMMS not reachable at ${esc(cmmsUrl)} &mdash; start it with <code>uvicorn backend.cmms_api:app --port 8100</code></span>`;
  }
}

function renderMetrics(m) {
  const items = [
    ["Work orders", m.work_orders_total],
    ["Created by agent", m.created],
    ["Duplicates blocked", m.duplicates_blocked],
    ["Idempotent replays", m.idempotent_replays],
    ["Unknown IDs refused", m.not_found_lookups],
    ["Approvals requested", m.approvals_requested],
    ["Human handoffs", m.human_handoffs],
  ];
  $("metrics").innerHTML = items.map(([k, v]) => `<div class="metric"><b>${esc(v)}</b><span>${esc(k)}</span></div>`).join("");
}

function renderWorkOrders(list) {
  const rows = list
    .map((w) => {
      const pending = w.state === "PENDING_APPROVAL";
      return `<tr class="${pending ? "pending" : ""}">
        <td>${esc(w.work_order_id)}</td><td>${esc(w.machine_id)}</td>
        <td>${esc(w.description)}</td>
        <td><span class="pill ${esc(w.priority)}">${esc(w.priority)}</span></td>
        <td><span class="pill st-${esc(w.state)}">${esc(w.state)}</span></td>
        <td>${pending ? `<button class="btn tiny" data-act="APPROVE" data-id="${esc(w.work_order_id)}">Approve</button>
                          <button class="btn tiny danger" data-act="REJECT" data-id="${esc(w.work_order_id)}">Reject</button>` : ""}</td>
      </tr>`;
    })
    .join("");
  $("woTable").innerHTML = `<thead><tr><th>ID</th><th>Machine</th><th>Description</th><th>Prio</th><th>State</th><th>Supervisor</th></tr></thead><tbody>${rows}</tbody>`;
  $("woTable").querySelectorAll("button[data-act]").forEach((b) => {
    b.onclick = async () => {
      await cmmsFetch(`/work-orders/${b.dataset.id}/decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: b.dataset.act, decided_by: "supervisor (dashboard)" }),
      });
      addTimeline("human", `Supervisor ${b.dataset.act === "APPROVE" ? "approved" : "rejected"} ${b.dataset.id}`);
      refreshCmms();
    };
  });
}

function renderAudit(list) {
  const rows = list
    .map((e) => `<tr><td>${esc((e.created_at || "").slice(11, 19))}</td><td>${esc(e.event_type)}</td>
      <td>${esc(e.machine_id || "")}</td><td>${e.work_order_id ? "WO-" + String(e.work_order_id).padStart(5, "0") : ""}</td><td>${esc(e.actor)}</td></tr>`)
    .join("");
  $("auditTable").innerHTML = `<thead><tr><th>Time</th><th>Event</th><th>Machine</th><th>WO</th><th>Actor</th></tr></thead><tbody>${rows}</tbody>`;
}

$("resetBtn").onclick = async () => {
  if (aimsMode) return;
  if (!confirm("Re-seed synthetic demo data? This deletes all demo work orders and audit events.")) return;
  await cmmsFetch("/admin/reset", { method: "POST" });
  latencies = [];
  refreshCmms();
};

// ------------------------------------------------------------------ controls
async function loadConfig() {
  try {
    const response = await fetch("/config");
    if (!response.ok) throw new Error(`FactoryVoice config returned HTTP ${response.status}`);
    const cfg = await response.json();
    aimsMode = cfg.cmms_mode === "aims";
    parentOrigin = typeof cfg.parent_origin === "string" ? cfg.parent_origin : null;
    if (aimsMode && !parentOrigin) {
      throw new Error("FactoryVoice AIMS parent origin is missing from server configuration.");
    }
    cmmsUrl = cfg.cmms_url || cmmsUrl;
    $("cmmsModeBadge").textContent = aimsMode ? "AIMS INCIDENTS" : "MOCK CMMS";
    $("cmmsModeBadge").className = aimsMode ? "badge good" : "badge warn";
    document.querySelectorAll(".mock-cmms-only").forEach((el) => {
      el.classList.toggle("hidden", aimsMode);
    });
    if (aimsMode && parentOrigin && window.parent !== window) {
      window.parent.postMessage({ type: "factoryvoice-ready" }, parentOrigin);
    }
  } catch (error) {
    statusDiv.textContent = "Configuration unavailable";
    statusDiv.className = "status error";
    addTimeline("error", error.message);
  }
}

window.addEventListener("message", (event) => {
  if (
    !aimsMode
    || !parentOrigin
    || event.origin !== parentOrigin
    || event.source !== window.parent
    || event.data?.type !== "factoryvoice-auth"
    || typeof event.data.token !== "string"
    || !event.data.token
  ) return;
  aimsToken = event.data.token;
  statusDiv.textContent = "AIMS session ready";
  statusDiv.className = "status connected";
});

connectBtn.onclick = async () => {
  statusDiv.textContent = "Connecting...";
  connectBtn.disabled = true;
  try {
    if (aimsMode && !parentOrigin) {
      throw new Error("FactoryVoice AIMS parent origin is missing from server configuration.");
    }
    if (aimsMode && !aimsToken) {
      throw new Error("Open FactoryVoice from the AIMS Viewer Dashboard so your login can be verified.");
    }
    await mediaHandler.initializeAudio();
    geminiClient.connect(aimsMode ? aimsToken : null, languageSelect.value);
  } catch (error) {
    console.error("Connection error:", error);
    statusDiv.textContent = "Connection Failed: " + error.message;
    statusDiv.className = "status error";
    connectBtn.disabled = false;
  }
};

disconnectBtn.onclick = () => geminiClient.disconnect();

function handleAudioData(data) {
  if (geminiClient.isConnected()) geminiClient.send(data);
  const values = new Int16Array(data);
  let peak = 0;
  for (let i = 0; i < values.length; i += 16) peak = Math.max(peak, Math.abs(values[i]));
  micLevel.style.width = Math.min(100, (peak / 32768) * 160) + "%";
}

async function refreshAudioInputs() {
  if (!navigator.mediaDevices?.enumerateDevices) return;
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const inputs = devices.filter((device) => device.kind === "audioinput");
    const selectedBeforeRefresh = audioInputSelect.value;
    const activeTrack = mediaHandler.mediaStream?.getAudioTracks()[0];
    const activeDeviceId = activeTrack?.getSettings().deviceId || "";
    audioInputSelect.replaceChildren();

    const defaultOption = document.createElement("option");
    defaultOption.value = "";
    defaultOption.textContent = "System default microphone";
    audioInputSelect.appendChild(defaultOption);
    inputs.forEach((device, index) => {
      if (!device.deviceId) return;
      const option = document.createElement("option");
      option.value = device.deviceId;
      option.textContent = device.label || `Microphone ${index + 1}`;
      audioInputSelect.appendChild(option);
    });

    const availableIds = inputs.map((device) => device.deviceId);
    audioInputSelect.value = availableIds.includes(selectedBeforeRefresh)
      ? selectedBeforeRefresh
      : availableIds.includes(activeDeviceId)
        ? activeDeviceId
        : "";
  } catch {
    audioInputStatus.textContent = "Microphone list unavailable; using the browser default.";
  }
}

audioInputSelect.onchange = async () => {
  if (!mediaHandler.isRecording) return;
  try {
    mediaHandler.stopAudio();
    await mediaHandler.startAudio(handleAudioData, audioInputSelect.value);
    audioInputStatus.textContent = "Microphone changed; browser noise filtering remains enabled.";
  } catch {
    micBtn.textContent = "Start Mic";
    micLevel.style.width = "0%";
    audioInputStatus.textContent = "Could not open that microphone. Choose another input or use the system default.";
  }
};

micBtn.onclick = async () => {
  if (mediaHandler.isRecording) {
    mediaHandler.stopAudio();
    micBtn.textContent = "Start Mic";
    micLevel.style.width = "0%";
  } else {
    try {
      await mediaHandler.startAudio(handleAudioData, audioInputSelect.value);
      await refreshAudioInputs();
      micBtn.textContent = "Stop Mic";
      audioInputStatus.textContent = "Browser noise filtering is enabled. A noise-cancelling headset is recommended.";
    } catch (e) {
      audioInputStatus.textContent = "Could not start audio capture. Check microphone permission and try again.";
    }
  }
};

noiseBtn.onclick = () => {
  if (noiseCtl) {
    noiseCtl.stop();
    noiseCtl = null;
    noiseBtn.textContent = "Factory noise: off";
    addTimeline("ok", "Synthetic factory noise stopped");
  } else {
    noiseCtl = mediaHandler.startFactoryNoise(0.25);
    noiseBtn.textContent = "Factory noise: ON";
    addTimeline("warn", "Synthetic factory noise playing (use speakers, not headphones, so the mic hears it)");
  }
};

sendBtn.onclick = sendText;
textInput.onkeypress = (e) => {
  if (e.key === "Enter") sendText();
};

function sendText() {
  const text = textInput.value;
  if (text && geminiClient.isConnected()) {
    geminiClient.sendText(text);
    appendMessage("user", text);
    currentUserMessageDiv = null;
    textInput.value = "";
  }
}

photoBtn.onclick = () => {
  if (!geminiClient.isConnected()) {
    photoStatus.textContent = "Connect to FactoryVoice before attaching a photo.";
    return;
  }
  photoInput.click();
};

photoInput.onchange = async () => {
  const file = photoInput.files && photoInput.files[0];
  if (!file) return;

  photoBtn.disabled = true;
  photoStatus.textContent = "Preparing photo for temporary Gemini analysis...";
  try {
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      throw new Error("Choose a JPEG, PNG, or WebP image.");
    }
    if (file.size > 10 * 1024 * 1024) {
      throw new Error("The selected image must be 10 MB or smaller.");
    }

    const bitmap = await createImageBitmap(file);
    try {
      if (bitmap.width * bitmap.height > 20000000) {
        throw new Error("The selected image dimensions are too large.");
      }

      const maxDimension = 1280;
      const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Could not prepare the selected image.");
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);

      const jpeg = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.75));
      if (!jpeg || jpeg.size > 1000000) {
        throw new Error("The compressed photo must be smaller than 1 MB.");
      }
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error("Could not read the prepared image."));
        reader.readAsDataURL(jpeg);
      });
      const base64Data = String(dataUrl).split(",")[1];
      if (!geminiClient.sendImage(base64Data, "image/jpeg")) {
        throw new Error("FactoryVoice disconnected before the photo could be sent.");
      }
      photoStatus.textContent = "Photo sent to Gemini for this session; it is not saved to AIMS.";
      addTimeline("ok", "Operator attached a photo for temporary Gemini analysis");
    } finally {
      bitmap.close();
    }
  } catch (error) {
    photoStatus.textContent = error.message || "Could not attach the selected photo.";
  } finally {
    photoInput.value = "";
    photoBtn.disabled = false;
  }
};

function resetUI() {
  authSection.classList.remove("hidden");
  appSection.classList.add("hidden");
  sessionEndSection.classList.add("hidden");

  mediaHandler.stopAudio();
  if (noiseCtl) {
    noiseCtl.stop();
    noiseCtl = null;
    noiseBtn.textContent = "Factory noise: off";
  }
  stopPolling();
  micBtn.textContent = "Start Mic";
  chatLog.innerHTML = "";
  $("timeline").innerHTML = "";
  $("proposalBox").innerHTML = $("createdBox").innerHTML = $("handoffBox").innerHTML = $("dupBox").innerHTML = "";
  $("machineBox").className = "kv muted";
  $("machineBox").textContent = "No incident target verified yet.";
  latencies = [];
  latencyBadge.className = "badge";
  latencyBadge.textContent = "latency: –";
  connectBtn.disabled = false;
}

function showSessionEnd() {
  appSection.classList.add("hidden");
  sessionEndSection.classList.remove("hidden");
  mediaHandler.stopAudio();
  if (noiseCtl) {
    noiseCtl.stop();
    noiseCtl = null;
  }
  stopPolling();
}

restartBtn.onclick = () => {
  resetUI();
};

loadConfig();
