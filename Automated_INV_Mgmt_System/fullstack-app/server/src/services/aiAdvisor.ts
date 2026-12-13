import fs from 'fs';
import path from 'path';
import { FindOptionsWhere, MoreThan } from 'typeorm';
import { AppDataSource } from '../config/data-source';
import { Incident } from '../entities/Incident';
import { CycleCount } from '../entities/CycleCount';
import { RMA } from '../entities/RMA';
import { Item } from '../entities/Item';
import { StockMovement } from '../entities/StockMovement';
import { PurchaseOrder } from '../entities/PurchaseOrder';
import { QuarantineLog } from '../entities/QuarantineLog';
import { cleanText, generateJson, pickEnum } from './aiClient';
import { parseOrderContent } from './orderFileWatcher';

/**
 * Role copilots for Manager and Admin.
 *
 * Design rules (mirrors FactoryVoice's operator safety model):
 *  1. AI output is advisory. Nothing here writes to the database; humans act
 *     through the existing, role-checked endpoints.
 *  2. Every feature has a deterministic rules fallback, so it still works when
 *     Gemini is unavailable.
 *  3. Model output is validated and clamped (enums, ids, lengths) before use.
 *  4. Numbers that drive money or stock (PO quantities, variances) are computed
 *     in code. The model only explains them.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
export const SEVERITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;
type Severity = (typeof SEVERITIES)[number];
export type AdviceSource = 'gemini' | 'rules';

function cleanList(value: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(value)) return [];
  return value.map(entry => cleanText(entry, maxLen)).filter(Boolean).slice(0, maxItems);
}

export function incidentTarget(incident: Incident) {
  if (incident.incidentType === 'MACHINE') {
    return `machine ${incident.machine?.machineCode ?? 'unknown'} (${incident.machine?.machineName ?? 'unnamed'})`;
  }
  if (incident.incidentType === 'SKU') return `SKU ${incident.item?.sku ?? 'unknown'} (${incident.item?.name ?? 'unnamed'})`;
  if (incident.incidentType === 'LOCATION') return `warehouse location ${incident.warehouseLocation ?? 'unknown'}`;
  return 'general warehouse';
}

// ───────────────────────── Manager: incident triage ─────────────────────────

const CRITICAL_WORDS = /\b(fire|smoke|spark|sparks|electric shock|shock|injur\w*|burn\w*|explosion|gas leak|chemical|dhuan|dhua|aag|agun|dhoa)\b/i;
const HIGH_WORDS = /\b(leak\w*|overheat\w*|stopp\w*|jam\w*|broken|collaps\w*|fell|fall\w*|unsafe|danger\w*|hazard\w*|stuck|not working|failure|failed)\b/i;

export interface TriageAdvice {
  source: AdviceSource;
  severity: Severity;
  likelyCause: string;
  suggestedActions: string[];
  draftResolutionNote: string;
  relatedIncidentIds: string[];
  recurrence: { count: number; windowDays: number };
  notice: string;
}

async function relatedIncidents(incident: Incident) {
  const where: FindOptionsWhere<Incident> = {
    incidentType: incident.incidentType,
    createdAt: MoreThan(new Date(Date.now() - 90 * DAY_MS))
  };
  if (incident.incidentType === 'MACHINE' && incident.machine) where.machine = { id: incident.machine.id };
  else if (incident.incidentType === 'SKU' && incident.item) where.item = { id: incident.item.id };
  else if (incident.incidentType === 'LOCATION' && incident.warehouseLocation) where.warehouseLocation = incident.warehouseLocation;
  else return [];
  const rows = await AppDataSource.getRepository(Incident).find({ where, order: { createdAt: 'DESC' }, take: 9 });
  return rows.filter(row => row.id !== incident.id).slice(0, 8);
}

function rulesTriage(incident: Incident, related: Incident[]): TriageAdvice {
  const text = `${incident.message} ${incident.aiSummary ?? ''}`;
  let severity: Severity = incident.incidentType === 'OTHER' || incident.incidentType === 'LOCATION' ? 'LOW' : 'MEDIUM';
  if (CRITICAL_WORDS.test(text)) severity = 'CRITICAL';
  else if (HIGH_WORDS.test(text) || related.length >= 2) severity = 'HIGH';
  const reported = incident.aiSuggestedSeverity?.toUpperCase();
  if (reported && (SEVERITIES as readonly string[]).includes(reported)
    && SEVERITIES.indexOf(reported as Severity) > SEVERITIES.indexOf(severity)) {
    severity = reported as Severity;
  }

  const actionsByType: Record<Incident['incidentType'], string[]> = {
    MACHINE: ['Inspect the machine and isolate it if the report mentions heat, smoke or abnormal noise.', 'Check the maintenance history for the same fault.', 'Assign a technician and confirm whether production must pause.'],
    SKU: ['Verify the physical stock and bin label for this SKU.', 'Compare against recent stock movements and cycle counts.', 'Quarantine suspect units until inspected.'],
    LOCATION: ['Inspect the aisle/rack/bin for obstruction or damage.', 'Cordon the area if there is a safety risk.', 'Confirm affected stock was relocated or checked.'],
    OTHER: ['Clarify the issue with the reporter.', 'Assign an owner and a follow-up date.']
  };
  const target = incidentTarget(incident);
  return {
    source: 'rules',
    severity,
    likelyCause: related.length >= 2
      ? `Recurring issue: ${related.length} similar reports on ${target} in the last 90 days.`
      : 'Not enough history to infer a cause; inspection is needed.',
    suggestedActions: actionsByType[incident.incidentType],
    draftResolutionNote: `Reviewed the report for ${target}. [Add the corrective action taken before sending.]`,
    relatedIncidentIds: related.map(row => row.id),
    recurrence: { count: related.length, windowDays: 90 },
    notice: 'Rule-based suggestion (Gemini unavailable). Advisory only.'
  };
}

export async function triageIncident(id: string): Promise<TriageAdvice | null> {
  const incident = await AppDataSource.getRepository(Incident).findOne({
    where: { id },
    relations: { item: true, machine: true, reportedBy: true }
  });
  if (!incident) return null;

  const related = await relatedIncidents(incident);
  const rules = rulesTriage(incident, related);
  const relatedIds = new Set(related.map(row => row.id));

  const ai = await generateJson(
    'Triage this warehouse incident for a manager. Return JSON with keys: severity (LOW|MEDIUM|HIGH|CRITICAL), ' +
    'likelyCause (string, hedge when uncertain), suggestedActions (up to 5 short strings), ' +
    'draftResolutionNote (neutral wording the manager can edit, max 600 chars; do NOT claim a repair was performed), ' +
    'relatedIncidentIds (subset of the ids in related). Use the same language as the incident message when it is not English.',
    {
      incident: {
        type: incident.incidentType,
        target: incidentTarget(incident),
        message: incident.message,
        source: incident.source,
        status: incident.status,
        reportedSeverity: incident.aiSuggestedSeverity,
        factoryVoiceSummary: incident.aiSummary
      },
      related: related.map(row => ({
        id: row.id,
        message: row.message.slice(0, 300),
        status: row.status,
        resolutionNote: row.resolutionNote?.slice(0, 300) ?? null,
        daysAgo: Math.round((Date.now() - row.createdAt.getTime()) / DAY_MS)
      }))
    }
  );
  if (!ai.ok) return rules;

  const v = ai.value;
  // A safety-keyword hit can never be downgraded by the model.
  const modelSeverity = pickEnum(v.severity, SEVERITIES, rules.severity);
  const severity = SEVERITIES.indexOf(modelSeverity) < SEVERITIES.indexOf(rules.severity) && rules.severity === 'CRITICAL'
    ? rules.severity
    : modelSeverity;
  const relatedIncidentIds = Array.isArray(v.relatedIncidentIds)
    ? v.relatedIncidentIds.filter((entry): entry is string => typeof entry === 'string' && relatedIds.has(entry))
    : rules.relatedIncidentIds;
  return {
    source: 'gemini',
    severity,
    likelyCause: cleanText(v.likelyCause, 400) || rules.likelyCause,
    suggestedActions: cleanList(v.suggestedActions, 5, 220).length ? cleanList(v.suggestedActions, 5, 220) : rules.suggestedActions,
    draftResolutionNote: cleanText(v.draftResolutionNote, 900) || rules.draftResolutionNote,
    relatedIncidentIds,
    recurrence: rules.recurrence,
    notice: 'Generated by Gemini. Advisory only: review and edit before resolving.'
  };
}

// ─────────────────────── Manager: cycle-count explainer ───────────────────────

const COUNT_ACTIONS = ['APPROVE', 'RECOUNT', 'REJECT'] as const;
type CountAction = (typeof COUNT_ACTIONS)[number];

export interface CycleCountAdvice {
  source: AdviceSource;
  recommendation: CountAction;
  explanation: string;
  signals: string[];
  draftReviewNote: string;
  notice: string;
}

/** True when stock changed after the count was submitted, so its variance is computed against an outdated snapshot. */
export function isStaleCountSnapshot(cc: { status: string; systemCount: number }, currentStock: number): boolean {
  return cc.status === 'SUBMITTED' && currentStock !== cc.systemCount;
}

