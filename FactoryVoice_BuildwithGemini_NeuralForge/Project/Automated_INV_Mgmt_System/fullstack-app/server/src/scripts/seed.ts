import 'reflect-metadata';
import bcrypt from 'bcrypt';
import dotenv from 'dotenv';
import { AppDataSource } from '../config/data-source';
import { User, Role } from '../entities/User';
import { Location } from '../entities/Location';
import { Item } from '../entities/Item';
import { Supplier } from '../entities/Supplier';
import { InventoryBalance } from '../entities/InventoryBalance';
import { evaluateLowStock } from '../services/lowStockAlertService';

dotenv.config();

function requiredSeedPassword(name: string): string {
  const password = process.env[name];
  if (!password || !password.trim()) {
    throw new Error(`${name} must be set before seeding users.`);
  }
  return password;
}

async function findOrCreateUser(email: string, name: string, role: Role, password: string) {
  const repository = AppDataSource.getRepository(User);
  let user = await repository.findOne({ where: { email } });
  if (!user) {
    user = repository.create({ email, name, role, passwordHash: await bcrypt.hash(password, 12) });
    await repository.save(user);
  }
  return user;
}

async function findOrCreateLocation(name: string, description: string) {
  const repository = AppDataSource.getRepository(Location);
  let location = await repository.findOne({ where: { name } });
  if (!location) {
    location = repository.create({ name, description });
    await repository.save(location);
  }
  return location;
}

async function findOrCreateSupplier(name: string, contactEmail: string, leadTimeDays: number) {
  const repository = AppDataSource.getRepository(Supplier);
  let supplier = await repository.findOne({ where: { name } });
  if (!supplier) {
    supplier = repository.create({ name, contactEmail, leadTimeDays });
    await repository.save(supplier);
  }
  return supplier;
}

async function findOrCreateItem(sku: string, values: Partial<Item>, owner: User) {
  const repository = AppDataSource.getRepository(Item);
  let item = await repository.findOne({ where: { sku } });
  if (!item) {
    item = repository.create({ sku, createdByUser: owner, lastUpdatedByUser: owner, ...values });
    await repository.save(item);
  }
  return item;
}

