import { In, LessThan, MoreThan, Not } from 'typeorm';
import { AppDataSource } from '../config/data-source';
import { Incident } from '../entities/Incident';
import { CycleCount } from '../entities/CycleCount';
import { RMA } from '../entities/RMA';
import { Item } from '../entities/Item';
import { Order } from '../entities/Order';
import { PurchaseOrder } from '../entities/PurchaseOrder';
import { QuarantineLog } from '../entities/QuarantineLog';
import { StockMovement } from '../entities/StockMovement';
import { Supplier } from '../entities/Supplier';
import { AdviceSource, incidentTarget, stockRisks } from './aiAdvisor';
import { cleanText, generateJson, pickEnum } from './aiClient';

/**
 * Role insights: shift handover brief (Manager), supplier and forecast insights (Admin),
 * role daily digest (all roles) and operator nudges (Viewer).
 *
 * Same safety model as aiAdvisor.ts:
 *  - nothing here writes to the database; every number is computed in code and the model
 *    only writes the narrative around it;
 *  - every feature has a deterministic fallback so it works when Gemini is unavailable.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const LANGUAGES = ['English', 'Hindi', 'Bengali'] as const;
export type OperatorLanguage = (typeof LANGUAGES)[number];

export type Tone = 'critical' | 'warn' | 'info' | 'good';
export interface InsightLine { label: string; detail: string; tone: Tone }

const days = (from: Date, now = Date.now()) => Math.max(0, Math.floor((now - from.getTime()) / DAY_MS));
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

// ───────────────────────── Manager: shift handover brief ─────────────────────────

export interface HandoverFacts {
  generatedAt: string;
  incidents: {
    open: number;
    byStatus: Record<string, number>;
    awaitingReporter: number;
    escalated: number;
    pendingReview: number;
    oldestOpenDays: number | null;
    top: { id: string; target: string; status: string; ageDays: number; message: string }[];
  };
  cycleCounts: { pending: number; withVariance: number; staleSnapshot: number; largestVariance: { sku: string; variance: number } | null };
  returns: { pending: number; units: number; oldestDays: number | null };
  orders: { awaitingManager: number; pastSla: number };
  lowStockItems: number;
}

export interface HandoverBrief {
  source: AdviceSource;
  facts: HandoverFacts;
  priorities: InsightLine[];
  summary: string;
  notice: string;
}

export async function loadHandoverFacts(): Promise<HandoverFacts> {
  const now = Date.now();
  const [incidents, counts, rmas, awaitingManager, pastSla, lowStockItems] = await Promise.all([
    AppDataSource.getRepository(Incident).find({
      where: { status: Not('RESOLVED') },
      relations: { item: true, machine: true },
      order: { createdAt: 'ASC' },
      take: 200
    }),
    AppDataSource.getRepository(CycleCount).find({ where: { status: 'SUBMITTED' }, relations: { item: true }, take: 200 }),
    AppDataSource.getRepository(RMA).find({ where: { status: 'PENDING_INSPECTION' }, order: { createdAt: 'ASC' }, take: 200 }),
    AppDataSource.getRepository(Order).count({ where: { status: 'AWAITING_MANAGER' } }),
    AppDataSource.getRepository(Order).count({ where: { status: Not(In(['COMPLETED', 'REJECTED'])), slaDeadline: LessThan(new Date(now)) } }),
    AppDataSource.getRepository(Item).createQueryBuilder('i').where('i.stockLevel < i.reorderPoint').getCount()
  ]);

  const byStatus: Record<string, number> = {};
  for (const incident of incidents) byStatus[incident.status] = (byStatus[incident.status] ?? 0) + 1;
  // Escalated first, then oldest.
  const ranked = [...incidents].sort((a, b) => {
    const escalated = Number(b.status === 'ESCALATED') - Number(a.status === 'ESCALATED');
    return escalated || a.createdAt.getTime() - b.createdAt.getTime();
  });

  const variance = counts.filter(count => count.variance !== 0);
  const largest = [...variance].sort((a, b) => Math.abs(b.variance) - Math.abs(a.variance))[0];
  return {
    generatedAt: new Date(now).toISOString(),
    incidents: {
      open: incidents.length,
      byStatus,
      awaitingReporter: byStatus.AWAITING_VIEWER_CONFIRMATION ?? 0,
      escalated: byStatus.ESCALATED ?? 0,
      pendingReview: byStatus.PENDING_REVIEW ?? 0,
      oldestOpenDays: incidents.length ? days(incidents[0].createdAt, now) : null,
      top: ranked.slice(0, 5).map(incident => ({
        id: incident.id,
        target: incidentTarget(incident),
        status: incident.status,
        ageDays: days(incident.createdAt, now),
        message: incident.message.slice(0, 160)
      }))
    },
    cycleCounts: {
      pending: counts.length,
      withVariance: variance.length,
      staleSnapshot: counts.filter(count => count.item.stockLevel !== count.systemCount).length,
      largestVariance: largest ? { sku: largest.item.sku, variance: largest.variance } : null
    },
    returns: {
      pending: rmas.length,
      units: rmas.reduce((sum, rma) => sum + rma.quantity, 0),
      oldestDays: rmas.length ? days(rmas[0].createdAt, now) : null
    },
    orders: { awaitingManager, pastSla },
    lowStockItems
  };
}

/** Deterministic prioritised list. Pure function: unit-testable without a database. */
export function handoverPriorities(facts: HandoverFacts): InsightLine[] {
  const lines: InsightLine[] = [];
  const { incidents, cycleCounts, returns, orders } = facts;
  if (incidents.escalated > 0) {
    lines.push({ label: 'Escalated incidents', detail: `${plural(incidents.escalated, 'incident')} escalated and still open.`, tone: 'critical' });
  }
  if (orders.pastSla > 0) {
    lines.push({ label: 'Orders past SLA', detail: `${plural(orders.pastSla, 'order')} past the SLA deadline.`, tone: 'critical' });
  }
  if (incidents.pendingReview > 0) {
    const oldest = incidents.oldestOpenDays;
    lines.push({
      label: 'Incidents awaiting review',
      detail: `${plural(incidents.pendingReview, 'incident')} waiting for a manager${oldest ? `; the oldest open one is ${plural(oldest, 'day')} old` : ''}.`,
      tone: oldest !== null && oldest >= 3 ? 'warn' : 'info'
    });
  }
  if (incidents.awaitingReporter > 0) {
    lines.push({ label: 'Waiting on reporters', detail: `${plural(incidents.awaitingReporter, 'resolved incident')} waiting for the reporter to confirm.`, tone: 'info' });
  }
  if (cycleCounts.pending > 0) {
    const largest = cycleCounts.largestVariance;
    lines.push({
      label: 'Cycle counts to review',
      detail: `${plural(cycleCounts.pending, 'count')} pending, ${cycleCounts.withVariance} with a variance`
        + (largest ? `; largest is ${largest.variance > 0 ? '+' : ''}${largest.variance} on ${largest.sku}` : '')
        + (cycleCounts.staleSnapshot ? `; ${cycleCounts.staleSnapshot} based on a stock level that has since changed (ask for a recount)` : '') + '.',
      tone: cycleCounts.staleSnapshot > 0 ? 'warn' : 'info'
    });
  }
  if (returns.pending > 0) {
    lines.push({
      label: 'Returns to inspect',
      detail: `${plural(returns.pending, 'return')} (${plural(returns.units, 'unit')}) pending inspection${returns.oldestDays ? `; oldest ${plural(returns.oldestDays, 'day')}` : ''}.`,
      tone: returns.oldestDays !== null && returns.oldestDays >= 3 ? 'warn' : 'info'
    });
  }
  if (orders.awaitingManager > 0) {
    lines.push({ label: 'Orders awaiting release', detail: `${plural(orders.awaitingManager, 'order')} approved and waiting for your release.`, tone: 'info' });
  }
  if (facts.lowStockItems > 0) {
    lines.push({ label: 'Low stock', detail: `${plural(facts.lowStockItems, 'item')} below the reorder point.`, tone: 'warn' });
  }
  if (!lines.length) lines.push({ label: 'All clear', detail: 'Nothing is waiting for the next shift.', tone: 'good' });
  return lines;
}

