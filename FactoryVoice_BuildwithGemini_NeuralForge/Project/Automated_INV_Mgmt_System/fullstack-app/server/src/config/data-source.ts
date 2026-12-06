import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { User } from '../entities/User';
import { Item } from '../entities/Item';
import { Location } from '../entities/Location';
import { StockMovement } from '../entities/StockMovement';
import dotenv from 'dotenv';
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


dotenv.config();

// synchronize: true is intentional for local dev and the test runner.
// In production (NODE_ENV=production) set synchronize to false and run migrations instead:
//   npm run migration:run
// The migration-data-source.ts file is used by the TypeORM CLI for generating / running migrations.
const isProduction = process.env.NODE_ENV === 'production';

export const AppDataSource = new DataSource({
  type: 'postgres',
  url: process.env.TEST_DATABASE_URL || process.env.DATABASE_URL,
  entities: [
    User,
    Item,
    Machine,
    Location,
    StockMovement,
    QuarantineLog,
    Order,
    PickTask,
    Incident,
    InventoryBalance,
    LowStockAlert,
    AuditLog,
    Supplier,
    PurchaseOrder,
    Notification,
    RMA,
    CycleCount,
  ],
  // migrations path is only used by the CLI datasource (migration-data-source.ts).
  // Do NOT set it here — vitest would try to import the .ts files as ESM in CJS context.
  synchronize: !isProduction, // false in production — use migrations instead
  logging: false,
});

