import { Response } from 'express';
import { AppDataSource } from '../config/data-source';
import { Order } from '../entities/Order';
import { PickTask, PickTaskStatus } from '../entities/PickTask';
import { Incident } from '../entities/Incident';
import { Item } from '../entities/Item';
import { User } from '../entities/User';
import { Location } from '../entities/Location';
import { StockMovement } from '../entities/StockMovement';
import { InventoryBalance } from '../entities/InventoryBalance';
import { AuthRequest } from '../middleware/auth';
import { archiveApprovedOrderFile, generateOutgoingConfirmation, pollIncomingOrders, rejectOrderFile } from '../services/orderFileWatcher';
import { evaluateLowStock } from '../services/lowStockAlertService';
import { publishRealtime } from '../services/realtime';
import { invalidateItemCache } from '../services/redisCache';
import { recordAudit } from '../services/auditLog';
import { createNotification } from '../services/notificationService';
import { Machine } from '../entities/Machine';


const orderRepository = AppDataSource.getRepository(Order);
const pickTaskRepository = AppDataSource.getRepository(PickTask);
const incidentRepository = AppDataSource.getRepository(Incident);
const itemRepository = AppDataSource.getRepository(Item);
const machineRepository = AppDataSource.getRepository(Machine);
const userRepository = AppDataSource.getRepository(User);
const locationRepository = AppDataSource.getRepository(Location);
const balanceRepository = AppDataSource.getRepository(InventoryBalance);

const presentIncident = (incident: Incident, viewerId?: string) => ({
  id: incident.id,
  incidentType: incident.incidentType,
  warehouseLocation: incident.warehouseLocation,
  canReviewResolution: Boolean(
    viewerId
    &&
    incident.status === 'AWAITING_VIEWER_CONFIRMATION'
    && incident.reportedBy?.id === viewerId
  ),
  item: incident.item
    ? { id: incident.item.id, sku: incident.item.sku, name: incident.item.name }
    : null,
  machine: incident.machine
    ? {
      id: incident.machine.id,
      machineCode: incident.machine.machineCode,
      machineName: incident.machine.machineName,
      location: incident.machine.location
    }
    : null,
  reportedBy: incident.reportedBy
    ? { id: incident.reportedBy.id, name: incident.reportedBy.name }
    : null,
  message: incident.message,
  resolutionNote: incident.resolutionNote,
  resolutionFeedback: incident.resolutionFeedback,
  resolutionConfirmedAt: incident.resolutionConfirmedAt,
  resolutionHistory: incident.resolutionHistory,
  status: incident.status,
  source: incident.source,
  operatorLanguage: incident.operatorLanguage,
  aiSummary: incident.aiSummary,
  aiSuggestedSeverity: incident.aiSuggestedSeverity,
  escalationReason: incident.escalationReason,
  createdAt: incident.createdAt,
  updatedAt: incident.updatedAt
});

const incidentMatchesRequest = (
  incident: Incident,
  request: {
    reporterId: string;
    incidentType: Incident['incidentType'];
    itemId: string | null;
    machineId: string | null;
    warehouseLocation: string | null;
    message: string;
    source: Incident['source'];
    operatorLanguage: string | null;
    aiSummary: string | null;
    aiSuggestedSeverity: string | null;
  }
) =>
  incident.reportedBy?.id === request.reporterId
  && incident.incidentType === request.incidentType
  && (incident.item?.id ?? null) === request.itemId
  && (incident.machine?.id ?? null) === request.machineId
  && (incident.warehouseLocation ?? null) === request.warehouseLocation
  && incident.message === request.message
  && incident.source === request.source
  && incident.operatorLanguage === request.operatorLanguage
  && incident.aiSummary === request.aiSummary
  && incident.aiSuggestedSeverity === request.aiSuggestedSeverity;

const presentOrder = (order: Order) => {
  const now = new Date();
  return {
    ...order,
    itemsCount: order.quantity,
    priority: order.priority === 'HIGH' ? 'High' : 'Normal',
    adminApproved: order.status !== 'AWAITING_ADMIN',
    managerApproved: ['RELEASED', 'COMPLETED'].includes(order.status),
    status: ({ AWAITING_ADMIN: 'Awaiting Admin Approval', AWAITING_MANAGER: 'Awaiting Manager Review', RELEASED: 'Released to Floor', COMPLETED: 'Completed', REJECTED: 'Rejected' } as Record<string, string>)[order.status],
    slaDeadline: order.slaDeadline ?? null,
    isOverSla: order.slaDeadline ? order.slaDeadline < now : false
  };
};

export class OrderController {
  static async syncIncoming(req: AuthRequest, res: Response) {
    try {
      await pollIncomingOrders();
      // Only return orders that are genuinely awaiting Admin approval.
      // fileParsedOrders includes archive entries (already approved/rejected) – those
      // must NOT appear in the Admin approval queue, so we read authoritative status
      // directly from the database.
      const orders = await orderRepository.find({ where: { status: 'AWAITING_ADMIN' }, order: { createdAt: 'DESC' } });
      return res.json(orders.map(presentOrder));
    } catch (error: any) {
      return res.status(500).json({ message: 'Failed to synchronize incoming orders', error: error.message });
    }
  }