export function rulesHandoverSummary(facts: HandoverFacts): string {
  const lines = handoverPriorities(facts);
  if (lines.length === 1 && lines[0].tone === 'good') return 'Nothing is waiting for the next shift.';
  return `Handover: ${lines.slice(0, 4).map(line => line.detail.replace(/\.$/, '')).join('. ')}.`;
}

/**
 * `narrative: false` skips the model call. The voice assistant uses it so a tool call never waits
 * on a second model: the live model narrates the returned counts itself.
 */
export async function managerHandoverBrief(narrative = true): Promise<HandoverBrief> {
  const facts = await loadHandoverFacts();
  const priorities = handoverPriorities(facts);
  const fallback = rulesHandoverSummary(facts);
  if (!narrative) return { source: 'rules', facts, priorities, summary: fallback, notice: 'Live counts from AIMS.' };
  const ai = await generateJson(
    'Write a shift handover for a warehouse manager. Return JSON: {"summary": string (max 600 chars, plain language, ' +
    'start with the most urgent item, mention only counts that appear in the DATA, do not invent causes or actions)}.',
    { facts, priorities: priorities.map(line => `${line.label}: ${line.detail}`) }
  );
  if (!ai.ok) return { source: 'rules', facts, priorities, summary: fallback, notice: 'Rule-based handover (Gemini unavailable). Counts come directly from AIMS.' };
  return {
    source: 'gemini',
    facts,
    priorities,
    summary: cleanText(ai.value.summary, 800) || fallback,
    notice: 'Counts are calculated in code; Gemini only writes the narrative. Advisory only.'
  };
}