/** Guard: never approve a variance that was computed against a stale system snapshot. */
export function guardStaleRecommendation(recommendation: CountAction, stale: boolean): CountAction {
  return stale && recommendation === 'APPROVE' ? 'RECOUNT' : recommendation;
}

export async function explainCycleCount(id: string): Promise<CycleCountAdvice | null> {
  const cc = await AppDataSource.getRepository(CycleCount).findOne({
    where: { id },
    relations: { item: true, submittedBy: true }
  });
  if (!cc) return null;

  const since = new Date(Date.now() - 14 * DAY_MS);
  const [movements, openIncidents, pastCounts] = await Promise.all([
    AppDataSource.getRepository(StockMovement).find({
      where: { item: { id: cc.item.id }, createdAt: MoreThan(since) },
      order: { createdAt: 'DESC' },
      take: 40
    }),
    AppDataSource.getRepository(Incident).find({
      where: { item: { id: cc.item.id } },
      order: { createdAt: 'DESC' },
      take: 5
    }),
    AppDataSource.getRepository(CycleCount).find({
      where: { item: { id: cc.item.id } },
      order: { createdAt: 'DESC' },
      take: 6
    })
  ]);

  const signals: string[] = [];
  const staleSnapshot = isStaleCountSnapshot(cc, cc.item.stockLevel);
  const pct = Math.abs(cc.variance) / Math.max(cc.systemCount, 1);
  if (staleSnapshot) {
    signals.push(`System stock changed from ${cc.systemCount} to ${cc.item.stockLevel} since the count was submitted; approving would apply the old variance to the new level.`);
  }
  const movedAfter = movements.filter(m => m.createdAt > cc.createdAt && m.reasonCode !== 'CYCLE_COUNT');
  if (movedAfter.length) signals.push(`${movedAfter.length} stock movement(s) were recorded after the count was submitted.`);
  const damaged = movements.filter(m => m.reasonCode === 'DAMAGED');
  if (damaged.length) signals.push(`${damaged.length} DAMAGED movement(s) in the last 14 days.`);
  const priorLarge = pastCounts.filter(c => c.id !== cc.id && c.variance !== 0).length;
  if (priorLarge >= 2) signals.push(`${priorLarge} earlier counts for this item also had variance (possible recurring shrinkage or process issue).`);
  if (openIncidents.some(i => i.status !== 'RESOLVED')) signals.push('There is an unresolved incident on this SKU.');
  signals.push(`Variance is ${cc.variance > 0 ? '+' : ''}${cc.variance} (${(pct * 100).toFixed(1)}% of system count).`);

  let recommendation: CountAction = 'APPROVE';
  if (staleSnapshot || pct > 0.1) recommendation = 'RECOUNT';
  if (cc.variance === 0) recommendation = 'APPROVE';
  else if (!staleSnapshot && (pct <= 0.02 || Math.abs(cc.variance) <= 2)) recommendation = 'APPROVE';

  const rules: CycleCountAdvice = {
    source: 'rules',
    recommendation,
    explanation: recommendation === 'APPROVE'
      ? 'The variance is small relative to stock and no conflicting movements were found.'
      : staleSnapshot
        ? 'The system stock changed after submission, so the variance may be outdated. Ask for a recount.'
        : 'The variance is large relative to stock. Ask for a recount before adjusting inventory.',
    signals,
    draftReviewNote: recommendation === 'APPROVE' ? 'Count accepted; variance within tolerance.' : 'Please recount this item and resubmit.',
    notice: 'Rule-based suggestion (Gemini unavailable). Advisory only.'
  };

  const ai = await generateJson(
    'Explain this cycle-count variance to a warehouse manager and recommend APPROVE, RECOUNT or REJECT. ' +
    'Return JSON: recommendation, explanation (max 500 chars, plain language), draftReviewNote (max 300 chars). ' +
    'Base your reasoning only on the facts and signals provided.',
    {
      item: { sku: cc.item.sku, name: cc.item.name, currentStock: cc.item.stockLevel, reorderPoint: cc.item.reorderPoint },
      count: { systemCount: cc.systemCount, physicalCount: cc.physicalCount, variance: cc.variance, notes: cc.notes?.slice(0, 300) ?? null },
      signals,
      recentMovements: movements.slice(0, 15).map(m => ({ type: m.movementType, qty: m.quantity, reason: m.reasonCode, daysAgo: Math.round((Date.now() - m.createdAt.getTime()) / DAY_MS) })),
      earlierCounts: pastCounts.filter(c => c.id !== cc.id).map(c => ({ variance: c.variance, status: c.status }))
    }
  );
  if (!ai.ok) return rules;

  let modelRecommendation = pickEnum(ai.value.recommendation, COUNT_ACTIONS, rules.recommendation);
  modelRecommendation = guardStaleRecommendation(modelRecommendation, staleSnapshot);
  return {
    source: 'gemini',
    recommendation: modelRecommendation,
    explanation: cleanText(ai.value.explanation, 600) || rules.explanation,
    signals,
    draftReviewNote: cleanText(ai.value.draftReviewNote, 400) || rules.draftReviewNote,
    notice: 'Generated by Gemini. Advisory only: the approval decision is yours.'
  };
}