  static async approve(req: AuthRequest, res: Response) {
    const order = await orderRepository.findOne({ where: { id: String(req.params.id) } });
    if (!order) return res.status(404).json({ message: 'Order not found.' });
    if (order.status !== 'AWAITING_ADMIN') return res.status(409).json({ message: 'Order is not awaiting admin approval.' });
    const item = await itemRepository.findOne({ where: { sku: order.targetSku } });
    if (!item) return res.status(400).json({ message: 'Target SKU does not exist in inventory.' });
    const user = await userRepository.findOneBy({ id: req.user!.id });
    const approvedOrder = await AppDataSource.transaction(async tx => {
      const lockedOrder = await tx.findOne(Order, { where: { id: order.id }, lock: { mode: 'pessimistic_write' } });
      if (!lockedOrder || lockedOrder.status !== 'AWAITING_ADMIN') throw new Error('ORDER_NOT_READY');
      lockedOrder.status = 'AWAITING_MANAGER';
      lockedOrder.adminApprovedBy = user || null;
      // Set SLA deadline: HIGH = 4h, NORMAL = 24h from now
      const slaHours = lockedOrder.priority === 'HIGH' ? 4 : 24;
      lockedOrder.slaDeadline = new Date(Date.now() + slaHours * 60 * 60 * 1000);
      await tx.save(lockedOrder);
      await recordAudit(tx, 'ORDER_APPROVED', 'Order', lockedOrder.id, user || null, { orderRef: lockedOrder.orderRef });
      return lockedOrder;
    });
    if (approvedOrder.fileSource) archiveApprovedOrderFile(approvedOrder.fileSource);
    publishRealtime('order-approved', { orderId: approvedOrder.id });
    await createNotification('ORDER_APPROVED', `Order ${approvedOrder.orderRef} has been approved and is awaiting manager review.`, { role: 'MANAGER' });
    return res.json(presentOrder(approvedOrder));
  }

  /**
   * Called internally (by file watcher / integration intake) to auto-approve an order
   * when the requested quantity is within the item's autoApproveThreshold.
   * Returns true if auto-approved (order moved to AWAITING_MANAGER), false otherwise.
   */
  static async maybeAutoApprove(order: Order): Promise<boolean> {
    const item = await itemRepository.findOne({ where: { sku: order.targetSku } });
    if (!item || item.autoApproveThreshold == null) return false;
    if (order.quantity > item.autoApproveThreshold) return false;

    await AppDataSource.transaction(async tx => {
      const lockedOrder = await tx.findOne(Order, { where: { id: order.id }, lock: { mode: 'pessimistic_write' } });
      if (!lockedOrder || lockedOrder.status !== 'AWAITING_ADMIN') return;
      lockedOrder.status = 'AWAITING_MANAGER';
      const slaHours = lockedOrder.priority === 'HIGH' ? 4 : 24;
      lockedOrder.slaDeadline = new Date(Date.now() + slaHours * 60 * 60 * 1000);
      await tx.save(lockedOrder);
      await recordAudit(tx, 'ORDER_AUTO_APPROVED', 'Order', lockedOrder.id, null, { orderRef: lockedOrder.orderRef, qty: lockedOrder.quantity, threshold: item.autoApproveThreshold });
    });
    publishRealtime('order-approved', { orderId: order.id, autoApproved: true });
    await createNotification('ORDER_APPROVED', `Order ${order.orderRef} auto-approved (qty ${order.quantity} ≤ threshold ${item.autoApproveThreshold}) — awaiting manager review.`, { role: 'MANAGER' });
    return true;
  }

  static async reject(req: AuthRequest, res: Response) {
    const order = await orderRepository.findOne({ where: { id: String(req.params.id) } });
    if (!order) return res.status(404).json({ message: 'Order not found.' });
    if (order.status !== 'AWAITING_ADMIN') return res.status(409).json({ message: 'Only unapproved orders can be rejected.' });
    order.status = 'REJECTED';
    await AppDataSource.transaction(async tx => {
      const lockedOrder = await tx.findOne(Order, { where: { id: order.id }, lock: { mode: 'pessimistic_write' } });
      if (!lockedOrder || lockedOrder.status !== 'AWAITING_ADMIN') throw new Error('ORDER_NOT_READY');
      lockedOrder.status = 'REJECTED';
      await tx.save(lockedOrder);
      await recordAudit(tx, 'ORDER_REJECTED', 'Order', lockedOrder.id, req.user ? userRepository.create({ id: req.user.id }) : null, { orderRef: lockedOrder.orderRef });
    });
    if (order.fileSource) rejectOrderFile(order.fileSource);
    return res.json(order);
  }

  static async managerQueue(_req: AuthRequest, res: Response) {
    const orders = await orderRepository.find({ where: { status: 'AWAITING_MANAGER' }, order: { updatedAt: 'ASC' } });
    return res.json(orders.map(presentOrder));
  }

  /**
   * Pipeline status endpoint (Manager + Viewer).
   * Returns the count of orders held at each tier above the caller so the UI can
   * display a "N orders pending with Admin / Manager" informational banner without
   * exposing any order details that the role must not see.
   *
   * Manager sees: pendingWithAdmin (AWAITING_ADMIN count)
   * Viewer sees:  pendingWithAdmin + pendingWithManager (AWAITING_ADMIN + AWAITING_MANAGER)
   */
  static async pipelineStatus(req: AuthRequest, res: Response) {
    const role = req.user!.role;
    const pendingWithAdmin = await orderRepository.count({ where: { status: 'AWAITING_ADMIN' } });
    if (role === 'MANAGER') {
      return res.json({ pendingWithAdmin });
    }
    // VIEWER sees both tiers above them
    const pendingWithManager = await orderRepository.count({ where: { status: 'AWAITING_MANAGER' } });
    return res.json({ pendingWithAdmin, pendingWithManager });
  }

