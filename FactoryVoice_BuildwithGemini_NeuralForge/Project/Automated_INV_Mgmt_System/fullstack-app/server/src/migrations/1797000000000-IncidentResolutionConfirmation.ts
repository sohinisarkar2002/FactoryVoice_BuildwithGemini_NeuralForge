import { MigrationInterface, QueryRunner } from 'typeorm';

export class IncidentResolutionConfirmation1797000000000 implements MigrationInterface {
  name = 'IncidentResolutionConfirmation1797000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "incidents" ADD COLUMN IF NOT EXISTS "resolutionFeedback" TEXT`);
    await queryRunner.query(`ALTER TABLE "incidents" ADD COLUMN IF NOT EXISTS "resolutionConfirmedAt" TIMESTAMP`);
    await queryRunner.query(`ALTER TABLE "incidents" ADD COLUMN IF NOT EXISTS "resolutionHistory" JSONB`);
    await queryRunner.query(`
      DO $$
      DECLARE constraint_row RECORD;
      BEGIN
        FOR constraint_row IN
          SELECT conname
          FROM pg_constraint
          WHERE conrelid = 'incidents'::regclass
            AND contype = 'c'
            AND pg_get_constraintdef(oid) ILIKE '%status%'
        LOOP
          EXECUTE format('ALTER TABLE "incidents" DROP CONSTRAINT %I', constraint_row.conname);
        END LOOP;
        ALTER TABLE "incidents" ADD CONSTRAINT "CHK_incidents_status" CHECK (
          "status" IN ('PENDING_REVIEW', 'IN_PROGRESS', 'ESCALATED', 'AWAITING_VIEWER_CONFIRMATION', 'RESOLVED')
        );
      END $$;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`UPDATE "incidents" SET "status" = 'PENDING_REVIEW' WHERE "status" = 'AWAITING_VIEWER_CONFIRMATION'`);
    await queryRunner.query(`ALTER TABLE "incidents" DROP CONSTRAINT IF EXISTS "CHK_incidents_status"`);
    await queryRunner.query(`
      ALTER TABLE "incidents" ADD CONSTRAINT "CHK_incidents_status" CHECK (
        "status" IN ('PENDING_REVIEW', 'IN_PROGRESS', 'ESCALATED', 'RESOLVED')
      )
    `);
    await queryRunner.query(`ALTER TABLE "incidents" DROP COLUMN IF EXISTS "resolutionHistory"`);
    await queryRunner.query(`ALTER TABLE "incidents" DROP COLUMN IF EXISTS "resolutionConfirmedAt"`);
    await queryRunner.query(`ALTER TABLE "incidents" DROP COLUMN IF EXISTS "resolutionFeedback"`);
  }
}
