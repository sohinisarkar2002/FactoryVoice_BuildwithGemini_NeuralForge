import { WebSocketServer, WebSocket } from 'ws';
import type { Server } from 'http';
import jwt from 'jsonwebtoken';
import { URL } from 'url';

let websocketServer: WebSocketServer | null = null;

export function attachRealtime(server: Server) {
  websocketServer = new WebSocketServer({ server, path: '/ws' });
  websocketServer.on('connection', (socket, request) => {
    const token = new URL(request.url || '/', 'http://localhost').searchParams.get('token');
    try {
      if (!token) throw new Error('Missing token');
      jwt.verify(token, process.env.JWT_SECRET!);
    } catch {
      socket.close(1008, 'Unauthorized');
      return;
    }
    socket.send(JSON.stringify({ type: 'connected', timestamp: new Date().toISOString() }));
  });
}

export function publishRealtime(type: string, payload: Record<string, unknown> = {}) {
  if (!websocketServer) return;
  const message = JSON.stringify({ type, payload, timestamp: new Date().toISOString() });
  websocketServer.clients.forEach(client => {
    if (client.readyState === WebSocket.OPEN) client.send(message);
  });
}
