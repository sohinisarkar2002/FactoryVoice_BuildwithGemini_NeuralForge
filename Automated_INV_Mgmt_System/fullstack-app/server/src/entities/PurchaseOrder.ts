import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToOne,
  JoinColumn,
  Check
} from 'typeorm';
import { Item } from './Item';
import { Supplier } from './Supplier';

@Entity({ name: 'purchase_orders' })
@Check('"suggestedQty" > 0')
@Check('"status" IN (\'DRAFT\', \'SENT\', \'FULFILLED\')')
export class PurchaseOrder {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ManyToOne(() => Item)
  @JoinColumn({ name: 'itemId' })
  item!: Item;

  @ManyToOne(() => Supplier, { nullable: true })
  @JoinColumn({ name: 'supplierId' })
  supplier!: Supplier | null;

  @Column({ type: 'int' })
  suggestedQty!: number;

  // Actual quantity received from supplier when PO is marked FULFILLED.
  // May differ from suggestedQty (partial delivery). Null until fulfilled.
  @Column({ type: 'int', nullable: true })
  receivedQty!: number | null;

  @Column({ type: 'varchar', default: 'DRAFT' })
  status!: 'DRAFT' | 'SENT' | 'FULFILLED';

  @Column({ type: 'text', nullable: true })
  notes!: string | null;

  @CreateDateColumn({ type: 'timestamp' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamp' })
  updatedAt!: Date;
}
