import { GoogleAuth } from 'google-auth-library';

/**
 * Thin proxy to the already-deployed ADK agent ("FactoryVoice Read-Only Agent") on Vertex AI Agent Runtime.
 * The browser never sees a Google credential: this server calls the agent with its own service account.
 * The agent only has read-only AIMS tools; this proxy adds role gating and an audit row in the controller.
 */

export interface AgentToolCall { name: string; args: Record<string, unknown> }
export interface AgentToolResult { name: string; response: unknown }
export interface AgentAnswer { answer: string; toolCalls: AgentToolCall[]; toolResults: AgentToolResult[]; model: string | null }
export type AgentResult = { ok: true; value: AgentAnswer } | { ok: false; error: string };

const TIMEOUT_MS = 60000;
let authClient: GoogleAuth | null = null;

/** e.g. projects/12448336060/locations/us-central1/reasoningEngines/1690266855874232320 */
export function agentResource() {
  return (process.env.AGENT_ENGINE_RESOURCE || '').trim();
}

export function isAgentConfigured() {
  return /^projects\/[^/]+\/locations\/[^/]+\/reasoningEngines\/\d+$/.test(agentResource());
}

function streamUrl() {
  const location = agentResource().split('/')[3];
  return `https://${location}-aiplatform.googleapis.com/v1/${agentResource()}:streamQuery?alt=sse`;
}

/** Parses newline-delimited (optionally "data: "-prefixed) JSON events from the agent stream. */
export function parseAgentStream(raw: string): AgentAnswer {
  const toolCalls: AgentToolCall[] = [];
  const toolResults: AgentToolResult[] = [];
  const texts: string[] = [];
  let model: string | null = null;
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.replace(/^data:\s*/, '').trim();
    if (!line.startsWith('{')) continue;
    let event: any;
    try { event = JSON.parse(line); } catch { continue; }
    if (typeof event.model_version === 'string') model = event.model_version;
    for (const part of event?.content?.parts ?? []) {
      if (part.function_call) toolCalls.push({ name: String(part.function_call.name), args: part.function_call.args ?? {} });
      else if (part.function_response) toolResults.push({ name: String(part.function_response.name), response: part.function_response.response });
      else if (typeof part.text === 'string' && event.content?.role === 'model' && !part.thought) texts.push(part.text);
    }
  }
  return { answer: texts.join('').trim(), toolCalls, toolResults, model };
}

export async function queryAgent(userId: string, message: string): Promise<AgentResult> {
  if (!isAgentConfigured()) return { ok: false, error: 'The enterprise agent is not configured (set AGENT_ENGINE_RESOURCE).' };
  try {
    authClient ??= new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] });
    const token = (await (await authClient.getClient()).getAccessToken()).token;
    if (!token) return { ok: false, error: 'No Google Cloud access token available.' };
    const response = await fetch(streamUrl(), {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ classMethod: 'async_stream_query', input: { user_id: userId, message } }),
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    if (!response.ok) return { ok: false, error: `The agent returned HTTP ${response.status}.` };
    const parsed = parseAgentStream(await response.text());
    if (!parsed.answer) return { ok: false, error: 'The agent returned no answer.' };
    return { ok: true, value: parsed };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'The agent could not be reached.' };
  }
}

/**
 * Model Armor screening of the user's prompt (prompt-injection / jailbreak, harmful content, malicious URLs, sensitive data).
 * Configured with MODEL_ARMOR_TEMPLATE=projects/<p>/locations/<l>/templates/<id>. Registering an ADK agent in
 * Gemini Enterprise would NOT apply Model Armor automatically, so this application calls it itself.
 * Fails closed: if screening is configured but cannot be completed, the question is not sent to the agent.
 */
export type ScreenResult = { status: 'skipped' } | { status: 'allowed' } | { status: 'blocked' } | { status: 'error'; error: string };

export function modelArmorTemplate() {
  return (process.env.MODEL_ARMOR_TEMPLATE || '').trim();
}

export async function screenPrompt(text: string): Promise<ScreenResult> {
  const template = modelArmorTemplate();
  if (!template) return { status: 'skipped' };
  const match = /^projects\/[^/]+\/locations\/([^/]+)\/templates\/[^/]+$/.exec(template);
  if (!match) return { status: 'error', error: 'MODEL_ARMOR_TEMPLATE is malformed.' };
  try {
    authClient ??= new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] });
    const token = (await (await authClient.getClient()).getAccessToken()).token;
    if (!token) return { status: 'error', error: 'No Google Cloud access token available.' };
    const response = await fetch(`https://modelarmor.${match[1]}.rep.googleapis.com/v1/${template}:sanitizeUserPrompt`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ userPromptData: { text } }),
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) return { status: 'error', error: `Model Armor returned HTTP ${response.status}.` };
    const body: any = await response.json();
    const state = body?.sanitizationResult?.filterMatchState;
    if (state === 'MATCH_FOUND') return { status: 'blocked' };
    if (state === 'NO_MATCH_FOUND') return { status: 'allowed' };
    return { status: 'error', error: 'Model Armor returned an unexpected result.' };
  } catch (error) {
    return { status: 'error', error: error instanceof Error ? error.message : 'Model Armor could not be reached.' };
  }
}