import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn } from 'typeorm';

@Entity('quarantine_logs')
export class QuarantineLog {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar' })
  fileName!: string;

  @Column({ type: 'text' })
  errorReason!: string;

  @Column({ type: 'text' })
  rawPayload!: string;

  @Column({ type: 'boolean', default: false })
  resolved!: boolean;

  @CreateDateColumn()
  timestamp!: Date;
}