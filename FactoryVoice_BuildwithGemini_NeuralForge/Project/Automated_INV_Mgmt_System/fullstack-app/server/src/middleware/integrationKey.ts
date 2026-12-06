import { Request, Response, NextFunction } from 'express';

export function requireIntegrationKey(req: Request, res: Response, next: NextFunction) {
  const expected = process.env.INTEGRATION_API_KEY;
  const provided = req.header('x-integration-key');
  if (!expected || !provided || provided !== expected) return res.status(401).json({ message: 'Valid integration key required.' });
  next();
}
