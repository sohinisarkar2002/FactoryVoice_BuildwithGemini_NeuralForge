import { Request, Response } from 'express';
import { AppDataSource } from '../config/data-source';
import { User, Role, ApprovalStatus } from '../entities/User';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { AuthRequest } from '../middleware/auth';
import { createNotification } from '../services/notificationService';

const userRepository = AppDataSource.getRepository(User);

export class AuthController {
  static async me(req: AuthRequest, res: Response) {
    const user = await userRepository.findOne({
      where: { id: req.user!.id },
      select: {
        id: true,
        email: true,
        role: true,
        approvalStatus: true
      }
    });

    if (
      !user
      || user.approvalStatus !== 'APPROVED'
      || user.email !== req.user!.email
      || user.role !== req.user!.role
    ) {
      return res.status(403).json({
        message: 'AIMS session is no longer valid. Sign in again.'
      });
    }

    return res.json({
      id: user.id,
      email: user.email,
      role: user.role
    });
  }

  private static hashResetToken(token: string) {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  static async register(req: Request, res: Response) {
    try {
      const { name, email, password, role } = req.body as { name: string; email: string; password: string; role: Role };

      if (!name?.trim() || !email?.trim() || !password || !['ADMIN', 'MANAGER', 'VIEWER'].includes(role)) {
        return res.status(400).json({ message: 'Name, valid email, password, and a valid role are required.' });
      }
      if (!/^\S+@\S+\.\S+$/.test(email) || password.length < 8) {
        return res.status(400).json({ message: 'Provide a valid email and a password with at least 8 characters.' });
      }

      // The first account bootstraps the system; every later self-registration
      // remains inactive until an existing Admin reviews it.
      const userCount = await userRepository.count();
      let approvalStatus: ApprovalStatus = 'PENDING';
      if (userCount === 0) {
        if (role !== 'ADMIN') return res.status(403).json({ message: 'The first account must be an ADMIN account.' });
        approvalStatus = 'APPROVED';
      }

      const existingUser = await userRepository.findOne({ where: { email } });
      if (existingUser) {
        return res.status(400).json({ message: 'Email already in use' });
      }

      const passwordHash = await bcrypt.hash(password, 10);
      const user = userRepository.create({ name: name.trim(), email: email.trim().toLowerCase(), passwordHash, role, approvalStatus, reviewedAt: approvalStatus === 'APPROVED' ? new Date() : null });
      
      await userRepository.save(user);
      if (approvalStatus === 'PENDING') {
        await createNotification('USER_APPROVAL_REQUIRED', `New ${role.toLowerCase()} account request: ${user.name} (${user.email}). Review it in User Approvals.`, { role: 'ADMIN' });
      }
      
      return res.status(201).json({ id: user.id, email: user.email, role: user.role, approvalStatus: user.approvalStatus });
    } catch (error: any) {
      return res.status(500).json({ message: error.message || 'Registration failed' });
    }
  }

  static async login(req: Request, res: Response) {
    try {
      const { email, password } = req.body;
      if (!email || !password) return res.status(400).json({ message: 'Email and password are required.' });

      const user = await userRepository.findOne({ where: { email: String(email).trim().toLowerCase() } });
      if (!user) {
        return res.status(401).json({ message: 'Invalid credentials' });
      }

      const isPasswordValid = await bcrypt.compare(password, user.passwordHash);
      if (!isPasswordValid) {
        return res.status(401).json({ message: 'Invalid credentials' });
      }
      if (user.approvalStatus === 'PENDING') return res.status(403).json({ message: 'Your account is awaiting Admin approval.' });
      if (user.approvalStatus === 'REJECTED') return res.status(403).json({ message: 'Your account request was not approved. Contact an administrator for assistance.' });

      const payload = { id: user.id, email: user.email, role: user.role };
      const token = jwt.sign(payload, process.env.JWT_SECRET!, { expiresIn: '8h' });

      return res.json({ token, user: payload });
    } catch (error) {
      return res.status(500).json({ message: 'Login failed' });
    }
  }

  static async listPendingUsers(_req: AuthRequest, res: Response) {
    const users = await userRepository.find({ where: { approvalStatus: 'PENDING' }, order: { createdAt: 'ASC' } });
    return res.json(users.map(user => ({ id: user.id, name: user.name, email: user.email, role: user.role, createdAt: user.createdAt })));
  }

  static async reviewRegistration(req: AuthRequest, res: Response) {
    const decision = String(req.body?.decision || '').toUpperCase() as ApprovalStatus;
    if (!['APPROVED', 'REJECTED'].includes(decision)) return res.status(400).json({ message: 'Decision must be APPROVED or REJECTED.' });
    const user = await userRepository.findOneBy({ id: String(req.params.id) });
    if (!user) return res.status(404).json({ message: 'User request not found.' });
    if (user.approvalStatus !== 'PENDING') return res.status(409).json({ message: 'This account request has already been reviewed.' });
    user.approvalStatus = decision;
    user.reviewedAt = new Date();
    await userRepository.save(user);
    await createNotification('USER_ACCOUNT_REVIEWED', `Your ${user.role.toLowerCase()} account request was ${decision.toLowerCase()}.`, { userId: user.id });
    return res.json({ id: user.id, approvalStatus: user.approvalStatus });
  }

  static async requestPasswordReset(req: Request, res: Response) {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const response: { message: string; resetToken?: string } = {
      message: 'If an account exists for that email, password reset instructions have been generated.'
    };

    if (!/^\S+@\S+\.\S+$/.test(email)) return res.json(response);

    const user = await userRepository.findOne({ where: { email } });
    if (!user) return res.json(response);

    const resetToken = crypto.randomBytes(32).toString('hex');
    user.passwordResetTokenHash = AuthController.hashResetToken(resetToken);
    user.passwordResetTokenExpiresAt = new Date(Date.now() + 30 * 60 * 1000);
    await userRepository.save(user);

    // A real deployment should email this token. Returning it only in development
    // keeps the local course demo testable without pretending email was configured.
    if (process.env.NODE_ENV !== 'production') response.resetToken = resetToken;
    return res.json(response);
  }

  static async resetPassword(req: Request, res: Response) {
    const token = String(req.body?.token || '');
    const password = String(req.body?.password || '');
    if (!token || password.length < 8) return res.status(400).json({ message: 'A valid reset token and password with at least 8 characters are required.' });

    const user = await userRepository.findOne({ where: { passwordResetTokenHash: AuthController.hashResetToken(token) } });
    if (!user || !user.passwordResetTokenExpiresAt || user.passwordResetTokenExpiresAt.getTime() < Date.now()) {
      return res.status(400).json({ message: 'This password reset link is invalid or expired.' });
    }

    user.passwordHash = await bcrypt.hash(password, 12);
    user.passwordResetTokenHash = null;
    user.passwordResetTokenExpiresAt = null;
    await userRepository.save(user);
    return res.json({ message: 'Password reset successfully. You can now sign in.' });
  }
}
