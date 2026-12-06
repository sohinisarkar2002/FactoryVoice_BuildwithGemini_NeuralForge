import { spawnSync } from 'child_process';
import dotenv from 'dotenv';
import { DataSource } from 'typeorm';
import { Machine } from '../entities/Machine';

dotenv.config();

interface FactoryVoiceMachineRow {
  machine_id: string;
  machine_name: string;
  location: string;
  status: string;
  synthetic: number;
}

interface MachineSeed {
  machineCode: string;
  machineName: string;
  location: string;
  isActive: boolean;
}

function isFactoryVoiceMachineRow(value: unknown): value is FactoryVoiceMachineRow {
  if (!value || typeof value !== 'object') return false;
  const row = value as Record<string, unknown>;
  return typeof row.machine_id === 'string'
    && typeof row.machine_name === 'string'
    && typeof row.location === 'string'
    && typeof row.status === 'string'
    && typeof row.synthetic === 'number';
}

export function mapFactoryVoiceMachine(row: FactoryVoiceMachineRow): MachineSeed {
  const machineCode = row.machine_id?.trim().toUpperCase();
  const machineName = row.machine_name?.trim();
  const location = row.location?.trim();
  const status = row.status?.trim().toUpperCase();

  if (
    row.synthetic !== 1
    || !machineCode
    || machineCode.length > 80
    || !machineName
    || machineName.length > 150
    || location.length > 150
    || !['RUNNING', 'STOPPED', 'DECOMMISSIONED'].includes(status)
  ) {
    throw new Error('FactoryVoice database contains an invalid or non-synthetic machine row.');
  }

  return {
    machineCode,
    machineName,
    location,
    isActive: status !== 'DECOMMISSIONED'
  };
}

function readFactoryVoiceMachines(databasePath: string): FactoryVoiceMachineRow[] {
  const python = String.raw`
import json
import sqlite3
import sys
from pathlib import Path

database_path = Path(sys.argv[1]).resolve()
connection = sqlite3.connect(database_path.as_uri() + "?mode=ro", uri=True)
connection.row_factory = sqlite3.Row
connection.execute("PRAGMA query_only = ON")
tables = {
    row["name"]
    for row in connection.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table'"
    )
}
if "machines" not in tables:
    raise SystemExit("FactoryVoice database has no machines table.")
rows = connection.execute(
    "SELECT machine_id, machine_name, location, status, synthetic "
    "FROM machines ORDER BY machine_id"
).fetchall()
print(json.dumps([dict(row) for row in rows]))
connection.close()
`;
  const result = spawnSync(process.env.PYTHON || 'python', ['-c', python, databasePath], {
    encoding: 'utf8',
    timeout: 10000,
    windowsHide: true
  });

  if (result.error || result.status !== 0) {
    throw new Error('Could not read the FactoryVoice SQLite machine registry.');
  }

  const rows: unknown = JSON.parse(result.stdout);
  if (
    !Array.isArray(rows)
    || rows.length === 0
    || !rows.every(isFactoryVoiceMachineRow)
  ) {
    throw new Error('FactoryVoice SQLite machine registry is empty or invalid.');
  }

  return rows;
}

function getTestDatabaseName(databaseUrl: string): string {
  let databaseName: string;
  try {
    databaseName = decodeURIComponent(new URL(databaseUrl).pathname.split('/').pop() || '');
  } catch {
    throw new Error('TEST_DATABASE_URL must be a valid PostgreSQL connection URL.');
  }

  if (!/(?:^|[-_])(dev|test|testing|staging|sandbox)(?:$|[-_])/i.test(databaseName)) {
    throw new Error('The TEST_DATABASE_URL database name must identify a dev/test/staging database.');
  }
  return databaseName;
}

async function seedMachines(): Promise<void> {
  const sourcePath = process.env.FACTORYVOICE_DB_PATH;
  if (!sourcePath) {
    throw new Error('Set FACTORYVOICE_DB_PATH to the FactoryVoice SQLite database.');
  }

  const rows = readFactoryVoiceMachines(sourcePath);
  const machines = rows.map(mapFactoryVoiceMachine);
  const codes = machines.map(machine => machine.machineCode);
  if (new Set(codes).size !== codes.length) {
    throw new Error('FactoryVoice SQLite machine registry contains duplicate machine codes.');
  }

  const apply = process.argv.includes('--apply');
  if (!apply) {
    console.log(`Dry run: ${machines.length} synthetic machine records are ready.`);
    console.log(`Machine codes: ${codes.join(', ')}`);
    console.log('Only AIMS machine code, name, location, and active state are supported by the current AIMS schema.');
    console.log('No database was contacted or changed. Use --apply with a dedicated TEST_DATABASE_URL to insert missing records.');
    return;
  }

  const databaseUrl = process.env.TEST_DATABASE_URL;
  if (!databaseUrl || databaseUrl === process.env.DATABASE_URL) {
    throw new Error('Apply requires a dedicated TEST_DATABASE_URL distinct from DATABASE_URL.');
  }
  if (process.env.NODE_ENV?.toLowerCase() === 'production') {
    throw new Error('Synthetic machine records cannot be imported in production mode.');
  }

  const databaseName = getTestDatabaseName(databaseUrl);
  const dataSource = new DataSource({
    type: 'postgres',
    url: databaseUrl,
    entities: [Machine],
    synchronize: false,
    logging: false
  });

  try {
    await dataSource.initialize();
    const repository = dataSource.getRepository(Machine);
    const existing = await repository.find();
    const existingByCode = new Map(existing.map(machine => [machine.machineCode, machine]));
    const toInsert: MachineSeed[] = [];
    const conflicts: string[] = [];

    for (const machine of machines) {
      const current = existingByCode.get(machine.machineCode);
      if (!current) {
        toInsert.push(machine);
        continue;
      }

      if (
        current.machineName !== machine.machineName
        || current.location !== machine.location
        || current.isActive !== machine.isActive
      ) {
        conflicts.push(machine.machineCode);
      }
    }

    if (conflicts.length > 0) {
      throw new Error(`Existing AIMS machine records differ; refusing to overwrite: ${conflicts.join(', ')}`);
    }

    if (toInsert.length > 0) {
      await dataSource.transaction(async manager => {
        await manager.getRepository(Machine).save(toInsert);
      });
    }

    console.log(`Seed complete in non-production database "${databaseName}".`);
    console.log(`Inserted ${toInsert.length}; left ${machines.length - toInsert.length} matching records unchanged.`);
  } finally {
    if (dataSource.isInitialized) await dataSource.destroy();
  }
}

if (require.main === module) {
  seedMachines().catch(error => {
    console.error(error instanceof Error ? error.message : 'Machine seeding failed.');
    process.exitCode = 1;
  });
}
