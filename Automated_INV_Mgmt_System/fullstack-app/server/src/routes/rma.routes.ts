import { Router } from 'express';
import { RMAController } from '../controllers/RMAController';
import { authenticateToken, authorizeRole } from '../middleware/auth';

const router = Router();
router.use(authenticateToken);
router.get('/', authorizeRole(['ADMIN', 'MANAGER', 'VIEWER']), RMAController.list);
router.post('/', authorizeRole(['VIEWER']), RMAController.create);
router.patch('/:id/resolve', authorizeRole(['ADMIN', 'MANAGER']), RMAController.resolve);

export { router as rmaRoutes };
