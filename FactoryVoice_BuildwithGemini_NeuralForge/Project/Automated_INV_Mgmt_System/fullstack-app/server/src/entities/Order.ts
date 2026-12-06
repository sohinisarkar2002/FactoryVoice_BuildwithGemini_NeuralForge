import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn, ManyToOne, JoinColumn, Index, Check } from 'typeorm';
import { User } from './User';

export type OrderStatus = 'AWAITING_ADMIN' | 'AWAITING_MANAGER' | 'RELEASED' | 'COMPLETED' | 'REJECTED';
export type OrderPriority = 'HIGH' | 'NORMAL';

@Entity({ name: 'orders' })
@Check('"quantity" > 0')
@Check('"priority" IN (\'HIGH\', \'NORMAL\')')
@Check('"status" IN (\'AWAITING_ADMIN\', \'AWAITING_MANAGER\', \'RELEASED\', \'COMPLETED\', \'REJECTED\')')
export class Order {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @Index({ unique: true }) @Column({ type: 'varchar' }) orderRef!: string;
  @Index({ unique: true }) @Column({ type: 'varchar', nullable: true }) idempotencyKey!: string | null;
  @Column({ type: 'varchar', nullable: true }) clientName!: string | null;
  @Column({ type: 'varchar' }) targetSku!: string;
  @Column({ type: 'varchar', nullable: true }) itemName!: string | null;
  @Column({ type: 'varchar', nullable: true }) category!: string | null;
  @Column({ type: 'int' }) quantity!: number;
  @Column({ type: 'varchar', default: 'NORMAL' }) priority!: OrderPriority;
  @Index() @Column({ type: 'varchar', default: 'AWAITING_ADMIN' }) status!: OrderStatus;
  @Column({ type: 'varchar', nullable: true }) fileSource!: string | null;
  @ManyToOne(() => User, { nullable: true }) @JoinColumn({ name: 'adminApprovedById' }) adminApprovedBy!: User | null;
  @ManyToOne(() => User, { nullable: true }) @JoinColumn({ name: 'managerApprovedById' }) managerApprovedBy!: User | null;
  @Column({ type: 'timestamp', nullable: true }) slaDeadline!: Date | null;
  @CreateDateColumn({ type: 'timestamp' }) createdAt!: Date;
  @UpdateDateColumn({ type: 'timestamp' }) updatedAt!: Date;
}
