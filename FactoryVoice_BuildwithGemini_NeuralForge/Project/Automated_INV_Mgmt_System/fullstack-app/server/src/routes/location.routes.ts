import { Router } from 'express';
import { LocationController } from '../controllers/LocationController';
import { authenticateToken, authorizeRole } from '../middleware/auth';

const router = Router();

router.get('/', authenticateToken, LocationController.getAll);
router.post('/', authenticateToken, authorizeRole(['ADMIN', 'MANAGER']), LocationController.create);
router.put('/:id', authenticateToken, authorizeRole(['ADMIN', 'MANAGER']), LocationController.update);
router.delete('/:id', authenticateToken, authorizeRole(['ADMIN']), LocationController.remove);

export { router as locationRoutes };
