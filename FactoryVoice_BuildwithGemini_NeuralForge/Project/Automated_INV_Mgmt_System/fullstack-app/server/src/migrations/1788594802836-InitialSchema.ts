import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * InitialSchema — Baseline migration capturing the full AIMS database schema.
 *
 * This migration was generated on 2026-09-05 from the live database that was
 * previously managed by TypeORM's synchronize: true.  Running `migration:run`
 * on a fresh (empty) database will recreate the full schema.
 *
 * The `down()` method drops all tables in reverse dependency order.
 */
export class InitialSchema1788594802836 implements MigrationInterface {

    public async up(queryRunner: QueryRunner): Promise<void> {
        // ── Prerequisites ───────────────────────────────────────────────────
        await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);

        // ── users ────────────────────────────────────────────────────────────
        await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS "users" (
                "id"                          UUID         NOT NULL DEFAULT uuid_generate_v4(),
                "email"                       VARCHAR      NOT NULL,
                "name"                        VARCHAR      NOT NULL,
                "passwordHash"                VARCHAR      NOT NULL,
                "role"                        VARCHAR      NOT NULL,
                "approvalStatus"              VARCHAR      NOT NULL DEFAULT 'APPROVED',
                "reviewedAt"                  TIMESTAMP,
                "passwordResetTokenHash"      VARCHAR,
                "passwordResetTokenExpiresAt" TIMESTAMP,
                "createdAt"                   TIMESTAMP    NOT NULL DEFAULT now(),
                "updatedAt"                   TIMESTAMP    NOT NULL DEFAULT now(),
                CONSTRAINT "PK_a3ffb1c0c8416b9fc6f907b7433" PRIMARY KEY ("id"),
                CONSTRAINT "CHK_f19ae929d031d1444fbd755b6b"
                    CHECK (role IN ('ADMIN','MANAGER','VIEWER'))
            )
        `);
        await queryRunner.query(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_97672ac88f789774dd47f7c8be" ON "users" ("email")`);
        await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_563486eb0ac2ff1e10470e7d91" ON "users" ("approvalStatus")`);

        // ── locations ────────────────────────────────────────────────────────
        await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS "locations" (
                "id"          UUID      NOT NULL DEFAULT uuid_generate_v4(),
                "name"        VARCHAR   NOT NULL,
                "description" VARCHAR,
                "createdAt"   TIMESTAMP NOT NULL DEFAULT now(),
                "updatedAt"   TIMESTAMP NOT NULL DEFAULT now(),
                CONSTRAINT "PK_locations" PRIMARY KEY ("id")
            )
        `);
        await queryRunner.query(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_locations_name" ON "locations" ("name")`);

        // ── suppliers ────────────────────────────────────────────────────────
        await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS "suppliers" (
                "id"           UUID      NOT NULL DEFAULT uuid_generate_v4(),
                "name"         VARCHAR   NOT NULL,
                "contactEmail" VARCHAR,
                "leadTimeDays" INTEGER   NOT NULL DEFAULT 7,
                "createdAt"    TIMESTAMP NOT NULL DEFAULT now(),
                "updatedAt"    TIMESTAMP NOT NULL DEFAULT now(),
                CONSTRAINT "PK_suppliers" PRIMARY KEY ("id")
            )
        `);
        await queryRunner.query(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_suppliers_name" ON "suppliers" ("name")`);

        // ── items ────────────────────────────────────────────────────────────
        await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS "items" (
                "id"                   UUID           NOT NULL DEFAULT uuid_generate_v4(),
                "sku"                  VARCHAR        NOT NULL,
                "name"                 VARCHAR        NOT NULL,
                "description"          VARCHAR,
                "category"             VARCHAR,
                "imageUrl"             VARCHAR,
                "stockLevel"           INTEGER        NOT NULL DEFAULT 0,
                "reorderPoint"         INTEGER        NOT NULL DEFAULT 10,
                "unitCost"             DECIMAL(12,2),
                "autoApproveThreshold" INTEGER,
                "reservedQuantity"     INTEGER        NOT NULL DEFAULT 0,
                "aisle"                VARCHAR,
                "rack"                 VARCHAR,
                "bin"                  VARCHAR,
                "preferredSupplierId"  UUID,
                "createdByUserId"      UUID,
                "lastUpdatedByUserId"  UUID,
                "createdAt"            TIMESTAMP      NOT NULL DEFAULT now(),
                "updatedAt"            TIMESTAMP      NOT NULL DEFAULT now(),
                "deletedAt"            TIMESTAMP,
                CONSTRAINT "PK_items" PRIMARY KEY ("id"),
                CONSTRAINT "CHK_items_stock_non_negative"    CHECK ("stockLevel" >= 0),
                CONSTRAINT "CHK_items_reserved_non_negative" CHECK ("reservedQuantity" >= 0),
                CONSTRAINT "CHK_items_reorder_non_negative"  CHECK ("reorderPoint" >= 0),
                CONSTRAINT "FK_items_supplier"  FOREIGN KEY ("preferredSupplierId")  REFERENCES "suppliers" ("id"),
                CONSTRAINT "FK_items_created_by" FOREIGN KEY ("createdByUserId")     REFERENCES "users" ("id"),
                CONSTRAINT "FK_items_updated_by" FOREIGN KEY ("lastUpdatedByUserId") REFERENCES "users" ("id")
            )
        `);
        await queryRunner.query(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_items_sku"      ON "items" ("sku")`);
        await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_items_name"     ON "items" ("name")`);
        await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_items_category" ON "items" ("category")`);

        // ── inventory_balances ───────────────────────────────────────────────
        await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS "inventory_balances" (
                "id"         UUID      NOT NULL DEFAULT uuid_generate_v4(),
                "quantity"   INTEGER   NOT NULL DEFAULT 0,
                "itemId"     UUID,
                "locationId" UUID,
                "createdAt"  TIMESTAMP NOT NULL DEFAULT now(),
                "updatedAt"  TIMESTAMP NOT NULL DEFAULT now(),
                CONSTRAINT "PK_inventory_balances" PRIMARY KEY ("id"),
                CONSTRAINT "FK_inv_bal_item"     FOREIGN KEY ("itemId")     REFERENCES "items" ("id"),
                CONSTRAINT "FK_inv_bal_location" FOREIGN KEY ("locationId") REFERENCES "locations" ("id")
            )
        `);

        // ── stock_movements ──────────────────────────────────────────────────
        await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS "stock_movements" (
                "id"               UUID      NOT NULL DEFAULT uuid_generate_v4(),
                "movementType"     VARCHAR   NOT NULL,
                "quantity"         INTEGER   NOT NULL,
                "reasonCode"       VARCHAR,
                "itemId"           UUID,
                "locationId"       UUID,
                "targetLocationId" UUID,
                "userId"           UUID,
                "createdAt"        TIMESTAMP NOT NULL DEFAULT now(),
                CONSTRAINT "PK_stock_movements" PRIMARY KEY ("id"),
                CONSTRAINT "FK_mvmt_item"            FOREIGN KEY ("itemId")           REFERENCES "items" ("id"),
                CONSTRAINT "FK_mvmt_location"        FOREIGN KEY ("locationId")       REFERENCES "locations" ("id"),
                CONSTRAINT "FK_mvmt_target_location" FOREIGN KEY ("targetLocationId") REFERENCES "locations" ("id"),
                CONSTRAINT "FK_4fc9f6fc2db22fc301f7c1c918b"
                    FOREIGN KEY ("userId") REFERENCES "users" ("id")
            )
        `);
        await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_mvmt_item" ON "stock_movements" ("itemId")`);

        // ── orders ───────────────────────────────────────────────────────────
        await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS "orders" (
                "id"                 UUID      NOT NULL DEFAULT uuid_generate_v4(),
                "orderRef"           VARCHAR   NOT NULL,
                "clientName"         VARCHAR   NOT NULL DEFAULT 'External Client',
                "targetSku"          VARCHAR   NOT NULL,
                "quantity"           INTEGER   NOT NULL DEFAULT 1,
                "priority"           VARCHAR   NOT NULL DEFAULT 'NORMAL',
                "status"             VARCHAR   NOT NULL DEFAULT 'PENDING',
                "adminApproved"      BOOLEAN   NOT NULL DEFAULT false,
                "managerApproved"    BOOLEAN   NOT NULL DEFAULT false,
                "fileSource"         VARCHAR,
                "slaDeadline"        TIMESTAMP,
                "category"           VARCHAR,
                "itemName"           VARCHAR,
                "adminApprovedById"  UUID,
                "managerApprovedById" UUID,
                "createdAt"          TIMESTAMP NOT NULL DEFAULT now(),
                "updatedAt"          TIMESTAMP NOT NULL DEFAULT now(),
                CONSTRAINT "PK_orders" PRIMARY KEY ("id"),
                CONSTRAINT "UQ_orders_orderRef" UNIQUE ("orderRef"),
                CONSTRAINT "FK_acfdbbd9a31b08a88baa954c5e6"
                    FOREIGN KEY ("adminApprovedById")   REFERENCES "users" ("id"),
                CONSTRAINT "FK_d5100e9d9e13f830a32d01d6f16"
                    FOREIGN KEY ("managerApprovedById") REFERENCES "users" ("id")
            )
        `);
        await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_orders_status" ON "orders" ("status")`);

        // ── pick_tasks ───────────────────────────────────────────────────────
        await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS "pick_tasks" (
                "id"            UUID      NOT NULL DEFAULT uuid_generate_v4(),
                "status"        VARCHAR   NOT NULL DEFAULT 'PENDING',
                "orderId"       UUID,
                "assignedToId"  UUID,
                "completedById" UUID,
                "createdAt"     TIMESTAMP NOT NULL DEFAULT now(),
                "updatedAt"     TIMESTAMP NOT NULL DEFAULT now(),
                CONSTRAINT "PK_pick_tasks" PRIMARY KEY ("id"),
                CONSTRAINT "FK_pick_order"    FOREIGN KEY ("orderId")       REFERENCES "orders" ("id"),
                CONSTRAINT "FK_8cfa4318df81c9d2db24c0fde1b"
                    FOREIGN KEY ("assignedToId")  REFERENCES "users" ("id"),
                CONSTRAINT "FK_e1f1421b6b10fa8a29f3b3560f4"
                    FOREIGN KEY ("completedById") REFERENCES "users" ("id")
            )
        `);

        // ── quarantine_logs ──────────────────────────────────────────────────
        await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS "quarantine_logs" (
                "id"          UUID      NOT NULL DEFAULT uuid_generate_v4(),
                "fileName"    VARCHAR   NOT NULL,
                "errorReason" TEXT      NOT NULL,
                "rawPayload"  TEXT,
                "resolved"    BOOLEAN   NOT NULL DEFAULT false,
                "timestamp"   TIMESTAMP NOT NULL DEFAULT now(),
                CONSTRAINT "PK_quarantine_logs" PRIMARY KEY ("id")
            )
        `);

        // ── incidents ────────────────────────────────────────────────────────
        await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS "incidents" (
                "id"             UUID      NOT NULL DEFAULT uuid_generate_v4(),
                "message"        TEXT      NOT NULL,
                "status"         VARCHAR   NOT NULL DEFAULT 'PENDING_REVIEW',
                "resolutionNote" TEXT,
                "itemId"         UUID,
                "reportedById"   UUID,
                "createdAt"      TIMESTAMP NOT NULL DEFAULT now(),
                "updatedAt"      TIMESTAMP NOT NULL DEFAULT now(),
                CONSTRAINT "PK_incidents" PRIMARY KEY ("id"),
                CONSTRAINT "FK_incident_item"        FOREIGN KEY ("itemId")       REFERENCES "items" ("id"),
                CONSTRAINT "FK_9f2e530317309ad9b7dccbff578"
                    FOREIGN KEY ("reportedById") REFERENCES "users" ("id")
            )
        `);

        // ── low_stock_alerts ─────────────────────────────────────────────────
        await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS "low_stock_alerts" (
                "id"          UUID      NOT NULL DEFAULT uuid_generate_v4(),
                "stockLevel"  INTEGER   NOT NULL,
                "reorderPoint" INTEGER  NOT NULL,
                "emailSentAt" TIMESTAMP,
                "emailError"  VARCHAR,
                "status"      VARCHAR   NOT NULL DEFAULT 'OPEN',
                "triggeredAt" TIMESTAMP NOT NULL DEFAULT now(),
                "itemId"      UUID,
                CONSTRAINT "PK_low_stock_alerts" PRIMARY KEY ("id"),
                CONSTRAINT "FK_lsa_item" FOREIGN KEY ("itemId") REFERENCES "items" ("id")
            )
        `);
        await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_lsa_item" ON "low_stock_alerts" ("itemId")`);

        // ── audit_logs ───────────────────────────────────────────────────────
        await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS "audit_logs" (
                "id"         UUID      NOT NULL DEFAULT uuid_generate_v4(),
                "action"     VARCHAR   NOT NULL,
                "entityType" VARCHAR,
                "entityId"   VARCHAR,
                "details"    TEXT,
                "userId"     UUID,
                "createdAt"  TIMESTAMP NOT NULL DEFAULT now(),
                CONSTRAINT "PK_audit_logs" PRIMARY KEY ("id"),
                CONSTRAINT "FK_cfa83f61e4d27a87fcae1e025ab"
                    FOREIGN KEY ("userId") REFERENCES "users" ("id") ON DELETE SET NULL
            )
        `);

        // ── purchase_orders ──────────────────────────────────────────────────
        await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS "purchase_orders" (
                "id"           UUID      NOT NULL DEFAULT uuid_generate_v4(),
                "status"       VARCHAR   NOT NULL DEFAULT 'DRAFT',
                "suggestedQty" INTEGER   NOT NULL,
                "receivedQty"  INTEGER,
                "notes"        TEXT,
                "itemId"       UUID,
                "supplierId"   UUID,
                "createdAt"    TIMESTAMP NOT NULL DEFAULT now(),
                "updatedAt"    TIMESTAMP NOT NULL DEFAULT now(),
                CONSTRAINT "PK_purchase_orders" PRIMARY KEY ("id"),
                CONSTRAINT "FK_po_item"     FOREIGN KEY ("itemId")     REFERENCES "items" ("id"),
                CONSTRAINT "FK_po_supplier" FOREIGN KEY ("supplierId") REFERENCES "suppliers" ("id")
            )
        `);

        // ── notifications ────────────────────────────────────────────────────
        await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS "notifications" (
                "id"           UUID      NOT NULL DEFAULT uuid_generate_v4(),
                "targetRole"   VARCHAR,
                "targetUserId" VARCHAR,
                "type"         VARCHAR   NOT NULL,
                "message"      TEXT      NOT NULL,
                "read"         BOOLEAN   NOT NULL DEFAULT false,
                "createdAt"    TIMESTAMP NOT NULL DEFAULT now(),
                CONSTRAINT "PK_6a72c3c0f683f6462415e653c3a" PRIMARY KEY ("id")
            )
        `);
        await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_49ddc81d6e72414423fcd0e872" ON "notifications" ("targetUserId")`);
        await queryRunner.query(`CREATE INDEX IF NOT EXISTS "IDX_626e2ada494617867c40748eb9" ON "notifications" ("targetRole")`);

        // ── rmas ─────────────────────────────────────────────────────────────
        await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS "rmas" (
                "id"             UUID      NOT NULL DEFAULT uuid_generate_v4(),
                "quantity"       INTEGER   NOT NULL,
                "reason"         TEXT      NOT NULL,
                "status"         VARCHAR   NOT NULL DEFAULT 'PENDING_INSPECTION',
                "resolutionNote" TEXT,
                "itemId"         UUID,
                "reportedById"   UUID,
                "createdAt"      TIMESTAMP NOT NULL DEFAULT now(),
                "updatedAt"      TIMESTAMP NOT NULL DEFAULT now(),
                CONSTRAINT "PK_rmas" PRIMARY KEY ("id"),
                CONSTRAINT "FK_rma_item" FOREIGN KEY ("itemId") REFERENCES "items" ("id"),
                CONSTRAINT "FK_92a908c9bc9cbd20e0508e27dc8"
                    FOREIGN KEY ("reportedById") REFERENCES "users" ("id")
            )
        `);

        // ── cycle_counts ─────────────────────────────────────────────────────
        await queryRunner.query(`
            CREATE TABLE IF NOT EXISTS "cycle_counts" (
                "id"            UUID      NOT NULL DEFAULT uuid_generate_v4(),
                "physicalCount" INTEGER   NOT NULL,
                "systemCount"   INTEGER   NOT NULL,
                "variance"      INTEGER   NOT NULL,
                "notes"         TEXT,
                "status"        VARCHAR   NOT NULL DEFAULT 'SUBMITTED',
                "itemId"        UUID,
                "submittedById" UUID,
                "reviewedById"  UUID,
                "createdAt"     TIMESTAMP NOT NULL DEFAULT now(),
                "updatedAt"     TIMESTAMP NOT NULL DEFAULT now(),
                CONSTRAINT "PK_cycle_counts" PRIMARY KEY ("id"),
                CONSTRAINT "FK_cc_item"         FOREIGN KEY ("itemId")        REFERENCES "items" ("id"),
                CONSTRAINT "FK_826f4aa86b93b5a8d141243b1f3"
                    FOREIGN KEY ("submittedById") REFERENCES "users" ("id"),
                CONSTRAINT "FK_ad5bd688d9db068bef540cad6b1"
                    FOREIGN KEY ("reviewedById")  REFERENCES "users" ("id")
            )
        `);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE IF EXISTS "cycle_counts" CASCADE`);
        await queryRunner.query(`DROP TABLE IF EXISTS "rmas" CASCADE`);
        await queryRunner.query(`DROP TABLE IF EXISTS "notifications" CASCADE`);
        await queryRunner.query(`DROP TABLE IF EXISTS "purchase_orders" CASCADE`);
        await queryRunner.query(`DROP TABLE IF EXISTS "audit_logs" CASCADE`);
        await queryRunner.query(`DROP TABLE IF EXISTS "low_stock_alerts" CASCADE`);
        await queryRunner.query(`DROP TABLE IF EXISTS "incidents" CASCADE`);
        await queryRunner.query(`DROP TABLE IF EXISTS "quarantine_logs" CASCADE`);
        await queryRunner.query(`DROP TABLE IF EXISTS "pick_tasks" CASCADE`);
        await queryRunner.query(`DROP TABLE IF EXISTS "orders" CASCADE`);
        await queryRunner.query(`DROP TABLE IF EXISTS "stock_movements" CASCADE`);
        await queryRunner.query(`DROP TABLE IF EXISTS "inventory_balances" CASCADE`);
        await queryRunner.query(`DROP TABLE IF EXISTS "items" CASCADE`);
        await queryRunner.query(`DROP TABLE IF EXISTS "suppliers" CASCADE`);
        await queryRunner.query(`DROP TABLE IF EXISTS "locations" CASCADE`);
        await queryRunner.query(`DROP TABLE IF EXISTS "users" CASCADE`);
    }

}
