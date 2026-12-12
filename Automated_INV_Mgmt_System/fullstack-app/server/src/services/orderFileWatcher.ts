import fs from 'fs';
import path from 'path';
import { AppDataSource } from '../config/data-source';
import { QuarantineLog } from '../entities/QuarantineLog';
import { Order, OrderPriority } from '../entities/Order';
import { OrderController } from '../controllers/OrderController';

const INCOMING_DIR = path.join(process.cwd(), 'incoming_orders');
const OUTGOING_DIR = path.join(process.cwd(), 'outgoing_confirmations');
const ARCHIVE_DIR = path.join(INCOMING_DIR, 'archive');
const REJECTED_DIR = path.join(INCOMING_DIR, 'rejected');
const QUARANTINE_DIR = path.join(INCOMING_DIR, 'quarantine');

// Ensure directories exist on startup
if (!fs.existsSync(INCOMING_DIR)) fs.mkdirSync(INCOMING_DIR, { recursive: true });
if (!fs.existsSync(OUTGOING_DIR)) fs.mkdirSync(OUTGOING_DIR, { recursive: true });
if (!fs.existsSync(ARCHIVE_DIR)) fs.mkdirSync(ARCHIVE_DIR, { recursive: true });
if (!fs.existsSync(REJECTED_DIR)) fs.mkdirSync(REJECTED_DIR, { recursive: true });
if (!fs.existsSync(QUARANTINE_DIR)) fs.mkdirSync(QUARANTINE_DIR, { recursive: true });

export let fileParsedOrders: any[] = [];
const processingFiles = new Set<string>();
// Maximum number of entries to keep in the in-memory deduplication list.
// Older entries are pruned once the cap is reached.  The DB unique constraint
// on orderRef is the real safety net; this array is only a fast-path check.
const FILE_PARSED_ORDERS_MAX = 500;

async function quarantineFile(filePath: string, file: string, error: unknown) {
  if (!fs.existsSync(QUARANTINE_DIR)) fs.mkdirSync(QUARANTINE_DIR, { recursive: true });
  const rawPayload = fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf-8') : '';
  const baseName = path.basename(file);
  // If a quarantine file with this name already exists, add a timestamp suffix so
  // the rename never silently fails and the file is always moved out of root.
  let target = path.join(QUARANTINE_DIR, baseName);
  if (fs.existsSync(target)) {
    const ext = path.extname(baseName);
    const stem = path.basename(baseName, ext);
    target = path.join(QUARANTINE_DIR, `${stem}_${Date.now()}${ext}`);
  }
  try {
    if (fs.existsSync(filePath)) fs.renameSync(filePath, target);
  } catch {
    // If concurrent watcher or test moved the file, safely continue to persist log
  }
  if (AppDataSource.isInitialized) {
    await AppDataSource.getRepository(QuarantineLog).save({
      fileName: baseName,
      errorReason: error instanceof Error ? error.message : 'Invalid order payload',
      rawPayload
    });
  }
}

// Helper to parse order file content.
// Throws if any required field (ORDERREF, SKU, positive integer QTY) is missing —
// callers catch the error and quarantine the file. No random fallback orderRef is
// generated; a missing ORDERREF is a malformed payload, not a default.
function parseOrderFile(filePath: string, file: string) {
  return parseOrderContent(fs.readFileSync(filePath, 'utf-8'), file);
}

