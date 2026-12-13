import { Response } from 'express';
import fs from 'fs';
import path from 'path';
import { AppDataSource } from '../config/data-source';
import { QuarantineLog } from '../entities/QuarantineLog';
import { User } from '../entities/User';
import { AuthRequest } from '../middleware/auth';
import { isAiConfigured } from '../services/aiClient';
import {
  explainCycleCount,
  proposeQuarantineFix,
  removeQuarantineCopy,
  suggestPurchaseOrders,
  suggestRmaDisposition,
  triageIncident,
  validateCorrectedOrder
} from '../services/aiAdvisor';
import { askFactoryVoice } from '../services/aiAsk';
import { isAgentConfigured, queryAgent, screenPrompt } from '../services/enterpriseAgent';
import {
  dailyDigest,
  forecastInsight,
  managerHandoverBrief,
  operatorNudges,
  pickDigestRole,
  supplierInsights
} from '../services/aiInsights';
import { recordAudit } from '../services/auditLog';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const idParam = (req: AuthRequest) => String(req.params.id ?? '');

const failure = (res: Response, error: unknown, what: string) => {
  console.error(`[AI] ${what} failed:`, error instanceof Error ? error.message : error);
  return res.status(500).json({ message: `Unable to ${what}.` });
};

export class AiController {
  static status(_req: AuthRequest, res: Response) {
    return res.json({ geminiConfigured: isAiConfigured() });
  }

  static async incidentTriage(req: AuthRequest, res: Response) {
    if (!UUID.test(idParam(req))) return res.status(400).json({ message: 'Invalid incident id.' });
    try {
      const advice = await triageIncident(idParam(req));
      return advice ? res.json(advice) : res.status(404).json({ message: 'Incident not found.' });
    } catch (error) { return failure(res, error, 'triage the incident'); }
  }

  static async cycleCountAdvice(req: AuthRequest, res: Response) {
    if (!UUID.test(idParam(req))) return res.status(400).json({ message: 'Invalid cycle count id.' });
    try {
      const advice = await explainCycleCount(idParam(req));
      return advice ? res.json(advice) : res.status(404).json({ message: 'Cycle count not found.' });
    } catch (error) { return failure(res, error, 'analyse the cycle count'); }
  }

  static async rmaAdvice(req: AuthRequest, res: Response) {
    if (!UUID.test(idParam(req))) return res.status(400).json({ message: 'Invalid return id.' });
    try {
      const advice = await suggestRmaDisposition(idParam(req));
      return advice ? res.json(advice) : res.status(404).json({ message: 'Return not found.' });
    } catch (error) { return failure(res, error, 'analyse the return'); }
  }

  static async purchaseOrderSuggestions(_req: AuthRequest, res: Response) {
    try {
      return res.json(await suggestPurchaseOrders());
    } catch (error) { return failure(res, error, 'suggest purchase orders'); }
  }

  static async quarantineFix(req: AuthRequest, res: Response) {
    if (!UUID.test(idParam(req))) return res.status(400).json({ message: 'Invalid quarantine id.' });
    try {
      const fix = await proposeQuarantineFix(idParam(req));
      return fix ? res.json(fix) : res.status(404).json({ message: 'Quarantine log not found.' });
    } catch (error) { return failure(res, error, 'propose a quarantine fix'); }
  }

  /**
   * Admin accepted (and possibly edited) the proposed correction. The payload is
   * re-validated server-side with the real ingestion rules, so the model's output is
   * never trusted. The file is only dropped into incoming_orders, where it still goes
   * through the normal Admin approval queue.
   */
  static async applyQuarantineFix(req: AuthRequest, res: Response) {
    if (!UUID.test(idParam(req))) return res.status(400).json({ message: 'Invalid quarantine id.' });
    const { payload } = req.body ?? {};
    if (typeof payload !== 'string') return res.status(400).json({ message: 'payload must be text.' });

    try {
      const repository = AppDataSource.getRepository(QuarantineLog);
      const entry = await repository.findOneBy({ id: idParam(req) });
      if (!entry) return res.status(404).json({ message: 'Quarantine log not found.' });
      if (entry.resolved) return res.status(409).json({ message: 'This quarantine entry is already resolved.' });

      const fileName = path.basename(entry.fileName);
      let order;
      try {
        order = validateCorrectedOrder(fileName, payload);
      } catch (error) {
        return res.status(422).json({ message: error instanceof Error ? error.message : 'Corrected payload is invalid.' });
      }

      const target = path.join(process.cwd(), 'incoming_orders', fileName);
      if (fs.existsSync(target)) return res.status(409).json({ message: 'A file with this name is already waiting in the incoming folder.' });
      fs.writeFileSync(target, payload, { encoding: 'utf-8', flag: 'wx' });
      removeQuarantineCopy(fileName);

      entry.resolved = true;
      await repository.save(entry);
      const admin = await AppDataSource.getRepository(User).findOneBy({ id: req.user!.id });
      await recordAudit(AppDataSource.manager, 'EDI_QUARANTINE_AI_FIX_APPLIED', 'QuarantineLog', entry.id, admin, {
        fileName,
        orderRef: order.orderRef,
        targetSku: order.targetSku,
        originalError: entry.errorReason.slice(0, 300)
      });
      return res.json({ success: true, message: 'Corrected file re-queued for ingestion; it will appear in EDI Approvals.' });
    } catch (error) { return failure(res, error, 'apply the quarantine fix'); }
  }

