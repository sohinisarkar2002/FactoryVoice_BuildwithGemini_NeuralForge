/**
 * migration-data-source.ts
 *
 * Separate DataSource used ONLY by the TypeORM CLI for migration commands.
 * Keep synchronize: false here always — migrations are the authoritative schema source.
 *
 * Usage:
 *   npx typeorm -d src/config/migration-data-source.ts migration:generate src/migrations/<name>
 *   npx typeorm -d src/config/migration-data-source.ts migration:run
 *   npx typeorm -d src/config/migration-data-source.ts migration:revert
 */
import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { User } from '../entities/User';
import { Item } from '../entities/Item';
import { Location } from '../entities/Location';
import { StockMovement } from '../entities/StockMovement';
import { QuarantineLog } from '../entities/QuarantineLog';
import { Order } from '../entities/Order';
import { PickTask } from '../entities/PickTask';
import { Incident } from '../entities/Incident';
import { InventoryBalance } from '../entities/InventoryBalance';
import { LowStockAlert } from '../entities/LowStockAlert';
import { AuditLog } from '../entities/AuditLog';
import { Supplier } from '../entities/Supplier';
import { PurchaseOrder } from '../entities/PurchaseOrder';
import { Notification } from '../entities/Notification';
import { RMA } from '../entities/RMA';
import { CycleCount } from '../entities/CycleCount';
import { Machine } from '../entities/Machine';
import dotenv from 'dotenv';

dotenv.config();

export default new DataSource({
  type: 'postgres',
  url: process.env.DATABASE_URL,
  entities: [
    User, Item, Machine, Location, StockMovement, QuarantineLog,
    Order, PickTask, Incident, InventoryBalance, LowStockAlert,
    AuditLog, Supplier, PurchaseOrder, Notification, RMA, CycleCount,
  ],
  migrations: ['src/migrations/*.ts'],
  synchronize: false,
  logging: false,
});
