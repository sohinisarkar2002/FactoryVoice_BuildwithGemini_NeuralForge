/**
 * cleanOrders.ts
 *
 * Deletes ALL rows from the `orders` table whose status is AWAITING_ADMIN.
 * Run this once to clear stale test/demo orders that accumulated before the
 * archive-bleed fix was applied.
 *
 *   npx ts-node -r tsconfig-paths/register src/scripts/cleanOrders.ts
 * or (if the project uses ts-node via npm scripts):
 *   npx ts-node src/scripts/cleanOrders.ts
 */
import 'reflect-metadata';
import dotenv from 'dotenv';
import { AppDataSource } from '../config/data-source';
import { Order } from '../entities/Order';

dotenv.config();

async function cleanOrders() {
  await AppDataSource.initialize();
  const repo = AppDataSource.getRepository(Order);

  const stale = await repo.find({ where: { status: 'AWAITING_ADMIN' } });
  if (stale.length === 0) {
    console.log('No AWAITING_ADMIN orders found. Nothing to delete.');
    await AppDataSource.destroy();
    return;
  }

  console.log(`Found ${stale.length} AWAITING_ADMIN order(s):`);
  for (const o of stale) {
    console.log(`  • ${o.orderRef}  (id: ${o.id}, source: ${o.fileSource ?? 'external-api'})`);
  }

  await repo.remove(stale);
  console.log(`\nDeleted ${stale.length} order(s). Admin EDI queue is now empty.`);
  await AppDataSource.destroy();
}

cleanOrders().catch(async err => {
  console.error('cleanOrders failed:', err);
  if (AppDataSource.isInitialized) await AppDataSource.destroy();
  process.exitCode = 1;
});
