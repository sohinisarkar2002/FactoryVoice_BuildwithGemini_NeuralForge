// --- FactoryVoice dashboard logic ---

const $ = (id) => document.getElementById(id);
const statusDiv = $("status");
const authSection = $("auth-section");
const appSection = $("app-section");
const sessionEndSection = $("session-end-section");
const restartBtn = $("restartBtn");
const micBtn = $("micBtn");
const noiseBtn = $("noiseBtn");
const disconnectBtn = $("disconnectBtn");
const textInput = $("textInput");
const sendBtn = $("sendBtn");
const connectBtn = $("connectBtn");
const chatLog = $("chat-log");
const latencyBadge = $("latency");
const micLevel = $("micLevel");
const languageSelect = $("languageSelect");
const microphoneSelect = $("microphoneSelect");
const micStatus = $("micStatus");
const connectionMessage = $("connectionMessage");
const cmmsBadge = $("cmmsBadge");
const mockCmmsSection = $("mockCmmsSection");
const incidentAnalyticsCard = $("incidentAnalyticsCard");
const managerResultsCard = $("managerResultsCard");
const managerResults = $("managerResults");
const attachPhotoBtn = $("attachPhotoBtn");
const photoInput = $("photoInput");
const photoStatus = $("photoStatus");

let currentGeminiMessageDiv = null;
let currentUserMessageDiv = null;
let cmmsUrl = null;
let pollTimer = null;
let noiseCtl = null;
let latencies = [];
let appConfig = null;
let authToken = null;
let pendingAuthEvent = null;
let sessionReady = false;
const requestedFlow = new URLSearchParams(window.location.search).get("flow");
const workflowFlow = ["return", "count", "manager"].includes(requestedFlow) ? requestedFlow : "incident";

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const mediaHandler = new MediaHandler();
micBtn.disabled = true;
attachPhotoBtn.disabled = true;
disconnectBtn.disabled = true;
microphoneSelect.disabled = true;
const geminiClient = new GeminiClient({
  onOpen: () => {
    if (appConfig.cmms_mode === "aims") {
      statusDiv.textContent = "Authenticating with AIMS...";
      statusDiv.className = "status";
      if (!geminiClient.send(JSON.stringify({
        type: "auth",
        token: authToken,
        language: languageSelect.value,
        flow: workflowFlow,
      }))) {
        showConnectionError("Could not send the AIMS sign-in message. Please try again.");
      }
      return;
    }
    activateSession();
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
    if (sessionReady) {
      showSessionEnd();
    } else if (statusDiv.className !== "status error") {
      statusDiv.textContent = "Disconnected";
      statusDiv.className = "status disconnected";
      connectBtn.disabled = !canConnect();
    }
  },
  onError: (e) => {
    showConnectionError("The voice connection failed. Check the service and try again.");
  },
});

function canConnect() {
  return Boolean(appConfig && (appConfig.cmms_mode !== "aims" || authToken));
}

function showConnectionError(message) {
  statusDiv.textContent = "Connection Error";
  statusDiv.className = "status error";
  connectionMessage.textContent = message;
  connectionMessage.classList.add("error-text");
  connectBtn.disabled = !canConnect();
}

function updateConnectionReady() {
  if (!appConfig) return;
  if (appConfig.cmms_mode === "aims" && !authToken) {
    connectionMessage.textContent =
      "Open FactoryVoice from your AIMS portal so your signed-in session can be verified.";
  } else if (appConfig.cmms_mode === "mock") {
    connectionMessage.textContent = "Standalone mock mode. Demo data is synthetic and is not saved to AIMS.";
  } else {
    connectionMessage.textContent = "Signed-in AIMS session received from the AIMS portal.";
  }
  connectionMessage.classList.remove("error-text");
  connectBtn.disabled = !canConnect();
}

function acceptParentAuth(event) {
  const expectedOrigin = appConfig && appConfig.parent_origin;
  if (!expectedOrigin || event.origin !== expectedOrigin) return;

  const token = event.data && event.data.token;
  if (typeof token !== "string" || !token.trim() || token.length > 8192) {
    showConnectionError("AIMS did not provide a valid sign-in session. Sign in again and reopen FactoryVoice.");
    return;
  }

  authToken = token.trim();
  updateConnectionReady();
}

function handleParentMessage(event) {
  if (
    window.parent === window ||
    event.source !== window.parent ||
    !event.data ||
    event.data.type !== "factoryvoice-auth"
  ) {
    return;
  }

  if (!appConfig) {
    pendingAuthEvent = event;
    return;
  }
  acceptParentAuth(event);
}

window.addEventListener("message", handleParentMessage);

