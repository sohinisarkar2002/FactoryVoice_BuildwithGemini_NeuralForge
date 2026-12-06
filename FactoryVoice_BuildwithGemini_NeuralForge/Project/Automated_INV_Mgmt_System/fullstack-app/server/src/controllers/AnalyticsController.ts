import { Response } from 'express';
import { AppDataSource } from '../config/data-source';
import { StockMovement } from '../entities/StockMovement';
import { Order } from '../entities/Order';
import { Item } from '../entities/Item';
import { AuthRequest } from '../middleware/auth';
import { MoreThan } from 'typeorm';

/**
 * GET /api/analytics
 * Returns pre-computed analytics for the Admin dashboard:
 *   topMovers     – top 5 SKUs by total OUT quantity over the last 30 days
 *   orderThroughput – daily order completions over the last 14 days
 *   stockSnapshot – current stock level for every non-deleted item (for trend bar chart)
 *   totalInventoryValue – sum of stockLevel × unitCost for all items with a price
 */
export class AnalyticsController {
  static async summary(_req: AuthRequest, res: Response) {
    try {
      const since30 = new Date();
      since30.setDate(since30.getDate() - 30);

      const since14 = new Date();
      since14.setDate(since14.getDate() - 14);

      // ── Top movers (OUT movements last 30 days) ──────────────────────────
      const outMovements = await AppDataSource.getRepository(StockMovement).find({
        where: { movementType: 'OUT', createdAt: MoreThan(since30) },
        relations: { item: true }
      });

      const moversMap: Record<string, { sku: string; name: string; totalOut: number }> = {};
      for (const m of outMovements) {
        if (!m.item) continue;
        const key = m.item.id;
        if (!moversMap[key]) moversMap[key] = { sku: m.item.sku, name: m.item.name, totalOut: 0 };
        moversMap[key].totalOut += m.quantity;
      }
      const topMovers = Object.values(moversMap)
        .sort((a, b) => b.totalOut - a.totalOut)
        .slice(0, 5);

      // ── Order throughput (completed orders per day, last 14 days) ──────────
      const completedOrders = await AppDataSource.getRepository(Order).find({
        where: { status: 'COMPLETED', updatedAt: MoreThan(since14) }
      });

      const throughputMap: Record<string, number> = {};
      // Seed every day with 0 so the chart has no gaps
      for (let i = 13; i >= 0; i--) {
        const d = new Date();
        d.setDate(d.getDate() - i);
        throughputMap[d.toISOString().split('T')[0]] = 0;
      }
      for (const o of completedOrders) {
        const day = o.updatedAt.toISOString().split('T')[0];
        if (day in throughputMap) throughputMap[day]++;
      }
      const orderThroughput = Object.entries(throughputMap).map(([date, count]) => ({ date, count }));

      // ── Stock snapshot (all live items) ──────────────────────────────────
      const items = await AppDataSource.getRepository(Item).find({
        select: { sku: true, name: true, stockLevel: true, reorderPoint: true, unitCost: true },
        order: { stockLevel: 'ASC' }
      });
      const stockSnapshot = items.map(i => ({
        sku: i.sku,
        name: i.name,
        stockLevel: i.stockLevel,
        reorderPoint: i.reorderPoint,
        unitCost: i.unitCost != null ? Number(i.unitCost) : null
      }));

      // ── Total inventory value ─────────────────────────────────────────────
      const totalInventoryValue = items.reduce((sum, i) => {
        if (i.unitCost == null) return sum;
        return sum + i.stockLevel * Number(i.unitCost);
      }, 0);

      // ── Movement breakdown (IN vs OUT last 30 days) ───────────────────────
      const allMovements30 = await AppDataSource.getRepository(StockMovement).find({
        where: { createdAt: MoreThan(since30) }
      });
      const inCount = allMovements30.filter(m => m.movementType === 'IN').reduce((s, m) => s + m.quantity, 0);
      const outCount = allMovements30.filter(m => m.movementType === 'OUT').reduce((s, m) => s + m.quantity, 0);

      return res.json({
        topMovers,
        orderThroughput,
        stockSnapshot,
        totalInventoryValue: Math.round(totalInventoryValue * 100) / 100,
        movementBreakdown: { in: inCount, out: outCount }
      });
    } catch (error: any) {
      return res.status(500).json({ message: 'Error fetching analytics', error: error.message });
    }
  }
}