// ─────────────────────── Manager: RMA disposition ───────────────────────

const RMA_STATUSES = ['RESTOCKED', 'DAMAGED_SCRAPPED'] as const;
type RmaStatus = (typeof RMA_STATUSES)[number];
const DEFECT_WORDS = /\b(damag\w*|broken|crack\w*|defect\w*|leak\w*|expired|contaminat\w*|burn\w*|torn|wet|mou?ld\w*|faulty|not working|dead|bent|rust\w*)\b/i;

export interface RmaAdvice {
  source: AdviceSource;
  recommendedStatus: RmaStatus;
  rationale: string;
  inspectionChecklist: string[];
  flags: string[];
  draftResolutionNote: string;
  notice: string;
}

export async function suggestRmaDisposition(id: string): Promise<RmaAdvice | null> {
  const rma = await AppDataSource.getRepository(RMA).findOne({ where: { id }, relations: { item: true, reportedBy: true } });
  if (!rma) return null;

  const [history, incidents] = await Promise.all([
    AppDataSource.getRepository(RMA).find({
      where: { item: { id: rma.item.id }, createdAt: MoreThan(new Date(Date.now() - 180 * DAY_MS)) },
      order: { createdAt: 'DESC' },
      take: 20
    }),
    AppDataSource.getRepository(Incident).find({ where: { item: { id: rma.item.id } }, order: { createdAt: 'DESC' }, take: 5 })
  ]);
  const others = history.filter(entry => entry.id !== rma.id);
  const scrapped = others.filter(entry => entry.status === 'DAMAGED_SCRAPPED').length;

  const flags: string[] = [];
  if (others.length >= 3) flags.push(`${others.length} other returns for this SKU in the last 180 days; consider a supplier quality review.`);
  if (rma.quantity > Math.max(5, rma.item.stockLevel * 0.25)) flags.push('Return quantity is large relative to current stock.');
  if (incidents.some(entry => entry.status !== 'RESOLVED')) flags.push('There is an unresolved incident on this SKU.');

  const damaged = DEFECT_WORDS.test(rma.reason);
  const rules: RmaAdvice = {
    source: 'rules',
    recommendedStatus: damaged ? 'DAMAGED_SCRAPPED' : 'RESTOCKED',
    rationale: damaged
      ? 'The stated reason indicates damage or a defect, so the units are unlikely to be resellable.'
      : 'The stated reason does not indicate damage. Restock only after a physical check.',
    inspectionChecklist: ['Check packaging and seals.', 'Verify SKU and batch label.', 'Test or visually inspect for the reported defect.'],
    flags,
    draftResolutionNote: damaged ? 'Inspected; units confirmed defective and scrapped.' : 'Inspected; units in sellable condition and restocked.',
    notice: 'Rule-based suggestion (Gemini unavailable). Advisory only: inspect before deciding.'
  };

  const ai = await generateJson(
    'Suggest a disposition for this return for a warehouse manager. Return JSON: recommendedStatus (RESTOCKED|DAMAGED_SCRAPPED), ' +
    'rationale (max 400 chars), inspectionChecklist (up to 5 short strings), draftResolutionNote (max 300 chars, must be phrased ' +
    'as a template the manager confirms after physical inspection). Use only the facts provided.',
    {
      return: { quantity: rma.quantity, reason: rma.reason.slice(0, 500), source: rma.source },
      item: { sku: rma.item.sku, name: rma.item.name, category: rma.item.category, currentStock: rma.item.stockLevel },
      history: { returnsLast180Days: others.length, scrapped, restocked: others.filter(entry => entry.status === 'RESTOCKED').length },
      flags
    }
  );
  if (!ai.ok) return rules;
  return {
    source: 'gemini',
    recommendedStatus: pickEnum(ai.value.recommendedStatus, RMA_STATUSES, rules.recommendedStatus),
    rationale: cleanText(ai.value.rationale, 500) || rules.rationale,
    inspectionChecklist: cleanList(ai.value.inspectionChecklist, 5, 160).length ? cleanList(ai.value.inspectionChecklist, 5, 160) : rules.inspectionChecklist,
    flags,
    draftResolutionNote: cleanText(ai.value.draftResolutionNote, 500) || rules.draftResolutionNote,
    notice: 'Generated by Gemini. Advisory only: inspect the goods before deciding.'
  };
}

