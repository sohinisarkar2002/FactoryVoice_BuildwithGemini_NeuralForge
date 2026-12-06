import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn, ManyToOne, JoinColumn, Index, Check } from 'typeorm';
import { Order } from './Order';
import { User } from './User';

export type PickTaskStatus = 'PENDING' | 'IN_PROGRESS' | 'COMPLETED';

@Entity({ name: 'pick_tasks' })
@Check('"status" IN (\'PENDING\', \'IN_PROGRESS\', \'COMPLETED\')')
export class PickTask {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @ManyToOne(() => Order) @JoinColumn({ name: 'orderId' }) order!: Order;
  @Index()
  @Column({ type: 'varchar', default: 'PENDING' }) status!: PickTaskStatus;
  @ManyToOne(() => User, { nullable: true }) @JoinColumn({ name: 'assignedToId' }) assignedTo!: User | null;
  @ManyToOne(() => User, { nullable: true }) @JoinColumn({ name: 'completedById' }) completedBy!: User | null;
  @CreateDateColumn({ type: 'timestamp' }) createdAt!: Date;
  @UpdateDateColumn({ type: 'timestamp' }) updatedAt!: Date;
}
