import nodemailer from 'nodemailer';
import { AppDataSource } from '../config/data-source';
import { Item } from '../entities/Item';
import { LowStockAlert } from '../entities/LowStockAlert';
import { PurchaseOrder } from '../entities/PurchaseOrder';
import { publishRealtime } from './realtime';
import { createNotification } from './notificationService';

const alertRepository = AppDataSource.getRepository(LowStockAlert);
const purchaseOrderRepository = AppDataSource.getRepository(PurchaseOrder);

function recipients() {
  return (process.env.ALERT_EMAILS || '').split(',').map(email => email.trim()).filter(Boolean);
}

async function sendLowStockEmail(alert: LowStockAlert) {
  const to = recipients();
  if (!to.length) return { sentAt: null, error: 'ALERT_EMAILS is not configured.' };

  if (!process.env.SMTP_HOST) {
    console.info(`[LOW STOCK] Email preview for ${alert.item.sku}: ${alert.stockLevel} units remaining; recipients: ${to.join(', ')}`);
    return { sentAt: null, error: 'SMTP_HOST is not configured; email preview logged.' };
  }

  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true',
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD || '' } : undefined
  });
  await transporter.sendMail({
    from: process.env.SMTP_FROM || 'aims-alerts@localhost',
    to,
    subject: `[AIMS] Low stock alert: ${alert.item.sku}`,
    text: `Item ${alert.item.name} (${alert.item.sku}) is low on stock. Current stock: ${alert.stockLevel}. Reorder point: ${alert.reorderPoint}.`
  });
  return { sentAt: new Date(), error: null };
}

export async function evaluateLowStock(item: Item) {
  // Reload item with preferredSupplier relation so auto-PO drafting works
  const itemWithRelations = await AppDataSource.getRepository(Item).findOne({
    where: { id: item.id },
    relations: { preferredSupplier: true }
  });
  if (!itemWithRelations) return;

  const openAlert = await alertRepository.findOne({ where: { item: { id: itemWithRelations.id }, status: 'OPEN' }, relations: { item: true } });
  // Strictly BELOW reorder point — items exactly AT the reorder point are not low.
  const isLow = itemWithRelations.stockLevel < itemWithRelations.reorderPoint;

  if (!isLow) {
    if (openAlert) {
      openAlert.status = 'RESOLVED';
      await alertRepository.save(openAlert);
      publishRealtime('low-stock-resolved', { itemId: itemWithRelations.id });
    }
    return;
  }

  if (openAlert) {
    return;
  }

  const alert = await alertRepository.save(alertRepository.create({
    item: itemWithRelations,
    stockLevel: itemWithRelations.stockLevel,
    reorderPoint: itemWithRelations.reorderPoint,
    status: 'OPEN',
    emailSentAt: null,
    emailError: null
  }));
  publishRealtime('low-stock-opened', { itemId: itemWithRelations.id, stockLevel: itemWithRelations.stockLevel, reorderPoint: itemWithRelations.reorderPoint });

  // Notify MANAGER and ADMIN roles
  const notifMessage = `Low stock alert: ${itemWithRelations.name} (${itemWithRelations.sku}) — ${itemWithRelations.stockLevel} units remaining (reorder point: ${itemWithRelations.reorderPoint}).`;
  await createNotification('LOW_STOCK', notifMessage, { role: 'MANAGER' });
  await createNotification('LOW_STOCK', notifMessage, { role: 'ADMIN' });

  // Auto-draft a PurchaseOrder if item has a preferred supplier
  if (itemWithRelations.preferredSupplier) {
    const suggestedQty = Math.max(1, itemWithRelations.reorderPoint * 2 - itemWithRelations.stockLevel);
    const po = await purchaseOrderRepository.save(purchaseOrderRepository.create({
      item: itemWithRelations,
      supplier: itemWithRelations.preferredSupplier,
      suggestedQty,
      status: 'DRAFT',
      notes: null
    }));
    publishRealtime('po-drafted', { poId: po.id, itemId: itemWithRelations.id, supplierId: itemWithRelations.preferredSupplier.id, suggestedQty });
  }

  try {
    const result = await sendLowStockEmail(alert);
    alert.emailSentAt = result.sentAt;
    alert.emailError = result.error;
  } catch (error) {
    alert.emailError = error instanceof Error ? error.message : 'Unable to send low-stock email.';
  }
  await alertRepository.save(alert);
}

export async function listOpenLowStockAlerts() {
  return alertRepository.find({ where: { status: 'OPEN' }, relations: { item: true }, order: { triggeredAt: 'DESC' } });
}
