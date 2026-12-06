import { EntityManager } from 'typeorm';
import { AuditLog } from '../entities/AuditLog';
import { User } from '../entities/User';

export function recordAudit(
  manager: EntityManager,
  action: string,
  entityType: string,
  entityId: string,
  user: User | null,
  details: Record<string, unknown> = {}
) {
  return manager.save(manager.create(AuditLog, { action, entityType, entityId, user, details }));
}
