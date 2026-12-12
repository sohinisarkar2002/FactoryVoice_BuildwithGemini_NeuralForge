import { Router } from 'express';
import { ItemController } from '../controllers/ItemController';
import { ForecastController } from '../controllers/ForecastController';
import { authenticateToken, authorizeRole } from '../middleware/auth';

const router = Router();

// GET /api/items - Accessible by ANY authenticated user (Admin, Manager, Viewer)
router.get('/', authenticateToken, ItemController.getAll);
router.get('/export.csv', authenticateToken, ItemController.exportCsv);
router.get('/voice-lookup', authenticateToken, authorizeRole(['VIEWER', 'MANAGER']), ItemController.voiceLookup);
router.get('/lookup', authenticateToken, ItemController.lookup);
// GET /api/items/categories - distinct category list for filter dropdowns
router.get('/categories', authenticateToken, ItemController.getCategories);

// POST /api/items - Strictly locked down to ADMIN and MANAGER roles
router.post('/', authenticateToken, authorizeRole(['ADMIN', 'MANAGER']), ItemController.create);
// PUT /api/items/:id - Update an existing item (ADMIN and MANAGER only)
router.put('/:id', authenticateToken, authorizeRole(['ADMIN', 'MANAGER']), ItemController.update);
// DELETE /api/items/:id - Delete an item (ADMIN only)
router.delete('/:id', authenticateToken, authorizeRole(['ADMIN']), ItemController.delete);
// GET /api/items/:id/forecast - Demand forecast (ADMIN and MANAGER only)
router.get('/:id/forecast', authenticateToken, authorizeRole(['ADMIN', 'MANAGER']), ForecastController.getForecast);

export { router as itemRoutes };