async function loadAppConfig() {
  const response = await fetch("/config");
  if (!response.ok) {
    throw new Error(`FactoryVoice configuration request failed (${response.status}).`);
  }
  appConfig = await response.json();
  if (appConfig.cmms_mode !== "aims" && appConfig.cmms_mode !== "mock") {
    throw new Error("FactoryVoice returned an unsupported integration mode.");
  }
  if (workflowFlow !== "incident" && appConfig.cmms_mode !== "aims") {
    throw new Error("Return requests and cycle counts require AIMS integration mode.");
  }
  if (workflowFlow === "manager" && appConfig.cmms_mode !== "aims") {
    throw new Error("Manager tools require AIMS integration mode.");
  }

  if (appConfig.cmms_mode === "aims") {
    cmmsBadge.textContent = workflowFlow === "return"
      ? "AIMS RETURNS"
      : workflowFlow === "count" ? "AIMS CYCLE COUNTS"
        : workflowFlow === "manager" ? "AIMS MANAGER" : "AIMS INCIDENTS";
    cmmsBadge.className = "badge good";
    cmmsBadge.title = workflowFlow === "return"
      ? "Confirmed defective-item return requests are saved to AIMS for manager inspection"
      : workflowFlow === "count"
        ? "Confirmed physical counts are saved to AIMS for manager variance review"
        : workflowFlow === "manager" ? "Manager actions are validated and recorded by AIMS"
        : "Confirmed incidents are saved to the shared AIMS incident history";
    mockCmmsSection.classList.add("hidden");
    if (workflowFlow === "incident") {
      incidentAnalyticsCard.classList.remove("hidden");
    }
    if (workflowFlow === "manager") {
      document.title = "FactoryVoice - AIMS Manager assistant";
      document.querySelector(".description-box h3").textContent = "Review AIMS incidents with FactoryVoice";
      $("integrationDescription").textContent = "Search AIMS incidents, inspect resolution history, and prepare a manager resolution for your review.";
      $("saveDescription").textContent = "Changes are sent to AIMS only after you confirm the exact read-back.";
      $("footerMessage").textContent = "AIMS validates access and every update. FactoryVoice does not create purchase orders or change stock.";
      $("attachPhotoBtn").classList.add("hidden");
      $("photoStatus").textContent = "Manager workflows use AIMS incident records.";
      document.querySelector('[data-step="listen"]').textContent = "Manager request";
      document.querySelector('[data-step="verify"]').textContent = "AIMS record";
      document.querySelector('[data-step="dupe"]').classList.add("hidden");
      document.querySelector('[data-step="create"]').textContent = "AIMS update";
      $("machineBox").textContent = "No AIMS record selected.";
      document.querySelector("#proposalCard .card-title").textContent = "Resolution details & confirmation";
    }
    if (workflowFlow === "return") {
      document.title = "FactoryVoice - AIMS return assistant";
      document.querySelector(".description-box h3").textContent = "Request a defective-item return with FactoryVoice";
      document.querySelector(".description-box ul li:first-child").textContent =
        "Request a return for any AIMS SKU by describing the quantity and defect in English, Hindi, or Bengali.";
      $("integrationDescription").textContent =
        "The assistant verifies the SKU in AIMS and reads back the proposed quantity and reason.";
      $("saveDescription").textContent =
        "Confirmed return requests appear in the manager's inspection queue.";
      $("footerMessage").textContent =
        "FactoryVoice submits confirmed return requests to AIMS for manager inspection.";
      $("attachPhotoBtn").classList.add("hidden");
      $("photoStatus").textContent = "The return assistant collects SKU, quantity, and reason.";
      document.querySelector('[data-step="listen"]').textContent = "Describe return";
      document.querySelector('[data-step="verify"]').textContent = "SKU verified";
      document.querySelector('[data-step="dupe"]').classList.add("hidden");
      document.querySelector('[data-step="create"]').textContent = "AIMS return";
      $("machineBox").textContent = "No return SKU verified yet.";
      document.querySelector("#proposalCard .card-title").textContent = "Verified return details & proposal";
    } else if (workflowFlow === "count") {
      document.title = "FactoryVoice - AIMS cycle count assistant";
      document.querySelector(".description-box h3").textContent = "Record a physical cycle count with FactoryVoice";
      document.querySelector(".description-box ul li:first-child").textContent =
        "Say the SKU and the quantity you physically counted in English, Hindi, or Bengali.";
      $("integrationDescription").textContent =
        "The assistant verifies the SKU in AIMS and reads back your count. It never shows the system stock, so the count stays blind.";
      $("saveDescription").textContent =
        "Confirmed counts appear in the manager's cycle count review queue.";
      $("footerMessage").textContent =
        "FactoryVoice submits confirmed physical counts to AIMS for manager variance review.";
      $("attachPhotoBtn").classList.add("hidden");
      $("photoStatus").textContent = "The count assistant collects SKU and counted quantity.";
      document.querySelector('[data-step="listen"]').textContent = "Say your count";
      document.querySelector('[data-step="verify"]').textContent = "SKU verified";
      document.querySelector('[data-step="dupe"]').classList.add("hidden");
      document.querySelector('[data-step="create"]').textContent = "AIMS count";
      $("machineBox").textContent = "No counted SKU verified yet.";
      document.querySelector("#proposalCard .card-title").textContent = "Verified count details & proposal";
    } else {
      $("integrationDescription").textContent =
        "The assistant checks AIMS for similar open incidents and reads back a proposed report.";
      $("saveDescription").textContent =
        "Confirmed reports appear in the same incident history as manual AIMS reports.";
      $("footerMessage").textContent =
        "FactoryVoice sends confirmed incident reports to AIMS. Do not use it for emergency response or equipment control.";
    }

    if (!appConfig.parent_origin) {
      throw new Error("AIMS_PARENT_ORIGIN is missing from FactoryVoice configuration.");
    }
    const parentOrigin = new URL(appConfig.parent_origin).origin;
    appConfig.parent_origin = parentOrigin;
    if (window.parent !== window) {
      window.parent.postMessage({ type: "factoryvoice-ready" }, parentOrigin);
    }
  } else {
    cmmsBadge.textContent = "MOCK CMMS · SYNTHETIC DATA";
    cmmsBadge.className = "badge warn";
    cmmsBadge.title = "Standalone mock mode uses synthetic data and does not save to AIMS";
    mockCmmsSection.classList.remove("hidden");
    $("integrationDescription").textContent =
      "The assistant checks synthetic mock data for similar incidents and reads back a proposed report.";
    $("saveDescription").textContent =
      "Mock records are synthetic and are not saved to AIMS incident history.";
    $("footerMessage").textContent =
      "Standalone mock demo with synthetic data; not a safety system and does not control equipment.";
  }

  if (pendingAuthEvent) {
    acceptParentAuth(pendingAuthEvent);
    pendingAuthEvent = null;
  }
  updateConnectionReady();
}

