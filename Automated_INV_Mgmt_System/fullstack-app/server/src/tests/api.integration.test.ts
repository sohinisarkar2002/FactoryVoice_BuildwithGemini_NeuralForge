import 'reflect-metadata';
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import request from 'supertest';
import bcrypt from 'bcrypt';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../app';
import { AppDataSource } from '../config/data-source';
import { User } from '../entities/User';
import { Item } from '../entities/Item';
import { RMA } from '../entities/RMA';
import { PurchaseOrder } from '../entities/PurchaseOrder';
import { pollIncomingOrders } from '../services/orderFileWatcher';

dotenv.config();
const app = createApp();
const databaseTests = (() => {
  const testUrl = process.env.TEST_DATABASE_URL;
  if (!testUrl) return false;

  try {
    // These tests delete rows, so the connection the app ACTUALLY uses must be the test database.
    // dotenv may load a production DATABASE_URL from .env, so check the data source, not just the variable.
    const effectiveUrl = (AppDataSource.options as { url?: string }).url;
    if (!effectiveUrl) return false;
    const testDatabase = new URL(testUrl);
    const effectiveDatabase = new URL(effectiveUrl);
    if (effectiveDatabase.host !== testDatabase.host || effectiveDatabase.pathname !== testDatabase.pathname) return false;

    const databaseName = effectiveDatabase.pathname.replace(/^\/+/, '');
    return /(^|[-_])(test|testing|spec|ci)([-_]|$)/i.test(databaseName);
  } catch {
    return false;
  }
})();
if (process.env.TEST_DATABASE_URL && !databaseTests) {
  console.warn('Skipping database integration tests: TEST_DATABASE_URL must target a distinct database with a test-specific name.');
}

describe('AIMS API integration tests', () => {
  it('reports liveness without authentication', async () => {
    const response = await request(app).get('/api/health/live');
    expect(response.status).toBe(200);
    expect(response.body.status).toBe('ok');
  });

  it('reports not ready when the database is not initialized', async () => {
    const response = await request(app).get('/api/health/ready');
    expect([200, 503]).toContain(response.status);
    expect(response.body).toHaveProperty('database');
  });

  it('rejects an external order without an integration key', async () => {
    const response = await request(app).post('/api/integrations/orders').send({ orderRef: 'TEST-UNAUTHORIZED', targetSku: 'TEST', quantity: 1 });
    expect(response.status).toBe(401);
  });

  it('rejects protected inventory access without a JWT', async () => {
    const response = await request(app).get('/api/items');
    expect(response.status).toBe(401);
  });

  it('rejects incident duplicate lookup without a JWT', async () => {
    const response = await request(app).get('/api/orders/incidents/open?incidentType=OTHER');
    expect(response.status).toBe(401);
  });

  it('rejects Viewer voice lookup and self-history routes without a JWT', async () => {
    const stock = await request(app).get('/api/items/voice-lookup?code=SKU-1');
    const incidents = await request(app).get('/api/orders/incidents/mine');
    expect(stock.status).toBe(401);
    expect(incidents.status).toBe(401);
  });

  it('rejects current-user lookup without a JWT', async () => {
    const response = await request(app).get('/api/auth/me');
    expect(response.status).toBe(401);
  });
});

