import { Response } from 'express';
import { AppDataSource } from '../config/data-source';
import { RMA } from '../entities/RMA';
import { Item } from '../entities/Item';
import { User } from '../entities/User';
import { AuthRequest } from '../middleware/auth';
import { evaluateLowStock } from '../services/lowStockAlertService';
import { recordAudit } from '../services/auditLog';

const rmaRepository = AppDataSource.getRepository(RMA);

export class RMAController {
  static async list(req: AuthRequest, res: Response) {
    const rmas = await rmaRepository.find({
      where: req.user!.role === 'VIEWER' ? { reportedBy: { id: req.user!.id } } : {},
      relations: { item: true, reportedBy: true },
      order: { createdAt: 'DESC' }
    });
    return res.json(rmas.map(r => ({ ...r, reportedBy: { id: r.reportedBy.id, name: r.reportedBy.name } })));
  }

  static async create(req: AuthRequest, res: Response) {
    const { itemId, quantity, reason } = req.body;
    if (!itemId || !Number.isInteger(quantity) || quantity <= 0 || !reason?.trim()) {
      return res.status(400).json({ message: 'itemId, a positive integer quantity, and reason are required.' });
    }
    const [item, reporter] = await Promise.all([
      AppDataSource.getRepository(Item).findOneBy({ id: itemId }),
      AppDataSource.getRepository(User).findOneBy({ id: req.user!.id })
    ]);
    if (!item || !reporter) return res.status(404).json({ message: 'Item or user not found.' });
    const rma = await rmaRepository.save(rmaRepository.create({
      item, reportedBy: reporter, quantity, reason: String(reason).trim(), status: 'PENDING_INSPECTION'
    }));
    return res.status(201).json({ ...rma, reportedBy: { id: reporter.id, name: reporter.name } });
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

    return res.json({ ...rma, reportedBy: { id: rma.reportedBy.id, name: rma.reportedBy.name } });
  }
}
