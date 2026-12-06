import { Router } from 'express';
import { AuthController } from '../controllers/AuthController';
import { authenticateToken, authorizeRole } from '../middleware/auth';

const router = Router();

router.get('/me', authenticateToken, AuthController.me);

// POST /api/auth/register
router.post('/register', AuthController.register);
router.get('/pending-users', authenticateToken, authorizeRole(['ADMIN']), AuthController.listPendingUsers);
router.patch('/pending-users/:id', authenticateToken, authorizeRole(['ADMIN']), AuthController.reviewRegistration);

// POST /api/auth/login
router.post('/login', AuthController.login);

// POST /api/auth/forgot-password
router.post('/forgot-password', AuthController.requestPasswordReset);

// POST /api/auth/reset-password
router.post('/reset-password', AuthController.resetPassword);

export { router as authRoutes };
