import { Router } from 'express';
import { SupplierController } from '../controllers/SupplierController';
import { authenticateToken, authorizeRole } from '../middleware/auth';

const router = Router();
router.use(authenticateToken);
router.get('/', authorizeRole(['ADMIN', 'MANAGER']), SupplierController.list);
router.post('/', authorizeRole(['ADMIN']), SupplierController.create);
router.put('/:id', authorizeRole(['ADMIN']), SupplierController.update);
router.delete('/:id', authorizeRole(['ADMIN']), SupplierController.remove);

export { router as supplierRoutes };
