import express from 'express';
import path from 'path';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { authRoutes } from './routes/auth.routes';
import { itemRoutes } from './routes/item.routes';
import { locationRoutes } from './routes/location.routes';
import { stockMovementRoutes } from './routes/stockMovement.routes';
import { orderRoutes } from './routes/order.routes';
import { uploadRoutes } from './routes/upload.routes';
import { integrationRoutes } from './routes/integration.routes';
import { lowStockAlertRoutes } from './routes/lowStockAlert.routes';
import { healthRoutes } from './routes/health.routes';
import { openApiRoutes } from './routes/openapi.routes';
import { supplierRoutes } from './routes/supplier.routes';
import { purchaseOrderRoutes } from './routes/purchaseOrder.routes';
import { rmaRoutes } from './routes/rma.routes';
import { notificationRoutes } from './routes/notification.routes';
import { AuditLogController } from './controllers/AuditLogController';
import { AnalyticsController } from './controllers/AnalyticsController';
import { cycleCountRoutes } from './routes/cycleCount.routes';
import { aiRoutes } from './routes/ai.routes';
import { authenticateToken, authorizeRole } from './middleware/auth';

export function createApp() {
  const app = express();
  app.use(cors({ origin: process.env.CLIENT_ORIGIN?.split(',') || true }));
  app.use(helmet());
  app.use('/api', rateLimit({ windowMs: 15 * 60 * 1000, max: 2000, standardHeaders: 'draft-8', legacyHeaders: false }));
  app.use(express.json({ limit: '1mb' }));
  app.use('/uploads', express.static(path.resolve(process.env.UPLOAD_DIR || path.join(process.cwd(), 'uploads'))));

  app.get('/api/health', (_req, res) => res.json({ status: 'AIMS API is running safely!' }));
  app.use('/api/health', healthRoutes);
  app.use('/api', openApiRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api/items', itemRoutes);
  app.use('/api/locations', locationRoutes);
  app.use('/api/movements', stockMovementRoutes);
  app.use('/api/orders', orderRoutes);
  app.use('/api/uploads', uploadRoutes);
  app.use('/api/integrations', integrationRoutes);
  app.use('/api/low-stock-alerts', lowStockAlertRoutes);
  app.use('/api/suppliers', supplierRoutes);
  app.use('/api/purchase-orders', purchaseOrderRoutes);
  app.use('/api/rma', rmaRoutes);
  app.use('/api/notifications', notificationRoutes);
  app.use('/api/cycle-counts', cycleCountRoutes);
  app.use('/api/ai', aiRoutes);
  app.get('/api/analytics', authenticateToken, authorizeRole(['ADMIN']), AnalyticsController.summary);
  // Audit logs: restricted to ADMIN and MANAGER only
  app.get('/api/audit-logs', authenticateToken, authorizeRole(['ADMIN', 'MANAGER']), AuditLogController.list);

  app.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (error instanceof Error && error.message === 'File too large') return res.status(413).json({ message: 'Uploaded image must be 5 MB or smaller.' });
    if (error instanceof Error && error.message === 'Unexpected field') return res.status(400).json({ message: 'Upload field must be named file.' });
    return next(error);
  });

  return app;
}