function activateSession() {
  if (sessionReady) return;
  sessionReady = true;
  statusDiv.textContent = "Connected";
  statusDiv.className = "status connected";
  if (appConfig.cmms_mode === "aims") {
    connectionMessage.textContent = workflowFlow === "return"
      ? "AIMS verified your session. Confirmed requests will appear in the manager inspection queue."
      : workflowFlow === "count"
        ? "AIMS verified your session. Confirmed counts will appear in the manager cycle count review queue."
        : workflowFlow === "manager" ? "AIMS verified your Manager session. Incident data comes directly from AIMS."
        : "AIMS verified your session. Confirmed reports will appear in shared Incident History.";
  }
  authSection.classList.add("hidden");
  sessionEndSection.classList.add("hidden");
  appSection.classList.remove("hidden");
  micBtn.disabled = false;
  attachPhotoBtn.disabled = false;
  disconnectBtn.disabled = false;
  microphoneSelect.disabled = false;
  if (appConfig.cmms_mode === "mock") startPolling();

  const language = languageSelect.value;
  geminiClient.sendText(
    workflowFlow === "return"
      ? `System: A warehouse operator has just connected for a defective-item return. Greet them briefly in ${language} and ask for the exact SKU, quantity to return, and observed reason.`
      : workflowFlow === "count"
        ? `System: A warehouse operator has just connected to record a physical cycle count. Greet them briefly in ${language} and ask for the exact SKU and the quantity they physically counted.`
        : workflowFlow === "manager" ? `System: An AIMS Manager has connected. Greet them briefly in ${language} and ask which AIMS incident, cycle count, return or inventory information they need, or offer a shift handover. Do not invent data or propose a write unless the Manager requests one.`
        : `System: A warehouse operator has just connected. Greet them briefly in ${language}, then check get_my_pending_confirmations once and mention any incidents waiting for their confirmation. Ask them to describe a machine, SKU, warehouse location, or other warehouse incident.`,
    true
  );
}

loadAppConfig().catch((error) => {
  showConnectionError(error.message || "Could not load FactoryVoice configuration.");
});

