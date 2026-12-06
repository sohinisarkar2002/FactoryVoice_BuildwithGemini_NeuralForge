import { Router } from 'express';
import { NotificationController } from '../controllers/NotificationController';
import { authenticateToken } from '../middleware/auth';

const router = Router();
router.use(authenticateToken);
router.get('/', NotificationController.listOwn);
router.patch('/mark-read', NotificationController.markRead);

export { router as notificationRoutes };