// ─────────────────────────── Shared demand model ───────────────────────────

export interface StockRisk {
  itemId: string;
  sku: string;
  name: string;
  stockLevel: number;
  reorderPoint: number;
  avgDailyOut: number;
  daysRemaining: number | null;
  supplier: { id: string; name: string; leadTimeDays: number } | null;
  pendingPoQty: number;
}

/** Average daily OUT units per item over the last `days` days. */
export async function averageDailyOut(days = 30) {
  const rows = await AppDataSource.getRepository(StockMovement)
    .createQueryBuilder('m')
    .leftJoin('m.item', 'i')
    .select('i.id', 'itemId')
    .addSelect('SUM(m.quantity)', 'total')
    .where('m.movementType = :type', { type: 'OUT' })
    .andWhere('m.createdAt > :since', { since: new Date(Date.now() - days * DAY_MS) })
    .groupBy('i.id')
    .getRawMany<{ itemId: string; total: string }>();
  return new Map(rows.map(row => [row.itemId, Math.round((Number(row.total) / days) * 100) / 100]));
}

export async function stockRisks(): Promise<StockRisk[]> {
  const [items, demand, openPos] = await Promise.all([
    AppDataSource.getRepository(Item).find({ relations: { preferredSupplier: true } }),
    averageDailyOut(30),
    AppDataSource.getRepository(PurchaseOrder).find({ where: [{ status: 'DRAFT' }, { status: 'SENT' }], relations: { item: true } })
  ]);
  const pending = new Map<string, number>();
  for (const po of openPos) pending.set(po.item.id, (pending.get(po.item.id) ?? 0) + po.suggestedQty);
  return items.map(item => {
    const avgDailyOut = demand.get(item.id) ?? 0;
    return {
      itemId: item.id,
      sku: item.sku,
      name: item.name,
      stockLevel: item.stockLevel,
      reorderPoint: item.reorderPoint,
      avgDailyOut,
      daysRemaining: avgDailyOut > 0 ? Math.floor(item.stockLevel / avgDailyOut) : null,
      supplier: item.preferredSupplier
        ? { id: item.preferredSupplier.id, name: item.preferredSupplier.name, leadTimeDays: item.preferredSupplier.leadTimeDays }
        : null,
      pendingPoQty: pending.get(item.id) ?? 0
    };
  });
}

