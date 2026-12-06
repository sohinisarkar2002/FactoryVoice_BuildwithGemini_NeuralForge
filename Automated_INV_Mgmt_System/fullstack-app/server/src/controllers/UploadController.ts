import { Response } from 'express';
import { AuthRequest } from '../middleware/auth';

export class UploadController {
  static itemImage(req: AuthRequest, res: Response) {
    if (!req.file) return res.status(400).json({ message: 'Select an image file to upload.' });

    return res.status(201).json({
      url: `/uploads/${req.file.filename}`,
      filename: req.file.filename,
      size: req.file.size,
      contentType: req.file.mimetype
    });
  }
}