  static async release(req: AuthRequest, res: Response) {
    const manager = await userRepository.findOneBy({ id: req.user!.id });
    if (!manager) return res.status(404).json({ message: 'Manager not found.' });

    try {
      const order = await AppDataSource.transaction(async tx => {
        const lockedOrder = await tx.findOne(Order, {
          where: { id: String(req.params.id) },
          lock: { mode: 'pessimistic_write' }
        });
        if (!lockedOrder) throw new Error('ORDER_NOT_FOUND');
        if (lockedOrder.status !== 'AWAITING_MANAGER') throw new Error('ORDER_NOT_READY');

        const item = await tx.findOne(Item, {
          where: { sku: lockedOrder.targetSku },
          lock: { mode: 'pessimistic_write' }
        });
        if (!item || item.stockLevel - item.reservedQuantity < lockedOrder.quantity) throw new Error('INSUFFICIENT_UNRESERVED_STOCK');

        lockedOrder.status = 'RELEASED';
        lockedOrder.managerApprovedBy = manager;
        item.reservedQuantity += lockedOrder.quantity;
        await tx.save(item);
        await tx.save(lockedOrder);
        await tx.save(tx.create(PickTask, { order: lockedOrder, status: 'PENDING', completedBy: null }));
        await recordAudit(tx, 'ORDER_RELEASED', 'Order', lockedOrder.id, manager, { orderRef: lockedOrder.orderRef, quantity: lockedOrder.quantity });
        return lockedOrder;
      });

      generateOutgoingConfirmation(
        { orderRef: order.orderRef, clientName: order.clientName || 'N/A', targetSku: order.targetSku, itemsCount: order.quantity, category: order.category || undefined },
        'RELEASE_MANIFEST'
      );
      publishRealtime('order-released', { orderId: order.id });
      await createNotification('ORDER_RELEASED', `Order ${order.orderRef} has been released to the floor.`, { role: 'VIEWER' });
      return res.json(order);
    } catch (error: any) {
      if (error.message === 'ORDER_NOT_FOUND') return res.status(404).json({ message: 'Order not found.' });
      if (error.message === 'ORDER_NOT_READY') return res.status(409).json({ message: 'Order is not awaiting manager approval.' });
      if (error.message === 'INSUFFICIENT_UNRESERVED_STOCK') return res.status(400).json({ message: 'Insufficient unreserved stock to release this order.' });
      return res.status(500).json({ message: 'Failed to release order.', error: error.message });
    }
  }

  static async viewerTasks(req: AuthRequest, res: Response) {
    // Viewers can see unclaimed work and work assigned to themselves, never
    // another worker's in-progress pick.
    const tasks = await pickTaskRepository.find({
      relations: { order: true, assignedTo: true },
      where: [{ status: 'PENDING' }, { status: 'IN_PROGRESS' }],
      order: { createdAt: 'ASC' }
    });
    const visibleTasks = tasks.filter(task => !task.assignedTo || task.assignedTo.id === req.user!.id);
    return res.json(visibleTasks);
  }

  static async claimTask(req: AuthRequest, res: Response) {
    const viewerId = req.user!.id;
    const taskId = String(req.params.id);
    try {
      await AppDataSource.transaction(async tx => {
        // Lock only the columns we need — no relation loading to avoid cascade side-effects
        const lockedTask = await tx.findOne(PickTask, {
          where: { id: taskId },
          lock: { mode: 'pessimistic_write' }
        });
        if (!lockedTask) throw new Error('TASK_NOT_FOUND');
        if (lockedTask.status !== 'PENDING') throw new Error('TASK_NOT_AVAILABLE');
        // assignedToId is the raw FK column — check it directly (no relation load needed)
        const raw = await tx.query(
          `SELECT "assignedToId" FROM pick_tasks WHERE id = $1`,
          [taskId]
        );
        const currentAssignee: string | null = raw[0]?.assignedToId ?? null;
        if (currentAssignee && currentAssignee !== viewerId) throw new Error('TASK_ALREADY_CLAIMED');
        // Targeted UPDATE — no cascade, no relation hydration
        await tx.update(PickTask, taskId, { assignedTo: { id: viewerId } as any });
      });
      publishRealtime('pick-claimed', { taskId, viewerId });
      return res.json({ id: taskId, assignedToId: viewerId });
    } catch (error: any) {
      if (error.message === 'TASK_NOT_FOUND') return res.status(404).json({ message: 'Pick task not found.' });
      if (error.message === 'TASK_NOT_AVAILABLE') return res.status(409).json({ message: 'Only pending tasks can be claimed.' });
      if (error.message === 'TASK_ALREADY_CLAIMED') return res.status(409).json({ message: 'This task has already been claimed.' });
      return res.status(500).json({ message: 'Failed to claim pick task.', error: error.message });
    }
  }

