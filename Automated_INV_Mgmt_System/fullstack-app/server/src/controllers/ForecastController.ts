import { Response } from 'express';
import { AppDataSource } from '../config/data-source';
import { Item } from '../entities/Item';
import { StockMovement } from '../entities/StockMovement';
import { AuthRequest } from '../middleware/auth';
import { MoreThan } from 'typeorm';

export class ForecastController {
  /**
   * GET /api/items/:id/forecast
   * Calculates a 30-day rolling average daily OUT movement rate and projects
   * stock-out date.  Returns:
   *   avgDailyOut    – average units consumed per day over the last 30 days
   *   daysRemaining  – estimated days of stock left (null if avgDailyOut is 0)
   *   stockOutDate   – ISO date string (null if avgDailyOut is 0)
   *   currentStock   – item.stockLevel at time of call
   *   reorderPoint   – item.reorderPoint
   */
  static async getForecast(req: AuthRequest, res: Response) {
    const item = await AppDataSource.getRepository(Item).findOneBy({ id: String(req.params.id) });
    if (!item) return res.status(404).json({ message: 'Item not found.' });

    const since = new Date();
    since.setDate(since.getDate() - 30);

    const outMovements = await AppDataSource.getRepository(StockMovement).find({
      where: {
        item: { id: item.id },
        movementType: 'OUT',
        createdAt: MoreThan(since)
      }
    });

    const totalOut = outMovements.reduce((sum, m) => sum + m.quantity, 0);
    const avgDailyOut = Math.round((totalOut / 30) * 100) / 100;

    if (avgDailyOut === 0) {
      return res.json({ avgDailyOut: 0, daysRemaining: null, stockOutDate: null, currentStock: item.stockLevel, reorderPoint: item.reorderPoint });
    }

    const daysRemaining = Math.floor(item.stockLevel / avgDailyOut);
    const stockOutDate = new Date();
    stockOutDate.setDate(stockOutDate.getDate() + daysRemaining);

    return res.json({
      avgDailyOut,
      daysRemaining,
      stockOutDate: stockOutDate.toISOString().split('T')[0],
      currentStock: item.stockLevel,
      reorderPoint: item.reorderPoint
    });
  }
}
