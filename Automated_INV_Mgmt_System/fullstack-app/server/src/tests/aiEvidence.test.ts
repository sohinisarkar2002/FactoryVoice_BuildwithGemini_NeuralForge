import { afterEach, describe, expect, it } from 'vitest';
import { fallbackTool, askToolNames } from '../services/aiAsk';
import { generateJson } from '../services/aiClient';
import { guardStaleRecommendation, isStaleCountSnapshot } from '../services/aiAdvisor';

describe('stale cycle-count snapshot cannot be recommended for approval', () => {
  it('flags a SUBMITTED count when stock changed after submission', () => {
    expect(isStaleCountSnapshot({ status: 'SUBMITTED', systemCount: 10 }, 8)).toBe(true);
    expect(isStaleCountSnapshot({ status: 'SUBMITTED', systemCount: 10 }, 10)).toBe(false);
  });

  it('does not treat an already-reviewed count as stale', () => {
    expect(isStaleCountSnapshot({ status: 'APPROVED', systemCount: 10 }, 8)).toBe(false);
  });

  it('downgrades a model APPROVE to RECOUNT when the snapshot is stale, and leaves other cases alone', () => {
    expect(guardStaleRecommendation('APPROVE', true)).toBe('RECOUNT');
    expect(guardStaleRecommendation('REJECT', true)).toBe('REJECT');
    expect(guardStaleRecommendation('RECOUNT', true)).toBe('RECOUNT');
    expect(guardStaleRecommendation('APPROVE', false)).toBe('APPROVE');
  });
});

describe('Ask FactoryVoice is read-only', () => {
  it('exposes only get_* tools, none of which can write', () => {
    expect(askToolNames.length).toBeGreaterThan(0);
    for (const name of askToolNames) expect(name).toMatch(/^get_/);
    expect(askToolNames.join(' ')).not.toMatch(/create|update|delete|insert|approve|resolve|submit|write|confirm/i);
  });
});

describe('deterministic fallback when Gemini is unavailable', () => {
  const original = { ...process.env };
  afterEach(() => { process.env = { ...original }; });

  it('Gemini client reports failure instead of throwing', async () => {
    process.env.AI_DISABLED = 'true';
    expect((await generateJson('t', {})).ok).toBe(false);
  });

  it.each([
    ['which machines had incidents lately', 'get_incident_summary'],
    ['how many returns this quarter', 'get_return_summary'],
    ['are any EDI orders past SLA', 'get_order_pipeline'],
    ['top moving items', 'get_top_moving_items'],
    ['what will run out in 2 weeks', 'get_stockout_risk'],
    ['anything running low', 'get_low_stock_items']
  ])('routes "%s" to %s using keywords only', (question, tool) => {
    const routed = fallbackTool(question);
    expect(routed.name).toBe(tool);
    expect(askToolNames).toContain(routed.name);
  });

  it('converts "2 weeks" to 14 days for the stock-out horizon', () => {
    expect(fallbackTool('what will run out in 2 weeks').args).toEqual({ withinDays: 14 });
  });
});