  // Manager (and Admin): shift handover across incidents, counts, returns and orders.
  static async handover(req: AuthRequest, res: Response) {
    try {
      return res.json(await managerHandoverBrief(req.query.narrative !== 'false'));
    } catch (error) { return failure(res, error, 'build the handover brief'); }
  }

  // Admin and Manager: AI reading of the 30-day forecast for one item.
  static async forecastInsight(req: AuthRequest, res: Response) {
    if (!UUID.test(idParam(req))) return res.status(400).json({ message: 'Invalid item id.' });
    try {
      const insight = await forecastInsight(idParam(req));
      return insight ? res.json(insight) : res.status(404).json({ message: 'Item not found.' });
    } catch (error) { return failure(res, error, 'analyse the forecast'); }
  }

  static async supplierInsights(_req: AuthRequest, res: Response) {
    try {
      return res.json(await supplierInsights());
    } catch (error) { return failure(res, error, 'analyse suppliers'); }
  }

  // Viewer: what is waiting for this operator (e.g. a resolution that needs their confirmation).
  static async myNudges(req: AuthRequest, res: Response) {
    try {
      const language = typeof req.query.language === 'string' ? req.query.language : 'English';
      return res.json(await operatorNudges(req.user!.id, language));
    } catch (error) { return failure(res, error, 'load your updates'); }
  }

  // Any role: the daily digest for the caller's own role.
  static async digest(req: AuthRequest, res: Response) {
    try {
      const language = typeof req.query.language === 'string' ? req.query.language : 'English';
      return res.json(await dailyDigest(pickDigestRole(req.user!.role), req.user!.id, language));
    } catch (error) { return failure(res, error, 'build the daily digest'); }
  }

  static async ask(req: AuthRequest, res: Response) {
    const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
    if (!question || question.length > 500) {
      return res.status(400).json({ message: 'Ask a question of 1 to 500 characters.' });
    }
    try {
      const answer = await askFactoryVoice(question);
      const admin = await AppDataSource.getRepository(User).findOneBy({ id: req.user!.id });
      await recordAudit(AppDataSource.manager, 'AI_ASK_FACTORYVOICE', 'AI', req.user!.id, admin, {
        question: question.slice(0, 200),
        source: answer.source,
        toolsUsed: answer.toolsUsed
      });
      return res.json(answer);
    } catch (error) { return failure(res, error, 'answer the question'); }
  }

  /** Manager/Admin only. Proxies to the deployed read-only ADK agent and records who asked what. */
  static async enterpriseAgent(req: AuthRequest, res: Response) {
    const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
    if (!question || question.length > 500) {
      return res.status(400).json({ message: 'Ask a question of 1 to 500 characters.' });
    }
    const role = req.user!.role;
    try {
      const user = await AppDataSource.getRepository(User).findOneBy({ id: req.user!.id });
      if (!isAgentConfigured()) {
        return res.status(503).json({ message: 'The enterprise agent is not configured on this server.' });
      }
      const screen = await screenPrompt(question);
      if (screen.status === 'blocked' || screen.status === 'error') {
        await recordAudit(AppDataSource.manager, 'ENTERPRISE_AGENT_QUERY', 'AI', req.user!.id, user, {
          question: question.slice(0, 200), role, outcome: screen.status === 'blocked' ? 'BLOCKED_BY_MODEL_ARMOR' : 'SCREENING_ERROR', toolsCalled: []
        });
        return screen.status === 'blocked'
          ? res.status(400).json({ message: 'This request was blocked by the safety filter and was not sent to the agent. Rephrase it as an operational question.' })
          : res.status(502).json({ message: 'The safety check is unavailable, so the question was not sent to the agent. Please try again.' });
      }
      const result = await queryAgent(req.user!.id, question);
      await recordAudit(AppDataSource.manager, 'ENTERPRISE_AGENT_QUERY', 'AI', req.user!.id, user, {
        question: question.slice(0, 200),
        role,
        screened: screen.status === 'allowed',
        outcome: result.ok ? 'ANSWERED' : 'ERROR',
        toolsCalled: result.ok ? result.value.toolCalls.map(call => call.name) : [],
        ...(result.ok ? {} : { error: result.error.slice(0, 200) })
      });
      if (!result.ok) return res.status(502).json({ message: 'The enterprise agent is unavailable right now. Please try again.' });
      return res.json({ ...result.value, user: { id: req.user!.id, role }, readOnly: true, screened: screen.status === 'allowed' });
    } catch (error) { return failure(res, error, 'query the enterprise agent'); }
  }
}
