
import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';

@Entity({ name: 'machines' })
export class Machine {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index('IDX_machines_machineCode', { unique: true })
  @Column({ type: 'varchar', length: 80 })
  machineCode!: string;

  @Column({ type: 'varchar', length: 150 })
  machineName!: string;

  @Column({ type: 'varchar', length: 150, nullable: true })
  location!: string | null;

  @Column({ type: 'boolean', default: true })
  isActive!: boolean;

  @CreateDateColumn({ type: 'timestamp' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamp' })
  updatedAt!: Date;
}