  static async updateTask(req: AuthRequest, res: Response) {
    const { status } = req.body as { status: PickTaskStatus };
    if (!['PENDING', 'IN_PROGRESS', 'COMPLETED'].includes(status)) return res.status(400).json({ message: 'Invalid task status.' });
    const viewer = await userRepository.findOneBy({ id: req.user!.id });
    if (!viewer) return res.status(404).json({ message: 'Viewer not found.' });

    if (status !== 'COMPLETED') {
      const task = await pickTaskRepository.findOne({ where: { id: String(req.params.id) }, relations: { order: true, assignedTo: true } });
      if (!task) return res.status(404).json({ message: 'Pick task not found.' });
      if (task.status === 'COMPLETED') return res.status(409).json({ message: 'Pick task is already completed.' });
      // Prevent status downgrades: once IN_PROGRESS a task cannot be moved back to PENDING
      if (task.status === 'IN_PROGRESS' && status === 'PENDING') return res.status(409).json({ message: 'A task already in progress cannot be reset to pending.' });
      if (task.assignedTo && task.assignedTo.id !== viewer.id) return res.status(403).json({ message: 'This task is assigned to another viewer.' });
      if (!task.assignedTo) task.assignedTo = viewer;
      task.status = status;
      await pickTaskRepository.save(task);
      return res.json(task);
    }

    try {
      const result = await AppDataSource.transaction(async tx => {
        // Step 1: Lock the row — no relations here (TypeORM 1.x lock+relations bug)
        const lockedTaskRaw = await tx.findOne(PickTask, {
          where: { id: String(req.params.id) },
          lock: { mode: 'pessimistic_write' }
        });
        if (!lockedTaskRaw) throw new Error('TASK_NOT_FOUND');
        if (lockedTaskRaw.status === 'COMPLETED') throw new Error('TASK_ALREADY_COMPLETED');
        if (lockedTaskRaw.status !== 'IN_PROGRESS') throw new Error('TASK_NOT_STARTED');

        // Step 2: Load relations separately now that the row is locked
        const lockedTask = await tx.findOne(PickTask, {
          where: { id: String(req.params.id) },
          relations: { order: true, assignedTo: true }
        });
        if (!lockedTask) throw new Error('TASK_NOT_FOUND');
        if (!lockedTask.assignedTo || lockedTask.assignedTo.id !== viewer.id) throw new Error('TASK_NOT_ASSIGNED');

        // Step 3: Lock item row via raw SQL — avoids TypeORM 1.x lock+soft-delete filter bug
        // (Item has @DeleteDateColumn; TypeORM may generate invalid SQL when combining lock + soft-delete WHERE)
        const rawItems = await tx.query(
          `SELECT * FROM "items" WHERE "sku" = $1 AND "deletedAt" IS NULL LIMIT 1 FOR UPDATE`,
          [lockedTask.order.targetSku]
        );
        if (!rawItems || rawItems.length === 0) throw new Error('INSUFFICIENT_STOCK');
        // Re-hydrate via findOne (no lock — row already locked) so we get a proper TypeORM entity
        const item = await tx.findOne(Item, { where: { id: rawItems[0].id } });
        if (!item || item.stockLevel < lockedTask.order.quantity) throw new Error('INSUFFICIENT_STOCK');

        // Step 4: Fallback location (no relations+lock — plain query)
        const location = await tx.findOne(Location, { where: {}, order: { createdAt: 'ASC' } });
        if (!location) throw new Error('LOCATION_REQUIRED');

        // Step 5: Find inventory balances (load relations separately, no lock)
        const balances = await tx.find(InventoryBalance, {
          where: { item: { id: item.id } },
          relations: { location: true }
        });
        const pickBalance = balances.find(b => b.quantity >= lockedTask.order.quantity);
        if (balances.length > 0 && !pickBalance) throw new Error('LOCATION_STOCK_REQUIRED');

        // Step 6: Mutate & persist
        item.stockLevel -= lockedTask.order.quantity;
        item.reservedQuantity = Math.max(0, item.reservedQuantity - lockedTask.order.quantity);
        item.lastUpdatedByUser = viewer;
        lockedTask.status = 'COMPLETED';
        lockedTask.completedBy = viewer;
        lockedTask.order.status = 'COMPLETED';
        await tx.save(item);
        await tx.save(lockedTask.order);
        await tx.save(lockedTask);

        const movementLocation = pickBalance?.location || location;
        const origQty = item.stockLevel + lockedTask.order.quantity; // pre-decrement stock
        const balance = pickBalance || tx.create(InventoryBalance, { item, location: movementLocation, quantity: origQty });
        balance.quantity -= lockedTask.order.quantity;
        await tx.save(balance);
        const movement = await tx.save(tx.create(StockMovement, { movementType: 'OUT', quantity: lockedTask.order.quantity, item, location: movementLocation, targetLocation: null, user: viewer, reasonCode: 'PICK_FULFILLMENT' }));
        await recordAudit(tx, 'PICK_COMPLETED', 'PickTask', lockedTask.id, viewer, { orderId: lockedTask.order.id, movementId: movement.id, quantity: lockedTask.order.quantity });
        return { task: lockedTask, item };
      });
      await evaluateLowStock(result.item);
      await invalidateItemCache();
      publishRealtime('pick-completed', { taskId: result.task.id, orderId: result.task.order.id });
      // Generate the outbound dispatch confirmation file now that the pick is done.
      generateOutgoingConfirmation(
        {
          orderRef: result.task.order.orderRef,
          clientName: result.task.order.clientName || 'N/A',
          targetSku: result.task.order.targetSku,
          itemsCount: result.task.order.quantity,
          category: result.task.order.category || undefined
        },
        'DISPATCH_CONFIRMATION'
      );
      return res.json(result.task);
    } catch (error: any) {
      console.error('[updateTask COMPLETED] error:', error?.message, error?.stack);
      if (error.message === 'TASK_NOT_FOUND') return res.status(404).json({ message: 'Pick task not found.' });
      if (error.message === 'TASK_ALREADY_COMPLETED') return res.status(409).json({ message: 'Pick task is already completed.' });
      if (error.message === 'TASK_NOT_ASSIGNED') return res.status(403).json({ message: 'Claim this task before completing it.' });
      if (error.message === 'TASK_NOT_STARTED') return res.status(409).json({ message: 'Start picking before marking this task complete.' });
      if (error.message === 'INSUFFICIENT_STOCK') return res.status(400).json({ message: 'Insufficient stock to complete this task.' });
      if (error.message === 'LOCATION_REQUIRED') return res.status(400).json({ message: 'Create a warehouse location before completing a pick task.' });
      if (error.message === 'LOCATION_STOCK_REQUIRED') return res.status(400).json({ message: 'No single warehouse location has enough stock for this pick task.' });
      return res.status(500).json({ message: 'Failed to complete pick task.', error: error.message });
    }
  }

