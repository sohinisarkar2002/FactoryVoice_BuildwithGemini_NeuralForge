import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { authenticateToken, authorizeRole } from '../middleware/auth';
import { AiController } from '../controllers/AiController';

export const aiRoutes = Router();

// Model calls cost money and time: keep a much tighter limit than the general API.
aiRoutes.use(rateLimit({ windowMs: 60 * 1000, max: 30, standardHeaders: 'draft-8', legacyHeaders: false, message: { message: 'Too many AI requests. Please wait a minute.' } }));
aiRoutes.use(authenticateToken);

aiRoutes.get('/status', authorizeRole(['ADMIN', 'MANAGER']), AiController.status);

// Manager (and Admin): advisory suggestions only. Decisions still use the existing endpoints.
aiRoutes.post('/incidents/:id/triage', authorizeRole(['ADMIN', 'MANAGER']), AiController.incidentTriage);
aiRoutes.post('/cycle-counts/:id/advice', authorizeRole(['ADMIN', 'MANAGER']), AiController.cycleCountAdvice);
aiRoutes.post('/rma/:id/advice', authorizeRole(['ADMIN', 'MANAGER']), AiController.rmaAdvice);

// Role insights. All advisory and read-only.
aiRoutes.get('/handover', authorizeRole(['ADMIN', 'MANAGER']), AiController.handover);
aiRoutes.get('/items/:id/forecast-insight', authorizeRole(['ADMIN', 'MANAGER']), AiController.forecastInsight);
aiRoutes.get('/my-nudges', authorizeRole(['VIEWER']), AiController.myNudges);
aiRoutes.get('/digest', authorizeRole(['ADMIN', 'MANAGER', 'VIEWER']), AiController.digest);

// Admin only.
aiRoutes.get('/suppliers/insights', authorizeRole(['ADMIN']), AiController.supplierInsights);
aiRoutes.get('/purchase-orders/suggestions', authorizeRole(['ADMIN']), AiController.purchaseOrderSuggestions);
aiRoutes.post('/quarantine/:id/fix', authorizeRole(['ADMIN']), AiController.quarantineFix);
aiRoutes.post('/quarantine/:id/apply', authorizeRole(['ADMIN']), AiController.applyQuarantineFix);
aiRoutes.post('/ask', authorizeRole(['ADMIN']), AiController.ask);

// Manager and Admin: proxy to the deployed read-only ADK agent (the agent's AIMS identity is a Manager service account).
aiRoutes.post('/enterprise-agent', authorizeRole(['ADMIN', 'MANAGER']), AiController.enterpriseAgent);
