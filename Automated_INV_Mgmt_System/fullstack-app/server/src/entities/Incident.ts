
import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToOne,
  JoinColumn,
  Check,
  Index,
} from 'typeorm';

import { Item } from './Item';
import { Machine } from './Machine';
import { User } from './User';

export type IncidentType = 'SKU' | 'MACHINE' | 'LOCATION' | 'OTHER';

export type IncidentStatus =
  | 'PENDING_REVIEW'
  | 'IN_PROGRESS'
  | 'ESCALATED'
  | 'AWAITING_VIEWER_CONFIRMATION'
  | 'RESOLVED';

export type IncidentSource = 'MANUAL' | 'FACTORYVOICE';

export interface IncidentResolutionEvent {
  action: 'MANAGER_MARKED_RESOLVED' | 'VIEWER_CONFIRMED' | 'VIEWER_REOPENED';
  note: string | null;
  at: string;
}

@Entity({ name: 'incidents' })

// Each incident targets one SKU, machine, or warehouse location, or is a general issue.
@Check(
  'CHK_incidents_target',
  `(
    ("incidentType" = 'SKU' AND "itemId" IS NOT NULL AND "machineId" IS NULL AND "warehouseLocation" IS NULL)
    OR ("incidentType" = 'MACHINE' AND "machineId" IS NOT NULL AND "itemId" IS NULL AND "warehouseLocation" IS NULL)
    OR ("incidentType" = 'LOCATION' AND "itemId" IS NULL AND "machineId" IS NULL AND NULLIF(BTRIM("warehouseLocation"), '') IS NOT NULL)
    OR ("incidentType" = 'OTHER' AND "itemId" IS NULL AND "machineId" IS NULL AND "warehouseLocation" IS NULL)
  )`
)

@Check(
  'CHK_incidents_status',
  `"status" IN ('PENDING_REVIEW', 'IN_PROGRESS', 'ESCALATED', 'AWAITING_VIEWER_CONFIRMATION', 'RESOLVED')`
)

export class Incident {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', default: 'SKU' })
  incidentType!: IncidentType;

  @ManyToOne(() => Item, { nullable: true })
  @JoinColumn({ name: 'itemId' })
  item!: Item | null;

  @ManyToOne(() => Machine, { nullable: true })
  @JoinColumn({ name: 'machineId' })
  machine!: Machine | null;

  @Column({ type: 'varchar', length: 150, nullable: true })
  warehouseLocation!: string | null;

  @ManyToOne(() => User)
  @JoinColumn({ name: 'reportedById' })
  reportedBy!: User;

  @Column({ type: 'text' })
  message!: string;

  @Column({ type: 'text', nullable: true })
  resolutionNote!: string | null;

  @Column({ type: 'text', nullable: true })
  resolutionFeedback!: string | null;

  @Column({ type: 'timestamp', nullable: true })
  resolutionConfirmedAt!: Date | null;

  @Column({ type: 'jsonb', nullable: true })
  resolutionHistory!: IncidentResolutionEvent[] | null;

  @Index()
  @Column({ type: 'varchar', default: 'PENDING_REVIEW' })
  status!: IncidentStatus;

  @Column({ type: 'varchar', default: 'MANUAL' })
  source!: IncidentSource;

  @Column({ type: 'varchar', length: 10, nullable: true })
  operatorLanguage!: string | null;

  @Column({ type: 'text', nullable: true })
  aiSummary!: string | null;

  @Column({ type: 'varchar', length: 30, nullable: true })
  aiSuggestedSeverity!: string | null;

  // Identifies a FactoryVoice submission and prevents duplicate creation.
  @Index('IDX_incidents_sourceRequestId', { unique: true })
  @Column({ type: 'varchar', length: 150, nullable: true })
  sourceRequestId!: string | null;

  @Column({ type: 'text', nullable: true })
  escalationReason!: string | null;

  @CreateDateColumn({ type: 'timestamp' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamp' })
  updatedAt!: Date;
}
