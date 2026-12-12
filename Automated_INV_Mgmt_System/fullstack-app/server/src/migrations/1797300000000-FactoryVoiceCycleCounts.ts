import { MigrationInterface, QueryRunner } from 'typeorm';

export class FactoryVoiceCycleCounts1797300000000 implements MigrationInterface {
  name = 'FactoryVoiceCycleCounts1797300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "cycle_counts" ADD COLUMN IF NOT EXISTS "source" VARCHAR NOT NULL DEFAULT 'MANUAL'`);
    await queryRunner.query(`ALTER TABLE "cycle_counts" ADD COLUMN IF NOT EXISTS "sourceRequestId" VARCHAR(150)`);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "IDX_cycle_counts_sourceRequestId"
      ON "cycle_counts" ("sourceRequestId")
    `);
    await queryRunner.query(`
      ALTER TABLE "cycle_counts" ADD CONSTRAINT "CHK_cycle_counts_source"
      CHECK ("source" IN ('MANUAL', 'FACTORYVOICE'))
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "cycle_counts" DROP CONSTRAINT IF EXISTS "CHK_cycle_counts_source"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_cycle_counts_sourceRequestId"`);
    await queryRunner.query(`ALTER TABLE "cycle_counts" DROP COLUMN IF EXISTS "sourceRequestId"`);
    await queryRunner.query(`ALTER TABLE "cycle_counts" DROP COLUMN IF EXISTS "source"`);
  }
}
