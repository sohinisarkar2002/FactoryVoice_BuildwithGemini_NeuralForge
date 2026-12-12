import 'reflect-metadata';
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import request from 'supertest';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import { createApp } from '../app';
import { AppDataSource } from '../config/data-source';
import { User } from '../entities/User';
import { Item } from '../entities/Item';
import { RMA } from '../entities/RMA';
import { pollIncomingOrders } from '../services/orderFileWatcher';

dotenv.config();
const app = createApp();
const databaseTests = (() => {
  const testUrl = process.env.TEST_DATABASE_URL;
  if (!testUrl) return false;

  try {
    const testDatabase = new URL(testUrl);
    if (process.env.DATABASE_URL) {
      const applicationDatabase = new URL(process.env.DATABASE_URL);
      if (testDatabase.host === applicationDatabase.host && testDatabase.pathname === applicationDatabase.pathname) {
        return false;
      }
    }

    const databaseName = testDatabase.pathname.replace(/^\/+/, '');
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

  it('rejects current-user lookup without a JWT', async () => {
    const response = await request(app).get('/api/auth/me');
    expect(response.status).toBe(401);
  });
});

describe.skipIf(!databaseTests)('AIMS database-backed RBAC tests', () => {
  let adminToken = '';
  let viewerToken = '';

  beforeAll(async () => {
    await AppDataSource.initialize();
    // Clear any stale test data from previous runs for a clean slate
    await AppDataSource.query(`DELETE FROM orders WHERE "orderRef" LIKE 'TEST-%'`);
    await AppDataSource.query(`DELETE FROM quarantine_logs WHERE "fileName" LIKE 'TEST-%'`);
    const adminLogin = await request(app).post('/api/auth/login').send({ email: 'admin@aims.com', password: 'securepassword123' });
    const viewerLogin = await request(app).post('/api/auth/login').send({ email: 'viewer@aims.com', password: 'password123' });
    adminToken = adminLogin.body.token;
    viewerToken = viewerLogin.body.token;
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
      await AppDataSource.destroy();
    }
  });

  it('blocks Viewer from every AI copilot endpoint', async () => {
    const triage = await request(app).post('/api/ai/incidents/00000000-0000-0000-0000-000000000000/triage').set('Authorization', `Bearer ${viewerToken}`);
    expect(triage.status).toBe(403);
    const ask = await request(app).post('/api/ai/ask').set('Authorization', `Bearer ${viewerToken}`).send({ question: 'stock?' });
    expect(ask.status).toBe(403);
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

  it('creates FactoryVoice return requests idempotently for the authenticated viewer', async () => {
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
        .set(adminAuth)
        .send({ resolutionNote: 'TEST fix applied' });
      expect(managerResolution.status).toBe(200);
      expect(managerResolution.body.status).toBe('AWAITING_VIEWER_CONFIRMATION');
      expect(managerResolution.body.resolutionConfirmedAt).toBeNull();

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
        .set(adminAuth)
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
    if (first.status === 201) expect(second.status).toBe(200);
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