// Pure validator/parser shared with the admin AI quarantine fixer, so a proposed
// correction is checked by exactly the same rules as a real incoming file.
export function parseOrderContent(content: string, file: string) {
  let orderData;

  if (file.endsWith('.json')) {
    orderData = JSON.parse(content);
  } else {
    const lines = content.split('\n').map(l => l.trim());
    const parseField = (prefix: string) => {
      const line = lines.find(l => l.toUpperCase().startsWith(prefix));
      return line ? line.substring(prefix.length).trim() : undefined;
    };

    orderData = {
      // No random fallback — a missing ORDERREF: is a validation error that must
      // be quarantined, not silently assigned a random identifier that causes
      // duplicate DB rows on every watcher poll.
      orderRef: parseField('ORDERREF:') || null,
      sku: parseField('SKU:') || null,
      name: parseField('NAME:') || null,
      category: parseField('CATEGORY:') || 'None',
      stock: parseInt(parseField('STOCK:') || parseField('QTY:') || '0'),
      clientName: parseField('CLIENT:') || null,
      priority: parseField('PRIORITY:') || 'Normal'
    };
  }

  const orderRef = String(orderData.orderRef || '').trim();
  const targetSku = String(orderData.sku || orderData.targetSku || '').trim();
  const quantity = Number(orderData.stock ?? orderData.quantity ?? orderData.qty);
  if (!orderRef || !targetSku || !Number.isInteger(quantity) || quantity <= 0) {
    throw new Error(
      'Order file must contain ORDERREF, SKU, and a positive integer quantity (STOCK or QTY). ' +
      `Got: orderRef="${orderRef || '(missing)'}", sku="${targetSku || '(missing)'}", qty=${quantity}.`
    );
  }

  return {
    orderRef,
    clientName: orderData.clientName,
    targetSku,
    itemName: orderData.name,
    category: orderData.category,
    itemsCount: quantity,
    priority: orderData.priority,
    fileSource: file
  };
}

// Scans the root incoming_orders folder for new .txt/.json files, validates and
// persists each as an AWAITING_ADMIN order, then leaves the file in place.
// Files are moved out of root only when Admin approves (→ archive) or rejects
// (→ rejected). Malformed files are moved to quarantine immediately.
// The archive subfolder is intentionally NOT scanned here — files there are
// already approved and their DB status has moved past AWAITING_ADMIN.
export async function pollIncomingOrders() {
  if (!fs.existsSync(INCOMING_DIR)) return;

  // 1. Scan root incoming_orders folder and leave valid files pending approval
  const rootFiles = fs.readdirSync(INCOMING_DIR);
  for (const file of rootFiles) {
    if (['archive', 'rejected', 'quarantine'].includes(file)) continue;

    if (file.endsWith('.txt') || file.endsWith('.json')) {
      const filePath = path.join(INCOMING_DIR, file);
      try {
        if (!fileParsedOrders.some(o => o.fileSource === file) && !processingFiles.has(file)) {
          processingFiles.add(file);
          const newOrder = parseOrderFile(filePath, file);
          const repository = AppDataSource.getRepository(Order);
          const existing = await repository.findOne({ where: { orderRef: newOrder.orderRef } });
          if (!existing) {
            const savedOrder = await repository.save(repository.create({
              orderRef: newOrder.orderRef,
              clientName: newOrder.clientName || null,
              targetSku: newOrder.targetSku,
              itemName: newOrder.itemName || null,
              category: newOrder.category || null,
              quantity: newOrder.itemsCount,
              priority: String(newOrder.priority).toUpperCase() === 'HIGH' ? 'HIGH' as OrderPriority : 'NORMAL',
              fileSource: newOrder.fileSource
            }));
            // Auto-approve if qty ≤ item's autoApproveThreshold
            const autoApproved = await OrderController.maybeAutoApprove(savedOrder);
            if (autoApproved) {
              console.log(`[EDI GATEWAY] Order ${newOrder.orderRef} auto-approved (qty within threshold)`);
            }
          }
          fileParsedOrders.push(newOrder);
          // Prune the oldest entries once the cap is exceeded so the process
          // memory does not grow unboundedly on long-running instances.
          if (fileParsedOrders.length > FILE_PARSED_ORDERS_MAX) {
            fileParsedOrders = fileParsedOrders.slice(-FILE_PARSED_ORDERS_MAX);
          }
          console.log(`[EDI GATEWAY] Incoming order is pending Admin approval: ${file}`);
        }
      } catch (err) {
        console.error(`[EDI GATEWAY ERROR] Failed to parse file ${file}:`, err);
        await quarantineFile(filePath, file, err);
      } finally {
        processingFiles.delete(file);
      }
    }
  }

  // Note: archived files have already been approved and persisted in the database
  // with status AWAITING_MANAGER (or further). We deliberately do NOT re-add them
  // to fileParsedOrders here – the Admin queue is driven by the database status
  // column, so old approved/archived files never appear as "pending" again.
}

