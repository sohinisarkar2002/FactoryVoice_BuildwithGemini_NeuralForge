import { AppDataSource } from '../config/data-source';
import { Notification } from '../entities/Notification';
import { publishRealtime } from './realtime';

const notificationRepository = AppDataSource.getRepository(Notification);

export async function createNotification(
  type: string,
  message: string,
  options: { role?: string; userId?: string } = {}
): Promise<Notification> {
  const notification = notificationRepository.create({
    type,
    message,
    targetRole: options.role ?? null,
    targetUserId: options.userId ?? null,
    read: false
  });
  const saved = await notificationRepository.save(notification);
  publishRealtime('notification', { id: saved.id, type, message, targetRole: saved.targetRole, targetUserId: saved.targetUserId });
  return saved;
}
