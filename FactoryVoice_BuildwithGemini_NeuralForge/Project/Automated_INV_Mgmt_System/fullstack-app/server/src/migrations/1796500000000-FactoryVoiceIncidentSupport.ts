import { MigrationInterface, QueryRunner } from 'typeorm';

export class FactoryVoiceIncidentSupport1796500000000 implements MigrationInterface {
  name = 'FactoryVoiceIncidentSupport1796500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "machines" (
        "id" UUID NOT NULL DEFAULT uuid_generate_v4(),
        "machineCode" VARCHAR(80) NOT NULL,
        "machineName" VARCHAR(150) NOT NULL,
        "location" VARCHAR(150),
        "isActive" BOOLEAN NOT NULL DEFAULT true,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_machines" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "IDX_machines_machineCode"
      ON "machines" ("machineCode")
    `);
    await queryRunner.query(`ALTER TABLE "incidents" ADD COLUMN IF NOT EXISTS "incidentType" VARCHAR NOT NULL DEFAULT 'SKU'`);
    await queryRunner.query(`ALTER TABLE "incidents" ADD COLUMN IF NOT EXISTS "machineId" UUID`);
    await queryRunner.query(`ALTER TABLE "incidents" ADD COLUMN IF NOT EXISTS "source" VARCHAR NOT NULL DEFAULT 'MANUAL'`);
    await queryRunner.query(`ALTER TABLE "incidents" ADD COLUMN IF NOT EXISTS "operatorLanguage" VARCHAR(10)`);
    await queryRunner.query(`ALTER TABLE "incidents" ADD COLUMN IF NOT EXISTS "aiSummary" TEXT`);
    await queryRunner.query(`ALTER TABLE "incidents" ADD COLUMN IF NOT EXISTS "aiSuggestedSeverity" VARCHAR(30)`);
    await queryRunner.query(`ALTER TABLE "incidents" ADD COLUMN IF NOT EXISTS "sourceRequestId" VARCHAR(150)`);
    await queryRunner.query(`ALTER TABLE "incidents" ADD COLUMN IF NOT EXISTS "escalationReason" TEXT`);
    await queryRunner.query(`
      UPDATE "incidents" SET "incidentType" = 'OTHER'
      WHERE "itemId" IS NULL AND "machineId" IS NULL AND "incidentType" = 'SKU'
    `);
    await queryRunner.query(`
      DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'FK_incidents_machine') THEN
          ALTER TABLE "incidents" ADD CONSTRAINT "FK_incidents_machine"
            FOREIGN KEY ("machineId") REFERENCES "machines" ("id");
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CHK_incidents_target') THEN
          ALTER TABLE "incidents" ADD CONSTRAINT "CHK_incidents_target" CHECK (
            ("incidentType" = 'SKU' AND "itemId" IS NOT NULL AND "machineId" IS NULL)
            OR ("incidentType" = 'MACHINE' AND "machineId" IS NOT NULL AND "itemId" IS NULL)
            OR ("incidentType" = 'OTHER' AND "itemId" IS NULL AND "machineId" IS NULL)
          );
        END IF;
      END $$
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "IDX_incidents_sourceRequestId"
      ON "incidents" ("sourceRequestId")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "IDX_incidents_incidentType_status"
      ON "incidents" ("incidentType", "status")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_incidents_incidentType_status"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_incidents_sourceRequestId"`);
    await queryRunner.query(`ALTER TABLE "incidents" DROP CONSTRAINT IF EXISTS "CHK_incidents_target"`);
    await queryRunner.query(`ALTER TABLE "incidents" DROP CONSTRAINT IF EXISTS "FK_incidents_machine"`);
    await queryRunner.query(`ALTER TABLE "incidents" DROP COLUMN IF EXISTS "escalationReason"`);
    await queryRunner.query(`ALTER TABLE "incidents" DROP COLUMN IF EXISTS "sourceRequestId"`);
    await queryRunner.query(`ALTER TABLE "incidents" DROP COLUMN IF EXISTS "aiSuggestedSeverity"`);
    await queryRunner.query(`ALTER TABLE "incidents" DROP COLUMN IF EXISTS "aiSummary"`);
    await queryRunner.query(`ALTER TABLE "incidents" DROP COLUMN IF EXISTS "operatorLanguage"`);
    await queryRunner.query(`ALTER TABLE "incidents" DROP COLUMN IF EXISTS "source"`);
    await queryRunner.query(`ALTER TABLE "incidents" DROP COLUMN IF EXISTS "machineId"`);
    await queryRunner.query(`ALTER TABLE "incidents" DROP COLUMN IF EXISTS "incidentType"`);
  }
}
