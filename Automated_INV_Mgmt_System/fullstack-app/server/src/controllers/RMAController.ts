import { Response } from 'express';
import { AppDataSource } from '../config/data-source';
import { RMA } from '../entities/RMA';
import { Item } from '../entities/Item';
import { User } from '../entities/User';
import { AuthRequest } from '../middleware/auth';
import { evaluateLowStock } from '../services/lowStockAlertService';
import { recordAudit } from '../services/auditLog';

const rmaRepository = AppDataSource.getRepository(RMA);

const presentRma = (rma: RMA, duplicate?: boolean) => {
  const result = { ...rma, sourceRequestId: undefined };
  return {
    ...result,
    ...(duplicate === undefined ? {} : { duplicate }),
    reportedBy: { id: rma.reportedBy.id, name: rma.reportedBy.name }
  };
};

export class RMAController {
  static async list(req: AuthRequest, res: Response) {
    const rmas = await rmaRepository.find({
      where: req.user!.role === 'VIEWER' ? { reportedBy: { id: req.user!.id } } : {},
      relations: { item: true, reportedBy: true },
      order: { createdAt: 'DESC' }
    });
    return res.json(rmas.map(r => presentRma(r)));
  }

  static async create(req: AuthRequest, res: Response) {
    const { itemId, quantity, reason } = req.body;
    const source = req.body.source ?? 'MANUAL';
    const sourceRequestId = typeof req.body.sourceRequestId === 'string'
      ? req.body.sourceRequestId.trim() || null
      : null;
    if (!['MANUAL', 'FACTORYVOICE'].includes(source)) {
      return res.status(400).json({ message: 'Invalid return request source.' });
    }
    if (!itemId || !Number.isInteger(quantity) || quantity <= 0 || typeof reason !== 'string' || !reason.trim()) {
      return res.status(400).json({ message: 'itemId, a positive integer quantity, and reason are required.' });
    }
    if (reason.trim().length > 2000) {
      return res.status(400).json({ message: 'Return reason must be 2000 characters or fewer.' });
    }
    if ((source === 'FACTORYVOICE' && (!sourceRequestId || sourceRequestId.length > 150))
      || (sourceRequestId && source !== 'FACTORYVOICE')) {
      return res.status(400).json({ message: 'A valid sourceRequestId is required for FactoryVoice requests only.' });
    }

    const replayResponse = async () => {
      if (!sourceRequestId) return null;
      const existing = await rmaRepository.findOne({
        where: { sourceRequestId },
        relations: { item: true, reportedBy: true }
      });
      if (!existing) return null;
      if (existing.reportedBy.id !== req.user!.id) {
        return res.status(409).json({ message: 'This return request key is already in use.' });
      }
      if (
        existing.source !== source
        || existing.item.id !== String(itemId)
        || existing.quantity !== quantity
        || existing.reason !== reason.trim()
      ) {
        return res.status(409).json({ message: 'sourceRequestId has already been used for a different return request.' });
      }
      return res.status(200).json(presentRma(existing, true));
    };

    if (sourceRequestId) {
      const replay = await replayResponse();
      if (replay) return replay;
    }
    const [item, reporter] = await Promise.all([
      AppDataSource.getRepository(Item).findOneBy({ id: itemId }),
      AppDataSource.getRepository(User).findOneBy({ id: req.user!.id })
    ]);
    if (!item || !reporter) return res.status(404).json({ message: 'Item or user not found.' });
    let rma: RMA;
    try {
      rma = await rmaRepository.save(rmaRepository.create({
        item,
        reportedBy: reporter,
        quantity,
        reason: reason.trim(),
        source,
        sourceRequestId,
        status: 'PENDING_INSPECTION'
      }));
    } catch (error) {
      const codeFrom = (candidate: unknown): unknown => {
        if (typeof candidate !== 'object' || candidate === null) return undefined;
        if ('code' in candidate && candidate.code) return candidate.code;
        if ('driverError' in candidate && typeof candidate.driverError === 'object' && candidate.driverError !== null
          && 'code' in candidate.driverError) {
          return candidate.driverError.code;
        }
        return undefined;
      };
      const isUniqueConflict = codeFrom(error) === '23505';
      if (sourceRequestId && isUniqueConflict) {
        const replay = await replayResponse();
        if (replay) return replay;
      }
      throw error;
    }
    return res.status(201).json(presentRma(rma, false));
  }

  static async resolve(req: AuthRequest, res: Response) {
    const { status, resolutionNote } = req.body;
    if (!['RESTOCKED', 'DAMAGED_SCRAPPED'].includes(status)) {
      return res.status(400).json({ message: 'Resolution status must be RESTOCKED or DAMAGED_SCRAPPED.' });
    }
    const rma = await rmaRepository.findOne({
      where: { id: String(req.params.id) },
      relations: { item: true, reportedBy: true }
    });
    if (!rma) return res.status(404).json({ message: 'RMA not found.' });
    if (rma.status !== 'PENDING_INSPECTION') return res.status(409).json({ message: 'RMA is already resolved.' });

    const manager = await AppDataSource.getRepository(User).findOneBy({ id: req.user!.id });
    if (!manager) return res.status(404).json({ message: 'Manager not found.' });

    await AppDataSource.transaction(async tx => {
      rma.status = status;
      rma.resolutionNote = resolutionNote ? String(resolutionNote).trim() : null;
      await tx.save(rma);
      if (status === 'RESTOCKED') {
        // Lock item via raw SQL — Item has @DeleteDateColumn; TypeORM 1.x lock+soft-delete generates invalid SQL
        const rawItems = await tx.query(
          `SELECT * FROM "items" WHERE "id" = $1 AND "deletedAt" IS NULL LIMIT 1 FOR UPDATE`,
          [rma.item.id]
        );
        if (rawItems && rawItems.length > 0) {
          const item = await tx.findOne(Item, { where: { id: rawItems[0].id } });
          if (item) {
            item.stockLevel += rma.quantity;
            await tx.save(item);
            await evaluateLowStock(item);
          }
        }
      }
      await recordAudit(tx, 'RMA_RESOLVED', 'RMA', rma.id, manager, { status, itemId: rma.item.id, qty: rma.quantity });
    });

    return res.json(presentRma(rma));
  }
}
