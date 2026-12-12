import { Response } from 'express';
import { AppDataSource } from '../config/data-source';
import { Order, OrderPriority } from '../entities/Order';
import { Request } from 'express';
import { publishRealtime } from '../services/realtime';
import { OrderController } from './OrderController';

export class IntegrationOrderController {
  static async create(req: Request, res: Response) {
    const { orderRef, clientName, targetSku, itemName, category, quantity, priority } = req.body || {};
    const idempotencyKey = String(req.header('Idempotency-Key') || '').trim();
    if (!idempotencyKey) return res.status(400).json({ message: 'Idempotency-Key header is required.' });
    if (!String(orderRef || '').trim() || !String(targetSku || '').trim() || !Number.isInteger(quantity) || quantity <= 0) {
      return res.status(400).json({ message: 'orderRef, targetSku, and a positive integer quantity are required.' });
    }
    const repository = AppDataSource.getRepository(Order);
    const normalizedOrder = {
      orderRef: String(orderRef).trim(),
      clientName: clientName ? String(clientName).trim() : null,
      targetSku: String(targetSku).trim(),
      itemName: itemName ? String(itemName).trim() : null,
      category: category ? String(category).trim() : null,
      quantity,
      priority: String(priority).toUpperCase() === 'HIGH' ? 'HIGH' : 'NORMAL',
    };
    const replayMatchesRequest = (order: Order) => order.idempotencyKey === idempotencyKey
      && order.orderRef === normalizedOrder.orderRef
      && order.clientName === normalizedOrder.clientName
      && order.targetSku === normalizedOrder.targetSku
      && order.itemName === normalizedOrder.itemName
      && order.category === normalizedOrder.category
      && order.quantity === normalizedOrder.quantity
      && order.priority === normalizedOrder.priority;
    const sendReplay = (order: Order) => res.status(200).json({
      id: order.id, orderRef: order.orderRef, status: order.status,
      replayed: true, message: 'Previously accepted idempotent request.'
    });
    const replay = await repository.findOne({ where: { idempotencyKey } });
    if (replay) {
      return replayMatchesRequest(replay)
        ? sendReplay(replay)
        : res.status(409).json({ message: 'Idempotency-Key has already been used for a different request.' });
    }
    const existing = await repository.findOne({ where: { orderRef: normalizedOrder.orderRef } });
    if (existing && replayMatchesRequest(existing)) return sendReplay(existing);
    if (existing) return res.status(409).json({ message: 'An order with this orderRef already exists.', orderId: existing.id });

    let order: Order;
    try {
      order = await repository.save(repository.create({
        orderRef: normalizedOrder.orderRef,
        idempotencyKey,
        clientName: normalizedOrder.clientName,
        targetSku: normalizedOrder.targetSku,
        itemName: normalizedOrder.itemName,
        category: normalizedOrder.category,
        quantity: normalizedOrder.quantity,
        priority: normalizedOrder.priority as OrderPriority,
        fileSource: 'external-api'
      }));
    } catch (error: any) {
      if (error?.code === '23505') {
        const concurrentReplay = await repository.findOne({ where: { idempotencyKey } });
        if (concurrentReplay && replayMatchesRequest(concurrentReplay)) return sendReplay(concurrentReplay);
        if (concurrentReplay) return res.status(409).json({ message: 'Idempotency-Key has already been used for a different request.' });
        const concurrentOrderRef = await repository.findOne({ where: { orderRef: normalizedOrder.orderRef } });
        if (concurrentOrderRef && replayMatchesRequest(concurrentOrderRef)) return sendReplay(concurrentOrderRef);
      }
      throw error;
    }
    // Try auto-approve after saving
    const autoApproved = await OrderController.maybeAutoApprove(order);
    // Re-read status in case it was auto-approved
    const finalStatus = autoApproved ? 'AWAITING_MANAGER' : order.status;
    publishRealtime('order-intake', { orderId: order.id, orderRef: order.orderRef, autoApproved });
    const message = autoApproved
      ? 'Order auto-approved and forwarded to Manager queue.'
      : 'Order submitted to the AIMS Admin approval queue.';
    return res.status(201).json({ id: order.id, orderRef: order.orderRef, status: finalStatus, replayed: false, autoApproved, message });
  }
}
