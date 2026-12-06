import { Response } from 'express';
import fs from 'fs';
import path from 'path';
import { AppDataSource } from '../config/data-source';
import { QuarantineLog } from '../entities/QuarantineLog';
import { AuthRequest } from '../middleware/auth';

const repository = AppDataSource.getRepository(QuarantineLog);

export class QuarantineController {
  static async list(_req: AuthRequest, res: Response) {
    const entries = await repository.find({ where: { resolved: false }, order: { timestamp: 'DESC' } });
    return res.json(entries);
  }
  static async retry(req: AuthRequest, res: Response) {
    const entry = await repository.findOneBy({ id: String(req.params.id) });
    if (!entry) return res.status(404).json({ message: 'Quarantine log not found.' });
    const source = path.join(process.cwd(), 'incoming_orders', 'quarantine', path.basename(entry.fileName));
    const target = path.join(process.cwd(), 'incoming_orders', path.basename(entry.fileName));
    if (fs.existsSync(source)) fs.renameSync(source, target);
    entry.resolved = true;
    await repository.save(entry);
    return res.json({ success: true, message: 'Payload re-queued.' });
  }
  static async dismiss(req: AuthRequest, res: Response) {
    const entry = await repository.findOneBy({ id: String(req.params.id) });
    if (!entry) return res.status(404).json({ message: 'Quarantine log not found.' });
    entry.resolved = true;
    await repository.save(entry);
    return res.json({ success: true, message: 'Quarantine entry dismissed.' });
  }
}