// ───────────────────────── Admin: PO drafting ─────────────────────────

export interface PoSuggestion {
  itemId: string;
  sku: string;
  name: string;
  supplierId: string | null;
  supplierName: string | null;
  suggestedQty: number;
  stockLevel: number;
  reorderPoint: number;
  daysRemaining: number | null;
  urgency: 'HIGH' | 'MEDIUM';
  rationale: string;
}

export async function suggestPurchaseOrders(): Promise<{ source: AdviceSource; suggestions: PoSuggestion[]; notice: string }> {
  const risks = await stockRisks();
  const candidates = risks
    .map(risk => {
      const leadTime = risk.supplier?.leadTimeDays ?? 7;
      const needsReorder = risk.stockLevel < risk.reorderPoint
        || (risk.daysRemaining !== null && risk.daysRemaining <= leadTime + 7);
      // Quantity is computed in code: cover lead time + 14 days of demand, plus the safety stock, minus what is already on order.
      const target = risk.avgDailyOut > 0
        ? Math.ceil(risk.avgDailyOut * (leadTime + 14)) + risk.reorderPoint
        : risk.reorderPoint * 2;
      const suggestedQty = target - risk.stockLevel - risk.pendingPoQty;
      return { risk, leadTime, needsReorder, suggestedQty };
    })
    .filter(entry => entry.needsReorder && entry.suggestedQty > 0)
    .sort((a, b) => (a.risk.daysRemaining ?? Number.MAX_SAFE_INTEGER) - (b.risk.daysRemaining ?? Number.MAX_SAFE_INTEGER))
    .slice(0, 10);

  const base: PoSuggestion[] = candidates.map(({ risk, leadTime, suggestedQty }) => ({
    itemId: risk.itemId,
    sku: risk.sku,
    name: risk.name,
    supplierId: risk.supplier?.id ?? null,
    supplierName: risk.supplier?.name ?? null,
    suggestedQty,
    stockLevel: risk.stockLevel,
    reorderPoint: risk.reorderPoint,
    daysRemaining: risk.daysRemaining,
    urgency: risk.stockLevel < risk.reorderPoint || (risk.daysRemaining !== null && risk.daysRemaining <= leadTime) ? 'HIGH' : 'MEDIUM',
    rationale: `Stock ${risk.stockLevel} vs reorder point ${risk.reorderPoint}`
      + (risk.daysRemaining !== null ? `; about ${risk.daysRemaining} day(s) of cover at ${risk.avgDailyOut}/day` : '; no recent demand recorded')
      + `; supplier lead time ${leadTime} day(s)`
      + (risk.pendingPoQty ? `; ${risk.pendingPoQty} already on open POs` : '') + '.'
  }));
  if (!base.length) return { source: 'rules', suggestions: [], notice: 'No items currently need reordering.' };

  const ai = await generateJson(
    'For each item write a one-sentence rationale (max 220 chars) explaining why the admin should reorder the given quantity. ' +
    'Do not change any numbers. Return JSON: {"rationales": {"<sku>": "<sentence>"}}.',
    base.map(entry => ({
      sku: entry.sku, name: entry.name, stockLevel: entry.stockLevel, reorderPoint: entry.reorderPoint,
      daysRemaining: entry.daysRemaining, suggestedQty: entry.suggestedQty, supplier: entry.supplierName
    }))
  );
  if (!ai.ok || !ai.value.rationales || typeof ai.value.rationales !== 'object') {
    return { source: 'rules', suggestions: base, notice: 'Quantities are calculated from the 30-day demand average and supplier lead time.' };
  }
  const rationales = ai.value.rationales as Record<string, unknown>;
  return {
    source: 'gemini',
    suggestions: base.map(entry => ({ ...entry, rationale: cleanText(rationales[entry.sku], 260) || entry.rationale })),
    notice: 'Quantities are calculated in code; Gemini only explains them. Creating a draft PO is your decision.'
  };
}

