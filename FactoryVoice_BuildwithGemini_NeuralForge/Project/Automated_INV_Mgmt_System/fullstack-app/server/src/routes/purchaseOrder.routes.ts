import { Router } from 'express';
import { PurchaseOrderController } from '../controllers/PurchaseOrderController';
import { authenticateToken, authorizeRole } from '../middleware/auth';

const router = Router();
router.use(authenticateToken);
router.get('/', authorizeRole(['ADMIN', 'MANAGER']), PurchaseOrderController.list);
router.post('/', authorizeRole(['ADMIN', 'MANAGER']), PurchaseOrderController.create);
router.patch('/:id', authorizeRole(['ADMIN', 'MANAGER']), PurchaseOrderController.patch);

export { router as purchaseOrderRoutes };
