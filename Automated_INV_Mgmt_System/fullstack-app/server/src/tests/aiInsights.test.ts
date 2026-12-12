import { describe, expect, it } from 'vitest';
import {
  adminDigestItems,
  handoverPriorities,
  rateSupplier,
  rulesForecastInsight,
  rulesHandoverSummary,
  rulesNudgeSummary,
  type HandoverFacts,
  type SupplierStats
} from '../services/aiInsights';

const emptyFacts = (): HandoverFacts => ({
  generatedAt: '2026-01-01T00:00:00.000Z',
  incidents: { open: 0, byStatus: {}, awaitingReporter: 0, escalated: 0, pendingReview: 0, oldestOpenDays: null, top: [] },
  cycleCounts: { pending: 0, withVariance: 0, staleSnapshot: 0, largestVariance: null },
  returns: { pending: 0, units: 0, oldestDays: null },
  orders: { awaitingManager: 0, pastSla: 0 },
  lowStockItems: 0
});

describe('manager shift handover', () => {
  it('reports all clear when nothing is waiting', () => {
    const lines = handoverPriorities(emptyFacts());
    expect(lines).toHaveLength(1);
    expect(lines[0].tone).toBe('good');
    expect(rulesHandoverSummary(emptyFacts())).toBe('Nothing is waiting for the next shift.');
  });

  it('ranks escalated incidents and SLA breaches ahead of routine work', () => {
    const facts = emptyFacts();
    facts.incidents.escalated = 2;
    facts.orders.pastSla = 1;
    facts.returns = { pending: 3, units: 9, oldestDays: 1 };
    facts.cycleCounts = { pending: 2, withVariance: 1, staleSnapshot: 1, largestVariance: { sku: 'SKU-1', variance: -4 } };
    const lines = handoverPriorities(facts);
    expect(lines[0].label).toBe('Escalated incidents');
    expect(lines[1].label).toBe('Orders past SLA');
    const counts = lines.find(line => line.label === 'Cycle counts to review')!;
    expect(counts.detail).toContain('-4 on SKU-1');
    expect(counts.tone).toBe('warn');
  });

  it('only uses numbers present in the facts', () => {
    const facts = emptyFacts();
    facts.incidents.pendingReview = 5;
    facts.incidents.oldestOpenDays = 4;
    const [line] = handoverPriorities(facts);
    expect(line.detail).toContain('5 incidents');
    expect(line.detail).toContain('4 days');
    expect(line.tone).toBe('warn');
  });
});

describe('forecast insight', () => {
  const base = { sku: 'SKU-1', name: 'Bolt', stockLevel: 100, reorderPoint: 20, avgDaily30: 5, avgDaily7: 5, supplierName: 'Acme', leadTimeDays: 7, pendingPoQty: 0 };

  it('flags HIGH risk when cover is shorter than the lead time', () => {
    const result = rulesForecastInsight({ ...base, stockLevel: 30 });
    expect(result.daysRemaining).toBe(6);
    expect(result.risk).toBe('HIGH');
    expect(result.recommendedQty).toBeGreaterThan(0);
  });

  it('is LOW risk and recommends nothing when stock is plentiful', () => {
    const result = rulesForecastInsight({ ...base, stockLevel: 1000 });
    expect(result.risk).toBe('LOW');
    expect(result.recommendedQty).toBe(0);
  });

  it('plans on the faster rate when demand is rising', () => {
    const result = rulesForecastInsight({ ...base, avgDaily7: 10, avgDaily30: 5, stockLevel: 100 });
    expect(result.trend).toBe('RISING');
    expect(result.daysRemaining).toBe(10);
  });

  it('handles items with no demand', () => {
    const result = rulesForecastInsight({ ...base, avgDaily30: 0, avgDaily7: 0 });
    expect(result.trend).toBe('NO_DEMAND');
    expect(result.daysRemaining).toBeNull();
    expect(result.stockOutDate).toBeNull();
  });

  it('subtracts open purchase order quantity from the recommendation', () => {
    const without = rulesForecastInsight({ ...base, stockLevel: 30 });
    const withPo = rulesForecastInsight({ ...base, stockLevel: 30, pendingPoQty: 20 });
    expect(withPo.recommendedQty).toBe(Math.max(0, without.recommendedQty - 20));
  });
});

describe('supplier rating', () => {
  const stats = (over: Partial<SupplierStats> = {}): SupplierStats => ({
    id: 's1', name: 'Acme', leadTimeDays: 7, itemsSupplied: 4, atRiskItems: 0, posFulfilled: 5, posOpen: 0,
    overdueOpenPos: 0, fillRatePct: 100, shortDeliveries: 0, avgFulfilmentDays: 7, ...over
  });

  it('rates a clean supplier GOOD', () => {
    expect(rateSupplier(stats())).toEqual({ reliability: 'GOOD', flags: [] });
  });

  it('rates a supplier with no history NO_HISTORY', () => {
    expect(rateSupplier(stats({ posFulfilled: 0, fillRatePct: null, avgFulfilmentDays: null })).reliability).toBe('NO_HISTORY');
  });

  it('rates a low fill rate POOR and explains why', () => {
    const result = rateSupplier(stats({ fillRatePct: 60, shortDeliveries: 2 }));
    expect(result.reliability).toBe('POOR');
    expect(result.flags.length).toBeGreaterThan(0);
  });

  it('puts a mildly late supplier on WATCH', () => {
    expect(rateSupplier(stats({ avgFulfilmentDays: 10 })).reliability).toBe('WATCH');
  });
});

describe('operator nudges and admin digest', () => {
  it('summarises high-priority confirmations first', () => {
    const nudge = (priority: 'HIGH' | 'NORMAL') => ({ kind: 'CONFIRM_RESOLUTION' as const, id: 'x', title: 't', detail: 'd', ageHours: 1, priority });
    expect(rulesNudgeSummary([])).toBe('You have nothing waiting for you.');
    expect(rulesNudgeSummary([nudge('HIGH')])).toContain('1 resolved incident');
    expect(rulesNudgeSummary([nudge('HIGH'), nudge('NORMAL')])).toContain('plus 1 other update');
  });

  it('builds an admin digest from counts only', () => {
    const quiet = adminDigestItems({ awaitingAdminOrders: 0, unresolvedQuarantine: 0, draftPos: 0, lowStockItems: 0, atRiskSkus: 0 });
    expect(quiet[0].tone).toBe('good');
    const busy = adminDigestItems({ awaitingAdminOrders: 2, unresolvedQuarantine: 0, draftPos: 1, lowStockItems: 0, atRiskSkus: 3 });
    expect(busy.map(line => line.label)).toEqual(['EDI approvals', 'Stock-out risk', 'Draft purchase orders']);
  });
});
