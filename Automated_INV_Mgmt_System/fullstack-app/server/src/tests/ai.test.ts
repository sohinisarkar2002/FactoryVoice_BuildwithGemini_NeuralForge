import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../app';
import { cleanText, generateJson, isAiConfigured, pickEnum } from '../services/aiClient';
import { rulesRepair, validateCorrectedOrder } from '../services/aiAdvisor';
import { runTool } from '../services/aiAsk';
import { isAgentConfigured, parseAgentStream, queryAgent } from '../services/enterpriseAgent';

describe('AI routes require authentication and a role', () => {
  const app = createApp();
  const protectedRoutes: [string, string][] = [
    ['get', '/api/ai/status'],
    ['post', '/api/ai/incidents/00000000-0000-0000-0000-000000000000/triage'],
    ['post', '/api/ai/cycle-counts/00000000-0000-0000-0000-000000000000/advice'],
    ['post', '/api/ai/rma/00000000-0000-0000-0000-000000000000/advice'],
    ['get', '/api/ai/purchase-orders/suggestions'],
    ['post', '/api/ai/quarantine/00000000-0000-0000-0000-000000000000/fix'],
    ['post', '/api/ai/quarantine/00000000-0000-0000-0000-000000000000/apply'],
    ['post', '/api/ai/ask'],
    ['post', '/api/ai/enterprise-agent'],
    ['get', '/api/ai/handover'],
    ['get', '/api/ai/items/00000000-0000-0000-0000-000000000000/forecast-insight'],
    ['get', '/api/ai/my-nudges'],
    ['get', '/api/ai/digest'],
    ['get', '/api/ai/suppliers/insights']
  ];

  it.each(protectedRoutes)('rejects %s %s without a JWT', async (method, url) => {
    const response = await (request(app) as unknown as Record<string, (path: string) => request.Test>)[method](url);
    expect(response.status).toBe(401);
  });
});

describe('Gemini client safety', () => {
  const original = { ...process.env };
  afterEach(() => {
    process.env = { ...original };
    vi.restoreAllMocks();
  });

  it('is not configured without a project or when disabled', () => {
    delete process.env.AI_PROJECT_ID; delete process.env.PROJECT_ID; delete process.env.GOOGLE_CLOUD_PROJECT;
    expect(isAiConfigured()).toBe(false);
    process.env.AI_PROJECT_ID = 'demo'; process.env.AI_DISABLED = 'true';
    expect(isAiConfigured()).toBe(false);
  });

  it('resolves to a failure instead of throwing when Gemini is unavailable', async () => {
    process.env.AI_DISABLED = 'true';
    const result = await generateJson('task', { a: 1 });
    expect(result.ok).toBe(false);
  });

  it('clamps model text and enum output', () => {
    expect(cleanText('  a \n\n b  ', 10)).toBe('a b');
    expect(cleanText('x'.repeat(50), 5)).toBe('xxxxx');
    expect(cleanText({ not: 'text' })).toBe('');
    expect(pickEnum('critical', ['LOW', 'CRITICAL'] as const, 'LOW')).toBe('CRITICAL');
    expect(pickEnum('DROP TABLE', ['LOW', 'CRITICAL'] as const, 'LOW')).toBe('LOW');
    expect(pickEnum(undefined, ['LOW', 'CRITICAL'] as const, 'LOW')).toBe('LOW');
  });
});

