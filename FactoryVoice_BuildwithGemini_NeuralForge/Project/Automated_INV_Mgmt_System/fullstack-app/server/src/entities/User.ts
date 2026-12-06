import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
  Check
} from 'typeorm';

export type Role = 'ADMIN' | 'MANAGER' | 'VIEWER';
export type ApprovalStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

@Entity({ name: 'users' })
@Check('"role" IN (\'ADMIN\', \'MANAGER\', \'VIEWER\')')
export class User {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index({ unique: true })
  @Column({ type: 'varchar' })
  email!: string;

  @Column({ type: 'varchar' })
  name!: string;

  @Column({ type: 'varchar' })
  passwordHash!: string;

  @Column({ type: 'varchar' })
  role!: Role;

  @Index()
  @Column({ type: 'varchar', default: 'APPROVED' })
  approvalStatus!: ApprovalStatus;

  @Column({ type: 'timestamp', nullable: true })
  reviewedAt!: Date | null;

  @Column({ type: 'varchar', nullable: true })
  passwordResetTokenHash!: string | null;

  @Column({ type: 'timestamp', nullable: true })
  passwordResetTokenExpiresAt!: Date | null;

  @CreateDateColumn({ type: 'timestamp' })
  createdAt!: Date;

  @UpdateDateColumn({ type: 'timestamp' })
  updatedAt!: Date;
}
