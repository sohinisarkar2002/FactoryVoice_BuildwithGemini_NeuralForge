import { AppDataSource } from '../config/data-source';
import { Notification } from '../entities/Notification';
import { Incident } from '../entities/Incident';
import { User } from '../entities/User';
import { dailyDigest } from './aiInsights';
import { createNotification } from './notificationService';

/**
 * Writes one AI daily digest notification per role (and per operator who has something
 * waiting) through the existing notification bell. Opt-in: set DAILY_DIGEST_HOUR (0-23, server
 * local time) to enable. A duplicate guard makes it safe across restarts and multiple instances
 * checking within the same hour.
 */

const DIGEST_TYPE = 'DAILY_DIGEST';
const CHECK_INTERVAL_MS = 15 * 60 * 1000;

const startOfToday = () => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return today;
};

async function alreadySent(where: { targetRole?: string; targetUserId?: string }) {
  const repository = AppDataSource.getRepository(Notification);
  const existing = await repository
    .createQueryBuilder('n')
    .where('n.type = :type', { type: DIGEST_TYPE })
    .andWhere('n.createdAt >= :since', { since: startOfToday() })
    .andWhere(where.targetRole ? 'n.targetRole = :role' : 'n.targetUserId = :userId', where.targetRole ? { role: where.targetRole } : { userId: where.targetUserId })
    .getCount();
  return existing > 0;
}

export async function sendDailyDigests() {
  let sent = 0;
  for (const role of ['ADMIN', 'MANAGER'] as const) {
    if (await alreadySent({ targetRole: role })) continue;
    const digest = await dailyDigest(role);
    if (digest.items.length === 1 && digest.items[0].tone === 'good') continue;
    await createNotification(DIGEST_TYPE, `Daily digest: ${digest.summary}`.slice(0, 900), { role });
    sent += 1;
  }

  // Operators only get a digest when something is actually waiting for them.
  const reporters = await AppDataSource.getRepository(Incident)
    .createQueryBuilder('i')
    .innerJoin('i.reportedBy', 'u')
    .select('DISTINCT u.id', 'id')
    .where('i.status = :status', { status: 'AWAITING_VIEWER_CONFIRMATION' })
    .getRawMany<{ id: string }>();
  const viewers = await AppDataSource.getRepository(User).find({ where: { role: 'VIEWER', approvalStatus: 'APPROVED' }, select: { id: true } });
  const viewerIds = new Set(viewers.map(viewer => viewer.id));
  for (const { id } of reporters) {
    if (!viewerIds.has(id) || await alreadySent({ targetUserId: id })) continue;
    const digest = await dailyDigest('VIEWER', id);
    if (digest.items.length === 1 && digest.items[0].tone === 'good') continue;
    await createNotification(DIGEST_TYPE, `Daily digest: ${digest.summary}`.slice(0, 900), { userId: id });
    sent += 1;
  }
  return sent;
}

/** Returns a stop function. Does nothing unless DAILY_DIGEST_HOUR is set to 0-23. */
export function startDigestScheduler(): () => void {
  const raw = process.env.DAILY_DIGEST_HOUR;
  const hour = raw === undefined || raw === '' ? NaN : Number(raw);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return () => undefined;

  let running = false;
  const tick = async () => {
    if (running || new Date().getHours() < hour) return;
    running = true;
    try {
      const sent = await sendDailyDigests();
      if (sent) console.log(`[AIMS] Sent ${sent} daily digest notification(s).`);
    } catch (error) {
      console.error('[AIMS] Daily digest failed:', error instanceof Error ? error.message : error);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), CHECK_INTERVAL_MS);
  timer.unref();
  void tick();
  return () => clearInterval(timer);
}
