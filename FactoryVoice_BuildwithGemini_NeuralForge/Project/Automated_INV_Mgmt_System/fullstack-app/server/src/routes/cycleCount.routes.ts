import { Router } from 'express';
import { CycleCountController } from '../controllers/CycleCountController';
import { authenticateToken, authorizeRole } from '../middleware/auth';

const router = Router();
router.use(authenticateToken);
router.get('/', authorizeRole(['ADMIN', 'MANAGER', 'VIEWER']), CycleCountController.list);
router.post('/', authorizeRole(['VIEWER']), CycleCountController.submit);
router.patch('/:id/review', authorizeRole(['ADMIN', 'MANAGER']), CycleCountController.review);

export { router as cycleCountRoutes };