  static async listMachines(_req: AuthRequest, res: Response) {
    const machines = await machineRepository.find({ order: { machineCode: 'ASC' } });
    return res.json(machines);
  }

  static async createMachine(req: AuthRequest, res: Response) {
    const machineCode = String(req.body?.machineCode || '').trim().toUpperCase();
    const machineName = String(req.body?.machineName || '').trim();
    const location = String(req.body?.location || '').trim();
    if (!machineCode || machineCode.length > 80 || !machineName || machineName.length > 150) {
      return res.status(400).json({ message: 'Machine code (max 80 characters) and name (max 150 characters) are required.' });
    }
    if (location.length > 150) return res.status(400).json({ message: 'Location must be 150 characters or fewer.' });
    const existing = await machineRepository.findOneBy({ machineCode });
    if (existing) return res.status(409).json({ message: 'A machine with this code already exists.' });
    const machine = machineRepository.create({ machineCode, machineName, location: location || null, isActive: true });
    return res.status(201).json(await machineRepository.save(machine));
  }

  static async lookupMachine(req: AuthRequest, res: Response) {
    try {
      const machineCode = String(req.params.machineCode).trim();

      if (!machineCode) {
        return res.status(400).json({
          status: 'ERROR',
          message: 'Machine code is required.'
        });
      }

      const machine = await machineRepository.findOneBy({
        machineCode
      });

      if (!machine) {
        return res.status(404).json({
          status: 'NOT_FOUND',
          message: 'Machine not found.'
        });
      }

      if (!machine.isActive) {
        return res.status(200).json({
          status: 'DECOMMISSIONED',
          machine: {
            machine_id: machine.machineCode,
            machine_name: machine.machineName,
            location: machine.location
          }
        });
      }

      return res.json({
        status: 'VERIFIED',
        machine: {
          id: machine.id,
          machine_id: machine.machineCode,
          machine_name: machine.machineName,
          location: machine.location,
          status: 'ACTIVE'
        }
      });
    } catch (error: any) {
      console.error('[lookupMachine]', error);

      return res.status(500).json({
        status: 'ERROR',
        message: 'Machine lookup failed.'
      });
    }
  }

