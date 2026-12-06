import { Router } from 'express';
import { StockMovementController } from '../controllers/StockMovementController';
import { authenticateToken, authorizeRole } from '../middleware/auth';

const router = Router();

// GET /api/movements - Audit trail visible to everyone
router.get('/', authenticateToken, StockMovementController.getAll);

// POST /api/movements - Only Admins and Managers can move stock
router.post('/', authenticateToken, authorizeRole(['ADMIN', 'MANAGER']), StockMovementController.recordMovement);

export { router as stockMovementRoutes };