import { Router } from 'express';
import crypto from 'crypto';
import fs from 'fs';
import multer from 'multer';
import path from 'path';
import { UploadController } from '../controllers/UploadController';
import { authenticateToken, authorizeRole } from '../middleware/auth';

const uploadDirectory = path.resolve(process.env.UPLOAD_DIR || path.join(process.cwd(), 'uploads'));
fs.mkdirSync(uploadDirectory, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: uploadDirectory,
    filename: (_req, file, callback) => {
      const extension = path.extname(file.originalname).toLowerCase();
      callback(null, `${crypto.randomUUID()}${extension}`);
    }
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, callback) => {
    const allowedTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
    callback(null, allowedTypes.includes(file.mimetype));
  }
});

const router = Router();
router.post('/item-image', authenticateToken, authorizeRole(['ADMIN', 'MANAGER']), upload.single('file'), UploadController.itemImage);

export { router as uploadRoutes };