// ─────────────────────── Admin: EDI quarantine fixer ───────────────────────

const KEY_ALIASES: Record<string, string> = {
  'ORDERREF': 'ORDERREF', 'ORDER REF': 'ORDERREF', 'ORDER_REF': 'ORDERREF', 'ORDER REFERENCE': 'ORDERREF', 'ORDER NO': 'ORDERREF', 'ORDER NUMBER': 'ORDERREF', 'REF': 'ORDERREF',
  'SKU': 'SKU', 'SKU CODE': 'SKU', 'ITEM SKU': 'SKU', 'ITEM': 'SKU', 'TARGETSKU': 'SKU',
  'QTY': 'QTY', 'QUANTITY': 'QTY', 'STOCK': 'STOCK', 'UNITS': 'QTY',
  'NAME': 'NAME', 'CATEGORY': 'CATEGORY', 'CLIENT': 'CLIENT', 'CUSTOMER': 'CLIENT', 'PRIORITY': 'PRIORITY'
};

function levenshtein(a: string, b: string) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)] as number[]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[a.length][b.length];
}

function closestSkus(sku: string, known: string[]) {
  const needle = sku.trim().toUpperCase();
  return known
    .map(candidate => ({ candidate, distance: levenshtein(needle, candidate.toUpperCase()) }))
    .filter(entry => entry.distance <= 2)
    .sort((a, b) => a.distance - b.distance)
    .slice(0, 3)
    .map(entry => entry.candidate);
}