// ───────────────────────── Admin: forecast insight ─────────────────────────

export type ForecastRisk = 'NONE' | 'LOW' | 'MEDIUM' | 'HIGH';
export interface ForecastInput {
  sku: string;
  name: string;
  stockLevel: number;
  reorderPoint: number;
  avgDaily30: number;
  avgDaily7: number;
  supplierName: string | null;
  leadTimeDays: number;
  pendingPoQty: number;
}
export interface ForecastInsight {
  source: AdviceSource;
  sku: string;
  risk: ForecastRisk;
  trend: 'RISING' | 'FALLING' | 'STEADY' | 'NO_DEMAND';
  daysRemaining: number | null;
  stockOutDate: string | null;
  reorderByDate: string | null;
  recommendedQty: number;
  signals: string[];
  explanation: string;
  notice: string;
}

const isoDay = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY_MS).toISOString().slice(0, 10);

/** Deterministic forecast analysis. Quantities and dates never come from the model. */
export function rulesForecastInsight(input: ForecastInput): Omit<ForecastInsight, 'source' | 'notice' | 'explanation'> & { explanation: string } {
  const { avgDaily30, avgDaily7, stockLevel, reorderPoint, leadTimeDays, pendingPoQty } = input;
  const signals: string[] = [];
  let trend: ForecastInsight['trend'] = 'STEADY';
  if (avgDaily30 === 0 && avgDaily7 === 0) trend = 'NO_DEMAND';
  else if (avgDaily7 > avgDaily30 * 1.25) trend = 'RISING';
  else if (avgDaily7 < avgDaily30 * 0.75) trend = 'FALLING';

  // Be conservative when demand is accelerating: plan on the faster rate.
  const planningRate = trend === 'RISING' ? Math.max(avgDaily7, avgDaily30) : avgDaily30;
  const daysRemaining = planningRate > 0 ? Math.floor(stockLevel / planningRate) : null;

  let risk: ForecastRisk = 'NONE';
  if (daysRemaining !== null) {
    if (stockLevel < reorderPoint || daysRemaining <= leadTimeDays) risk = 'HIGH';
    else if (daysRemaining <= leadTimeDays + 14) risk = 'MEDIUM';
    else risk = 'LOW';
  } else if (stockLevel < reorderPoint) {
    risk = 'MEDIUM';
  }

  if (trend === 'RISING') signals.push(`Demand is rising: ${avgDaily7}/day over the last 7 days vs ${avgDaily30}/day over 30 days.`);
  if (trend === 'FALLING') signals.push(`Demand is falling: ${avgDaily7}/day over the last 7 days vs ${avgDaily30}/day over 30 days.`);
  if (trend === 'NO_DEMAND') signals.push('No outbound movement in the last 30 days.');
  if (stockLevel < reorderPoint) signals.push(`Stock ${stockLevel} is below the reorder point ${reorderPoint}.`);
  if (daysRemaining !== null && daysRemaining <= leadTimeDays) {
    signals.push(`Cover (${daysRemaining} day(s)) is shorter than the supplier lead time (${leadTimeDays} day(s)): a new order would arrive after stock-out.`);
  }
  if (pendingPoQty > 0) signals.push(`${pendingPoQty} unit(s) already on open purchase orders.`);
  if (!input.supplierName) signals.push('No preferred supplier is set for this item.');

  const target = planningRate > 0 ? Math.ceil(planningRate * (leadTimeDays + 14)) + reorderPoint : reorderPoint * 2;
  const recommendedQty = Math.max(0, target - stockLevel - pendingPoQty);
  const needsOrder = risk === 'HIGH' || risk === 'MEDIUM';
  return {
    sku: input.sku,
    risk,
    trend,
    daysRemaining,
    stockOutDate: daysRemaining === null ? null : isoDay(daysRemaining),
    reorderByDate: daysRemaining === null ? null : isoDay(Math.max(0, daysRemaining - leadTimeDays)),
    recommendedQty: needsOrder ? recommendedQty : 0,
    signals,
    explanation: risk === 'NONE' || risk === 'LOW'
      ? 'Stock covers expected demand beyond the supplier lead time. No action needed now.'
      : risk === 'MEDIUM'
        ? 'Stock is still sufficient, but cover is shrinking toward the supplier lead time. Plan a reorder soon.'
        : 'Stock is at or below the point where a new order can still arrive in time. Reorder now.'
  };
}

