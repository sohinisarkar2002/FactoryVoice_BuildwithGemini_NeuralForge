import { Response } from 'express';
import { AppDataSource } from '../config/data-source';
import { Item } from '../entities/Item';
import { User } from '../entities/User';
import { Supplier } from '../entities/Supplier';
import { AuthRequest } from '../middleware/auth';
import { ILike } from 'typeorm';
import { evaluateLowStock } from '../services/lowStockAlertService';
import { getCached, invalidateItemCache, setCached } from '../services/redisCache';

const itemRepository = AppDataSource.getRepository(Item);
const userRepository = AppDataSource.getRepository(User);
const supplierRepository = AppDataSource.getRepository(Supplier);

export class ItemController {
  private static csvCell(value: unknown) {
    const text = value == null ? '' : String(value);
    return `"${text.replace(/"/g, '""')}"`;
  }

  // GET /api/items/categories — returns distinct non-null category values
  static async getCategories(_req: AuthRequest, res: Response) {
    try {
      const rows = await itemRepository
        .createQueryBuilder('item')
        .select('DISTINCT item.category', 'category')
        .where('item.category IS NOT NULL')
        .andWhere('item.deletedAt IS NULL')
        .orderBy('item.category', 'ASC')
        .getRawMany<{ category: string }>();
      return res.json(rows.map(r => r.category).filter(Boolean));
    } catch (error: any) {
      return res.status(500).json({ message: 'Error fetching categories', error: error.message });
    }
  }

  // Exact SKU lookup for barcode/RF scanners. This is intentionally separate
  // from paginated search so a scan works regardless of the current page.
  static async lookup(req: AuthRequest, res: Response) {
    const code = String(req.query.code || '').trim();
    if (!code) return res.status(400).json({ message: 'A SKU/barcode code is required.' });
    const item = await itemRepository.findOne({
      where: { sku: ILike(code) },
      relations: { lastUpdatedByUser: true }
    });
    if (!item) return res.status(404).json({ message: 'No item matches this SKU/barcode.' });
    return res.json({
      ...item,
      unitCost: item.unitCost != null ? Number(item.unitCost) : null,
      lastUpdatedByUser: item.lastUpdatedByUser ? {
        id: item.lastUpdatedByUser.id,
        name: item.lastUpdatedByUser.name,
        role: item.lastUpdatedByUser.role
      } : null
    });
  }

  // Minimal, exact-match projection for the authenticated Viewer voice assistant.
  // Avoid exposing cost, suppliers, or user audit metadata to a read-only lookup.
  static async voiceLookup(req: AuthRequest, res: Response) {
    const code = String(req.query.code || '').trim();
    if (!code || code.length > 100) {
      return res.status(400).json({ message: 'A SKU/barcode code of 1 to 100 characters is required.' });
    }
    const item = await itemRepository
      .createQueryBuilder('item')
      .where('LOWER(item.sku) = LOWER(:code)', { code })
      .andWhere('item.deletedAt IS NULL')
      .getOne();
    if (!item) return res.status(404).json({ message: 'No item matches this SKU/barcode.' });
    return res.json({
      id: item.id,
      sku: item.sku,
      name: item.name,
      stockLevel: item.stockLevel,
      aisle: item.aisle,
      rack: item.rack,
      bin: item.bin,
      reorderPoint: item.reorderPoint
    });
  }

  // Create a new item (Includes Category, Image, Wayfinding Coordinates, and Ownership)
  static async create(req: AuthRequest, res: Response) {
    try {
      const { sku, name, description, stockLevel, category, imageUrl, aisle, rack, bin, reorderPoint, unitCost, autoApproveThreshold, preferredSupplierId } = req.body;
      const userId = req.user?.id;

      if (!sku?.trim() || !name?.trim() || !category?.trim()) {
        return res.status(400).json({ message: 'SKU, name, and category are required.' });
      }
      if (!Number.isInteger(stockLevel) || stockLevel < 0) {
        return res.status(400).json({ message: 'Initial stock level must be a non-negative integer.' });
      }
      if (reorderPoint !== undefined && (!Number.isInteger(reorderPoint) || reorderPoint < 0)) return res.status(400).json({ message: 'Reorder point must be a non-negative integer.' });
      if (unitCost !== undefined && unitCost !== null && (isNaN(Number(unitCost)) || Number(unitCost) < 0)) return res.status(400).json({ message: 'Unit cost must be a non-negative number.' });
      if (autoApproveThreshold !== undefined && autoApproveThreshold !== null && (!Number.isInteger(Number(autoApproveThreshold)) || Number(autoApproveThreshold) < 0)) return res.status(400).json({ message: 'Auto-approve threshold must be a non-negative integer.' });

      // Check if SKU already exists
      const existingItem = await itemRepository.findOne({ where: { sku } });
      if (existingItem) {
        return res.status(400).json({ message: 'Item with this SKU already exists' });
      }

      const user = await userRepository.findOne({ where: { id: userId } });
      if (!user) {
        return res.status(404).json({ message: 'User not found' });
      }

      const preferredSupplier = preferredSupplierId
        ? await supplierRepository.findOneBy({ id: preferredSupplierId }) ?? null
        : null;

      const item = itemRepository.create({
        sku,
        name,
        description,
        stockLevel,
        category,
        imageUrl,
        aisle,
        rack,
        bin,
        reorderPoint: reorderPoint ?? 10,
        unitCost: unitCost != null ? Number(unitCost) : null,
        autoApproveThreshold: autoApproveThreshold != null ? Number(autoApproveThreshold) : null,
        preferredSupplier,
        createdByUser: user
      });
      
      await itemRepository.save(item);
      await invalidateItemCache();
      await evaluateLowStock(item);
      return res.status(201).json(item);
    } catch (error: any) {
      console.error('CREATE ITEM ERROR:', error);
      return res.status(500).json({ message: 'Error creating item', error: error.message });
    }
  }