function tryParses(content: string, fileName: string) {
  try {
    parseOrderContent(content, fileName);
    return true;
  } catch {
    return false;
  }
}

/** Deterministic repair: normalise key names / trailing commas / quotes, then re-validate. */
export function rulesRepair(raw: string, fileName: string): { payload: string; changes: string[] } | null {
  const changes: string[] = [];
  let payload = raw;
  if (fileName.endsWith('.json')) {
    let candidate = raw;
    try { JSON.parse(candidate); } catch {
      candidate = raw.replace(/,\s*([}\]])/g, '$1').replace(/'/g, '"');
      changes.push('Fixed JSON syntax (trailing commas / single quotes).');
    }
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(parsed)) {
        const alias = KEY_ALIASES[key.replace(/[_-]/g, ' ').toUpperCase().trim()] ?? KEY_ALIASES[key.toUpperCase()];
        const canonical = alias === 'ORDERREF' ? 'orderRef' : alias === 'SKU' ? 'sku' : alias === 'QTY' ? 'quantity' : alias === 'STOCK' ? 'stock' : key;
        if (canonical !== key) changes.push(`Renamed field "${key}" to "${canonical}".`);
        out[canonical] = value;
      }
      payload = JSON.stringify(out, null, 2);
    } catch { return null; }
  } else {
    payload = raw.split('\n').map(line => {
      const match = line.match(/^\s*([A-Za-z _-]+?)\s*[:=]\s*(.*)$/);
      if (!match) return line;
      const alias = KEY_ALIASES[match[1].replace(/[_-]/g, ' ').toUpperCase().trim()];
      if (!alias) return line;
      const fixed = `${alias}: ${match[2].trim()}`;
      if (fixed !== line.trim()) changes.push(`Normalised "${line.trim()}" to "${fixed}".`);
      return fixed;
    }).join('\n');
  }
  return tryParses(payload, fileName) ? { payload, changes } : null;
}

