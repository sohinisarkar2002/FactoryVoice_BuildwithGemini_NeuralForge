import { Request, Response } from 'express';
import { AppDataSource } from '../config/data-source';
import { Location } from '../entities/Location';
import { InventoryBalance } from '../entities/InventoryBalance';

const locationRepository = AppDataSource.getRepository(Location);
const balanceRepository = AppDataSource.getRepository(InventoryBalance);

export class LocationController {
  // GET /api/locations — all authenticated users
  static async getAll(_req: Request, res: Response) {
    try {
      const locations = await locationRepository.find({ order: { createdAt: 'ASC' } });
      return res.json(locations);
    } catch (error: any) {
      return res.status(500).json({ message: 'Error fetching locations' });
    }
  }

  // POST /api/locations — Admin / Manager
  static async create(req: Request, res: Response) {
    try {
      const { name, description } = req.body;
      if (!name?.trim()) return res.status(400).json({ message: 'Location name is required.' });
      const location = locationRepository.create({ name: name.trim(), description: description?.trim() || null });
      await locationRepository.save(location);
      return res.status(201).json(location);
    } catch (error: any) {
      return res.status(500).json({ message: 'Error creating location', error: error.message });
    }
  }

  // PUT /api/locations/:id — Admin / Manager
  static async update(req: Request, res: Response) {
    try {
      const { name, description } = req.body;
      if (!name?.trim()) return res.status(400).json({ message: 'Location name is required.' });
      const location = await locationRepository.findOneBy({ id: String(req.params.id) });
      if (!location) return res.status(404).json({ message: 'Location not found.' });
      location.name = name.trim();
      location.description = description?.trim() || null;
      await locationRepository.save(location);
      return res.json(location);
    } catch (error: any) {
      return res.status(500).json({ message: 'Error updating location', error: error.message });
    }
  }

  // DELETE /api/locations/:id — Admin only
  // Blocked when the location still holds inventory balances with quantity > 0
  static async remove(req: Request, res: Response) {
    try {
      const location = await locationRepository.findOneBy({ id: String(req.params.id) });
      if (!location) return res.status(404).json({ message: 'Location not found.' });
      // Guard: prevent deleting a location that still holds stock
      const activeBalances = await balanceRepository.count({
        where: { location: { id: location.id } }
      });
      if (activeBalances > 0) {
        return res.status(409).json({
          message: `Cannot delete "${location.name}" — it still has ${activeBalances} inventory balance record(s). Transfer or zero out stock first.`
        });
      }
      await locationRepository.remove(location);
      return res.json({ message: `Location "${location.name}" deleted.` });
    } catch (error: any) {
      return res.status(500).json({ message: 'Error deleting location', error: error.message });
    }
  }
}
