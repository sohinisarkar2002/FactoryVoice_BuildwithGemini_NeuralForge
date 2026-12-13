import { MoreThan } from 'typeorm';
import { AppDataSource } from '../config/data-source';
import { Incident } from '../entities/Incident';
import { Order } from '../entities/Order';
import { RMA } from '../entities/RMA';
import { LowStockAlert } from '../entities/LowStockAlert';
import { StockMovement } from '../entities/StockMovement';
import { GeminiContent, GeminiFunctionDeclaration, cleanText, generateWithTools } from './aiClient';
import { stockRisks } from './aiAdvisor';

/**
 * "Ask FactoryVoice": natural-language questions for admins.
 *
 * Safety model:
 *  - The model can only call the fixed, READ-ONLY tools below. It never writes SQL
 *    and has no tool that changes data.
 *  - Every tool has bounded inputs and bounded output size.
 *  - Results never include user names, emails or password data.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_TOOL_ROUNDS = 3;

const declarations: GeminiFunctionDeclaration[] = [
  {
    name: 'get_low_stock_items',
    description: 'Items currently below their reorder point, lowest cover first.',
    parameters: { type: 'OBJECT', properties: { limit: { type: 'INTEGER', description: 'Max rows, 1-20' } } }
  },
  {
    name: 'get_stockout_risk',
    description: 'Items predicted to run out within N days, based on the 30-day average daily OUT movement.',
    parameters: { type: 'OBJECT', properties: { withinDays: { type: 'INTEGER', description: 'Horizon in days, 1-90' } }, required: ['withinDays'] }
  },
  {
    name: 'get_incident_summary',
    description: 'Counts of incidents by type and status, and the most reported machines or SKUs, over the last N days.',
    parameters: { type: 'OBJECT', properties: { days: { type: 'INTEGER', description: 'Window in days, 1-365' } } }
  },
  {
    name: 'get_order_pipeline',
    description: 'EDI order counts by status and the number of orders past their SLA.',
    parameters: { type: 'OBJECT', properties: {} }
  },
  {
    name: 'get_return_summary',
    description: 'Return (RMA) counts by status and the SKUs with the most returns over the last N days.',
    parameters: { type: 'OBJECT', properties: { days: { type: 'INTEGER', description: 'Window in days, 1-365' } } }
  },
  {
    name: 'get_top_moving_items',
    description: 'Items with the most OUT units moved over the last N days.',
    parameters: { type: 'OBJECT', properties: { days: { type: 'INTEGER' }, limit: { type: 'INTEGER' } } }
  }
];

/** Names of every tool the model may call. All are read-only; exported so tests can assert that. */
export const askToolNames = declarations.map(declaration => declaration.name);

const clampInt = (value: unknown, fallback: number, min: number, max: number) => {
  const n = typeof value === 'number' ? Math.floor(value) : Number.NaN;
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

function countBy<T>(rows: T[], key: (row: T) => string) {
  const out: Record<string, number> = {};
  for (const row of rows) out[key(row)] = (out[key(row)] ?? 0) + 1;
  return out;
}

function topEntries(counts: Record<string, number>, limit = 5) {
  return Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, limit).map(([label, count]) => ({ label, count }));
}