export async function forecastInsight(itemId: string): Promise<ForecastInsight | null> {
  const item = await AppDataSource.getRepository(Item).findOne({ where: { id: itemId }, relations: { preferredSupplier: true } });
  if (!item) return null;
  const out = async (windowDays: number) => {
    const row = await AppDataSource.getRepository(StockMovement)
      .createQueryBuilder('m')
      .select('COALESCE(SUM(m.quantity), 0)', 'total')
      .where('m.itemId = :id', { id: item.id })
      .andWhere('m.movementType = :type', { type: 'OUT' })
      .andWhere('m.createdAt > :since', { since: new Date(Date.now() - windowDays * DAY_MS) })
      .getRawOne<{ total: string }>();
    return Math.round((Number(row?.total ?? 0) / windowDays) * 100) / 100;
  };
  const [avgDaily30, avgDaily7, openPos] = await Promise.all([
    out(30),
    out(7),
    AppDataSource.getRepository(PurchaseOrder).find({ where: [{ status: 'DRAFT', item: { id: item.id } }, { status: 'SENT', item: { id: item.id } }] })
  ]);
  const input: ForecastInput = {
    sku: item.sku,
    name: item.name,
    stockLevel: item.stockLevel,
    reorderPoint: item.reorderPoint,
    avgDaily30,
    avgDaily7,
    supplierName: item.preferredSupplier?.name ?? null,
    leadTimeDays: item.preferredSupplier?.leadTimeDays ?? 7,
    pendingPoQty: openPos.reduce((sum, po) => sum + po.suggestedQty, 0)
  };
  const rules = rulesForecastInsight(input);
  const ai = await generateJson(
    'Explain this stock forecast to a warehouse admin in 2 or 3 sentences (max 450 chars). Do not change or restate different numbers, ' +
    'do not invent causes. Return JSON: {"explanation": string}.',
    { item: { sku: item.sku, name: item.name }, input, analysis: rules }
  );
  if (!ai.ok) return { ...rules, source: 'rules', notice: 'Rule-based analysis (Gemini unavailable). Advisory only.' };
  return {
    ...rules,
    source: 'gemini',
    explanation: cleanText(ai.value.explanation, 600) || rules.explanation,
    notice: 'Dates and quantities are calculated in code; Gemini only explains them. Creating a PO is your decision.'
  };
}

// ───────────────────────── Admin: supplier insights ─────────────────────────