  static async createIncident(req: AuthRequest, res: Response) {
    const {
      incidentType,
      itemId,
      machineId,
      warehouseLocation,
      message,
      source,
      operatorLanguage,
      aiSummary,
      aiSuggestedSeverity,
      sourceRequestId
    } = req.body;

    // Validate the incident message
    if (typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({
        message: 'Incident message is required.'
      });
    }
    const normalizedMessage = message.trim();
    if (normalizedMessage.length > 2000) {
      return res.status(400).json({
        message: 'Incident message must be 2000 characters or fewer.'
      });
    }

    // Determine incident type.
    // Existing AIMS frontend requests without incidentType remain SKU incidents.
    const type: 'SKU' | 'MACHINE' | 'LOCATION' | 'OTHER' =
      incidentType ?? (machineId ? 'MACHINE' : 'SKU');
    const normalizedItemId = typeof itemId === 'string' ? itemId.trim() : '';
    const normalizedMachineId = typeof machineId === 'string' ? machineId.trim() : '';
    const normalizedWarehouseLocation = typeof warehouseLocation === 'string'
      ? warehouseLocation.trim()
      : '';

    if (!['SKU', 'MACHINE', 'LOCATION', 'OTHER'].includes(type)) {
      return res.status(400).json({
        message: 'Invalid incident type. Use SKU, MACHINE, LOCATION, or OTHER.'
      });
    }
    if (normalizedWarehouseLocation.length > 150) {
      return res.status(400).json({ message: 'Warehouse location must be 150 characters or fewer.' });
    }

    // Each incident must belong to exactly one target.
    if (type === 'SKU' && (!normalizedItemId || machineId || normalizedWarehouseLocation)) {
      return res.status(400).json({
        message: 'A SKU incident requires itemId and must not include machineId or warehouseLocation.'
      });
    }

    if (type === 'MACHINE' && (!normalizedMachineId || itemId || normalizedWarehouseLocation)) {
      return res.status(400).json({
        message: 'A MACHINE incident requires machineId and must not include itemId or warehouseLocation.'
      });
    }

    if (type === 'LOCATION' && (!normalizedWarehouseLocation || itemId || machineId)) {
      return res.status(400).json({
        message: 'A LOCATION incident requires warehouseLocation and must not include itemId or machineId.'
      });
    }

    if (type === 'OTHER' && (itemId || machineId || normalizedWarehouseLocation)) {
      return res.status(400).json({
        message: 'An OTHER incident must not include itemId, machineId, or warehouseLocation.'
      });
    }

    // Validate source
    const incidentSource = source ?? 'MANUAL';

    if (!['MANUAL', 'FACTORYVOICE'].includes(incidentSource)) {
      return res.status(400).json({
        message: 'Invalid incident source.'
      });
    }

    // Idempotency: prevent the same FactoryVoice request from creating
    // multiple incidents when a request is retried.
    const requestId =
      typeof sourceRequestId === 'string' && sourceRequestId.trim()
        ? sourceRequestId.trim()
        : null;

    if (incidentSource === 'FACTORYVOICE' && !requestId) {
      return res.status(400).json({
        message: 'FactoryVoice incidents require a sourceRequestId for retry-safe creation.'
      });
    }

    if (requestId && requestId.length > 150) {
      return res.status(400).json({
        message: 'sourceRequestId must be 150 characters or fewer.'
      });
    }

    if (
      incidentSource === 'FACTORYVOICE'
      && !['English', 'Hindi', 'Bengali'].includes(operatorLanguage)
    ) {
      return res.status(400).json({
        message: 'FactoryVoice operatorLanguage must be English, Hindi, or Bengali.'
      });
    }

    if (operatorLanguage != null && typeof operatorLanguage !== 'string') {
      return res.status(400).json({ message: 'operatorLanguage must be a string.' });
    }
    if (aiSummary != null && typeof aiSummary !== 'string') {
      return res.status(400).json({ message: 'aiSummary must be a string.' });
    }
    if (aiSuggestedSeverity != null && typeof aiSuggestedSeverity !== 'string') {
      return res.status(400).json({ message: 'aiSuggestedSeverity must be a string.' });
    }

    const normalizedOperatorLanguage =
      typeof operatorLanguage === 'string' && operatorLanguage.trim()
        ? operatorLanguage.trim()
        : null;
    const normalizedAiSummary =
      typeof aiSummary === 'string' && aiSummary.trim()
        ? aiSummary.trim()
        : null;
    const normalizedAiSuggestedSeverity =
      typeof aiSuggestedSeverity === 'string' && aiSuggestedSeverity.trim()
        ? aiSuggestedSeverity.trim()
        : null;

    if (normalizedAiSummary && normalizedAiSummary.length > 2000) {
      return res.status(400).json({ message: 'aiSummary must be 2000 characters or fewer.' });
    }
    if (normalizedAiSuggestedSeverity && normalizedAiSuggestedSeverity.length > 30) {
      return res.status(400).json({ message: 'aiSuggestedSeverity must be 30 characters or fewer.' });
    }

    // Never use a replay response to reveal another user's incident or to
    // accept a reused idempotency key for a different payload.
    const reporter = await userRepository.findOneBy({
      id: req.user!.id
    });

    if (!reporter) {
      return res.status(404).json({
        message: 'Reporting user not found.'
      });
    }

    const requestIdentity = {
      reporterId: reporter.id,
      incidentType: type,
      itemId: type === 'SKU' ? normalizedItemId : null,
      machineId: type === 'MACHINE' ? normalizedMachineId : null,
      warehouseLocation: type === 'LOCATION' ? normalizedWarehouseLocation : null,
      message: normalizedMessage,
      source: incidentSource,
      operatorLanguage: normalizedOperatorLanguage,
      aiSummary: normalizedAiSummary,
      aiSuggestedSeverity: normalizedAiSuggestedSeverity
    };

    const replayResponse = async () => {
      if (!requestId) return null;
      const existingIncident = await incidentRepository.findOne({
        where: { sourceRequestId: requestId },
        relations: { item: true, machine: true, reportedBy: true }
      });

      if (!existingIncident) return null;
      if (!incidentMatchesRequest(existingIncident, requestIdentity)) {
        return res.status(409).json({
          message: 'sourceRequestId has already been used for a different request.'
        });
      }

      return res.status(200).json({
        ...presentIncident(existingIncident),
        duplicate: true
      });
    };

    if (requestId) {
      const replay = await replayResponse();
      if (replay) return replay;
    }

    let item: Item | null = null;
    let machine: Machine | null = null;

    if (type === 'SKU') {
      item = await itemRepository.findOneBy({ id: normalizedItemId });

      if (!item) {
        return res.status(404).json({
          message: 'Item not found.'
        });
      }
    }

    if (type === 'MACHINE') {
      machine = await machineRepository.findOneBy({
        id: normalizedMachineId,
        isActive: true
      });

      if (!machine) {
        return res.status(404).json({
          message: 'Machine not found or inactive.'
        });
      }
    }

    const incident = incidentRepository.create({
      incidentType: type,
      item,
      machine,
      warehouseLocation: type === 'LOCATION' ? normalizedWarehouseLocation : null,
      reportedBy: reporter,
      message: normalizedMessage,
      source: incidentSource,
      operatorLanguage: normalizedOperatorLanguage,
      aiSummary: normalizedAiSummary,
      aiSuggestedSeverity: normalizedAiSuggestedSeverity,
      sourceRequestId: requestId
    });

    let savedIncident: Incident;
    try {
      savedIncident = await incidentRepository.save(incident);
    } catch (error) {
      const isUniqueConflict = typeof error === 'object'
        && error !== null
        && 'code' in error
        && error.code === '23505';
      if (requestId && isUniqueConflict) {
        const replay = await replayResponse();
        if (replay) return replay;
      }
      throw error;
    }

    // Build a readable target description for notifications.
    const incidentTarget = machine
      ? `machine ${machine.machineName} (${machine.machineCode})`
      : item
        ? `item ${item.name} (${item.sku})`
        : type === 'LOCATION'
          ? `warehouse location ${normalizedWarehouseLocation}`
        : 'general warehouse';

    await createNotification(
      'INCIDENT_FILED',
      `${incidentTarget} incident filed: "${normalizedMessage.slice(0, 80)}${normalizedMessage.length > 80 ? '...' : ''}"`,
      { role: 'MANAGER' }
    );

    publishRealtime('incident-filed', {
      incidentId: savedIncident.id,
      incidentType: type,
      itemId: item?.id ?? null,
      machineId: machine?.id ?? null,
      source: incidentSource
    });

    return res.status(201).json(presentIncident({
      ...savedIncident,
      item,
      machine,
      reportedBy: reporter
    }));
  }