async function seed() {
  const adminPassword = requiredSeedPassword('AIMS_ADMIN_PASSWORD');
  const managerPassword = requiredSeedPassword('AIMS_MANAGER_PASSWORD');
  const viewerPassword = requiredSeedPassword('AIMS_VIEWER_PASSWORD');

  await AppDataSource.initialize();

  // ── Users ──────────────────────────────────────────────────────────────────
  const admin = await findOrCreateUser('admin@aims.com', 'Admin User', 'ADMIN', adminPassword);
  await findOrCreateUser('manager@aims.com', 'Inventory Manager', 'MANAGER', managerPassword);
  await findOrCreateUser('viewer@aims.com', 'Staff Viewer', 'VIEWER', viewerPassword);

  // ── Locations ──────────────────────────────────────────────────────────────
  const receiving = await findOrCreateLocation('Receiving Dock', 'Inbound goods and inspection area');
  const storage   = await findOrCreateLocation('Warehouse A - Section 1', 'Primary electronics storage');

  // ── Suppliers ──────────────────────────────────────────────────────────────
  const techSupply  = await findOrCreateSupplier('TechSupply Co.',     'procurement@techsupply.com',   5);
  const officeWorld = await findOrCreateSupplier('Office World Ltd.',  'orders@officeworld.com',        7);

  // ── Items ──────────────────────────────────────────────────────────────────
  // Original two demo items
  const laptop   = await findOrCreateItem('DEMO-LAPTOP-001',  { name: 'Demo Laptop',             description: 'Seeded demo laptop',         category: 'Electronics',    stockLevel: 25, reorderPoint: 10,  reservedQuantity: 0, aisle: '01', rack: 'A', bin: '01', preferredSupplier: techSupply  }, admin);
  const supplies = await findOrCreateItem('DEMO-SUPPLY-001',  { name: 'Demo Office Supplies',     description: 'Seeded low-stock item',      category: 'Office Supplies', stockLevel:  5, reorderPoint: 10,  reservedQuantity: 0, aisle: '02', rack: 'B', bin: '04', preferredSupplier: officeWorld }, admin);

  // Three new items targeted by the brand-new order files
  const monitor  = await findOrCreateItem('DEMO-MONITOR-001', { name: 'Demo 4K Monitor',          description: '27-inch 4K display',         category: 'Electronics',    stockLevel: 18, reorderPoint:  5,  reservedQuantity: 0, aisle: '01', rack: 'B', bin: '02', preferredSupplier: techSupply  }, admin);
  const keyboard = await findOrCreateItem('DEMO-KBD-001',     { name: 'Demo Mechanical Keyboard',  description: 'Tactile switches, USB-C',    category: 'Electronics',    stockLevel: 30, reorderPoint:  8,  reservedQuantity: 0, aisle: '01', rack: 'C', bin: '01', preferredSupplier: techSupply  }, admin);
  const headset  = await findOrCreateItem('DEMO-HEADSET-001', { name: 'Demo Wireless Headset',     description: 'Noise-cancelling, USB-A',    category: 'Electronics',    stockLevel: 12, reorderPoint:  5,  reservedQuantity: 0, aisle: '01', rack: 'C', bin: '03', preferredSupplier: techSupply  }, admin);

  // Two extra low-stock items (targeted by the low-stock order files)
  const toner    = await findOrCreateItem('DEMO-TONER-001',   { name: 'Demo Printer Toner',        description: 'Compatible black toner',     category: 'Office Supplies', stockLevel:  3, reorderPoint:  8,  reservedQuantity: 0, aisle: '03', rack: 'A', bin: '01', preferredSupplier: officeWorld }, admin);
  const mouse    = await findOrCreateItem('DEMO-MOUSE-001',   { name: 'Demo Wireless Mouse',        description: 'Ergonomic, 2.4 GHz',         category: 'Electronics',    stockLevel:  4, reorderPoint: 10,  reservedQuantity: 0, aisle: '01', rack: 'D', bin: '02', preferredSupplier: techSupply  }, admin);

  // ── Inventory balances ─────────────────────────────────────────────────────
  const balanceRepository = AppDataSource.getRepository(InventoryBalance);
  const allItems = [laptop, supplies, monitor, keyboard, headset, toner, mouse];
  for (const item of allItems) {
    const existing = await balanceRepository.findOne({ where: { item: { id: item.id }, location: { id: storage.id } } });
    if (!existing) {
      await balanceRepository.save(balanceRepository.create({ item, location: storage, quantity: item.stockLevel }));
    }
  }

  // ── Low-stock alerts ───────────────────────────────────────────────────────
  // Evaluate each item so the system auto-creates open alerts for items that are
  // already below their reorder point at seed time (e.g. DEMO-SUPPLY-001 at 5/10,
  // DEMO-TONER-001 at 3/8, DEMO-MOUSE-001 at 4/10). This ensures the Manager and
  // Admin dashboards show live alerts immediately after `npm run seed`.
  for (const item of allItems) {
    await evaluateLowStock(item);
  }

  console.log('Seed complete.');
  console.log('  Users   : admin@aims.com | manager@aims.com | viewer@aims.com');
  console.log('  Locations:', receiving.name, '|', storage.name);
  console.log('  Suppliers:', techSupply.name, '|', officeWorld.name);
  console.log('  Items   :', allItems.map(i => `${i.sku} (stock ${i.stockLevel}, reorder ${i.reorderPoint})`).join(', '));
  await AppDataSource.destroy();
}

seed().catch(async error => {
  console.error('Seed failed:', error);
  if (AppDataSource.isInitialized) await AppDataSource.destroy();
  process.exitCode = 1;
});
