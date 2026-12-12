import { Router } from 'express';
import { OrderController } from '../controllers/OrderController';
import { authenticateToken, authorizeRole } from '../middleware/auth';
import { QuarantineController } from '../controllers/QuarantineController';

const router = Router();
router.use(authenticateToken);
router.get('/incoming', authorizeRole(['ADMIN']), OrderController.syncIncoming);
router.get('/quarantine', authorizeRole(['ADMIN']), QuarantineController.list);
router.post('/quarantine/:id/retry', authorizeRole(['ADMIN']), QuarantineController.retry);
router.delete('/quarantine/:id', authorizeRole(['ADMIN']), QuarantineController.dismiss);
router.post('/:id/approve', authorizeRole(['ADMIN']), OrderController.approve);
router.post('/:id/reject', authorizeRole(['ADMIN']), OrderController.reject);
// Pipeline status: tells Manager and Viewer how many orders are held at higher tiers
// (Manager sees AWAITING_ADMIN count; Viewer sees AWAITING_ADMIN + AWAITING_MANAGER counts).
router.get('/pipeline-status', authorizeRole(['MANAGER', 'VIEWER']), OrderController.pipelineStatus);
router.get('/manager-queue', authorizeRole(['MANAGER']), OrderController.managerQueue);
router.post('/:id/release', authorizeRole(['MANAGER']), OrderController.release);
router.get('/pick-tasks', authorizeRole(['VIEWER']), OrderController.viewerTasks);
router.post('/pick-tasks/:id/claim', authorizeRole(['VIEWER']), OrderController.claimTask);
router.patch('/pick-tasks/:id', authorizeRole(['VIEWER']), OrderController.updateTask);
router.get('/incidents', authorizeRole(['ADMIN', 'MANAGER', 'VIEWER']), OrderController.listIncidents);
router.get('/incidents/mine', authorizeRole(['VIEWER']), OrderController.listMyIncidents);
router.get('/incidents/open', authorizeRole(['ADMIN', 'MANAGER', 'VIEWER']), OrderController.listOpenIncidents);
router.post('/incidents', authorizeRole(['VIEWER']), OrderController.createIncident);
router.patch('/incidents/:id/resolve', authorizeRole(['ADMIN', 'MANAGER']), OrderController.resolveIncident);
router.patch('/incidents/:id/review-resolution', authorizeRole(['VIEWER']), OrderController.reviewIncidentResolution);
router.get('/machines', authorizeRole(['ADMIN', 'MANAGER']), OrderController.listMachines);
router.post('/machines', authorizeRole(['ADMIN', 'MANAGER']), OrderController.createMachine);
router.get('/machines/:machineCode', authorizeRole(['ADMIN', 'MANAGER', 'VIEWER']), OrderController.lookupMachine);


export { router as orderRoutes };