  static async resolveIncident(req: AuthRequest, res: Response) {
    const { resolutionNote } = req.body;
    if (resolutionNote !== undefined && resolutionNote !== null && typeof resolutionNote !== 'string') {
      return res.status(400).json({ message: 'Resolution note must be text.' });
    }
    const normalizedResolutionNote =
      typeof resolutionNote === 'string' && resolutionNote.trim()
        ? resolutionNote.trim()
        : null;
    if (normalizedResolutionNote && normalizedResolutionNote.length > 1000) {
      return res.status(400).json({ message: 'Resolution note must be 1000 characters or fewer.' });
    }

    const result = await AppDataSource.transaction(async (transaction) => {
      const repository = transaction.getRepository(Incident);
      const manager = await transaction.getRepository(User).findOneBy({ id: req.user!.id });
      if (!manager) {
        return { kind: 'error' as const, status: 403, message: 'The authenticated Manager account is unavailable.' };
      }
      const lockedIncident = await repository.findOne({
        where: { id: String(req.params.id) },
        lock: { mode: 'pessimistic_write' }
      });

      if (!lockedIncident) {
        return { kind: 'error' as const, status: 404, message: 'Incident not found.' };
      }
      const incident = await repository.findOne({
        where: { id: lockedIncident.id },
        relations: { item: true, machine: true, reportedBy: true }
      });
      if (!incident) {
        return { kind: 'error' as const, status: 404, message: 'Incident not found.' };
      }
      if (incident.status === 'RESOLVED' || incident.status === 'AWAITING_VIEWER_CONFIRMATION') {
        return { kind: 'error' as const, status: 409, message: 'Incident is already resolved or awaiting reporter confirmation.' };
      }

      incident.status = 'AWAITING_VIEWER_CONFIRMATION';
      incident.resolutionNote = normalizedResolutionNote;
      incident.resolutionFeedback = null;
      incident.resolutionConfirmedAt = null;
      incident.resolutionHistory = [
        ...(incident.resolutionHistory ?? []),
        {
          action: 'MANAGER_MARKED_RESOLVED',
          note: normalizedResolutionNote,
          at: new Date().toISOString()
        }
      ];

      await repository.save(incident);
      await recordAudit(transaction, 'INCIDENT_MARKED_RESOLVED', 'Incident', incident.id, manager, {
        fromStatus: lockedIncident.status,
        toStatus: incident.status,
      });
      return { kind: 'success' as const, incident };
    });

    if (result.kind === 'error') {
      return res.status(result.status).json({ message: result.message });
    }

    const { incident } = result;

    const incidentTarget = incident.machine
      ? `machine ${incident.machine.machineName} (${incident.machine.machineCode})`
      : incident.item
        ? `item ${incident.item.name} (${incident.item.sku})`
        : 'reported issue';

    if (incident.reportedBy) {
      await createNotification(
        'INCIDENT_RESOLUTION_CONFIRMATION_REQUIRED',
        `A manager marked your incident for ${incidentTarget} as resolved. Please confirm whether the issue is fixed${normalizedResolutionNote ? `: "${normalizedResolutionNote}"` : '.'}`,
        { userId: incident.reportedBy.id }
      );
    }

    publishRealtime('incident-awaiting-viewer-confirmation', {
      incidentId: incident.id,
      itemId: incident.item?.id ?? null,
      machineId: incident.machine?.id ?? null,
    });

    return res.json(presentIncident(incident));
  }

