import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToOne,
  JoinColumn,
  Check,
  Index
} from 'typeorm';
import { Item } from './Item';
import { User } from './User';

export type CycleCountStatus = 'SUBMITTED' | 'APPROVED' | 'REJECTED';

/**
 * Cycle count — a Viewer submits a physical stock count for an item.
 * The system calculates variance = physicalCount − systemStock.
 * A Manager can approve (which adjusts stock) or reject the count.
 */
@Entity({ name: 'cycle_counts' })
@Check('"physicalCount" >= 0')
@Check('"status" IN (\'SUBMITTED\', \'APPROVED\', \'REJECTED\')')
@Check('CHK_cycle_counts_source', `"source" IN ('MANUAL', 'FACTORYVOICE')`)
export class CycleCount {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @ManyToOne(() => Item, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'itemId' })
  item!: Item;

  @ManyToOne(() => User)
  @JoinColumn({ name: 'submittedById' })
  submittedBy!: User;

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({ name: 'reviewedById' })
  reviewedBy!: User | null;

  /** Actual units counted on the warehouse floor */
  @Column({ type: 'int' })
  physicalCount!: number;

  /** systemStock at time of submission (snapshot) */
  @Column({ type: 'int' })
  systemCount!: number;

  /** variance = physicalCount − systemCount */
  @Column({ type: 'int' })
  variance!: number;

  @Column({ type: 'text', nullable: true })
  notes!: string | null;

  @Column({ type: 'varchar', default: 'MANUAL' })
  source!: 'MANUAL' | 'FACTORYVOICE';

  // Identifies a FactoryVoice submission so a retry cannot create a second count.
  @Index('IDX_cycle_counts_sourceRequestId', { unique: true })
  @Column({ type: 'varchar', length: 150, nullable: true })
  sourceRequestId!: string | null;

  @Index()
  @Column({ type: 'varchar', default: 'SUBMITTED' })
  status!: CycleCountStatus;

  @Column({ type: 'text', nullable: true })
  reviewNote!: string | null;

  @CreateDateColumn({ type: 'timestamp' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamp' })
  updatedAt!: Date;
}
