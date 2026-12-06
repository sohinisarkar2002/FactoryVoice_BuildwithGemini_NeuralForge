import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  DeleteDateColumn,
  Index,
  Check,
  ManyToOne,
  JoinColumn
} from 'typeorm';

import { User } from './User';
import { Supplier } from './Supplier';

@Entity({ name: 'items' })
@Check('"stockLevel" >= 0')
@Check('"reservedQuantity" >= 0')
@Check('"reorderPoint" >= 0')
export class Item {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index({ unique: true })
  @Column({ type: 'varchar' })
  sku!: string; // Stock Keeping Unit - a unique identifier for the product

  @Index()
  @Column({ type: 'varchar' })
  name!: string;

  @Column({ type: 'varchar', nullable: true })
  description!: string;

  @Index()
  @Column({ type: 'varchar', nullable: true })
  category!: string; // Category or Type filter

  @Column({ type: 'varchar', nullable: true })
  imageUrl!: string; // Media Support

  @Column({ type: 'int', default: 0 })
  stockLevel!: number; // The current total quantity available

  @Column({ type: 'int', default: 10 })
  reorderPoint!: number;

  @Column({ type: 'decimal', precision: 12, scale: 2, nullable: true })
  unitCost!: number | null;

  @Column({ type: 'int', nullable: true })
  autoApproveThreshold!: number | null;

  @Column({ type: 'int', default: 0 })
  reservedQuantity!: number;

  @Column({ type: 'varchar', nullable: true })
  aisle!: string;

  @Column({ type: 'varchar', nullable: true })
  rack!: string;

  @Column({ type: 'varchar', nullable: true })
  bin!: string;

  // Optional link to preferred supplier for auto-PO drafting
  @ManyToOne(() => Supplier, { nullable: true })
  @JoinColumn({ name: 'preferredSupplierId' })
  preferredSupplier!: Supplier | null;

  // Ownership Relationship: Links the item to the Admin/Manager who created it
  @ManyToOne(() => User)
  @JoinColumn({ name: 'createdByUserId' })
  createdByUser!: User;

  // Ownership Relationship: Links the item to the Admin/Manager who last updated it
  @ManyToOne(() => User)
  @JoinColumn({ name: 'lastUpdatedByUserId' })
  lastUpdatedByUser!: User;

  @CreateDateColumn({ type: 'timestamp' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamp' })
  updatedAt!: Date;

  @DeleteDateColumn({ type: 'timestamp', nullable: true })
  deletedAt!: Date | null;
}