export function startOrderFileWatcher() {
  void pollIncomingOrders();
  const watcher = fs.watch(INCOMING_DIR, (eventType, filename) => {
    if (filename && (filename.endsWith('.txt') || filename.endsWith('.json'))) {
      console.log(`[EDI GATEWAY] File event detected: ${filename} (${eventType})`);
      void pollIncomingOrders();
    }
  });
  const timer = setInterval(() => void pollIncomingOrders(), 5000);
  return () => {
    watcher.close();
    clearInterval(timer);
  };
}

// Function to generate manifest / confirmation file inside outgoing_confirmations
export type ManifestStage = 'RELEASE_MANIFEST' | 'DISPATCH_CONFIRMATION';

export function generateOutgoingConfirmation(
  order: { orderRef: string; clientName: string; targetSku: string; itemsCount: number; category?: string },
  stage: ManifestStage = 'DISPATCH_CONFIRMATION'
) {
  const isRelease = stage === 'RELEASE_MANIFEST';
  const prefix = isRelease ? 'REL' : 'CONF';
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `${prefix}_${order.orderRef}_${timestamp}.txt`;
  const filePath = path.join(OUTGOING_DIR, filename);

  const header = isRelease
    ? '=== AIMS ENTERPRISE ORDER RELEASE MANIFEST ==='
    : '=== AIMS ENTERPRISE FULFILLMENT CONFIRMATION ===';
  const idLabel = isRelease ? 'Release Manifest ID' : 'Confirmation ID';
  const qtyLabel = isRelease ? 'Quantity Allocated' : 'Quantity Dispatched';
  const status = isRelease ? 'RELEASED_TO_FLOOR_PENDING_PICK' : 'FULLY_FULFILLED_AND_DISPATCHED';
  const pipeline = isRelease
    ? 'Admin Verified -> Manager Released (Pending Floor Pick)'
    : 'Admin Verified -> Manager Released -> Floor Picked';

  const confirmationContent = `${header}
${idLabel}: ${prefix}-${Date.now()}
Order Reference: ${order.orderRef}
Stage: ${stage}
Client Partner: ${order.clientName}
SKU Processed: ${order.targetSku}
Category Verified: ${order.category || 'N/A'}
${qtyLabel}: ${order.itemsCount} Units
Status: ${status}
Governance Pipeline: ${pipeline}
Timestamp: ${new Date().toLocaleString()}
=================================================`;

  fs.writeFileSync(filePath, confirmationContent, 'utf-8');
  console.log(`[EDI GATEWAY] Outbound manifest generated (${stage}): ${filename}`);
}

// Function to move a rejected order file to the rejected folder
export function rejectOrderFile(fileSource: string) {
  const archivePath = path.join(ARCHIVE_DIR, fileSource);
  const rootPath = path.join(INCOMING_DIR, fileSource);
  const targetPath = path.join(REJECTED_DIR, fileSource);

  if (fs.existsSync(archivePath)) {
    fs.renameSync(archivePath, targetPath);
    console.log(`[EDI GATEWAY] Rejected order file moved to rejected folder: ${fileSource}`);
    return true;
  } else if (fs.existsSync(rootPath)) {
    fs.renameSync(rootPath, targetPath);
    console.log(`[EDI GATEWAY] Rejected order file moved to rejected folder: ${fileSource}`);
    return true;
  }
  return false;
}

export function archiveApprovedOrderFile(fileSource: string) {
  const rootPath = path.join(INCOMING_DIR, path.basename(fileSource));
  const targetPath = path.join(ARCHIVE_DIR, path.basename(fileSource));
  if (!fs.existsSync(rootPath)) return false;
  fs.renameSync(rootPath, targetPath);
  console.log(`[EDI GATEWAY] Approved order file archived: ${fileSource}`);
  return true;
}