export interface QuarantineFix {
  source: AdviceSource;
  explanation: string;
  canFix: boolean;
  fileName: string;
  proposedPayload: string | null;
  changes: string[];
  skuKnown: boolean | null;
  skuSuggestions: string[];
  notice: string;
}

function readSku(payload: string, fileName: string) {
  try {
    const order = parseOrderContent(payload, fileName);
    return order.targetSku;
  } catch { return null; }
}

export async function proposeQuarantineFix(id: string): Promise<QuarantineFix | null> {
  const entry = await AppDataSource.getRepository(QuarantineLog).findOneBy({ id });
  if (!entry) return null;
  const fileName = path.basename(entry.fileName);
  const raw = entry.rawPayload.slice(0, 6000);
  const knownSkus = (await AppDataSource.getRepository(Item).find({ select: { sku: true } })).map(item => item.sku);
  const known = new Set(knownSkus.map(sku => sku.toUpperCase()));

  const rules = rulesRepair(raw, fileName);
  const ai = await generateJson(
    'An EDI purchase-order file was rejected. Explain the error in plain language and propose a corrected file. ' +
    'Return JSON: explanation (max 400 chars), correctedPayload (the full corrected file text in the SAME format, or null if it cannot be fixed safely), ' +
    'changes (array of short strings describing each edit). Required fields: ORDERREF, SKU, and a positive integer QTY or STOCK. ' +
    'Text format uses lines such as "ORDERREF: X". NEVER invent an order reference, SKU or quantity that is not already in the file; ' +
    'only fix formatting, key names or obvious typos, and only use a SKU from knownSkuCandidates if the file SKU is a close typo.',
    {
      fileName,
      errorReason: entry.errorReason,
      rawPayload: raw,
      knownSkuCandidates: (() => {
        const fileSku = (raw.match(/sku"?\s*[:=]\s*"?([A-Za-z0-9._-]+)/i) ?? [])[1];
        return fileSku ? closestSkus(fileSku, knownSkus) : [];
      })()
    }
  );

  let payload: string | null = null;
  let changes: string[] = [];
  let explanation = `The file was rejected: ${entry.errorReason}`;
  let source: AdviceSource = 'rules';
  if (ai.ok) {
    const proposed = typeof ai.value.correctedPayload === 'string' ? ai.value.correctedPayload.slice(0, 6000) : null;
    explanation = cleanText(ai.value.explanation, 500) || explanation;
    if (proposed && tryParses(proposed, fileName)) {
      payload = proposed;
      changes = cleanList(ai.value.changes, 8, 200);
      source = 'gemini';
    }
  }
  if (!payload && rules) {
    payload = rules.payload;
    changes = rules.changes;
  }

  const sku = payload ? readSku(payload, fileName) : null;
  const skuKnown = sku ? known.has(sku.toUpperCase()) : null;
  const skuSuggestions = sku && !skuKnown ? closestSkus(sku, knownSkus) : [];
  return {
    source,
    explanation,
    canFix: Boolean(payload),
    fileName,
    proposedPayload: payload,
    changes,
    skuKnown,
    skuSuggestions,
    notice: payload
      ? 'Review the corrected file. Nothing is queued until you click Apply & re-queue.'
      : 'No safe automatic correction was found. Fix the file manually, or dismiss it.'
  };
}

/** Validate an admin-approved correction with the same rules as a real incoming file. */
export function validateCorrectedOrder(fileName: string, content: string) {
  if (!/\.(txt|json)$/i.test(fileName)) throw new Error('File name must end with .txt or .json.');
  if (content.length === 0 || content.length > 8000) throw new Error('Corrected payload must be between 1 and 8000 characters.');
  return parseOrderContent(content, fileName);
}

export function quarantineCopyPath(fileName: string) {
  return path.join(process.cwd(), 'incoming_orders', 'quarantine', path.basename(fileName));
}

export function removeQuarantineCopy(fileName: string) {
  const target = quarantineCopyPath(fileName);
  if (fs.existsSync(target)) fs.unlinkSync(target);
}
