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

@Entity({ name: 'rmas' })
@Check('"quantity" > 0')
@Check('"status" IN (\'PENDING_INSPECTION\', \'RESTOCKED\', \'DAMAGED_SCRAPPED\')')
@Check('CHK_rmas_source', `"source" IN ('MANUAL', 'FACTORYVOICE')`)
export class RMA {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ManyToOne(() => Item)
  @JoinColumn({ name: 'itemId' })
  item!: Item;

  @ManyToOne(() => User)
  @JoinColumn({ name: 'reportedById' })
  reportedBy!: User;

  @Column({ type: 'int' })
  quantity!: number;

  @Column({ type: 'text' })
  reason!: string;

  @Column({ type: 'varchar', default: 'MANUAL' })
  source!: 'MANUAL' | 'FACTORYVOICE';

  @Index('IDX_rmas_sourceRequestId', { unique: true })
  @Column({ type: 'varchar', length: 150, nullable: true })
  sourceRequestId!: string | null;

  @Column({ type: 'varchar', default: 'PENDING_INSPECTION' })
  status!: 'PENDING_INSPECTION' | 'RESTOCKED' | 'DAMAGED_SCRAPPED';

  @Column({ type: 'text', nullable: true })
  resolutionNote!: string | null;

  @CreateDateColumn({ type: 'timestamp' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamp' })
  updatedAt!: Date;
}
