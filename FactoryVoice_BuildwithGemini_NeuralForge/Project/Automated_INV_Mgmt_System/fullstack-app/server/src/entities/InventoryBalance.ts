import { Entity, PrimaryGeneratedColumn, Column, ManyToOne, JoinColumn, Unique, UpdateDateColumn, CreateDateColumn, Check } from 'typeorm';
import { Item } from './Item';
import { Location } from './Location';

@Entity({ name: 'inventory_balances' })
@Unique(['item', 'location'])
@Check('"quantity" >= 0')
export class InventoryBalance {
  @PrimaryGeneratedColumn('uuid') id!: string;
  @ManyToOne(() => Item) @JoinColumn({ name: 'itemId' }) item!: Item;
  @ManyToOne(() => Location) @JoinColumn({ name: 'locationId' }) location!: Location;
  @Column({ type: 'int', default: 0 }) quantity!: number;
  @CreateDateColumn({ type: 'timestamp' }) createdAt!: Date;
  @UpdateDateColumn({ type: 'timestamp' }) updatedAt!: Date;
}
