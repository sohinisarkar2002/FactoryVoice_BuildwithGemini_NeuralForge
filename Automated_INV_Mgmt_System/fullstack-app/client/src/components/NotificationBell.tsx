import { useEffect, useRef, useState } from 'react';
import { Bell } from 'lucide-react';
import api from '../api';

interface Notification {
  id: string;
  type: string;
  message: string;
  read: boolean;
  createdAt: string;
}

interface Props {
  token: string | null;
}

export default function NotificationBell({ token }: Props) {
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  const fetchNotifications = async () => {
    if (!token) return;
    try {
      const res = await api.get('/api/notifications', { headers: { Authorization: `Bearer ${token}` } });
      setNotifications(res.data);
    } catch {
      // silent – bell is non-critical
    }
  };

  const markAllRead = async () => {
    if (!token) return;
    // Optimistic update – clear unread badge immediately
    setNotifications(prev => prev.map(n => ({ ...n, read: true })));
    try {
      await api.patch('/api/notifications/mark-read', {}, {
        headers: { Authorization: `Bearer ${token}` }
      });
      // Server confirmed – no re-fetch needed; optimistic state is already correct
    } catch {
      // Server call failed – revert to actual server state
      fetchNotifications();
    }
  };

  useEffect(() => {
    fetchNotifications();
    const interval = setInterval(fetchNotifications, 15000);
    return () => clearInterval(interval);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // Close dropdown when clicking outside
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const unread = notifications.filter(n => !n.read).length;

  const typeIcon: Record<string, string> = {
    DAILY_DIGEST: '🗒️',
    LOW_STOCK: '🔴',
    ORDER_APPROVED: '✅',
    ORDER_RELEASED: '📦',
    PO_DRAFTED: '📋',
    RMA_RESOLVED: '🔧',
    INCIDENT_FILED: '⚠️',
    INCIDENT_RESOLVED: '✔️',
    INCIDENT_RESOLUTION_CONFIRMATION_REQUIRED: '🕒',
    INCIDENT_RESOLUTION_CONFIRMED: '✔️',
    INCIDENT_REOPENED: '↩️',
  };

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => { setOpen(prev => !prev); if (!open) fetchNotifications(); }}
        className="relative p-1.5 rounded-full hover:bg-white/10 transition-colors"
        title="Notifications"
      >
        <Bell size={18} />
        {unread > 0 && (
          <span className="absolute -top-0.5 -right-0.5 w-4 h-4 flex items-center justify-center bg-red-500 text-white text-[9px] font-bold rounded-full">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 top-10 w-80 bg-white rounded-lg shadow-xl border border-gray-200 z-50 overflow-hidden">
          <div className="flex items-center justify-between px-4 py-2.5 border-b border-gray-100 bg-gray-50">
            <span className="text-xs font-bold text-gray-700 uppercase tracking-wider">Notifications</span>
            {unread > 0 && (
              <button onClick={markAllRead} className="text-[10px] text-blue-600 hover:underline font-semibold">
                Mark all read
              </button>
            )}
          </div>
          <div className="max-h-72 overflow-y-auto divide-y divide-gray-100">
            {notifications.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-gray-400">No notifications yet.</div>
            ) : (
              notifications.map(n => (
                <div key={n.id} className={`px-4 py-3 text-xs flex items-start gap-2 ${!n.read ? 'bg-blue-50' : 'bg-white'}`}>
                  <span className="flex-shrink-0 text-sm">{typeIcon[n.type] ?? '📢'}</span>
                  <div className="flex-1 min-w-0">
                    <p className={`break-words ${!n.read ? 'font-semibold text-gray-800' : 'text-gray-600'}`}>{n.message}</p>
                    <p className="text-gray-400 mt-0.5">{new Date(n.createdAt).toLocaleString()}</p>
                  </div>
                  {!n.read && <span className="w-2 h-2 bg-blue-500 rounded-full flex-shrink-0 mt-0.5" />}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
