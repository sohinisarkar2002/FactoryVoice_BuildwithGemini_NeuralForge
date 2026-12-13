import { Response } from 'express';
import { AppDataSource } from '../config/data-source';
import { CycleCount } from '../entities/CycleCount';
import { Item } from '../entities/Item';
import { User } from '../entities/User';
import { StockMovement } from '../entities/StockMovement';
import { Location } from '../entities/Location';
import { InventoryBalance } from '../entities/InventoryBalance';
import { AuthRequest } from '../middleware/auth';
import { evaluateLowStock } from '../services/lowStockAlertService';
import { recordAudit } from '../services/auditLog';
import { publishRealtime } from '../services/realtime';
import { invalidateItemCache } from '../services/redisCache';
import { createNotification } from '../services/notificationService';
import { redactPendingCountForViewer } from '../services/cycleCountPrivacy';

const ccRepo = AppDataSource.getRepository(CycleCount);

export class CycleCountController {
  /** GET /api/cycle-counts — MANAGER+ADMIN see all; VIEWER sees only their own */
  static async list(req: AuthRequest, res: Response) {
    const role = req.user!.role;
    const where = role === 'VIEWER' ? { submittedBy: { id: req.user!.id } } : {};
    const counts = await ccRepo.find({
      where,
      relations: { item: true, submittedBy: true, reviewedBy: true },
      order: { createdAt: 'DESC' }
    });
    return res.json(counts.map(c => ({
      ...redactPendingCountForViewer(c, role),
      submittedBy: { id: c.submittedBy.id, name: c.submittedBy.name },
      reviewedBy: c.reviewedBy ? { id: c.reviewedBy.id, name: c.reviewedBy.name } : null
    })));
  }

  /**
   * POST /api/cycle-counts — Viewer submits a physical count.
   * Body: { itemId, physicalCount, notes?, source?, sourceRequestId? }
   * FactoryVoice submissions (source = 'FACTORYVOICE') must carry a sourceRequestId, which
   * makes the request idempotent: a retry returns the original count instead of a new one.
   */
  static async submit(req: AuthRequest, res: Response) {
    const { itemId, physicalCount, notes } = req.body;
    const source = req.body.source ?? 'MANUAL';
    const sourceRequestId = typeof req.body.sourceRequestId === 'string'
      ? req.body.sourceRequestId.trim() || null
      : null;
    if (!itemId || !Number.isInteger(physicalCount) || physicalCount < 0) {
      return res.status(400).json({ message: 'itemId and a non-negative integer physicalCount are required.' });
    }
    if (!['MANUAL', 'FACTORYVOICE'].includes(source)) {
      return res.status(400).json({ message: 'Invalid cycle count source.' });
    }
    if ((source === 'FACTORYVOICE' && (!sourceRequestId || sourceRequestId.length > 150))
      || (sourceRequestId && source !== 'FACTORYVOICE')) {
      return res.status(400).json({ message: 'A valid sourceRequestId is required for FactoryVoice counts only.' });
    }
    const normalizedNotes = notes ? String(notes).trim() : null;
    if (normalizedNotes && normalizedNotes.length > 2000) {
      return res.status(400).json({ message: 'Notes must be 2000 characters or fewer.' });
    }

    const present = (count: CycleCount, duplicate?: boolean) => ({
      ...redactPendingCountForViewer(count, req.user!.role),
      sourceRequestId: undefined,
      ...(duplicate === undefined ? {} : { duplicate }),
      submittedBy: { id: count.submittedBy.id, name: count.submittedBy.name },
      reviewedBy: null
    });
    const replay = async () => {
      if (!sourceRequestId) return null;
      const existing = await ccRepo.findOne({ where: { sourceRequestId }, relations: { item: true, submittedBy: true } });
      if (!existing) return null;
      if (existing.submittedBy.id !== req.user!.id) {
        return res.status(409).json({ message: 'This cycle count request key is already in use.' });
      }
      if (existing.item.id !== String(itemId) || existing.physicalCount !== physicalCount) {
        return res.status(409).json({ message: 'sourceRequestId has already been used for a different cycle count.' });
      }
      return res.status(200).json(present(existing, true));
    };
    if (sourceRequestId) {
      const replayed = await replay();
      if (replayed) return replayed;
    }

    const [item, viewer] = await Promise.all([
      AppDataSource.getRepository(Item).findOneBy({ id: itemId }),
      AppDataSource.getRepository(User).findOneBy({ id: req.user!.id })
    ]);
    if (!item || !viewer) return res.status(404).json({ message: 'Item or user not found.' });

    const variance = physicalCount - item.stockLevel;
    let cc: CycleCount;
    try {
      cc = await ccRepo.save(ccRepo.create({
        item,
        submittedBy: viewer,
        reviewedBy: null,
        physicalCount,
        systemCount: item.stockLevel,
        variance,
        notes: normalizedNotes,
        source,
        sourceRequestId,
        status: 'SUBMITTED'
      }));
    } catch (error) {
      const code = typeof error === 'object' && error !== null
        ? ('code' in error ? error.code : (error as { driverError?: { code?: unknown } }).driverError?.code)
        : undefined;
      if (sourceRequestId && code === '23505') {
        const replayed = await replay();
        if (replayed) return replayed;
      }
      throw error;
    }

    // Notify managers of the new cycle count
    await createNotification(
      'CYCLE_COUNT',
      `Cycle count submitted for ${item.name} (${item.sku}) by ${viewer.name}: physical ${physicalCount}, system ${item.stockLevel}, variance ${variance >= 0 ? '+' : ''}${variance}.`,
      { role: 'MANAGER' }
    );
    // Broadcast reaches every connected role, so it must not carry the variance (blind count).
    publishRealtime('cycle-count-submitted', { ccId: cc.id, itemId: item.id });
    return res.status(201).json({ ...redactPendingCountForViewer(cc, req.user!.role), sourceRequestId: undefined, duplicate: false, submittedBy: { id: viewer.id, name: viewer.name }, reviewedBy: null });
  }

