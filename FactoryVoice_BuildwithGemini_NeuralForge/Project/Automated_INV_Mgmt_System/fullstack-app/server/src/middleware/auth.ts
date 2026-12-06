import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { Role } from '../entities/User';
import { AppDataSource } from '../config/data-source';
import { User } from '../entities/User';

// Extending the Express Request interface to include our user payload
export interface AuthRequest extends Request {
  user?: {
    id: string;
    email: string;
    role: Role;
  };
}

const isRole = (role: unknown): role is Role =>
  role === 'ADMIN' || role === 'MANAGER' || role === 'VIEWER';

// Middleware 1: Verify the JWT exists and is valid
export const authenticateToken = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  const authHeader = req.headers['authorization'];

  // Accept exactly one Bearer token; extra header fields must not be ignored.
  const match = typeof authHeader === 'string'
    ? authHeader.match(/^Bearer\s+([^\s]+)$/i)
    : null;
  const token = match?.[1];

  if (!token) {
    res.status(401).json({ message: 'Access denied. No token provided.' });
    return;
  }

  const secret = process.env.JWT_SECRET;
  if (!secret) {
    res.status(500).json({ message: 'Authentication is unavailable.' });
    return;
  }

  let verified: unknown;
  try {
    verified = jwt.verify(token, secret, { algorithms: ['HS256'] });
  } catch {
    res.status(403).json({ message: 'Invalid or expired token.' });
    return;
  }

  if (
    !verified
    || typeof verified !== 'object'
    || !('id' in verified)
    || typeof verified.id !== 'string'
    || !('email' in verified)
    || typeof verified.email !== 'string'
    || !('role' in verified)
    || !isRole(verified.role)
  ) {
    res.status(403).json({ message: 'Invalid or expired token.' });
    return;
  }

  try {
    // Token claims alone cannot revoke access after an account is disabled or
    // its role changes. Use the current approved account as the RBAC source.
    const user = await AppDataSource.getRepository(User).findOne({
      where: { id: verified.id },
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
      || user.email !== verified.email
      || user.role !== verified.role
    ) {
      res.status(403).json({ message: 'AIMS session is no longer valid. Sign in again.' });
      return;
    }

    req.user = { id: user.id, email: user.email, role: user.role };
    next();
  } catch (error) {
    next(error);
  }
};

// Middleware 2: Check if the user has the required role
export const authorizeRole = (roles: Role[]) => {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ message: 'You do not have permission to perform this action.' });
    }
    next(); // Role is authorized, proceed to the controller
  };
};
