import { Response } from 'express';
import { AppDataSource } from '../config/data-source';
import { StockMovement } from '../entities/StockMovement';
import { Item } from '../entities/Item';
import { Location } from '../entities/Location';
import { AuthRequest } from '../middleware/auth';
import { User } from '../entities/User';
import { InventoryBalance } from '../entities/InventoryBalance';
import { evaluateLowStock } from '../services/lowStockAlertService';
import { publishRealtime } from '../services/realtime';
import { invalidateItemCache } from '../services/redisCache';
import { recordAudit } from '../services/auditLog';

const movementRepository = AppDataSource.getRepository(StockMovement);
const itemRepository = AppDataSource.getRepository(Item);
const locationRepository = AppDataSource.getRepository(Location);
const userRepository = AppDataSource.getRepository(User);
const balanceRepository = AppDataSource.getRepository(InventoryBalance);

export class StockMovementController {
  // Record a new stock movement
  static async recordMovement(req: AuthRequest, res: Response) {
    try {
      const { itemId, locationId, targetLocationId, movementType, quantity, reasonCode } = req.body;
      const userId = req.user?.id; // Extracted safely from your JWT middleware!

      const allowedReasonCodes = ['RECEIVING', 'SALE', 'DAMAGED', 'RETURN', 'CYCLE_COUNT', 'PICK_FULFILLMENT', 'ADJUSTMENT'];
      if (reasonCode !== undefined && reasonCode !== null && !allowedReasonCodes.includes(reasonCode)) {
        return res.status(400).json({ message: `Invalid reasonCode. Allowed values: ${allowedReasonCodes.join(', ')}.` });
      }

      if (!itemId || !locationId || !['IN', 'OUT', 'TRANSFER'].includes(movementType) || !Number.isInteger(quantity) || quantity <= 0) {
        return res.status(400).json({ message: 'Item, location, valid movement type, and a positive integer quantity are required.' });
      }
      if (movementType === 'TRANSFER' && (!targetLocationId || targetLocationId === locationId)) {
        return res.status(400).json({ message: 'A different target location is required for a transfer.' });
      }

      const location = await locationRepository.findOne({ where: { id: locationId } });
      const targetLocation = targetLocationId ? await locationRepository.findOne({ where: { id: targetLocationId } }) : null;
      const user = await userRepository.findOne({ where: { id: userId } });

      if (!location || !user) {
        return res.status(404).json({ message: 'Location or User not found' });
      }
      if (targetLocationId && !targetLocation) return res.status(404).json({ message: 'Target location not found.' });

      // Lock the item and balances together so concurrent movements cannot oversell stock.
      const movement = await AppDataSource.transaction(async manager => {
        // Lock item via raw SQL — Item has @DeleteDateColumn; TypeORM 1.x lock+soft-delete generates invalid SQL
        const rawItems = await manager.query(
          `SELECT * FROM "items" WHERE "id" = $1 AND "deletedAt" IS NULL LIMIT 1 FOR UPDATE`,
          [itemId]
        );
        if (!rawItems || rawItems.length === 0) throw new Error('ITEM_NOT_FOUND');
        const item = await manager.findOne(Item, { where: { id: rawItems[0].id } });
        if (!item) throw new Error('ITEM_NOT_FOUND');

        // Lock balance row first (no relations), then load relations separately — TypeORM 1.x lock+relations bug
        const rawBalance = await manager.query(
          `SELECT * FROM "inventory_balances" WHERE "itemId" = $1 AND "locationId" = $2 LIMIT 1 FOR UPDATE`,
          [itemId, locationId]
        );
        const sourceBalance = rawBalance.length > 0
          ? await manager.findOne(InventoryBalance, {
              where: { id: rawBalance[0].id },
              relations: { item: true, location: true }
            })
          : null;
        // Legacy items may predate location balances. Seed a new balance from the
        // pre-movement total, then apply this movement exactly once.
        const availableAtSource = sourceBalance ? sourceBalance.quantity : item.stockLevel;
        if ((movementType === 'OUT' || movementType === 'TRANSFER') && availableAtSource < quantity) {
          throw new Error('INSUFFICIENT_STOCK');
        }

        if (movementType === 'IN') item.stockLevel += quantity;
        if (movementType === 'OUT') item.stockLevel -= quantity;

        let balance = sourceBalance ?? manager.create(InventoryBalance, { item, location, quantity: availableAtSource });
        if (movementType === 'IN') balance.quantity += quantity;
        else balance.quantity -= quantity;
        await manager.save(balance);
        if (movementType === 'TRANSFER' && targetLocation) {
          // Lock target balance row first, then load relations — same TypeORM 1.x lock+relations fix
          const rawTarget = await manager.query(
            `SELECT * FROM "inventory_balances" WHERE "itemId" = $1 AND "locationId" = $2 LIMIT 1 FOR UPDATE`,
            [item.id, targetLocation.id]
          );
          let targetBalance = rawTarget.length > 0
            ? await manager.findOne(InventoryBalance, {
                where: { id: rawTarget[0].id },
                relations: { item: true, location: true }
              })
            : null;
          if (!targetBalance) targetBalance = manager.create(InventoryBalance, { item, location: targetLocation, quantity: 0 });
          targetBalance.quantity += quantity;
          await manager.save(targetBalance);
        }
        item.lastUpdatedByUser = user;
        await manager.save(item);
        const savedMovement = await manager.save(manager.create(StockMovement, { movementType, quantity, item, location, targetLocation, user, reasonCode: reasonCode ?? null }));
        await recordAudit(manager, `STOCK_${movementType}`, 'StockMovement', savedMovement.id, user, { itemId, quantity, locationId, targetLocationId: targetLocationId || null });
        return savedMovement;
      });
      await evaluateLowStock(movement.item);
      await invalidateItemCache();
      publishRealtime('stock-movement', { itemId, movementId: movement.id, movementType, quantity });

      return res.status(201).json({
        message: 'Stock movement recorded successfully',
        newStockLevel: movement.item.stockLevel,
        movementId: movement.id
      });

    } catch (error: any) {
      if (error.message === 'ITEM_NOT_FOUND') return res.status(404).json({ message: 'Item not found' });
      if (error.message === 'INSUFFICIENT_STOCK') return res.status(400).json({ message: 'Insufficient stock for this outbound movement' });
      return res.status(500).json({ message: 'Error recording movement', error: error.message });
    }
  }

  // Get all movements for the audit trail
  static async getAll(req: AuthRequest, res: Response) {
    try {
      // We use relations to pull in the nested data so the frontend can display names instead of just UUIDs
      const movements = await movementRepository.find({
        withDeleted: true,
        relations: {
          item: true,
          location: true,
          user: true
        },
        order: { createdAt: 'DESC' } // Newest first
      });
      
      // Sanitize the user data before sending it to the client (never send password hashes!)
      const sanitizedMovements = movements.map(movement => ({
        ...movement,
        user: { id: movement.user.id, name: movement.user.name, email: movement.user.email }
      }));

      return res.json(sanitizedMovements);
    } catch (error: any) {
      return res.status(500).json({ message: 'Error fetching movements' });
    }
  }
}
