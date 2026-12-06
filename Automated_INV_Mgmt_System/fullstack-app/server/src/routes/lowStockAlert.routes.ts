import { Router } from 'express';
import { LowStockAlertController } from '../controllers/LowStockAlertController';
import { authenticateToken, authorizeRole } from '../middleware/auth';

const router = Router();
router.get('/', authenticateToken, authorizeRole(['ADMIN', 'MANAGER']), LowStockAlertController.list);
router.post('/evaluate-all', authenticateToken, authorizeRole(['ADMIN', 'MANAGER']), LowStockAlertController.evaluateAll);

export { router as lowStockAlertRoutes };