  // Get items with Advanced Search, Filtering, and Pagination
  static async getAll(req: AuthRequest, res: Response) {
    try {
      const requestedPage = parseInt(req.query.page as string);
      const requestedLimit = parseInt(req.query.limit as string);
      const page = Number.isInteger(requestedPage) && requestedPage > 0 ? requestedPage : 1;
      const limit = Number.isInteger(requestedLimit) && requestedLimit > 0 ? Math.min(requestedLimit, 100) : 10;
      const search = req.query.search as string;
      const category = req.query.category as string;
      const requestedSort = req.query.sortBy as string;
      const sortBy = ['sku', 'name', 'category', 'stockLevel', 'createdAt', 'updatedAt'].includes(requestedSort) ? requestedSort : 'createdAt';
      const sortOrder = String(req.query.sortOrder).toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

      const skip = (page - 1) * limit;
      const cacheKey = `aims:items:${JSON.stringify({ page, limit, search, category, sortBy, sortOrder })}`;
      const cached = await getCached<{ data: unknown[]; meta: Record<string, number> }>(cacheKey);
      if (cached) return res.json(cached);
      let whereClause: any = {};

      if (category) {
        whereClause.category = category;
      }

      if (search) {
        whereClause = [
          { ...whereClause, name: ILike(`%${search}%`) },
          { ...whereClause, sku: ILike(`%${search}%`) }
        ];
      }

      const [items, total] = await itemRepository.findAndCount({
        where: whereClause,
        skip: skip,
        take: limit,
        relations: { createdByUser: true, lastUpdatedByUser: true, preferredSupplier: true },
        order: { [sortBy]: sortOrder }
      });

      const sanitizedItems = items.map(item => ({
        ...item,
        unitCost: item.unitCost != null ? Number(item.unitCost) : null,
        createdByUser: item.createdByUser ? {
          id: item.createdByUser.id,
          name: item.createdByUser.name,
          role: item.createdByUser.role
        } : null,
        lastUpdatedByUser: item.lastUpdatedByUser ? {
          id: item.lastUpdatedByUser.id,
          name: item.lastUpdatedByUser.name,
          role: item.lastUpdatedByUser.role
        } : null,
        preferredSupplier: item.preferredSupplier ? {
          id: item.preferredSupplier.id,
          name: item.preferredSupplier.name
        } : null
      }));

      const result = {
        data: sanitizedItems,
        meta: {
          totalItems: total,
          currentPage: page,
          itemsPerPage: limit,
          totalPages: Math.ceil(total / limit)
        }
      };
      await setCached(cacheKey, result);
      return res.json(result);
    } catch (error: any) {
      console.error('GET ALL ITEMS ERROR:', error);
      return res.status(500).json({ message: 'Error fetching items', error: error.message });
    }
  }

  static async exportCsv(req: AuthRequest, res: Response) {
    try {
      const search = String(req.query.search || '').trim();
      const category = String(req.query.category || '').trim();
      // ids param: comma-separated list of item UUIDs for a selection export
      const idsParam = String(req.query.ids || '').trim();
      const selectedIds = idsParam ? idsParam.split(',').map(s => s.trim()).filter(Boolean) : null;

      let items;
      if (selectedIds && selectedIds.length > 0) {
        // Fetch only the explicitly requested items (preserves selection order via name sort)
        items = await itemRepository.find({
          where: selectedIds.map(id => ({ id })),
          relations: { createdByUser: true, lastUpdatedByUser: true },
          order: { name: 'ASC' }
        });
      } else {
        const whereClause: any = category ? { category } : {};
        items = await itemRepository.find({
          where: search ? [
            { ...whereClause, name: ILike(`%${search}%`) },
            { ...whereClause, sku: ILike(`%${search}%`) }
          ] : whereClause,
          relations: { createdByUser: true, lastUpdatedByUser: true },
          order: { name: 'ASC' }
        });
      }

      const rows = [
        ['SKU', 'Name', 'Category', 'Description', 'Stock Level', 'Reserved Qty', 'Reorder Point', 'Unit Cost', 'Aisle', 'Rack', 'Bin', 'Created By', 'Updated At'],
        ...items.map(item => [
          item.sku, item.name, item.category, item.description,
          item.stockLevel, item.reservedQuantity, item.reorderPoint,
          item.unitCost != null ? Number(item.unitCost) : '',
          item.aisle, item.rack, item.bin,
          item.createdByUser?.name, item.updatedAt.toISOString()
        ])
      ];
      const csv = rows.map(row => row.map(ItemController.csvCell).join(',')).join('\r\n');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      const filename = selectedIds ? 'aims-inventory-selection.csv' : 'aims-inventory.csv';
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      return res.send(csv);
    } catch (error: any) {
      return res.status(500).json({ message: 'Error exporting inventory', error: error.message });
    }
  }

