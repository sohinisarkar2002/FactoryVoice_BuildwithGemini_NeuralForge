import { useEffect, useRef } from 'react';

export function useDashboardRealtime(onEvent: () => void) {
  const callbackRef = useRef(onEvent);

  useEffect(() => {
    callbackRef.current = onEvent;
  }, [onEvent]);

  useEffect(() => {
    const apiUrl = import.meta.env.VITE_API_URL || window.location.origin;
    const token = sessionStorage.getItem('token');
    if (!token) return;
    const websocketUrl = `${apiUrl.replace(/^http/, 'ws').replace(/\/$/, '')}/ws?token=${encodeURIComponent(token)}`;
    const socket = new WebSocket(websocketUrl);
    socket.onmessage = event => {
      try {
        const message = JSON.parse(event.data) as { type?: string };
        if (message.type !== 'connected') callbackRef.current();
      } catch {
        // Ignore malformed broadcast messages and keep the dashboard usable.
      }
    };
    return () => socket.close();
  }, []);
}
