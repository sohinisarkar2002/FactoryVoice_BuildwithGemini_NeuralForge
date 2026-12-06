import { Response } from 'express';
import { AppDataSource } from '../config/data-source';
import { PurchaseOrder } from '../entities/PurchaseOrder';
import { Item } from '../entities/Item';
import { Supplier } from '../entities/Supplier';
import { Location } from '../entities/Location';
import { User } from '../entities/User';
import { InventoryBalance } from '../entities/InventoryBalance';
import { StockMovement } from '../entities/StockMovement';
import { AuthRequest } from '../middleware/auth';
import { evaluateLowStock } from '../services/lowStockAlertService';
import { invalidateItemCache } from '../services/redisCache';
import { publishRealtime } from '../services/realtime';
import { recordAudit } from '../services/auditLog';

const poRepository = AppDataSource.getRepository(PurchaseOrder);

export class PurchaseOrderController {
  static async list(_req: AuthRequest, res: Response) {
    const pos = await poRepository.find({
      relations: { item: true, supplier: true },
      order: { createdAt: 'DESC' }
    });
    return res.json(pos);
  }

  static async create(req: AuthRequest, res: Response) {
    const { itemId, supplierId, suggestedQty, notes } = req.body;
    if (!itemId || !Number.isInteger(suggestedQty) || suggestedQty <= 0) {
      return res.status(400).json({ message: 'itemId and a positive integer suggestedQty are required.' });
    }
    const item = await AppDataSource.getRepository(Item).findOneBy({ id: itemId });
    if (!item) return res.status(404).json({ message: 'Item not found.' });
    const supplier = supplierId ? await AppDataSource.getRepository(Supplier).findOneBy({ id: supplierId }) : null;
    const po = await poRepository.save(poRepository.create({
      item,
      supplier: supplier ?? null,
      suggestedQty,
      receivedQty: null,
      notes: notes ? String(notes).trim() : null,
      status: 'DRAFT'
    }));
    return res.status(201).json(po);
  }

  static async patch(req: AuthRequest, res: Response) {
    try {
      const po = await poRepository.findOne({
        where: { id: String(req.params.id) },
        relations: { item: true, supplier: true }
      });
      if (!po) return res.status(404).json({ message: 'Purchase order not found.' });

      const { status, notes, receivedQty } = req.body;

      if (status && !['DRAFT', 'SENT', 'FULFILLED'].includes(status)) {
        return res.status(400).json({ message: 'Invalid status. Must be DRAFT, SENT, or FULFILLED.' });
      }
      if (status === 'FULFILLED' && po.status === 'FULFILLED') {
        return res.status(409).json({ message: 'Purchase order is already fulfilled — stock has already been received.' });
      }

      // ── Goods Receipt: marking FULFILLED increments actual inventory ──────────
      if (status === 'FULFILLED') {
        const qty = Number.isInteger(receivedQty) && receivedQty > 0
          ? receivedQty
          : po.suggestedQty; // default to suggested if caller didn't specify

        // Find the first available location to credit (Receiving Dock preferred)
        const location = await AppDataSource.getRepository(Location).findOne({
          where: {},
          order: { createdAt: 'ASC' }
        });
        if (!location) {
          return res.status(400).json({ message: 'No warehouse location exists. Create a location first.' });
        }

        const user = await AppDataSource.getRepository(User).findOneBy({ id: req.user!.id });

        await AppDataSource.transaction(async tx => {
          // Lock item via raw SQL — Item has @DeleteDateColumn; TypeORM 1.x lock+soft-delete generates invalid SQL
          const rawItems = await tx.query(
            `SELECT * FROM "items" WHERE "id" = $1 AND "deletedAt" IS NULL LIMIT 1 FOR UPDATE`,
            [po.item.id]
          );
          if (!rawItems || rawItems.length === 0) throw new Error('Item not found');
          const item = await tx.findOne(Item, { where: { id: rawItems[0].id } });
          if (!item) throw new Error('Item not found');

          // Increment stock
          item.stockLevel += qty;
          if (user) item.lastUpdatedByUser = user;
          await tx.save(item);

          // Lock balance row first (no relations), then load — TypeORM 1.x lock+relations fix
          const rawBal = await tx.query(
            `SELECT * FROM "inventory_balances" WHERE "itemId" = $1 AND "locationId" = $2 LIMIT 1 FOR UPDATE`,
            [item.id, location.id]
          );
          let balance = rawBal.length > 0
            ? await tx.findOne(InventoryBalance, {
                where: { id: rawBal[0].id },
                relations: { item: true, location: true }
              })
            : null;
          if (!balance) {
            balance = tx.create(InventoryBalance, { item, location, quantity: 0 });
          }
          balance.quantity += qty;
          await tx.save(balance);

          // Create an IN stock movement (RECEIVING reason code)
          const movement = await tx.save(tx.create(StockMovement, {
            movementType: 'IN',
            quantity: qty,
            item,
            location,
            targetLocation: null,
            user: user ?? item.lastUpdatedByUser,
            reasonCode: 'RECEIVING'
          }));

          // Audit log
          await recordAudit(tx, 'STOCK_IN', 'StockMovement', movement.id,
            user ?? null,
            { itemId: item.id, quantity: qty, locationId: location.id, poId: po.id, source: 'PO_FULFILLED' }
          );

          // Save PO status + receivedQty
          po.status = 'FULFILLED';
          po.receivedQty = qty;
          if (notes !== undefined) po.notes = notes ? String(notes).trim() : null;
          await tx.save(po);

          // Re-evaluate low stock (alert may auto-resolve if stock recovered)
          await evaluateLowStock(item);
        });

        await invalidateItemCache();
        publishRealtime('stock-movement', { itemId: po.item.id, movementType: 'IN', quantity: qty, source: 'PO_FULFILLED' });
        publishRealtime('po-fulfilled', { poId: po.id, itemId: po.item.id, receivedQty: qty });

        // Re-fetch to return updated state
        const updated = await poRepository.findOne({ where: { id: po.id }, relations: { item: true, supplier: true } });
        return res.json(updated);
      }

      // ── Non-FULFILLED transitions: just update status / notes ────────────────
      if (status) po.status = status;
      if (notes !== undefined) po.notes = notes ? String(notes).trim() : null;
      return res.json(await poRepository.save(po));
    } catch (err) {
      console.error('[PurchaseOrderController.patch] error:', err);
      return res.status(500).json({ message: 'Failed to update purchase order.' });
    }
  }
}