// ------------------------------------------------------------------ messages
function handleJsonMessage(msg) {
  switch (msg.type) {
    case "auth_ok":
      activateSession();
      break;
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
      if (
        workflowFlow === "return"
        && msg.name === "confirm_and_create_return_request"
        && ["CREATED", "ALREADY_PROCESSED"].includes(msg.result?.status)
        && appConfig?.parent_origin
      ) {
        window.parent.postMessage({ type: "factoryvoice-return-submitted" }, appConfig.parent_origin);
      }
      if (
        workflowFlow === "count"
        && msg.name === "confirm_and_create_cycle_count"
        && ["CREATED", "ALREADY_PROCESSED"].includes(msg.result?.status)
        && appConfig?.parent_origin
      ) {
        window.parent.postMessage({ type: "factoryvoice-count-submitted" }, appConfig.parent_origin);
      }
      if (
        workflowFlow === "manager"
        && msg.name === "confirm_incident_resolution"
        && ["UPDATED", "ALREADY_PROCESSED"].includes(msg.result?.status)
        && appConfig?.parent_origin
      ) {
        window.parent.postMessage({ type: "factoryvoice-manager-incident-updated" }, appConfig.parent_origin);
      }
      if (workflowFlow === "manager" && msg.name === "[ui] ui_confirm"
        && ["UPDATED", "ALREADY_PROCESSED"].includes(msg.result?.status) && appConfig?.parent_origin) {
        window.parent.postMessage({ type: "factoryvoice-manager-incident-updated" }, appConfig.parent_origin);
      }
      if (workflowFlow === "manager" && appConfig?.parent_origin
        && ["UPDATED", "ALREADY_PROCESSED"].includes(msg.result?.status)
        && (msg.result.cycle_count || msg.result.return || msg.name === "confirm_cycle_count_review" || msg.name === "confirm_return_resolution")) {
        // The dashboard refetches counts and returns on this event.
        window.parent.postMessage({ type: "factoryvoice-manager-queue-updated" }, appConfig.parent_origin);
      }
      if (workflowFlow === "manager" && [
        "query_manager_incidents", "get_manager_incident_details", "lookup_inventory_stock",
        "confirm_incident_resolution", "[ui] ui_confirm",
        "list_pending_cycle_counts", "list_pending_returns", "get_shift_handover",
        "confirm_cycle_count_review", "confirm_return_resolution",
      ].includes(msg.name)) {
        renderManagerResults(msg.result);
      }
      break;
    case "resumed":
      addTimeline("info", "Reconnected: an unconfirmed draft was restored. Nothing was saved; you will be asked to confirm again.");
      break;
    case "state":
      renderState(msg.state);
      break;
    case "latency":
      recordLatency(msg);
      break;
    case "error":
      addTimeline("error", "Session error: " + msg.error);
      if (!sessionReady) {
        showConnectionError(msg.error || "AIMS could not verify your session.");
      }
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

function renderManagerResults(result) {
  if (!result || typeof result !== "object") return;
  managerResultsCard.classList.remove("hidden");
  const rows = Array.isArray(result.incidents) ? result.incidents
    : result.incident ? [result.incident]
      : [];
  const statusCounts = result.status_counts && typeof result.status_counts === "object"
    ? Object.entries(result.status_counts).map(([key, value]) => `${esc(key)}: ${esc(value)}`).join(" · ")
    : "";
  const queue = Array.isArray(result.cycle_counts) ? result.cycle_counts
    : Array.isArray(result.returns) ? result.returns
      : result.cycle_count ? [result.cycle_count]
        : result.return ? [result.return] : [];
  const queueHtml = queue.map((row) => `
      <article class="incident-summary">
        <div class="incident-summary-heading">${esc(row.sku || "Record")} <span class="tag">${esc(row.status || "")}</span></div>
        <dl>
          ${row.variance !== undefined ? `<dt>System / physical / variance</dt><dd>${esc(row.system_count)} / ${esc(row.physical_count)} / ${esc(row.variance)}</dd>` : ""}
          ${row.quantity !== undefined ? `<dt>Quantity</dt><dd>${esc(row.quantity)}</dd><dt>Reason</dt><dd>${esc(row.reason || "Not provided")}</dd>` : ""}
          <dt>ID</dt><dd>${esc(row.id)}</dd>
        </dl>
      </article>`).join("");
  const handover = Array.isArray(result.priorities) && result.priorities.length ? `
      <p>${esc(result.summary || "")}</p>
      <ul>${result.priorities.map((line) => `<li><b>${esc(line.label)}</b>: ${esc(line.detail)}</li>`).join("")}</ul>` : "";
  const stock = result.status === "VERIFIED" ? [
    ["SKU", result.sku], ["Item", result.name], ["Stock", result.stockLevel],
    ["Aisle", result.aisle], ["Rack", result.rack], ["Bin", result.bin],
  ].filter(([, value]) => value !== undefined && value !== null && value !== "") : [];
  managerResults.innerHTML = `
    <p><b>${esc(result.status || "AIMS response")}</b>${result.matched_count !== undefined ? ` · ${esc(result.matched_count)} matching incidents` : ""}${result.unresolved_count !== undefined ? ` · ${esc(result.unresolved_count)} unresolved` : ""}</p>
    ${statusCounts ? `<p>${statusCounts}</p>` : ""}
    ${result.date_interpretation ? `<p class="note">${esc(result.date_interpretation)}</p>` : ""}
    ${stock.length ? `<dl>${stock.map(([label, value]) => `<dt>${esc(label)}</dt><dd>${esc(value)}</dd>`).join("")}</dl>` : ""}
    ${handover}
    ${result.pending_count !== undefined ? `<p>${esc(result.pending_count)} pending</p>` : ""}
    ${queueHtml}
    ${rows.map((incident) => `
      <article class="incident-summary">
        <div class="incident-summary-heading">${esc(incident.id || "AIMS incident")} <span class="tag">${esc(incident.status || "Unknown status")}</span></div>
        <dl>
          <dt>Type / target</dt><dd>${esc(incident.incident_type || "Unknown")} · ${esc(incident.target?.identifier || incident.target?.name || "Not provided by AIMS")}</dd>
          <dt>Reported by</dt><dd>${esc(incident.reported_by || "Not provided by AIMS")}</dd>
          <dt>Created</dt><dd>${esc(incident.created_at || "Not provided by AIMS")}</dd>
          <dt>Details</dt><dd>${esc(incident.message || "Not provided by AIMS")}</dd>
          <dt>Resolution note</dt><dd>${esc(incident.resolution_note || "None returned")}</dd>
          <dt>Resolution history</dt><dd>${(incident.resolution_history || []).map((event) => `${esc(event.action)} · ${esc(event.at)}${event.note ? ` · ${esc(event.note)}` : ""}`).join("<br>") || "None returned"}</dd>
        </dl>
      </article>`).join("")}
    ${result.status === "NOT_FOUND" || result.status === "ERROR" || result.status === "VALIDATION_ERROR" ? `<p class="alert warn">${esc(result.message || "AIMS could not complete this request.")}</p>` : ""}
    ${result.truncated ? `<p class="note">Showing the first ${rows.length} records returned by AIMS.</p>` : ""}
  `;
}

// ------------------------------------------------------------------ latency
function recordLatency({ ms, tools_ms }) {
  latencies.push(ms);
  if (latencies.length > 30) latencies.shift();
  const sorted = [...latencies].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const median = sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
  const p95 = sorted[Math.ceil(sorted.length * 0.95) - 1];
  const underOneSecond = Math.round(
    (latencies.filter((sample) => sample < 1000).length / latencies.length) * 100,
  );
  const cls = ms < 1000 ? "good" : ms < 2500 ? "warn" : "bad";
  latencyBadge.className = `badge ${cls}`;
  latencyBadge.innerHTML =
    `est. latency: ${ms} ms` + (tools_ms ? ` <small>(tools ${tools_ms} ms; rest is model + network)</small>` : "") +
    ` <small>p50 ${median} ms, p95 ${p95} ms, &lt;1s ${underOneSecond}%, n=${latencies.length} (last 30 replies)</small>`;
  addTimeline("latency", `Estimated reply latency ${ms} ms${tools_ms ? ` (of which backend tools ${tools_ms} ms; the remainder is model and network)` : ""}`);
}

// ------------------------------------------------------------------ timeline
const TOOL_LABELS = {
  lookup_machine: "Verify machine in CMMS",
  lookup_incident_target: "Verify incident target in AIMS",
  lookup_return_sku: "Verify return SKU in AIMS",
  lookup_count_sku: "Verify counted SKU in AIMS",
  propose_cycle_count: "Prepare cycle count + read-back",
  confirm_and_create_cycle_count: "Submit cycle count to AIMS",
  check_open_work_orders: "Check open tickets (duplicates)",
  check_open_incidents: "Check open AIMS incidents",
  propose_work_order: "Prepare ticket + read-back",
  propose_incident: "Prepare incident + read-back",
  propose_return_request: "Prepare return request + read-back",
  confirm_and_create_work_order: "Create incident in AIMS",
  confirm_and_create_return_request: "Create return request in AIMS",
  undo_last_work_order: "Undo / cancel work order",
  get_work_order_status: "Read incident status",
  request_human_handoff: "Request human handoff",
  summarize_incident_history: "Summarize AIMS incident history",
  search_site_procedure: "Search the academic incident playbook",
  get_my_pending_confirmations: "Check incidents awaiting my confirmation",
  get_shift_handover: "Build shift handover",
  list_pending_cycle_counts: "List pending cycle counts",
  list_pending_returns: "List pending returns",
  prepare_cycle_count_review: "Prepare cycle count review + read-back",
  confirm_cycle_count_review: "Apply cycle count review in AIMS",
  prepare_return_resolution: "Prepare return outcome + read-back",
  confirm_return_resolution: "Apply return outcome in AIMS",
};

function addToolCall(msg) {
  const r = msg.result || {};
  if (msg.name === "summarize_incident_history") {
    renderIncidentAnalytics(r);
    $("refreshIncidentAnalytics").disabled = false;
  }
  const status = r.status || "";
  const bad = ["NOT_FOUND", "BLOCKED", "ERROR", "DUPLICATE_FOUND", "NOT_CONFIRMED", "NEEDS_CLEAR_CONFIRMATION", "VALIDATION_ERROR", "CONFIRMATION_INVALID"].includes(status);
  const human = ["HANDOFF_REQUESTED", "PENDING_APPROVAL"].includes(status) || (r.work_order && r.work_order.state === "PENDING_APPROVAL");
  const label = TOOL_LABELS[msg.name] || msg.name;
  const recordId = r.work_order_id || r.return_request_id || r.cycle_count_id;
  const detail = recordId ? ` &rarr; ${esc(recordId)}` : "";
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
const STATE_TO_STEP = {
  LISTENING: 0, MACHINE_VERIFIED: 1, TARGET_VERIFIED: 1, DUPLICATE_CHECKED: 2,
  AWAITING_CONFIRMATION: 3, CREATED: 4, PENDING_APPROVAL: 4, CANCELLED: 4, HANDOFF: 0,
};
const BANNERS = {
  LISTENING: ["info", "Listening to the operator&hellip;"],
  MACHINE_VERIFIED: ["info", "Machine verified. Collecting incident details&hellip;"],
  TARGET_VERIFIED: ["info", "Incident target verified in AIMS. Collecting details&hellip;"],
  DUPLICATE_CHECKED: ["info", "Open AIMS incidents checked. Preparing the report&hellip;"],
  AWAITING_CONFIRMATION: ["warn", "Waiting for the operator&rsquo;s explicit confirmation. Nothing has been written."],
  CREATED: ["good", "Incident saved to the shared AIMS incident history."],
  PENDING_APPROVAL: ["human", "Incident saved &mdash; waiting for supervisor review in AIMS."],
  CANCELLED: ["warn", "The mock work order was cancelled."],
  HANDOFF: ["human", "The operator was asked to contact a human supervisor."],
};

function renderState(s) {
  if (!s || typeof s !== "object") return;
  const idx = STATE_TO_STEP[s.state] ?? 0;
  document.querySelectorAll("#stepper li").forEach((li, i) => {
    li.className = i < idx ? "done" : i === idx ? "active" : "";
  });
  const returnBanners = {
    TARGET_VERIFIED: ["info", "Return SKU verified. Collecting quantity and reason&hellip;"],
    CREATED: ["good", "Return request submitted to AIMS for manager inspection."],
  };
  const countBanners = {
    TARGET_VERIFIED: ["info", "SKU verified. Waiting for your physical count&hellip;"],
    CREATED: ["good", "Cycle count submitted to AIMS for manager review."],
  };
  const flowBanners = workflowFlow === "return" ? returnBanners : workflowFlow === "count" ? countBanners : null;
  const [cls, text] = (flowBanners ? flowBanners[s.state] : null)
    || BANNERS[s.state]
    || ["info", esc(s.state)];
  $("stateBanner").className = `banner ${cls}`;
  $("stateBanner").innerHTML = text;

  const targets = s.verified_targets || s.verified_machines || [];
  const target = targets.length ? targets[targets.length - 1] : null;
  const identifier = target && (target.identifier || target.machine_id || target.sku);
  $("machineBox").className = target ? "kv" : "kv muted";
  $("machineBox").innerHTML = target
    ? `<div><span class="tag good">VERIFIED</span> <b>${esc(target.incident_type || "MACHINE")}</b>${identifier ? ` · ${esc(identifier)}` : ""} — ${esc(target.name || target.machine_name || "")}</div>
       <div>${esc(target.location || target.department || "")}</div>`
    : workflowFlow === "return" ? "No return SKU verified yet."
      : workflowFlow === "count" ? "No counted SKU verified yet."
        : "No incident target verified yet.";

  const dupKeys = Object.keys(s.duplicate_checks || {});
  const lastDup = dupKeys.length ? s.duplicate_checks[dupKeys[dupKeys.length - 1]] : null;
  $("dupBox").innerHTML = lastDup
    ? lastDup.status === "MATCHES_FOUND"
      ? `<div class="alert warn">Possible duplicate open ticket(s): <b>${esc(lastDup.matches.join(", "))}</b></div>`
      : `<div class="alert good">No matching open ticket.</div>`
    : "";

  const p = s.proposal;
  const fields = p && p.fields;
  const showIncidentSummary = appConfig?.cmms_mode === "aims"
    && workflowFlow === "incident"
    && fields
    && (!p.confirmed || ["CREATED", "PENDING_APPROVAL", "CANCELLED"].includes(s.state));
  $("incidentSummaryBox").innerHTML = showIncidentSummary
    ? `<div class="incident-summary">
        <div class="incident-summary-heading">Classification &amp; AIMS summary
          <span class="tag ${p.confirmed ? "good" : "warn"}">${p.confirmed ? "SUBMITTED" : "PREVIEW"}</span>
        </div>
        <dl>
          <dt>Incident type</dt><dd>${esc(fields.incident_type || "OTHER")}</dd>
          <dt>Target</dt><dd>${esc(fields.machine_id || fields.sku || fields.warehouse_location || "General warehouse issue")}</dd>
          <dt>Fault categories</dt><dd>${esc(Array.isArray(fields.categories) ? fields.categories.join(", ") : "OTHER")}</dd>
          <dt>Operating state</dt><dd>${esc(fields.reported_operating_state || "UNKNOWN")}</dd>
          <dt>Safety concern</dt><dd>${fields.safety_concern ? "Reported" : "Not reported"}</dd>
          <dt>Priority</dt><dd>${esc(p.priority || "NORMAL")}</dd>
        </dl>
        <p><b>${p.confirmed ? "Summary sent to AIMS" : "Summary preview"}</b><br>${esc(fields.incident_summary || "")}</p>
      </div>`
    : "";

  if (p && !p.confirmed) {
    const readbackComplete = appConfig.cmms_mode !== "aims" || p.readback_delivered;
    $("proposalBox").innerHTML = `
      <div class="proposal">
        <div class="tag warn">PROPOSED &mdash; not yet written</div>
        <p>${esc(p.readback)}</p>
        ${p.approval_required ? `<div class="alert human">Needs supervisor approval: ${esc(p.approval_reason)}</div>` : ""}
        <div class="row">
          <button class="btn" id="uiConfirm" ${readbackComplete ? "" : "disabled"} title="${readbackComplete ? "Confirm this read-back" : "Wait until the assistant finishes reading the proposal"}">Confirm</button>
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
         ${appConfig.cmms_mode === "aims" ? "Saved to AIMS: " : "Committed by mock CMMS: "}
         <b>${esc(c.work_order_id || c.incident_id || c.return_request_id || c.cycle_count_id || c.id || "confirmed")}</b>
         ${c.priority ? `&middot; severity ${esc(c.priority)}` : ""}
         ${s.state === "CANCELLED" ? " &middot; CANCELLED" : ""}
       </div>`
    : "";

  $("handoffBox").innerHTML = (s.handoffs || [])
    .map((h) => `<div class="alert human"><b>Human handoff${h.urgency === "URGENT" ? " (URGENT)" : ""}:</b> ${esc(h.reason)}</div>`)
    .join("");
}

function renderIncidentAnalytics(result) {
  const panel = $("incidentAnalytics");
  if (!result || result.status !== "OK") {
    panel.innerHTML = `<div class="alert bad">${esc(result?.message || "Could not load AIMS incident analytics.")}</div>`;
    return;
  }

  const renderCounts = (counts) => {
    const entries = Object.entries(counts || {});
    return entries.length
      ? `<ul>${entries.map(([label, count]) => `<li><span>${esc(label)}</span><b>${esc(count)}</b></li>`).join("")}</ul>`
      : `<p class="note">No data available.</p>`;
  };
  const renderNamedCounts = (counts) => counts && counts.length
    ? `<ul>${counts.map((item) => `<li><span>${esc(item.name || item.identifier)}</span><b>${esc(item.count)}</b></li>`).join("")}</ul>`
    : `<p class="note">No data available.</p>`;
  const coverage = result.coverage && result.coverage.from
    ? `${esc(result.coverage.from)} to ${esc(result.coverage.through)}`
    : "No dated incidents";
  const monthly = Array.isArray(result.monthly_counts)
    ? result.monthly_counts.slice(-6).map((item) => `<li><span>${esc(item.month)}</span><b>${esc(item.count)}</b></li>`).join("")
    : "";

  panel.innerHTML = `
    <div class="analytics-total"><b>${esc(result.total_incidents)}</b><span>Total incidents</span><small>${coverage}</small></div>
    <div class="analytics-grid">
      <section><h4>By operator language</h4>${renderCounts(result.by_operator_language)}</section>
      <section><h4>Incident types</h4>${renderCounts(result.by_type)}</section>
      <section><h4>Status</h4>${renderCounts(result.by_status)}</section>
      <section><h4>Fault categories</h4>${renderNamedCounts(result.fault_categories)}</section>
      <section><h4>Recurring assets</h4>${renderNamedCounts([...(result.repeated_machines || []), ...(result.repeated_skus || [])])}</section>
      <section><h4>Open incident age</h4>${renderCounts(result.open_age_days)}</section>
      <section><h4>Recent monthly counts</h4>${monthly ? `<ul>${monthly}</ul>` : `<p class="note">No monthly data available.</p>`}</section>
    </div>`;
}

// ---------------------------------------------------------- standalone mock CMMS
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
    $("metrics").innerHTML = `<span class="alert bad">Mock CMMS not reachable at ${esc(cmmsUrl)}. Start the mock CMMS service and reload.</span>`;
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
  if (!confirm("Re-seed synthetic demo data? This deletes all demo work orders and audit events.")) return;
  try {
    await cmmsFetch("/admin/reset", { method: "POST" });
    latencies = [];
    refreshCmms();
  } catch (error) {
    $("metrics").innerHTML = `<span class="alert bad">Could not reset mock data. Check that the mock CMMS service is available.</span>`;
  }
};

// ------------------------------------------------------------------ controls
connectBtn.onclick = async () => {
  if (!canConnect()) {
    updateConnectionReady();
    return;
  }
  statusDiv.textContent = "Connecting...";
  statusDiv.className = "status";
  connectBtn.disabled = true;
  try {
    cmmsUrl = appConfig.cmms_url || null;
    await mediaHandler.initializeAudio();
    geminiClient.connect();
  } catch (error) {
    console.error("Connection error:", error);
    showConnectionError("Could not start audio or connect to FactoryVoice. Check browser microphone permissions and try again.");
  }
};

disconnectBtn.onclick = () => geminiClient.disconnect();

async function startMicrophone() {
  await mediaHandler.startAudio((data) => {
    if (geminiClient.isConnected()) geminiClient.send(data);
    const samples = new Int16Array(data);
    let peak = 0;
    for (let i = 0; i < samples.length; i += 16) peak = Math.max(peak, Math.abs(samples[i]));
    micLevel.style.width = Math.min(100, (peak / 32768) * 160) + "%";
  }, microphoneSelect.value || null);
  micBtn.textContent = "Stop Mic";
  micStatus.textContent = "Microphone is live. Say “Hello” after a pause to continue the conversation.";
  await refreshMicrophones();
}

async function refreshMicrophones() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
  const selected = microphoneSelect.value;
  const devices = await navigator.mediaDevices.enumerateDevices();
  const microphones = devices.filter((device) => device.kind === "audioinput");
  microphoneSelect.replaceChildren(new Option("Default microphone", ""));
  microphones.forEach((device, index) => {
    microphoneSelect.add(new Option(device.label || `Microphone ${index + 1}`, device.deviceId));
  });
  if (microphones.some((device) => device.deviceId === selected)) {
    microphoneSelect.value = selected;
  } else {
    microphoneSelect.value = "";
  }
}

micBtn.onclick = async () => {
  if (mediaHandler.isRecording) {
    mediaHandler.stopAudio();
    micBtn.textContent = "Start Mic";
    micLevel.style.width = "0%";
    micStatus.textContent = "Microphone is off. Start it again to continue speaking with Gemini.";
  } else {
    try {
      await startMicrophone();
    } catch (error) {
      micStatus.textContent = error.message || "Could not start audio capture. Check microphone permissions.";
    }
  }
};

microphoneSelect.onchange = async () => {
  if (!mediaHandler.isRecording) return;
  mediaHandler.stopAudio();
  micBtn.textContent = "Start Mic";
  micLevel.style.width = "0%";
  try {
    await startMicrophone();
  } catch (error) {
    micStatus.textContent = error.message || "Could not switch microphones. Choose another device or use the default.";
  }
};

attachPhotoBtn.onclick = () => photoInput.click();

photoInput.onchange = async () => {
  const file = photoInput.files && photoInput.files[0];
  photoInput.value = "";
  if (!file) return;
  if (!geminiClient.isConnected() || !sessionReady) {
    photoStatus.textContent = "Connect to FactoryVoice before attaching a photo.";
    return;
  }

  try {
    const image = await preparePhoto(file);
    if (!geminiClient.sendImage(image, "image/jpeg")) {
      throw new Error("The voice connection closed before the photo could be sent.");
    }
    photoStatus.textContent = "Photo sent for temporary Gemini analysis; it is not saved to AIMS.";
  } catch (error) {
    photoStatus.textContent = error.message || "Could not prepare this photo.";
  }
};

async function preparePhoto(file) {
  const acceptedTypes = ["image/jpeg", "image/png", "image/webp"];
  if (!acceptedTypes.includes(file.type)) {
    throw new Error("Choose a JPEG, PNG, or WebP image.");
  }
  if (file.size > 10 * 1024 * 1024) {
    throw new Error("Choose an image smaller than 10 MB before compression.");
  }

  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch (error) {
    throw new Error("The selected file could not be decoded as an image.");
  }

  try {
    const maxDimension = 1280;
    let scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
    for (let attempt = 0; attempt < 5; attempt++) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("This browser cannot process the selected photo.");
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const quality = Math.max(0.5, 0.82 - attempt * 0.08);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
      if (!blob) throw new Error("Could not compress the selected photo.");
      if (blob.size <= 1_000_000) {
        return await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(",")[1]);
          reader.onerror = () => reject(new Error("Could not read the compressed photo."));
          reader.readAsDataURL(blob);
        });
      }
      scale *= 0.75;
    }
  } finally {
    bitmap.close();
  }
  throw new Error("Could not compress this photo below 1 MB. Choose a smaller image.");
}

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

