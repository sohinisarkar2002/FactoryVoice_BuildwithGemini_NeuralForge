import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn, ManyToOne, JoinColumn, Index, Check } from 'typeorm';
import { Item } from './Item';

export type LowStockAlertStatus = 'OPEN' | 'RESOLVED';

@Entity({ name: 'low_stock_alerts' })
@Index(['item', 'status'])
@Check('"stockLevel" >= 0')
export class LowStockAlert {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @ManyToOne(() => Item, { onDelete: 'CASCADE' }) @JoinColumn({ name: 'itemId' }) item!: Item;
  @Column({ type: 'int' }) stockLevel!: number;
  @Column({ type: 'int' }) reorderPoint!: number;
  @Column({ type: 'varchar', default: 'OPEN' }) status!: LowStockAlertStatus;
  @Column({ type: 'timestamp', nullable: true }) emailSentAt!: Date | null;
  @Column({ type: 'text', nullable: true }) emailError!: string | null;
  @CreateDateColumn({ type: 'timestamp' }) triggeredAt!: Date;
  @UpdateDateColumn({ type: 'timestamp' }) updatedAt!: Date;
}