export type Reliability = 'GOOD' | 'WATCH' | 'POOR' | 'NO_HISTORY';
export interface SupplierStats {
  id: string;
  name: string;
  leadTimeDays: number;
  itemsSupplied: number;
  atRiskItems: number;
  posFulfilled: number;
  posOpen: number;
  overdueOpenPos: number;
  fillRatePct: number | null;
  shortDeliveries: number;
  avgFulfilmentDays: number | null;
}
export interface SupplierInsight extends SupplierStats {
  reliability: Reliability;
  flags: string[];
  narrative: string;
}

/** Deterministic reliability rating. Pure function. */
export function rateSupplier(stats: SupplierStats): { reliability: Reliability; flags: string[] } {
  const flags: string[] = [];
  if (stats.fillRatePct !== null && stats.fillRatePct < 90) flags.push(`Fill rate is ${stats.fillRatePct}% of the quantity ordered.`);
  if (stats.shortDeliveries > 0) flags.push(`${plural(stats.shortDeliveries, 'short delivery')}.`);
  if (stats.avgFulfilmentDays !== null && stats.avgFulfilmentDays > stats.leadTimeDays * 1.25) {
    flags.push(`Average fulfilment is ${stats.avgFulfilmentDays} day(s) against a ${stats.leadTimeDays}-day lead time.`);
  }
  if (stats.overdueOpenPos > 0) flags.push(`${plural(stats.overdueOpenPos, 'sent order')} still open past the lead time.`);
  if (stats.atRiskItems >= 3) flags.push(`${stats.atRiskItems} of ${stats.itemsSupplied} supplied items are at risk of stock-out (concentration risk).`);
  if (stats.posFulfilled === 0) {
    return { reliability: stats.overdueOpenPos > 0 ? 'WATCH' : 'NO_HISTORY', flags };
  }
  const serious = (stats.fillRatePct !== null && stats.fillRatePct < 75)
    || (stats.avgFulfilmentDays !== null && stats.avgFulfilmentDays > stats.leadTimeDays * 1.75)
    || stats.overdueOpenPos >= 2;
  if (serious) return { reliability: 'POOR', flags };
  return { reliability: flags.length ? 'WATCH' : 'GOOD', flags };
}