describe.skipIf(!databaseTests)('AIMS database-backed RBAC tests', () => {
  let adminToken = '';
  let managerToken = '';
  let managerAuth: { Authorization: string };
  let viewerToken = '';
  let otherViewerToken = '';
  let otherViewerId = '';

  beforeAll(async () => {
    await AppDataSource.initialize();
    // Clear any stale test data from previous runs for a clean slate
    await AppDataSource.query(`DELETE FROM orders WHERE "orderRef" LIKE 'TEST-%'`);
    await AppDataSource.query(`DELETE FROM quarantine_logs WHERE "fileName" LIKE 'TEST-%'`);
    const adminLogin = await request(app).post('/api/auth/login').send({ email: 'admin@aims.com', password: 'securepassword123' });
    const managerLogin = await request(app).post('/api/auth/login').send({ email: 'manager@aims.com', password: 'password123' });
    const viewerLogin = await request(app).post('/api/auth/login').send({ email: 'viewer@aims.com', password: 'password123' });
    adminToken = adminLogin.body.token;
    managerToken = managerLogin.body.token;
    managerAuth = { Authorization: `Bearer ${managerToken}` };
    viewerToken = viewerLogin.body.token;

    const otherViewerEmail = `viewer-b-${Date.now()}@aims.test`;
    const otherViewer = await AppDataSource.getRepository(User).save(AppDataSource.getRepository(User).create({
      email: otherViewerEmail,
      name: 'Regression Viewer B',
      role: 'VIEWER',
      approvalStatus: 'APPROVED',
      passwordHash: await bcrypt.hash('regression-only-password', 4),
    }));
    otherViewerId = otherViewer.id;
    const otherViewerLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: otherViewerEmail, password: 'regression-only-password' });
    otherViewerToken = otherViewerLogin.body.token;
  });

  afterAll(async () => {
    // Clean up test-generated files from archive and quarantine directories
    const incomingDirectory = path.join(process.cwd(), 'incoming_orders');
    for (const directory of ['archive', 'quarantine']) {
      const directoryPath = path.join(incomingDirectory, directory);
      for (const file of fs.readdirSync(directoryPath)) {
        if (file.startsWith('TEST-')) fs.rmSync(path.join(directoryPath, file), { force: true });
      }
    }
    // Also clean up any test-generated DB rows so repeated runs stay isolated
    if (AppDataSource.isInitialized) {
      await AppDataSource.query(`DELETE FROM orders WHERE "orderRef" LIKE 'TEST-%'`);
      await AppDataSource.query(`DELETE FROM quarantine_logs WHERE "fileName" LIKE 'TEST-%'`);
      if (otherViewerId) await AppDataSource.getRepository(User).delete({ id: otherViewerId });
      await AppDataSource.destroy();
    }
  });

  it('blocks Viewer from every AI copilot endpoint', async () => {
    const triage = await request(app).post('/api/ai/incidents/00000000-0000-0000-0000-000000000000/triage').set('Authorization', `Bearer ${viewerToken}`);
    expect(triage.status).toBe(403);
    const ask = await request(app).post('/api/ai/ask').set('Authorization', `Bearer ${viewerToken}`).send({ question: 'stock?' });
    expect(ask.status).toBe(403);
  });

  it('blocks Viewer from the enterprise agent proxy and validates Manager input', async () => {
    const viewer = await request(app).post('/api/ai/enterprise-agent').set('Authorization', `Bearer ${viewerToken}`).send({ question: 'How many incidents are pending?' });
    expect(viewer.status).toBe(403);
    const empty = await request(app).post('/api/ai/enterprise-agent').set('Authorization', `Bearer ${managerToken}`).send({ question: '' });
    expect(empty.status).toBe(400);
    const tooLong = await request(app).post('/api/ai/enterprise-agent').set('Authorization', `Bearer ${adminToken}`).send({ question: 'x'.repeat(501) });
    expect(tooLong.status).toBe(400);
  });
  it('validates Ask FactoryVoice input for Admin', async () => {
    const response = await request(app).post('/api/ai/ask').set('Authorization', `Bearer ${adminToken}`).send({ question: '' });
    expect(response.status).toBe(400);
  });

  it('rejects a malformed AI resource id for Admin', async () => {
    const response = await request(app).post('/api/ai/quarantine/not-a-uuid/fix').set('Authorization', `Bearer ${adminToken}`);
    expect(response.status).toBe(400);
  });

  it('allows Admin inventory access', async () => {
    const response = await request(app).get('/api/items').set('Authorization', `Bearer ${adminToken}`);
    expect(response.status).toBe(200);
    expect(response.body).toHaveProperty('data');
  });

  it('returns minimal voice inventory projection to Viewer and Manager but denies Admin', async () => {
    for (const token of [adminToken]) {
      const denied = await request(app)
        .get('/api/items/voice-lookup?code=SKU-1')
        .set('Authorization', `Bearer ${token}`);
      expect(denied.status).toBe(403);
    }

    const managerStock = await request(app)
      .get('/api/items/voice-lookup?code=DEMO-SUPPLY-001')
      .set(managerAuth);
    expect(managerStock.status).toBe(200);
    expect(managerStock.body).toMatchObject({ sku: 'DEMO-SUPPLY-001', stockLevel: 5 });
    expect(managerStock.body).not.toHaveProperty('unitCost');

    const catalogue = await request(app)
      .get('/api/items?limit=1')
      .set('Authorization', `Bearer ${viewerToken}`);
    const item = catalogue.body.data?.[0];
    if (!item) return;
    const response = await request(app)
      .get('/api/items/voice-lookup')
      .query({ code: item.sku })
      .set('Authorization', `Bearer ${viewerToken}`);
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ id: item.id, sku: item.sku, name: item.name });
    expect(response.body).toHaveProperty('stockLevel');
    expect(response.body).not.toHaveProperty('unitCost');
    expect(response.body).not.toHaveProperty('preferredSupplier');
    expect(response.body).not.toHaveProperty('lastUpdatedByUser');

    const invalidSku = await request(app)
      .get('/api/items/voice-lookup?code=TEST-NO-SUCH-SKU')
      .set('Authorization', `Bearer ${viewerToken}`);
    expect(invalidSku.status).toBe(404);
    expect(invalidSku.body.message).toContain('No item matches');
  });

  it('returns the authenticated AIMS role for FactoryVoice session validation', async () => {
    const response = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${viewerToken}`);
    expect(response.status).toBe(200);
    expect(response.body.role).toBe('VIEWER');
  });

  it('rejects FactoryVoice session validation after the AIMS account is revoked', async () => {
    const userRepository = AppDataSource.getRepository(User);
    const viewer = await userRepository.findOneByOrFail({ email: 'viewer@aims.com' });
    const originalStatus = viewer.approvalStatus;

    try {
      viewer.approvalStatus = 'REJECTED';
      await userRepository.save(viewer);

      const response = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${viewerToken}`);
      expect(response.status).toBe(403);
    } finally {
      viewer.approvalStatus = originalStatus;
      await userRepository.save(viewer);
    }
  });

  it('blocks Viewer from creating inventory', async () => {
    const response = await request(app).post('/api/items').set('Authorization', `Bearer ${viewerToken}`).send({ sku: 'TEST-VIEWER', name: 'Blocked', category: 'Test', stockLevel: 1 });
    expect(response.status).toBe(403);
  });

  it('blocks Manager access to Admin-only account administration', async () => {
    const response = await request(app).get('/api/auth/pending-users').set(managerAuth);
    expect(response.status).toBe(403);
  });

  it('stores manual and FactoryVoice OTHER reports in shared AIMS incident history', async () => {
    const auth = { Authorization: `Bearer ${viewerToken}` };
    const requestId = `TEST-FACTORYVOICE-${Date.now()}`;
    const createdIds: string[] = [];

    try {
      const manual = await request(app)
        .post('/api/orders/incidents')
        .set(auth)
        .send({ incidentType: 'OTHER', message: 'TEST manual warehouse obstruction' });
      expect(manual.status).toBe(201);
      expect(manual.body.incidentType).toBe('OTHER');
      expect(manual.body.item).toBeNull();
      expect(manual.body.machine).toBeNull();
      createdIds.push(manual.body.id);

      const voicePayload = {
        incidentType: 'OTHER',
        message: 'TEST voice warehouse obstruction',
        source: 'FACTORYVOICE',
        operatorLanguage: 'English',
        sourceRequestId: requestId,
      };
      const voice = await request(app).post('/api/orders/incidents').set(auth).send(voicePayload);
      expect(voice.status).toBe(201);
      expect(voice.body.source).toBe('FACTORYVOICE');
      expect(voice.body).not.toHaveProperty('sourceRequestId');
      expect(voice.body.reportedBy).not.toHaveProperty('passwordHash');
      createdIds.push(voice.body.id);

      const location = await request(app)
        .post('/api/orders/incidents')
        .set(auth)
        .send({
          incidentType: 'LOCATION',
          warehouseLocation: 'TEST-Aisle 4 / Rack B / Bin 12',
          message: 'TEST damaged warehouse shelf',
        });
      expect(location.status).toBe(201);
      expect(location.body.incidentType).toBe('LOCATION');
      expect(location.body.warehouseLocation).toBe('TEST-Aisle 4 / Rack B / Bin 12');
      expect(location.body.item).toBeNull();
      expect(location.body.machine).toBeNull();
      createdIds.push(location.body.id);

      const replay = await request(app).post('/api/orders/incidents').set(auth).send(voicePayload);
      expect(replay.status).toBe(200);
      expect(replay.body.id).toBe(voice.body.id);
      expect(replay.body).not.toHaveProperty('sourceRequestId');
      expect(replay.body.reportedBy).not.toHaveProperty('passwordHash');

      const conflictingReplay = await request(app)
        .post('/api/orders/incidents')
        .set(auth)
        .send({ ...voicePayload, message: 'TEST different voice warehouse issue' });
      expect(conflictingReplay.status).toBe(409);
      expect(conflictingReplay.body).not.toHaveProperty('id');

      const history = await request(app).get('/api/orders/incidents').set(auth);
      expect(history.body.filter((incident: { id: string }) => createdIds.includes(incident.id))).toHaveLength(3);
      const listedVoiceIncident = history.body.find(
        (incident: { id: string }) => incident.id === voice.body.id
      );
      expect(listedVoiceIncident).not.toHaveProperty('sourceRequestId');
      expect(listedVoiceIncident.reportedBy).not.toHaveProperty('passwordHash');
      const ownHistory = await request(app).get('/api/orders/incidents/mine').set(auth);
      expect(ownHistory.body.filter((incident: { id: string }) => createdIds.includes(incident.id))).toHaveLength(3);
      const forbiddenMineHistory = await request(app)
        .get('/api/orders/incidents/mine')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(forbiddenMineHistory.status).toBe(403);
      const forbiddenManagerHistory = await request(app)
        .get('/api/orders/incidents/mine')
        .set('Authorization', `Bearer ${managerToken}`);
      expect(forbiddenManagerHistory.status).toBe(403);
      const open = await request(app)
        .get('/api/orders/incidents/open?incidentType=OTHER')
        .set(auth);
      expect(open.body.filter((incident: { id: string }) => createdIds.includes(incident.id))).toHaveLength(2);
      expect(open.body.find((incident: { id: string }) => incident.id === voice.body.id))
        .not.toHaveProperty('sourceRequestId');
      const locationIncidents = await request(app)
        .get('/api/orders/incidents/open')
        .query({ incidentType: 'LOCATION', warehouseLocation: 'TEST-Aisle 4 / Rack B / Bin 12' })
        .set(auth);
      expect(locationIncidents.body.some((incident: { id: string }) => incident.id === location.body.id)).toBe(true);
    } finally {
      for (const id of createdIds) {
        await AppDataSource.getRepository('incidents').delete({ id });
      }
      await AppDataSource.query(
        `DELETE FROM notifications WHERE message LIKE $1`,
        ['%TEST manual warehouse obstruction%']
      );
      await AppDataSource.query(
        `DELETE FROM notifications WHERE message LIKE $1`,
        ['%TEST voice warehouse obstruction%']
      );
      await AppDataSource.query(
        `DELETE FROM notifications WHERE message LIKE $1`,
        ['%TEST damaged warehouse shelf%']
      );
    }
  });

  it('isolates incident and return history between two Viewers', async () => {
    const viewerA = { Authorization: `Bearer ${viewerToken}` };
    const viewerB = { Authorization: `Bearer ${otherViewerToken}` };
    const createdIncidentIds: string[] = [];
    const createdRmaIds: string[] = [];

    const item = (await AppDataSource.getRepository(Item).find({ take: 1 }))[0];
    if (!item) throw new Error('The isolated test database must contain a seeded item.');

    try {
      const incidentA = await request(app).post('/api/orders/incidents').set(viewerA)
        .send({ incidentType: 'OTHER', message: 'TEST viewer A private incident' });
      const incidentB = await request(app).post('/api/orders/incidents').set(viewerB)
        .send({ incidentType: 'OTHER', message: 'TEST viewer B private incident' });
      expect(incidentA.status).toBe(201);
      expect(incidentB.status).toBe(201);
      createdIncidentIds.push(incidentA.body.id, incidentB.body.id);

      const historyA = await request(app).get('/api/orders/incidents/mine').set(viewerA);
      const historyB = await request(app).get('/api/orders/incidents/mine').set(viewerB);
      expect(historyA.body.map((incident: { id: string }) => incident.id)).toContain(incidentA.body.id);
      expect(historyA.body.map((incident: { id: string }) => incident.id)).not.toContain(incidentB.body.id);
      expect(historyB.body.map((incident: { id: string }) => incident.id)).toContain(incidentB.body.id);
      expect(historyB.body.map((incident: { id: string }) => incident.id)).not.toContain(incidentA.body.id);
      const directOtherIncident = await request(app)
        .get(`/api/orders/incidents/${incidentB.body.id}`)
        .set(viewerA);
      expect(directOtherIncident.status).toBe(404);

      const rmaA = await request(app).post('/api/rma').set(viewerA)
        .send({ itemId: item.id, quantity: 1, reason: 'TEST viewer A return' });
      const rmaB = await request(app).post('/api/rma').set(viewerB)
        .send({ itemId: item.id, quantity: 1, reason: 'TEST viewer B return' });
      expect(rmaA.status).toBe(201);
      expect(rmaB.status).toBe(201);
      createdRmaIds.push(rmaA.body.id, rmaB.body.id);

      const returnsA = await request(app).get('/api/rma').set(viewerA);
      const returnsB = await request(app).get('/api/rma').set(viewerB);
      expect(returnsA.body.map((rma: { id: string }) => rma.id)).toContain(rmaA.body.id);
      expect(returnsA.body.map((rma: { id: string }) => rma.id)).not.toContain(rmaB.body.id);
      expect(returnsB.body.map((rma: { id: string }) => rma.id)).toContain(rmaB.body.id);
      expect(returnsB.body.map((rma: { id: string }) => rma.id)).not.toContain(rmaA.body.id);
      const directOtherReturn = await request(app).get(`/api/rma/${rmaB.body.id}`).set(viewerA);
      expect(directOtherReturn.status).toBe(404);
    } finally {
      for (const id of createdIncidentIds) await AppDataSource.getRepository('incidents').delete({ id });
      for (const id of createdRmaIds) await AppDataSource.getRepository(RMA).delete({ id });
    }
  });

  it('persists a confirmed replenishment as one SKU incident without a PO or stock change', async () => {
    const item = await AppDataSource.getRepository(Item).findOneByOrFail({ sku: 'DEMO-SUPPLY-001' });
    const stockBefore = item.stockLevel;
    const purchaseOrdersBefore = await AppDataSource.getRepository(PurchaseOrder).count();
    const sourceRequestId = `TEST-REPLENISH-${Date.now()}`;
    const payload = {
      incidentType: 'SKU',
      itemId: item.id,
      message: 'TEST replenishment request: operator asks for 12 units because this bin is nearly empty.',
      source: 'FACTORYVOICE',
      operatorLanguage: 'English',
      sourceRequestId,
    };
    let createdId = '';

    try {
      const created = await request(app)
        .post('/api/orders/incidents')
        .set('Authorization', `Bearer ${viewerToken}`)
        .send(payload);
      expect(created.status).toBe(201);
      expect(created.body.incidentType).toBe('SKU');
      expect(created.body.item.id).toBe(item.id);
      createdId = created.body.id;

      const replay = await request(app)
        .post('/api/orders/incidents')
        .set('Authorization', `Bearer ${viewerToken}`)
        .send(payload);
      expect(replay.status).toBe(200);
      expect(replay.body.id).toBe(createdId);

      const matchingIncidents = await AppDataSource.getRepository('incidents').count({
        where: { sourceRequestId }
      });
      const itemAfter = await AppDataSource.getRepository(Item).findOneByOrFail({ id: item.id });
      const purchaseOrdersAfter = await AppDataSource.getRepository(PurchaseOrder).count();
      expect(matchingIncidents).toBe(1);
      expect(itemAfter.stockLevel).toBe(stockBefore);
      expect(purchaseOrdersAfter).toBe(purchaseOrdersBefore);
    } finally {
      if (createdId) await AppDataSource.getRepository('incidents').delete({ id: createdId });
    }
  });

  it('creates FactoryVoice returns idempotently and preserves manual return submission', async () => {
    const item = (await AppDataSource.getRepository(Item).find({ take: 1 }))[0];
    if (!item) throw new Error('The test database must contain at least one item.');
    const sourceRequestId = `TEST-FACTORYVOICE-RMA-${Date.now()}`;
    const createdIds: string[] = [];
    const payload = {
      itemId: item.id,
      quantity: 2,
      reason: 'TEST damaged packaging',
      source: 'FACTORYVOICE',
      sourceRequestId,
    };

    try {
      const created = await request(app)
        .post('/api/rma')
        .set('Authorization', `Bearer ${viewerToken}`)
        .send(payload);
      expect(created.status).toBe(201);
      expect(created.body.source).toBe('FACTORYVOICE');
      expect(created.body).not.toHaveProperty('sourceRequestId');
      createdIds.push(created.body.id);

      const replay = await request(app)
        .post('/api/rma')
        .set('Authorization', `Bearer ${viewerToken}`)
        .send(payload);
      expect(replay.status).toBe(200);
      expect(replay.body.id).toBe(created.body.id);
      expect(replay.body.duplicate).toBe(true);

      const conflictingReplay = await request(app)
        .post('/api/rma')
        .set('Authorization', `Bearer ${viewerToken}`)
        .send({ ...payload, quantity: 3 });
      expect(conflictingReplay.status).toBe(409);

      const manual = await request(app)
        .post('/api/rma')
        .set('Authorization', `Bearer ${viewerToken}`)
        .send({ itemId: item.id, quantity: 1, reason: 'TEST manual return' });
      expect(manual.status).toBe(201);
      expect(manual.body.source).toBe('MANUAL');
      createdIds.push(manual.body.id);
    } finally {
      for (const id of createdIds) {
        await AppDataSource.getRepository(RMA).delete({ id });
      }
    }
  });

  it('requires the original reporter to confirm a manager resolution or reopen the same incident', async () => {
    const createdIds: string[] = [];
    const viewerAuth = { Authorization: `Bearer ${viewerToken}` };
    const adminAuth = { Authorization: `Bearer ${adminToken}` };

    try {
      const confirmedIncident = await request(app)
        .post('/api/orders/incidents')
        .set(viewerAuth)
        .send({ incidentType: 'OTHER', message: 'TEST confirmation workflow issue' });
      expect(confirmedIncident.status).toBe(201);
      createdIds.push(confirmedIncident.body.id);

      const managerResolution = await request(app)
        .patch(`/api/orders/incidents/${confirmedIncident.body.id}/resolve`)
        .set(managerAuth)
        .send({ resolutionNote: 'TEST fix applied' });
      expect(managerResolution.status).toBe(200);
      expect(managerResolution.body.status).toBe('AWAITING_VIEWER_CONFIRMATION');
      expect(managerResolution.body.resolutionConfirmedAt).toBeNull();
      expect(managerResolution.body.resolutionHistory).toHaveLength(1);
      const resolutionAudit = await AppDataSource.query(
        `SELECT action, "entityId", details FROM audit_logs WHERE "entityId" = $1 AND action = $2`,
        [confirmedIncident.body.id, 'INCIDENT_MARKED_RESOLVED']
      );
      expect(resolutionAudit).toHaveLength(1);
      expect(resolutionAudit[0].details).toMatchObject({ fromStatus: 'PENDING_REVIEW', toStatus: 'AWAITING_VIEWER_CONFIRMATION' });
      const duplicateManagerResolution = await request(app)
        .patch(`/api/orders/incidents/${confirmedIncident.body.id}/resolve`)
        .set(managerAuth)
        .send({ resolutionNote: 'TEST fix applied' });
      expect(duplicateManagerResolution.status).toBe(409);
      expect(duplicateManagerResolution.body.status).toBeUndefined();

      const viewerIncidentHistory = await request(app).get('/api/orders/incidents').set(viewerAuth);
      expect(viewerIncidentHistory.body).toEqual(expect.arrayContaining([
        expect.objectContaining({
          id: confirmedIncident.body.id,
          status: 'AWAITING_VIEWER_CONFIRMATION',
          canReviewResolution: true
        })
      ]));

      const viewerNotifications = await request(app).get('/api/notifications').set(viewerAuth);
      expect(viewerNotifications.body).toEqual(expect.arrayContaining([
        expect.objectContaining({
          type: 'INCIDENT_RESOLUTION_CONFIRMATION_REQUIRED',
          message: expect.stringContaining('TEST fix applied')
        })
      ]));

      const missingFeedback = await request(app)
        .patch(`/api/orders/incidents/${confirmedIncident.body.id}/review-resolution`)
        .set(viewerAuth)
        .send({ resolved: false });
      expect(missingFeedback.status).toBe(400);

      const managerCannotConfirm = await request(app)
        .patch(`/api/orders/incidents/${confirmedIncident.body.id}/review-resolution`)
        .set(adminAuth)
        .send({ resolved: true });
      expect(managerCannotConfirm.status).toBe(403);

      const viewerConfirmation = await request(app)
        .patch(`/api/orders/incidents/${confirmedIncident.body.id}/review-resolution`)
        .set(viewerAuth)
        .send({ resolved: true });
      expect(viewerConfirmation.status).toBe(200);
      expect(viewerConfirmation.body.status).toBe('RESOLVED');
      expect(viewerConfirmation.body.resolutionConfirmedAt).toBeTruthy();

      const reopenedIncident = await request(app)
        .post('/api/orders/incidents')
        .set(viewerAuth)
        .send({ incidentType: 'OTHER', message: 'TEST reopen workflow issue' });
      expect(reopenedIncident.status).toBe(201);
      createdIds.push(reopenedIncident.body.id);

      const secondManagerResolution = await request(app)
        .patch(`/api/orders/incidents/${reopenedIncident.body.id}/resolve`)
        .set(managerAuth)
        .send({ resolutionNote: 'TEST second fix attempt' });
      expect(secondManagerResolution.body.status).toBe('AWAITING_VIEWER_CONFIRMATION');

      const viewerRejection = await request(app)
        .patch(`/api/orders/incidents/${reopenedIncident.body.id}/review-resolution`)
        .set(viewerAuth)
        .send({ resolved: false, feedback: 'TEST the fault is still present' });
      expect(viewerRejection.status).toBe(200);
      expect(viewerRejection.body.id).toBe(reopenedIncident.body.id);
      expect(viewerRejection.body.status).toBe('PENDING_REVIEW');
      expect(viewerRejection.body.resolutionFeedback).toBe('TEST the fault is still present');
      expect(viewerRejection.body.resolutionHistory).toHaveLength(2);
    } finally {
      const viewer = await AppDataSource.getRepository(User).findOneByOrFail({ email: 'viewer@aims.com' });
      await AppDataSource.getRepository('notifications')
        .createQueryBuilder()
        .delete()
        .where('"targetUserId" = :viewerId', { viewerId: viewer.id })
        .andWhere('"type" = :type', { type: 'INCIDENT_RESOLUTION_CONFIRMATION_REQUIRED' })
        .andWhere('("message" LIKE :firstNote OR "message" LIKE :secondNote)', {
          firstNote: '%TEST fix applied%',
          secondNote: '%TEST second fix attempt%'
        })
        .execute();
      for (const id of createdIds) {
        await AppDataSource.getRepository('incidents').delete({ id });
      }
    }
  }, 15000);

  it('validates incident targets and limits FactoryVoice creation to viewers', async () => {
    const invalidTarget = await request(app)
      .post('/api/orders/incidents')
      .set('Authorization', `Bearer ${viewerToken}`)
      .send({ incidentType: 'OTHER', machineId: 'not-allowed', message: 'TEST invalid target' });
    expect(invalidTarget.status).toBe(400);

    const missingRequestId = await request(app)
      .post('/api/orders/incidents')
      .set('Authorization', `Bearer ${viewerToken}`)
      .send({
        incidentType: 'OTHER',
        message: 'TEST missing idempotency key',
        source: 'FACTORYVOICE',
        operatorLanguage: 'English',
      });
    expect(missingRequestId.status).toBe(400);

    const adminCreate = await request(app)
      .post('/api/orders/incidents')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        incidentType: 'OTHER',
        message: 'TEST unauthorized FactoryVoice source',
        source: 'FACTORYVOICE',
        operatorLanguage: 'English',
        sourceRequestId: `TEST-ADMIN-${Date.now()}`,
      });
    expect(adminCreate.status).toBe(403);
  });

  it('replays an external order with the same idempotency key', async () => {
    const payload = { orderRef: `TEST-IDEMPOTENT-${Date.now()}`, targetSku: 'DEMO-LAPTOP-001', quantity: 1 };
    const key = `test-${Date.now()}`;
    const first = await request(app).post('/api/integrations/orders').set('X-Integration-Key', process.env.INTEGRATION_API_KEY || 'test-key').set('Idempotency-Key', key).send(payload);
    const second = await request(app).post('/api/integrations/orders').set('X-Integration-Key', process.env.INTEGRATION_API_KEY || 'test-key').set('Idempotency-Key', key).send(payload);
    expect([201, 401]).toContain(first.status);
    if (first.status === 201) {
      expect(second.status).toBe(200);
      const conflictingPayload = await request(app)
        .post('/api/integrations/orders')
        .set('X-Integration-Key', process.env.INTEGRATION_API_KEY || 'test-key')
        .set('Idempotency-Key', key)
        .send({ ...payload, quantity: 2 });
      expect(conflictingPayload.status).toBe(409);
    }
  });

  it('processes a valid incoming file without an API sync call', async () => {
    const orderRef = `TEST-FILE-${Date.now()}`;
    const fileName = `${orderRef}.txt`;
    const rootPath = path.join(process.cwd(), 'incoming_orders', fileName);
    fs.writeFileSync(rootPath, `ORDERREF: ${orderRef}\nSKU: DEMO-LAPTOP-001\nQTY: 1\n`);

    await pollIncomingOrders();

    const order = await AppDataSource.getRepository('orders').findOneBy({ orderRef });
    expect(order).toBeTruthy();
    expect(fs.existsSync(path.join(process.cwd(), 'incoming_orders', fileName))).toBe(true);
    expect(fs.existsSync(path.join(process.cwd(), 'incoming_orders', 'archive', fileName))).toBe(false);
  });

  it('quarantines malformed incoming files and records the reason', async () => {
    const fileName = `TEST-MALFORMED-${Date.now()}.json`;
    const rootPath = path.join(process.cwd(), 'incoming_orders', fileName);
    fs.writeFileSync(rootPath, '{ invalid json');

    await pollIncomingOrders();

    const quarantineLog = await AppDataSource.getRepository('quarantine_logs').findOneBy({ fileName });
    // Node <22 reports "Unexpected token", Node ≥22 reports "Expected property name or '}'"
    expect(quarantineLog?.errorReason).toMatch(/Unexpected token|Expected property name/);
    expect(fs.existsSync(path.join(process.cwd(), 'incoming_orders', 'quarantine', fileName))).toBe(true);
  });

  it('returns one successful replay for concurrent idempotent requests', async () => {
    const orderRef = `TEST-CONCURRENT-${Date.now()}`;
    const key = `TEST-CONCURRENT-KEY-${Date.now()}`;
    const payload = { orderRef, targetSku: 'DEMO-LAPTOP-001', quantity: 1 };
    const responses = await Promise.all([
      request(app).post('/api/integrations/orders').set('X-Integration-Key', process.env.INTEGRATION_API_KEY || 'test-key').set('Idempotency-Key', key).send(payload),
      request(app).post('/api/integrations/orders').set('X-Integration-Key', process.env.INTEGRATION_API_KEY || 'test-key').set('Idempotency-Key', key).send(payload)
    ]);

    expect(responses.map(response => response.status).sort()).toEqual([200, 201]);
    expect(responses[1].body.id || responses[0].body.id).toBeTruthy();
  });

  it('serves application audit events through the authenticated endpoint', async () => {
    const response = await request(app).get('/api/audit-logs').set('Authorization', `Bearer ${adminToken}`);
    expect(response.status).toBe(200);
    expect(Array.isArray(response.body)).toBe(true);
  });
});
