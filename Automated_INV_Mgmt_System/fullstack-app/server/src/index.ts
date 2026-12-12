import 'reflect-metadata';
import { createServer } from 'http';
import dotenv from 'dotenv';
import { AppDataSource } from './config/data-source';
import { attachRealtime } from './services/realtime';
import { startOrderFileWatcher } from './services/orderFileWatcher';
import { startDigestScheduler } from './services/digestScheduler';
import { createApp } from './app';

dotenv.config();

async function startServer() {
  try {
    await AppDataSource.initialize();
    const app = createApp();
    const port = process.env.PORT || 4000;
    const server = createServer(app);
    attachRealtime(server);
    const stopOrderFileWatcher = startOrderFileWatcher();
    const stopDigestScheduler = startDigestScheduler();
    server.listen(port, () => console.log(`AIMS API listening on http://localhost:${port}`));

    const shutdown = (signal: string) => {
      console.log(`[AIMS] ${signal} received; shutting down gracefully.`);
      stopOrderFileWatcher();
      stopDigestScheduler();
      server.close(async () => {
        if (AppDataSource.isInitialized) await AppDataSource.destroy();
        process.exit(0);
      });
    };
    process.once('SIGINT', () => shutdown('SIGINT'));
    process.once('SIGTERM', () => shutdown('SIGTERM'));
  } catch (error) {
    console.error('Database connection failed:', error);
    process.exit(1);
  }
}

startServer();