$("refreshIncidentAnalytics").onclick = () => {
  if (!geminiClient.isConnected()) {
    renderIncidentAnalytics({ status: "ERROR", message: "Connect to AIMS before refreshing incident analytics." });
    return;
  }
  $("refreshIncidentAnalytics").disabled = true;
  $("incidentAnalytics").textContent = "Loading read-only AIMS incident summary...";
  if (!geminiClient.sendAction("ui_summarize_incident_history")) {
    $("refreshIncidentAnalytics").disabled = false;
    renderIncidentAnalytics({ status: "ERROR", message: "The AIMS session is not ready. Try again." });
  }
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

function resetUI() {
  sessionReady = false;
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
  micBtn.disabled = true;
  attachPhotoBtn.disabled = true;
  disconnectBtn.disabled = true;
  microphoneSelect.disabled = true;
  micStatus.textContent = "Select a microphone, then start the live mic to speak with Gemini.";
  photoStatus.textContent = "Optional: attach a photo for temporary Gemini analysis. It is not saved to AIMS.";
  connectBtn.disabled = !canConnect();
  chatLog.innerHTML = "";
  $("timeline").innerHTML = "";
  $("proposalBox").innerHTML = $("createdBox").innerHTML = $("handoffBox").innerHTML = $("dupBox").innerHTML = "";
  $("incidentSummaryBox").innerHTML = "";
  $("incidentAnalytics").textContent = "Select Refresh summary to load AIMS incident trends.";
  $("refreshIncidentAnalytics").disabled = false;
  $("machineBox").className = "kv muted";
  $("machineBox").textContent = "No incident target verified yet.";
  latencies = [];
  latencyBadge.className = "badge";
  latencyBadge.textContent = "est. latency: –";
}

function showSessionEnd() {
  sessionReady = false;
  appSection.classList.add("hidden");
  sessionEndSection.classList.remove("hidden");
  mediaHandler.stopAudio();
  micBtn.disabled = true;
  attachPhotoBtn.disabled = true;
  disconnectBtn.disabled = true;
  microphoneSelect.disabled = true;
  micBtn.textContent = "Start Mic";
  micLevel.style.width = "0%";
  micStatus.textContent = "The live session ended. Start a new session to continue.";
  if (noiseCtl) {
    noiseCtl.stop();
    noiseCtl = null;
  }
  stopPolling();
  connectBtn.disabled = !canConnect();
}

restartBtn.onclick = () => {
  resetUI();
};
