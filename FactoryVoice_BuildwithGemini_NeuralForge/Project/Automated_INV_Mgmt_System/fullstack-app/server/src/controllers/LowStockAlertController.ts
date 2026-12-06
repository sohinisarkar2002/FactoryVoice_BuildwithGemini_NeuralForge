import { Response } from 'express';
import { AppDataSource } from '../config/data-source';
import { Item } from '../entities/Item';
import { AuthRequest } from '../middleware/auth';
import { evaluateLowStock, listOpenLowStockAlerts } from '../services/lowStockAlertService';

export class LowStockAlertController {
  static async list(_req: AuthRequest, res: Response) {
    return res.json(await listOpenLowStockAlerts());
  }

  // POST /api/low-stock-alerts/evaluate-all
  // Re-runs evaluateLowStock for every active item so that alerts are created
  // for any item currently below its reorder point that doesn't yet have an
  // OPEN alert (e.g. items whose stock was set at seed time without a movement).
  static async evaluateAll(_req: AuthRequest, res: Response) {
    try {
      const items = await AppDataSource.getRepository(Item).find();
      for (const item of items) {
        await evaluateLowStock(item);
      }
      const alerts = await listOpenLowStockAlerts();
      return res.json({ evaluated: items.length, openAlerts: alerts.length, alerts });
    } catch (err) {
      console.error('[LowStockAlertController.evaluateAll] error:', err);
      return res.status(500).json({ message: 'Failed to evaluate low-stock alerts' });
    }
  }
}