  // Update an existing item (Safely handles SKU changes and wayfinding)
  static async update(req: AuthRequest, res: Response) {
    try {
      const { id } = req.params;
      const { sku, name, description, category, imageUrl, aisle, rack, bin, reorderPoint, unitCost, autoApproveThreshold, preferredSupplierId } = req.body;
      const userId = req.user?.id;


      const item = await itemRepository.findOne({ 
        where: { id: id as string },
        relations: { createdByUser: true, lastUpdatedByUser: true }
      });
      
      if (!item) {
        console.warn(`[DEBUG] Item with ID ${id} not found.`);
        return res.status(404).json({ message: 'Item not found' });
      }

      // If SKU is being changed, ensure it doesn't collide with another item
      if (sku && sku !== item.sku) {
        const skuConflict = await itemRepository.findOne({ where: { sku } });
        if (skuConflict) {
          return res.status(400).json({ message: 'SKU is already in use by another item.' });
        }
        item.sku = sku;
      }

      if (name) item.name = name;
      if (description !== undefined) item.description = description;
      // stockLevel is intentionally ignored on update — stock changes must go
      // through stock movements. The client edit form sends it as part of the
      // full formData spread; silently discarding it here is safer than
      // rejecting the whole request with a 400.
      if (category) item.category = category;
      if (imageUrl !== undefined) item.imageUrl = imageUrl;
      if (aisle !== undefined) item.aisle = aisle;
      if (rack !== undefined) item.rack = rack;
      if (bin !== undefined) item.bin = bin;
      if (reorderPoint !== undefined) {
        if (!Number.isInteger(reorderPoint) || reorderPoint < 0) return res.status(400).json({ message: 'Reorder point must be a non-negative integer.' });
        item.reorderPoint = reorderPoint;
      }
      if (unitCost !== undefined) {
        if (unitCost === null) { item.unitCost = null; }
        else if (isNaN(Number(unitCost)) || Number(unitCost) < 0) return res.status(400).json({ message: 'Unit cost must be a non-negative number.' });
        else item.unitCost = Number(unitCost);
      }
      if (autoApproveThreshold !== undefined) {
        if (autoApproveThreshold === null) { item.autoApproveThreshold = null; }
        else if (!Number.isInteger(Number(autoApproveThreshold)) || Number(autoApproveThreshold) < 0) return res.status(400).json({ message: 'Auto-approve threshold must be a non-negative integer.' });
        else item.autoApproveThreshold = Number(autoApproveThreshold);
      }
      if ('preferredSupplierId' in req.body) {
        item.preferredSupplier = preferredSupplierId
          ? await supplierRepository.findOneBy({ id: preferredSupplierId }) ?? null
          : null;
      }

      if (userId) {
        const user = await userRepository.findOne({ where: { id: userId as string } });
        if (user) {
          item.lastUpdatedByUser = user; 
          if (!item.createdByUser) {
            item.createdByUser = user; 
          }
        }
      }

      await itemRepository.save(item);
      await invalidateItemCache();
      await evaluateLowStock(item);

      const sanitizedItem = {
        ...item,
        unitCost: item.unitCost != null ? Number(item.unitCost) : null,
        createdByUser: item.createdByUser ? {
          id: item.createdByUser.id,
          name: item.createdByUser.name,
          role: item.createdByUser.role
        } : null,
        lastUpdatedByUser: item.lastUpdatedByUser ? {
          id: item.lastUpdatedByUser.id,
          name: item.lastUpdatedByUser.name,
          role: item.lastUpdatedByUser.role
        } : null,
        preferredSupplier: item.preferredSupplier ? {
          id: item.preferredSupplier.id,
          name: item.preferredSupplier.name
        } : null
      };

      return res.json({ message: 'Item updated successfully', item: sanitizedItem });
    } catch (error: any) {
      console.error('UPDATE ITEM ERROR:', error);
      return res.status(500).json({ message: 'Error updating item', error: error.message });
    }
  }

  // Delete an item
  static async delete(req: AuthRequest, res: Response) {
    try {
      const { id } = req.params;
      const item = await itemRepository.findOne({ where: { id: id as string } });
      
      if (!item) {
        return res.status(404).json({ message: 'Item not found' });
      }

      await itemRepository.softRemove(item);
      await invalidateItemCache();
      return res.json({ message: 'Item deleted successfully' });
    } catch (error: any) {
      console.error('DELETE ITEM ERROR:', error);
      return res.status(500).json({ message: 'Error deleting item', error: error.message });
    }
  }
}
