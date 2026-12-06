import { Response } from 'express';
import { AppDataSource } from '../config/data-source';
import { Notification } from '../entities/Notification';
import { AuthRequest } from '../middleware/auth';

const notifRepository = AppDataSource.getRepository(Notification);

export class NotificationController {
  // Returns notifications targeted to the current user's role OR their userId.
  static async listOwn(req: AuthRequest, res: Response) {
    const { id, role } = req.user!;
    const notifications = await notifRepository.find({
      where: [
        { targetRole: role },
        { targetUserId: id }
      ],
      order: { createdAt: 'DESC' },
      take: 50
    });
    return res.json(notifications);
  }

  // Mark one or all notifications as read.
  // Body: { ids?: string[] }  — if omitted, marks ALL own notifications read.
  static async markRead(req: AuthRequest, res: Response) {
    try {
      const { id, role } = req.user!;
      const ids = (req.body as { ids?: string[] })?.ids;

      let result: { updated: number };

      if (ids?.length) {
        // Mark specific IDs — but only if they belong to this user/role
        const owned = await notifRepository.find({
          where: [{ targetRole: role }, { targetUserId: id }]
        });
        const ownedIds = new Set(owned.map(n => n.id));
        const safeIds = ids.filter(i => ownedIds.has(i));
        if (safeIds.length === 0) return res.json({ updated: 0 });

        await AppDataSource.query(
          `UPDATE notifications SET "read" = true WHERE "read" = false AND id = ANY($1::uuid[])`,
          [safeIds]
        );
        result = { updated: safeIds.length };
      } else {
        // Mark ALL unread notifications belonging to this user/role
        const queryResult = await AppDataSource.query(
          `UPDATE notifications SET "read" = true
           WHERE "read" = false
             AND ("targetRole" = $1 OR "targetUserId" = $2)`,
          [role, id]
        );
        // pg returns affected row count as the second element
        const affected = Array.isArray(queryResult) ? queryResult[1] : (queryResult?.rowCount ?? 0);
        result = { updated: affected };
      }

      return res.json(result);
    } catch (err) {
      console.error('[NotificationController.markRead] error:', err);
      return res.status(500).json({ message: 'Failed to mark notifications as read' });
    }
  }
}
