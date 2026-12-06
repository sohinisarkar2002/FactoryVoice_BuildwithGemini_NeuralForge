import { Router } from 'express';
import { AppDataSource } from '../config/data-source';

const router = Router();
router.get('/live', (_req, res) => res.json({ status: 'ok', service: 'aims-api', timestamp: new Date().toISOString() }));
router.get('/ready', (_req, res) => {
  const ready = AppDataSource.isInitialized;
  return res.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'not_ready', database: ready ? 'connected' : 'disconnected', timestamp: new Date().toISOString() });
});

export { router as healthRoutes };