export async function supplierInsights(): Promise<{ source: AdviceSource; suppliers: SupplierInsight[]; overall: string; notice: string }> {
  const [suppliers, items, pos, risks] = await Promise.all([
    AppDataSource.getRepository(Supplier).find(),
    AppDataSource.getRepository(Item).find({ relations: { preferredSupplier: true } }),
    AppDataSource.getRepository(PurchaseOrder).find({ relations: { supplier: true } }),
    stockRisks()
  ]);
  const atRisk = new Set(risks.filter(risk => {
    const lead = risk.supplier?.leadTimeDays ?? 7;
    return risk.stockLevel < risk.reorderPoint || (risk.daysRemaining !== null && risk.daysRemaining <= lead + 7);
  }).map(risk => risk.itemId));
  const now = Date.now();

  const stats: SupplierStats[] = suppliers.map(supplier => {
    const supplied = items.filter(item => item.preferredSupplier?.id === supplier.id);
    const own = pos.filter(po => po.supplier?.id === supplier.id);
    const fulfilled = own.filter(po => po.status === 'FULFILLED');
    const withReceipt = fulfilled.filter(po => po.receivedQty !== null);
    const ordered = withReceipt.reduce((sum, po) => sum + po.suggestedQty, 0);
    const received = withReceipt.reduce((sum, po) => sum + (po.receivedQty ?? 0), 0);
    const open = own.filter(po => po.status !== 'FULFILLED');
    return {
      id: supplier.id,
      name: supplier.name,
      leadTimeDays: supplier.leadTimeDays,
      itemsSupplied: supplied.length,
      atRiskItems: supplied.filter(item => atRisk.has(item.id)).length,
      posFulfilled: fulfilled.length,
      posOpen: open.length,
      overdueOpenPos: open.filter(po => po.status === 'SENT' && now - po.createdAt.getTime() > supplier.leadTimeDays * DAY_MS).length,
      fillRatePct: ordered > 0 ? Math.round((received / ordered) * 100) : null,
      shortDeliveries: withReceipt.filter(po => (po.receivedQty ?? 0) < po.suggestedQty).length,
      avgFulfilmentDays: fulfilled.length
        ? Math.round((fulfilled.reduce((sum, po) => sum + (po.updatedAt.getTime() - po.createdAt.getTime()), 0) / fulfilled.length / DAY_MS) * 10) / 10
        : null
    };
  });

  const rated: SupplierInsight[] = stats.map(entry => {
    const { reliability, flags } = rateSupplier(entry);
    return {
      ...entry,
      reliability,
      flags,
      narrative: flags.length ? flags.join(' ') : reliability === 'NO_HISTORY' ? 'No fulfilled purchase orders yet, so there is nothing to rate.' : 'Delivering on time and in full.'
    };
  });
  const noSupplier = items.filter(item => !item.preferredSupplier && atRisk.has(item.id)).length;
  const fallbackOverall = (() => {
    const poor = rated.filter(entry => entry.reliability === 'POOR').map(entry => entry.name);
    const watch = rated.filter(entry => entry.reliability === 'WATCH').map(entry => entry.name);
    const parts = [
      poor.length ? `Poor reliability: ${poor.join(', ')}.` : '',
      watch.length ? `Worth watching: ${watch.join(', ')}.` : '',
      noSupplier ? `${plural(noSupplier, 'at-risk item')} ha${noSupplier === 1 ? 's' : 've'} no preferred supplier.` : ''
    ].filter(Boolean);
    return parts.join(' ') || 'No supplier concerns found.';
  })();

  const ai = await generateJson(
    'Summarise supplier performance for a warehouse admin. Return JSON: {"overall": string (max 500 chars), ' +
    '"perSupplier": {"<supplier id>": string (max 200 chars)}}. Use only the facts in DATA, do not change any number or rating.',
    { suppliers: rated.map(({ narrative: _narrative, ...rest }) => rest), itemsAtRiskWithoutSupplier: noSupplier }
  );
  if (!ai.ok) return { source: 'rules', suppliers: rated, overall: fallbackOverall, notice: 'Rule-based ratings (Gemini unavailable). Calculated from purchase-order history.' };
  const per = (ai.value.perSupplier && typeof ai.value.perSupplier === 'object' ? ai.value.perSupplier : {}) as Record<string, unknown>;
  return {
    source: 'gemini',
    suppliers: rated.map(entry => ({ ...entry, narrative: cleanText(per[entry.id], 300) || entry.narrative })),
    overall: cleanText(ai.value.overall, 600) || fallbackOverall,
    notice: 'Ratings are calculated in code; Gemini only writes the narrative. Advisory only.'
  };
}

// ───────────────────────── Viewer: operator nudges ─────────────────────────

export type NudgeKind = 'CONFIRM_RESOLUTION' | 'RECOUNT_REQUESTED' | 'RETURN_DECIDED';
export interface Nudge { kind: NudgeKind; id: string; title: string; detail: string; ageHours: number; priority: 'HIGH' | 'NORMAL' }