export async function runTool(name: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  switch (name) {
    case 'get_low_stock_items': {
      const limit = clampInt(args.limit, 10, 1, 20);
      const alerts = await AppDataSource.getRepository(LowStockAlert).find({ where: { status: 'OPEN' }, relations: { item: true }, order: { triggeredAt: 'DESC' }, take: limit });
      const risks = (await stockRisks()).filter(risk => risk.stockLevel < risk.reorderPoint).slice(0, limit);
      return {
        openAlerts: alerts.length,
        items: risks.map(risk => ({ sku: risk.sku, name: risk.name, stock: risk.stockLevel, reorderPoint: risk.reorderPoint, daysOfCover: risk.daysRemaining, supplier: risk.supplier?.name ?? null }))
      };
    }
    case 'get_stockout_risk': {
      const withinDays = clampInt(args.withinDays, 14, 1, 90);
      const risks = (await stockRisks())
        .filter(risk => risk.daysRemaining !== null && risk.daysRemaining <= withinDays)
        .sort((a, b) => (a.daysRemaining ?? 0) - (b.daysRemaining ?? 0))
        .slice(0, 15);
      return {
        withinDays,
        method: '30-day average daily OUT movement; a simple projection, not a guarantee',
        items: risks.map(risk => ({ sku: risk.sku, name: risk.name, stock: risk.stockLevel, avgDailyOut: risk.avgDailyOut, daysRemaining: risk.daysRemaining, onOrderQty: risk.pendingPoQty }))
      };
    }
    case 'get_incident_summary': {
      const days = clampInt(args.days, 30, 1, 365);
      const rows = await AppDataSource.getRepository(Incident).find({ where: { createdAt: MoreThan(new Date(Date.now() - days * DAY_MS)) }, relations: { item: true, machine: true } });
      return {
        days,
        total: rows.length,
        byType: countBy(rows, row => row.incidentType),
        byStatus: countBy(rows, row => row.status),
        viaFactoryVoice: rows.filter(row => row.source === 'FACTORYVOICE').length,
        topTargets: topEntries(countBy(rows, row => row.machine?.machineCode ?? row.item?.sku ?? row.warehouseLocation ?? 'general'))
      };
    }
    case 'get_order_pipeline': {
      const rows = await AppDataSource.getRepository(Order).find();
      const now = new Date();
      return {
        total: rows.length,
        byStatus: countBy(rows, row => row.status),
        overSla: rows.filter(row => row.slaDeadline && row.slaDeadline < now && !['COMPLETED', 'REJECTED'].includes(row.status)).length
      };
    }
    case 'get_return_summary': {
      const days = clampInt(args.days, 90, 1, 365);
      const rows = await AppDataSource.getRepository(RMA).find({ where: { createdAt: MoreThan(new Date(Date.now() - days * DAY_MS)) }, relations: { item: true } });
      return {
        days,
        total: rows.length,
        byStatus: countBy(rows, row => row.status),
        topSkus: topEntries(countBy(rows, row => row.item.sku))
      };
    }
    case 'get_top_moving_items': {
      const days = clampInt(args.days, 30, 1, 365);
      const limit = clampInt(args.limit, 5, 1, 15);
      const rows = await AppDataSource.getRepository(StockMovement)
        .createQueryBuilder('m')
        .leftJoin('m.item', 'i')
        .select('i.sku', 'sku')
        .addSelect('i.name', 'name')
        .addSelect('SUM(m.quantity)', 'units')
        .where('m.movementType = :type', { type: 'OUT' })
        .andWhere('m.createdAt > :since', { since: new Date(Date.now() - days * DAY_MS) })
        .groupBy('i.sku')
        .addGroupBy('i.name')
        .orderBy('units', 'DESC')
        .limit(limit)
        .getRawMany<{ sku: string; name: string; units: string }>();
      return { days, items: rows.map(row => ({ sku: row.sku, name: row.name, unitsOut: Number(row.units) })) };
    }
    default:
      return { error: `Unknown tool ${name}.` };
  }
}

// Used only when Gemini is unavailable: route the question to a tool by keyword.
export function fallbackTool(question: string): { name: string; args: Record<string, unknown> } {
  const q = question.toLowerCase();
  const days = Number((q.match(/(\d+)\s*(day|week)/) ?? [])[1] ?? 14) * (/week/.test(q) ? 7 : 1);
  if (/incident|machine|fault|report/.test(q)) return { name: 'get_incident_summary', args: { days: 30 } };
  if (/return|rma|defect/.test(q)) return { name: 'get_return_summary', args: { days: 90 } };
  if (/order|edi|sla|pipeline/.test(q)) return { name: 'get_order_pipeline', args: {} };
  if (/top|fast|moving|most/.test(q)) return { name: 'get_top_moving_items', args: { days: 30 } };
  if (/out of stock|stock ?out|run out|week|days/.test(q)) return { name: 'get_stockout_risk', args: { withinDays: days } };
  return { name: 'get_low_stock_items', args: {} };
}

export interface AskAnswer {
  source: 'gemini' | 'rules';
  answer: string;
  toolsUsed: string[];
  data: Record<string, unknown>[];
  notice: string;
}

export async function askFactoryVoice(question: string): Promise<AskAnswer> {
  const toolsUsed: string[] = [];
  const data: Record<string, unknown>[] = [];
  const contents: GeminiContent[] = [{ role: 'user', parts: [{ text: question }] }];
  const system =
    'Answer the admin\'s question about warehouse operations using ONLY the provided tools. ' +
    'If the tools cannot answer, say so. Be concise (under 150 words), cite SKUs and numbers from tool results, ' +
    'and state that projections are estimates. You cannot change any data.';

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const turn = await generateWithTools(system, contents, declarations);
    if (!turn.ok) break;
    const calls = turn.value.parts.filter(part => part.functionCall);
    if (!calls.length) {
      const text = cleanText(turn.value.parts.map(part => part.text ?? '').join(' '), 1500);
      if (text) {
        return { source: 'gemini', answer: text, toolsUsed, data, notice: 'Generated by Gemini from read-only AIMS data. Verify before acting.' };
      }
      break;
    }
    contents.push(turn.value);
    const responses = [];
    for (const part of calls.slice(0, 3)) {
      const call = part.functionCall!;
      if (!declarations.some(declaration => declaration.name === call.name)) continue;
      const result = await runTool(call.name, call.args ?? {});
      toolsUsed.push(call.name);
      data.push({ tool: call.name, ...result });
      responses.push({ functionResponse: { name: call.name, response: result } });
    }
    if (!responses.length) break;
    contents.push({ role: 'user', parts: responses });
  }

  // Deterministic fallback so the feature degrades instead of failing.
  const { name, args } = fallbackTool(question);
  const result = await runTool(name, args);
  return {
    source: 'rules',
    answer: 'Gemini is unavailable, so here is the most relevant live data for your question.',
    toolsUsed: [name],
    data: [{ tool: name, ...result }],
    notice: 'Rule-based routing. Configure Gemini for natural-language answers.'
  };
}