  /**
   * PATCH /api/cycle-counts/:id/review — MANAGER/ADMIN approves or rejects.
   * Body: { decision: 'APPROVED' | 'REJECTED', reviewNote? }
   * On APPROVED: applies variance as a CYCLE_COUNT stock movement.
   */
  static async review(req: AuthRequest, res: Response) {
    const { decision, reviewNote } = req.body;
    if (!['APPROVED', 'REJECTED'].includes(decision)) {
      return res.status(400).json({ message: 'decision must be APPROVED or REJECTED.' });
    }
    const cc = await ccRepo.findOne({
      where: { id: String(req.params.id) },
      relations: { item: true, submittedBy: true }
    });
    if (!cc) return res.status(404).json({ message: 'Cycle count not found.' });
    if (cc.status !== 'SUBMITTED') return res.status(409).json({ message: 'Cycle count has already been reviewed.' });

    const reviewer = await AppDataSource.getRepository(User).findOneBy({ id: req.user!.id });
    if (!reviewer) return res.status(404).json({ message: 'Reviewer not found.' });

    cc.status = decision;
    cc.reviewedBy = reviewer;
    cc.reviewNote = reviewNote ? String(reviewNote).trim() : null;
    await ccRepo.save(cc);

    if (decision === 'APPROVED' && cc.variance !== 0) {
      // Apply variance as a stock movement
      const movementType = cc.variance > 0 ? 'IN' : 'OUT';
      const qty = Math.abs(cc.variance);

      await AppDataSource.transaction(async tx => {
        // Lock item via raw SQL — Item has @DeleteDateColumn; TypeORM 1.x lock+soft-delete generates invalid SQL
        const rawItems = await tx.query(
          `SELECT * FROM "items" WHERE "id" = $1 AND "deletedAt" IS NULL LIMIT 1 FOR UPDATE`,
          [cc.item.id]
        );
        if (!rawItems || rawItems.length === 0) return;
        const item = await tx.findOne(Item, { where: { id: rawItems[0].id } });
        if (!item) return;

        // Find or use first available location for the movement
        const location = await tx.findOne(Location, { where: {}, order: { createdAt: 'ASC' } });
        if (!location) return;

        if (movementType === 'IN') item.stockLevel += qty;
        else item.stockLevel = Math.max(0, item.stockLevel - qty);
        item.lastUpdatedByUser = reviewer;
        await tx.save(item);

        let balance = await tx.findOne(InventoryBalance, { where: { item: { id: item.id }, location: { id: location.id } } });
        if (!balance) balance = tx.create(InventoryBalance, { item, location, quantity: movementType === 'IN' ? qty : 0 });
        else { if (movementType === 'IN') balance.quantity += qty; else balance.quantity = Math.max(0, balance.quantity - qty); }
        await tx.save(balance);

        const movement = await tx.save(tx.create(StockMovement, {
          movementType,
          quantity: qty,
          item,
          location,
          targetLocation: null,
          user: reviewer,
          reasonCode: 'CYCLE_COUNT'
        }));
        await recordAudit(tx, `STOCK_${movementType}`, 'StockMovement', movement.id, reviewer, {
          itemId: item.id, quantity: qty, reasonCode: 'CYCLE_COUNT', cycleCountId: cc.id
        });
        await evaluateLowStock(item);
      });
      await invalidateItemCache();
    }

    // Notify the Viewer who submitted
    await createNotification(
      'CYCLE_COUNT',
      `Your cycle count for ${cc.item.name} (${cc.item.sku}) was ${decision}${reviewNote ? `: "${reviewNote}"` : '.'}`,
      { userId: cc.submittedBy.id }
    );
    publishRealtime('cycle-count-reviewed', { ccId: cc.id, decision });
    return res.json({ ...cc, submittedBy: { id: cc.submittedBy.id, name: cc.submittedBy.name }, reviewedBy: { id: reviewer.id, name: reviewer.name } });
  }
}