export async function loadNudges(userId: string): Promise<Nudge[]> {
  const now = Date.now();
  const [awaiting, rejectedCounts, decidedReturns] = await Promise.all([
    AppDataSource.getRepository(Incident).find({
      where: { status: 'AWAITING_VIEWER_CONFIRMATION', reportedBy: { id: userId } },
      relations: { item: true, machine: true },
      order: { updatedAt: 'ASC' }
    }),
    AppDataSource.getRepository(CycleCount).find({
      where: { submittedBy: { id: userId }, status: 'REJECTED', updatedAt: MoreThan(new Date(now - 7 * DAY_MS)) },
      relations: { item: true },
      order: { updatedAt: 'DESC' },
      take: 10
    }),
    AppDataSource.getRepository(RMA).find({
      where: { reportedBy: { id: userId }, status: In(['RESTOCKED', 'DAMAGED_SCRAPPED']), updatedAt: MoreThan(new Date(now - 3 * DAY_MS)) },
      relations: { item: true },
      order: { updatedAt: 'DESC' },
      take: 10
    })
  ]);
  const nudges: Nudge[] = [
    ...awaiting.map((incident): Nudge => ({
      kind: 'CONFIRM_RESOLUTION',
      id: incident.id,
      title: `Confirm the fix for ${incidentTarget(incident)}`,
      detail: `A manager marked your incident as addressed${incident.resolutionNote ? `: "${incident.resolutionNote.slice(0, 200)}"` : ''}. Tell us if the problem is really fixed.`,
      ageHours: Math.floor((now - incident.updatedAt.getTime()) / HOUR_MS),
      priority: 'HIGH'
    })),
    ...rejectedCounts.map((count): Nudge => ({
      kind: 'RECOUNT_REQUESTED',
      id: count.id,
      title: `Recount requested for ${count.item.sku}`,
      detail: count.reviewNote ? `Your manager said: "${count.reviewNote.slice(0, 200)}". Please count again and resubmit.` : 'Your manager rejected this count. Please count again and resubmit.',
      ageHours: Math.floor((now - count.updatedAt.getTime()) / HOUR_MS),
      priority: 'NORMAL'
    })),
    ...decidedReturns.map((rma): Nudge => ({
      kind: 'RETURN_DECIDED',
      id: rma.id,
      title: `Return decided for ${rma.item.sku}`,
      detail: rma.status === 'RESTOCKED' ? `The ${rma.quantity} returned unit(s) were inspected and restocked.` : `The ${rma.quantity} returned unit(s) were inspected and scrapped.`,
      ageHours: Math.floor((now - rma.updatedAt.getTime()) / HOUR_MS),
      priority: 'NORMAL'
    }))
  ];
  return nudges.sort((a, b) => Number(b.priority === 'HIGH') - Number(a.priority === 'HIGH') || b.ageHours - a.ageHours);
}

export interface NudgeSummary { source: AdviceSource; language: OperatorLanguage; nudges: Nudge[]; summary: string; notice: string }

export function rulesNudgeSummary(nudges: Nudge[]): string {
  if (!nudges.length) return 'You have nothing waiting for you.';
  const high = nudges.filter(nudge => nudge.priority === 'HIGH').length;
  return high
    ? `${plural(high, 'resolved incident')} waiting for your confirmation${nudges.length > high ? `, plus ${nudges.length - high} other update${nudges.length - high === 1 ? '' : 's'}` : ''}.`
    : `${plural(nudges.length, 'update')} for you.`;
}

export async function operatorNudges(userId: string, language: string): Promise<NudgeSummary> {
  const lang = (LANGUAGES as readonly string[]).includes(language) ? (language as OperatorLanguage) : 'English';
  const nudges = await loadNudges(userId);
  const fallback = rulesNudgeSummary(nudges);
  if (!nudges.length) return { source: 'rules', language: lang, nudges, summary: fallback, notice: '' };
  const ai = await generateJson(
    `Write one short, friendly sentence (max 200 chars) in ${lang} telling a warehouse operator what is waiting for them. ` +
    'Mention the most urgent item first and only use facts in DATA. Return JSON: {"summary": string}.',
    nudges.map(nudge => ({ kind: nudge.kind, title: nudge.title, priority: nudge.priority }))
  );
  if (!ai.ok) return { source: 'rules', language: 'English', nudges, summary: fallback, notice: 'Summary shown in English (Gemini unavailable).' };
  return { source: 'gemini', language: lang, nudges, summary: cleanText(ai.value.summary, 300) || fallback, notice: 'Written by Gemini. You decide what to confirm.' };
}

// ───────────────────────── All roles: daily digest ─────────────────────────

export type DigestRole = 'ADMIN' | 'MANAGER' | 'VIEWER';
export interface DailyDigest {
  source: AdviceSource;
  role: DigestRole;
  generatedAt: string;
  headline: string;
  items: InsightLine[];
  summary: string;
  notice: string;
}

interface AdminFacts { awaitingAdminOrders: number; unresolvedQuarantine: number; draftPos: number; lowStockItems: number; atRiskSkus: number }

