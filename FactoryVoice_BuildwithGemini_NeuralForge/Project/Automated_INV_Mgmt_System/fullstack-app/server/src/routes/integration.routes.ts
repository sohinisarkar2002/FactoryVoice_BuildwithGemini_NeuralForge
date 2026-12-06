import { Router } from 'express';
import { IntegrationOrderController } from '../controllers/IntegrationOrderController';
import { requireIntegrationKey } from '../middleware/integrationKey';

const router = Router();
router.post('/orders', requireIntegrationKey, IntegrationOrderController.create);

export { router as integrationRoutes };