  static async reviewIncidentResolution(req: AuthRequest, res: Response) {
    const { resolved, feedback } = req.body;
    if (typeof resolved !== 'boolean') {
      return res.status(400).json({ message: 'Resolved must be a boolean.' });
    }
    if (feedback !== undefined && feedback !== null && typeof feedback !== 'string') {
      return res.status(400).json({ message: 'Feedback must be text.' });
    }
    const normalizedFeedback = typeof feedback === 'string' ? feedback.trim() : '';
    if (normalizedFeedback.length > 1000) {
      return res.status(400).json({ message: 'Feedback must be 1000 characters or fewer.' });
    }
    if (!resolved && !normalizedFeedback) {
      return res.status(400).json({ message: 'Please describe what is still unresolved.' });
    }

    const result = await AppDataSource.transaction(async (transaction) => {
      const repository = transaction.getRepository(Incident);
      const lockedIncident = await repository.findOne({
        where: { id: String(req.params.id) },
        lock: { mode: 'pessimistic_write' }
      });

      if (!lockedIncident) {
        return { kind: 'error' as const, status: 404, message: 'Incident not found.' };
      }
      const incident = await repository.findOne({
        where: { id: lockedIncident.id },
        relations: { item: true, machine: true, reportedBy: true }
      });
      if (!incident) {
        return { kind: 'error' as const, status: 404, message: 'Incident not found.' };
      }
      if (incident.reportedBy?.id !== req.user?.id) {
        return { kind: 'error' as const, status: 403, message: 'Only the original reporter can review this resolution.' };
      }
      if (incident.status !== 'AWAITING_VIEWER_CONFIRMATION') {
        return { kind: 'error' as const, status: 409, message: 'This incident is not awaiting reporter confirmation.' };
      }

      const reviewedAt = new Date();
      incident.status = resolved ? 'RESOLVED' : 'PENDING_REVIEW';
      incident.resolutionFeedback = resolved ? null : normalizedFeedback;
      incident.resolutionConfirmedAt = resolved ? reviewedAt : null;
      incident.resolutionHistory = [
        ...(incident.resolutionHistory ?? []),
        {
          action: resolved ? 'VIEWER_CONFIRMED' : 'VIEWER_REOPENED',
          note: resolved ? null : normalizedFeedback,
          at: reviewedAt.toISOString()
        }
      ];

      await repository.save(incident);
      return { kind: 'success' as const, incident };
    });

    if (result.kind === 'error') {
      return res.status(result.status).json({ message: result.message });
    }

    const { incident } = result;
    const incidentTarget = incident.machine
      ? `machine ${incident.machine.machineName} (${incident.machine.machineCode})`
      : incident.item
        ? `item ${incident.item.name} (${incident.item.sku})`
        : 'reported issue';

    if (resolved) {
      await createNotification(
        'INCIDENT_RESOLUTION_CONFIRMED',
        `The reporter confirmed that the issue for ${incidentTarget} is resolved.`,
        { role: 'MANAGER' }
      );
      publishRealtime('incident-resolution-confirmed', { incidentId: incident.id });
    } else {
      await createNotification(
        'INCIDENT_REOPENED',
        `The reporter says the issue for ${incidentTarget} is still unresolved: "${normalizedFeedback}"`,
        { role: 'MANAGER' }
      );
      publishRealtime('incident-reopened', { incidentId: incident.id });
    }

    return res.json(presentIncident(incident));
  }

  static async listIncidents(req: AuthRequest, res: Response) {
    const incidents = await incidentRepository.find({
      relations: {
        item: true,
        machine: true,
        reportedBy: true
      },
      order: {
        createdAt: 'DESC'
      }
    });

    return res.json(
      incidents.map(incident => presentIncident(incident, req.user?.id))
    );
  }

  // FactoryVoice status/history is reporter scoped. Keep this separate from the
  // shared dashboard incident list so a voice query cannot expose another user's records.
  static async listMyIncidents(req: AuthRequest, res: Response) {
    const incidents = await incidentRepository.find({
      where: { reportedBy: { id: req.user!.id } },
      relations: { item: true, machine: true, reportedBy: true },
      order: { createdAt: 'DESC' },
      take: 100
    });
    return res.json(incidents.map(incident => presentIncident(incident, req.user?.id)));
  }

  static async listOpenIncidents(req: AuthRequest, res: Response) {
    const incidentType = String(req.query.incidentType || '').toUpperCase();
    const itemId = String(req.query.itemId || '');
    const machineId = String(req.query.machineId || '');
    const warehouseLocation = String(req.query.warehouseLocation || '').trim();

    if (!['SKU', 'MACHINE', 'LOCATION', 'OTHER'].includes(incidentType)) {
      return res.status(400).json({ message: 'A valid incidentType is required.' });
    }
    if ((incidentType === 'SKU' && (!itemId || machineId))
      || (incidentType === 'MACHINE' && (!machineId || itemId))
      || (incidentType === 'LOCATION' && (!warehouseLocation || itemId || machineId))
      || (incidentType === 'OTHER' && (itemId || machineId || warehouseLocation))) {
      return res.status(400).json({ message: 'Incident target does not match incidentType.' });
    }

    const query = incidentRepository
      .createQueryBuilder('incident')
      .leftJoinAndSelect('incident.item', 'item')
      .leftJoinAndSelect('incident.machine', 'machine')
      .leftJoinAndSelect('incident.reportedBy', 'reportedBy')
      .where('incident.incidentType = :incidentType', { incidentType })
      .andWhere('incident.status <> :resolved', { resolved: 'RESOLVED' });

    if (incidentType === 'SKU') {
      query.andWhere('item.id = :itemId', { itemId });
    } else if (incidentType === 'MACHINE') {
      query.andWhere('machine.id = :machineId', { machineId });
    } else if (incidentType === 'LOCATION') {
      query.andWhere('incident.warehouseLocation = :warehouseLocation', { warehouseLocation });
    }

    const incidents = await query.orderBy('incident.createdAt', 'DESC').getMany();
    return res.json(incidents.map(incident => presentIncident(incident, req.user?.id)));
  }
}