export function adminDigestItems(facts: AdminFacts): InsightLine[] {
  const items: InsightLine[] = [];
  if (facts.awaitingAdminOrders) items.push({ label: 'EDI approvals', detail: `${plural(facts.awaitingAdminOrders, 'order')} waiting for admin approval.`, tone: 'warn' });
  if (facts.unresolvedQuarantine) items.push({ label: 'Quarantined files', detail: `${plural(facts.unresolvedQuarantine, 'incoming file')} failed validation and need a fix.`, tone: 'warn' });
  if (facts.atRiskSkus) items.push({ label: 'Stock-out risk', detail: `${plural(facts.atRiskSkus, 'SKU')} may run out within 7 days at the current demand.`, tone: 'critical' });
  if (facts.lowStockItems) items.push({ label: 'Low stock', detail: `${plural(facts.lowStockItems, 'item')} below the reorder point.`, tone: 'warn' });
  if (facts.draftPos) items.push({ label: 'Draft purchase orders', detail: `${plural(facts.draftPos, 'draft PO')} not sent yet.`, tone: 'info' });
  if (!items.length) items.push({ label: 'All clear', detail: 'Nothing needs your attention today.', tone: 'good' });
  return items;
}

async function adminFacts(): Promise<AdminFacts> {
  const [awaitingAdminOrders, unresolvedQuarantine, draftPos, lowStockItems, risks] = await Promise.all([
    AppDataSource.getRepository(Order).count({ where: { status: 'AWAITING_ADMIN' } }),
    AppDataSource.getRepository(QuarantineLog).count({ where: { resolved: false } }),
    AppDataSource.getRepository(PurchaseOrder).count({ where: { status: 'DRAFT' } }),
    AppDataSource.getRepository(Item).createQueryBuilder('i').where('i.stockLevel < i.reorderPoint').getCount(),
    stockRisks()
  ]);
  return {
    awaitingAdminOrders,
    unresolvedQuarantine,
    draftPos,
    lowStockItems,
    atRiskSkus: risks.filter(risk => risk.daysRemaining !== null && risk.daysRemaining <= 7).length
  };
}

export async function dailyDigest(role: DigestRole, userId?: string, language = 'English'): Promise<DailyDigest> {
  let items: InsightLine[];
  let facts: unknown;
  if (role === 'MANAGER') {
    const handover = await loadHandoverFacts();
    items = handoverPriorities(handover);
    facts = handover;
  } else if (role === 'ADMIN') {
    const admin = await adminFacts();
    items = adminDigestItems(admin);
    facts = admin;
  } else {
    const nudges = userId ? await loadNudges(userId) : [];
    items = nudges.length
      ? nudges.map(nudge => ({ label: nudge.title, detail: nudge.detail, tone: nudge.priority === 'HIGH' ? 'warn' as const : 'info' as const }))
      : [{ label: 'All clear', detail: 'Nothing is waiting for you.', tone: 'good' as const }];
    facts = nudges.map(nudge => ({ kind: nudge.kind, title: nudge.title }));
  }
  const clear = items.length === 1 && items[0].tone === 'good';
  const fallback = clear ? items[0].detail : items.slice(0, 3).map(line => line.detail.replace(/\.$/, '')).join('. ') + '.';
  const headline = clear ? 'All clear' : `${plural(items.length, 'thing')} need${items.length === 1 ? 's' : ''} attention`;
  const base = { role, generatedAt: new Date().toISOString(), headline, items };
  const lang = (LANGUAGES as readonly string[]).includes(language) && role === 'VIEWER' ? language : 'English';
  const ai = clear
    ? ({ ok: false, error: 'nothing to summarise' } as const)
    : await generateJson(
      `Write a morning digest for a warehouse ${role.toLowerCase()} in ${lang} (max 450 chars, plain language, most urgent first). ` +
      'Only use counts that appear in DATA. Return JSON: {"summary": string}.',
      { facts, items: items.map(line => `${line.label}: ${line.detail}`) }
    );
  if (!ai.ok) return { ...base, source: 'rules', summary: fallback, notice: 'Rule-based digest. Counts come directly from AIMS.' };
  return {
    ...base,
    source: 'gemini',
    summary: cleanText(ai.value.summary, 600) || fallback,
    notice: 'Counts are calculated in code; Gemini only writes the narrative.'
  };
}

export function pickDigestRole(role: string | undefined): DigestRole {
  return pickEnum(role, ['ADMIN', 'MANAGER', 'VIEWER'] as const, 'VIEWER');
}
