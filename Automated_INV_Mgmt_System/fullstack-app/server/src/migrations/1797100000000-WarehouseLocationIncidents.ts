import { MigrationInterface, QueryRunner } from 'typeorm';

export class WarehouseLocationIncidents1797100000000 implements MigrationInterface {
  name = 'WarehouseLocationIncidents1797100000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "incidents" ADD COLUMN IF NOT EXISTS "warehouseLocation" VARCHAR(150)`
    );
    await queryRunner.query(`ALTER TABLE "incidents" DROP CONSTRAINT IF EXISTS "CHK_incidents_target"`);
    await queryRunner.query(`
      ALTER TABLE "incidents" ADD CONSTRAINT "CHK_incidents_target" CHECK (
        ("incidentType" = 'SKU' AND "itemId" IS NOT NULL AND "machineId" IS NULL AND "warehouseLocation" IS NULL)
        OR ("incidentType" = 'MACHINE' AND "machineId" IS NOT NULL AND "itemId" IS NULL AND "warehouseLocation" IS NULL)
        OR ("incidentType" = 'LOCATION' AND "itemId" IS NULL AND "machineId" IS NULL AND NULLIF(BTRIM("warehouseLocation"), '') IS NOT NULL)
        OR ("incidentType" = 'OTHER' AND "itemId" IS NULL AND "machineId" IS NULL AND "warehouseLocation" IS NULL)
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE "incidents"
      SET "incidentType" = 'OTHER', "warehouseLocation" = NULL
      WHERE "incidentType" = 'LOCATION'
    `);
    await queryRunner.query(`ALTER TABLE "incidents" DROP CONSTRAINT IF EXISTS "CHK_incidents_target"`);
    await queryRunner.query(`
      ALTER TABLE "incidents" ADD CONSTRAINT "CHK_incidents_target" CHECK (
        ("incidentType" = 'SKU' AND "itemId" IS NOT NULL AND "machineId" IS NULL)
        OR ("incidentType" = 'MACHINE' AND "machineId" IS NOT NULL AND "itemId" IS NULL)
        OR ("incidentType" = 'OTHER' AND "itemId" IS NULL AND "machineId" IS NULL)
      )
    `);
    await queryRunner.query(`ALTER TABLE "incidents" DROP COLUMN IF EXISTS "warehouseLocation"`);
  }
}
