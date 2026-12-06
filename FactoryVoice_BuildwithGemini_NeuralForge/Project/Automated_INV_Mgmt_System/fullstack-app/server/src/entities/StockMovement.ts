import { 
  Entity, 
  PrimaryGeneratedColumn, 
  Column, 
  CreateDateColumn, 
  ManyToOne, 
  JoinColumn,
  Check,
  Index
} from 'typeorm';
import { Item } from './Item';
import { Location } from './Location';
import { User } from './User';

export type MovementType = 'IN' | 'OUT' | 'TRANSFER';

@Entity({ name: 'stock_movements' })
@Check('"quantity" > 0')
@Check('"movementType" IN (\'IN\', \'OUT\', \'TRANSFER\')')
@Check('"reasonCode" IS NULL OR "reasonCode" IN (\'RECEIVING\', \'SALE\', \'DAMAGED\', \'RETURN\', \'CYCLE_COUNT\', \'PICK_FULFILLMENT\', \'ADJUSTMENT\')')
export class StockMovement {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @Column({ type: 'varchar' })
  movementType!: MovementType;

  @Column({ type: 'int' })
  quantity!: number;

  @Column({ type: 'varchar', nullable: true })
  reasonCode!: string | null;

  // Relational Database Links
  @ManyToOne(() => Item)
  @JoinColumn({ name: 'itemId' })
  item!: Item;

  @ManyToOne(() => Location)
  @JoinColumn({ name: 'locationId' })
  location!: Location;

  @ManyToOne(() => Location, { nullable: true })
  @JoinColumn({ name: 'targetLocationId' })
  targetLocation!: Location | null;

  @ManyToOne(() => User)
  @JoinColumn({ name: 'userId' })
  user!: User;

  @Index()
  @CreateDateColumn({ type: 'timestamp' })
  createdAt!: Date;
}
