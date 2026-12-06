import { MigrationInterface, QueryRunner } from 'typeorm';

export class FactoryVoiceReturnRequests1797200000000 implements MigrationInterface {
  name = 'FactoryVoiceReturnRequests1797200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "rmas" ADD COLUMN IF NOT EXISTS "source" VARCHAR NOT NULL DEFAULT 'MANUAL'`);
    await queryRunner.query(`ALTER TABLE "rmas" ADD COLUMN IF NOT EXISTS "sourceRequestId" VARCHAR(150)`);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "IDX_rmas_sourceRequestId"
      ON "rmas" ("sourceRequestId")
    `);
    await queryRunner.query(`
      ALTER TABLE "rmas" ADD CONSTRAINT "CHK_rmas_source"
      CHECK ("source" IN ('MANUAL', 'FACTORYVOICE'))
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "rmas" DROP CONSTRAINT IF EXISTS "CHK_rmas_source"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_rmas_sourceRequestId"`);
    await queryRunner.query(`ALTER TABLE "rmas" DROP COLUMN IF EXISTS "sourceRequestId"`);
    await queryRunner.query(`ALTER TABLE "rmas" DROP COLUMN IF EXISTS "source"`);
  }
}