describe('EDI quarantine correction is validated by the real ingestion rules', () => {
  it('accepts a valid text order', () => {
    const order = validateCorrectedOrder('A.txt', 'ORDERREF: PO-1\nSKU: ABC-1\nQTY: 5');
    expect(order).toMatchObject({ orderRef: 'PO-1', targetSku: 'ABC-1', itemsCount: 5 });
  });

  it('rejects a missing order reference, a zero quantity and a bad extension', () => {
    expect(() => validateCorrectedOrder('A.txt', 'SKU: ABC-1\nQTY: 5')).toThrow();
    expect(() => validateCorrectedOrder('A.txt', 'ORDERREF: PO-1\nSKU: ABC-1\nQTY: 0')).toThrow();
    expect(() => validateCorrectedOrder('A.exe', 'ORDERREF: PO-1\nSKU: ABC-1\nQTY: 5')).toThrow(/\.txt or \.json/);
    expect(() => validateCorrectedOrder('A.txt', '')).toThrow();
  });

  it('repairs renamed keys in a text file without inventing values', () => {
    const fixed = rulesRepair('Order Ref: PO-9\nSKU Code: XYZ\nQuantity: 3', 'B.txt');
    expect(fixed?.payload).toContain('ORDERREF: PO-9');
    expect(fixed?.payload).toContain('SKU: XYZ');
    expect(fixed?.payload).toContain('QTY: 3');
    expect(fixed?.changes.length).toBeGreaterThan(0);
  });

  it('repairs JSON with a trailing comma and renamed fields', () => {
    const fixed = rulesRepair("{ 'order_ref': 'PO-2', 'item': 'S-1', 'quantity': 4, }", 'C.json');
    expect(fixed).not.toBeNull();
    expect(JSON.parse(fixed!.payload)).toMatchObject({ orderRef: 'PO-2', sku: 'S-1', quantity: 4 });
  });

  it('does not fabricate a missing quantity', () => {
    expect(rulesRepair('ORDERREF: PO-3\nSKU: S-1', 'D.txt')).toBeNull();
  });
});

describe('Ask FactoryVoice tool surface', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('rejects unknown tools instead of executing anything', async () => {
    const result = await runTool('drop_table', { table: 'items' });
    expect(result).toHaveProperty('error');
  });
});

describe('Enterprise agent proxy', () => {
  const original = { ...process.env };
  afterEach(() => { process.env = { ...original }; vi.restoreAllMocks(); });

  it('extracts the answer, tool calls and tool results from the agent stream', () => {
    const stream = [
      JSON.stringify({ model_version: 'gemini-3.5-flash', content: { role: 'model', parts: [{ function_call: { name: 'get_incident_summary', args: {} } }] } }),
      JSON.stringify({ content: { role: 'user', parts: [{ function_response: { name: 'get_incident_summary', response: { total: 11 } } }] } }),
      'data: ' + JSON.stringify({ content: { role: 'model', parts: [{ text: 'Six incidents are pending.' }] } })
    ].join('\n');
    const parsed = parseAgentStream(stream);
    expect(parsed.answer).toBe('Six incidents are pending.');
    expect(parsed.toolCalls.map(call => call.name)).toEqual(['get_incident_summary']);
    expect(parsed.toolResults[0].response).toEqual({ total: 11 });
    expect(parsed.model).toBe('gemini-3.5-flash');
  });

  it('ignores malformed lines and tool output as answer text', () => {
    const parsed = parseAgentStream('not json\n{broken\n' + JSON.stringify({ content: { role: 'user', parts: [{ text: 'echo' }] } }));
    expect(parsed.answer).toBe('');
  });

  it('is unconfigured unless AGENT_ENGINE_RESOURCE is a reasoning-engine resource name', async () => {
    delete process.env.AGENT_ENGINE_RESOURCE;
    expect(isAgentConfigured()).toBe(false);
    process.env.AGENT_ENGINE_RESOURCE = 'https://evil.example/agent';
    expect(isAgentConfigured()).toBe(false);
    process.env.AGENT_ENGINE_RESOURCE = 'projects/1/locations/us-central1/reasoningEngines/2';
    expect(isAgentConfigured()).toBe(true);
    delete process.env.AGENT_ENGINE_RESOURCE;
    const result = await queryAgent('u', 'q');
    expect(result.ok).toBe(false);
  });

  it('returns a failure instead of throwing when the agent is unreachable', async () => {
    process.env.AGENT_ENGINE_RESOURCE = 'projects/1/locations/us-central1/reasoningEngines/2';
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
    // Token acquisition fails first in a test environment; either way the call must resolve to ok:false.
    const result = await queryAgent('u', 'q');
    expect(result.ok).toBe(false);
    vi.unstubAllGlobals();
  });
});