import { Response } from 'express';
import { AppDataSource } from '../config/data-source';
import { Supplier } from '../entities/Supplier';
import { AuthRequest } from '../middleware/auth';

const supplierRepository = AppDataSource.getRepository(Supplier);

export class SupplierController {
  static async list(_req: AuthRequest, res: Response) {
    const suppliers = await supplierRepository.find({ order: { name: 'ASC' } });
    return res.json(suppliers);
  }

  static async create(req: AuthRequest, res: Response) {
    const { name, contactEmail, leadTimeDays } = req.body;
    if (!name?.trim()) return res.status(400).json({ message: 'Supplier name is required.' });
    const supplier = await supplierRepository.save(supplierRepository.create({
      name: String(name).trim(),
      contactEmail: contactEmail ? String(contactEmail).trim() : null,
      leadTimeDays: Number.isInteger(leadTimeDays) && leadTimeDays > 0 ? leadTimeDays : 7
    }));
    return res.status(201).json(supplier);
  }

  static async update(req: AuthRequest, res: Response) {
    const supplier = await supplierRepository.findOneBy({ id: String(req.params.id) });
    if (!supplier) return res.status(404).json({ message: 'Supplier not found.' });
    const { name, contactEmail, leadTimeDays } = req.body;
    if (name) supplier.name = String(name).trim();
    if (contactEmail !== undefined) supplier.contactEmail = contactEmail ? String(contactEmail).trim() : null;
    if (leadTimeDays !== undefined && Number.isInteger(leadTimeDays) && leadTimeDays > 0) supplier.leadTimeDays = leadTimeDays;
    return res.json(await supplierRepository.save(supplier));
  }

  static async remove(req: AuthRequest, res: Response) {
    const supplier = await supplierRepository.findOneBy({ id: String(req.params.id) });
    if (!supplier) return res.status(404).json({ message: 'Supplier not found.' });
    await supplierRepository.remove(supplier);
    return res.json({ message: 'Supplier deleted.' });
  }
}
