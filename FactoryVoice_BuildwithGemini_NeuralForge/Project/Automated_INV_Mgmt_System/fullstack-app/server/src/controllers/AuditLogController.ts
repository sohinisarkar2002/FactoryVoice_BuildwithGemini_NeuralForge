import { Response } from 'express';
import { AppDataSource } from '../config/data-source';
import { AuditLog } from '../entities/AuditLog';
import { AuthRequest } from '../middleware/auth';

export class AuditLogController {
  static async list(_req: AuthRequest, res: Response) {
    const logs = await AppDataSource.getRepository(AuditLog).find({
      relations: { user: true },
      order: { createdAt: 'DESC' },
      take: 500
    });
    return res.json(logs.map(log => ({
      ...log,
      user: log.user ? { id: log.user.id, name: log.user.name, role: log.user.role } : null
    })));
  }
}
