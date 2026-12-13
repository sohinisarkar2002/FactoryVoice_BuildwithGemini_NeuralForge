import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { isAxiosError } from 'axios';
import api from '../api';
import toast from 'react-hot-toast';
import { History as HistoryIcon, ShieldAlert, CheckCircle2, Package, BarChart3, RefreshCw, AlertTriangle, ClipboardList, RotateCw, MapPin, ChevronDown, ChevronUp, CheckSquare, Mic } from 'lucide-react';
import InventoryMetrics from '../components/InventoryMetrics';
import NotificationBell from '../components/NotificationBell';
import { useDashboardRealtime } from '../hooks/useDashboardRealtime';
import { IncidentTriageBox, CycleCountAdviceBox, RmaAdviceBox, DailyDigestCard, ShiftHandoverPanel, EnterpriseAgentPanel } from '../components/AiAssist';

interface Item {
  id: string;
  sku: string;
  name: string;
  category: string;
  stockLevel: number;
  reorderPoint?: number;
  unitCost?: number | null;
  autoApproveThreshold?: number | null;
  description?: string;
  imageUrl?: string;
  aisle?: string;
  rack?: string;
  bin?: string;
  preferredSupplier?: { id: string; name: string } | null;
  lastUpdatedByUser?: { name: string };
}

interface ExternalOrder {
  id: string;
  orderRef: string;
  clientName: string;
  targetSku: string;
  category?: string;
  itemsCount: number;
  priority: 'High' | 'Normal';
  adminApproved: boolean;
  managerApproved: boolean;
  status: string;
  fileSource?: string;
  slaDeadline?: string | null;
  isOverSla?: boolean;
}

interface LowStockAlert {
  id: string;
  stockLevel: number;
  reorderPoint: number;
  triggeredAt: string;
  item: { sku: string; name: string };
}

interface Movement {
  id: string;
  item: { id: string; sku: string; name?: string; aisle?: string; rack?: string; bin?: string };
  location: { name: string };
  user: { name: string };
  movementType: string;
  quantity: number;
  reasonCode?: string;
  createdAt: string;
}

interface MachineAsset {
  id: string;
  machineCode: string;
  machineName: string;
  location: string | null;
  isActive: boolean;
}

interface PurchaseOrder {
  id: string;
  status: 'DRAFT' | 'SENT' | 'FULFILLED';
  suggestedQty: number;
  notes: string | null;
  createdAt: string;
  item: { sku: string; name: string };
  supplier: { name: string } | null;
}

interface RMA {
  id: string;
  quantity: number;
  reason: string;
  status: 'PENDING_INSPECTION' | 'RESTOCKED' | 'DAMAGED_SCRAPPED';
  source?: 'MANUAL' | 'FACTORYVOICE';
  resolutionNote: string | null;
  createdAt: string;
  item: { sku: string; name: string };
  reportedBy: { name: string };
}

interface Forecast {
  avgDailyOut: number;
  daysRemaining: number | null;
  stockOutDate: string | null;
  currentStock: number;
  reorderPoint: number;
}

export default function ManagerDashboard() {
  const navigate = useNavigate();
  const factoryVoiceFrame = useRef<HTMLIFrameElement>(null);
  const factoryVoiceUrl = import.meta.env.VITE_FACTORYVOICE_URL || 'http://localhost:8000';
  const factoryVoiceOrigin = new URL(factoryVoiceUrl, window.location.origin).origin;

  const [activeTab, setActiveTab] = useState<'approvals' | 'inventory' | 'movements' | 'audit' | 'agent'>('approvals');
  const [isManagerVoiceOpen, setIsManagerVoiceOpen] = useState(false);

  const [items, setItems] = useState<Item[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [searchTerm, setSearchTerm] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [sortField, setSortField] = useState('name');
  const [sortOrder, setSortOrder] = useState<'ASC' | 'DESC'>('ASC');
  const [categories, setCategories] = useState<string[]>([]);

  const [pendingOrders, setPendingOrders] = useState<ExternalOrder[]>([]);
  const [pendingWithAdmin, setPendingWithAdmin] = useState<number>(0);

  const [lowStockAlerts, setLowStockAlerts] = useState<LowStockAlert[]>([]);

  const [isMovementModalOpen, setIsMovementModalOpen] = useState(false);
  const [isHistoryModalOpen, setIsHistoryModalOpen] = useState(false);
  const [movements, setMovements] = useState<Movement[]>([]);
  const [allMovements, setAllMovements] = useState<Movement[]>([]);
  const [locations, setLocations] = useState<{ id: string; name: string }[]>([]);
  const [editingItem, setEditingItem] = useState<Item | null>(null);

  // Incidents
  interface ApiIncidentFull {
    id: string;
    incidentType: 'SKU' | 'MACHINE' | 'LOCATION' | 'OTHER';
    warehouseLocation?: string | null;
    message: string;
    status: 'PENDING_REVIEW' | 'IN_PROGRESS' | 'ESCALATED' | 'AWAITING_VIEWER_CONFIRMATION' | 'RESOLVED';
    source: 'MANUAL' | 'FACTORYVOICE';
    createdAt: string;
    resolutionNote: string | null;
    resolutionFeedback: string | null;

    item: {
      id?: string;
      sku: string;
      name: string;
    } | null;

    machine: {
      id?: string;
      machineCode: string;
      machineName: string;
      location?: string | null;
    } | null;

    reportedBy: {
      id?: string;
      name: string;
    } | null;

    operatorLanguage?: string | null;
    aiSummary?: string | null;
    aiSuggestedSeverity?: string | null;
  }

  const [incidents, setIncidents] = useState<ApiIncidentFull[]>([]);
  const [showInactiveIncidents, setShowInactiveIncidents] = useState(false);
  const [machines, setMachines] = useState<MachineAsset[]>([]);
  const [machineForm, setMachineForm] = useState({ machineCode: '', machineName: '', location: '' });
  const [incidentResolveModal, setIncidentResolveModal] = useState<{ id: string; sku: string } | null>(null);
  const [incidentNote, setIncidentNote] = useState('');

  // Purchase orders
  const [purchaseOrders, setPurchaseOrders] = useState<PurchaseOrder[]>([]);
  const [poFulfillModal, setPoFulfillModal] = useState<{ id: string; sku: string; suggestedQty: number } | null>(null);
  const [poReceivedQty, setPoReceivedQty] = useState('');

  // Cycle counts
  interface ApiCycleCount { id: string; physicalCount: number; systemCount: number; variance: number; notes: string | null; status: 'SUBMITTED' | 'APPROVED' | 'REJECTED'; createdAt: string; item: { sku: string; name: string }; submittedBy: { name: string }; reviewedBy: { name: string } | null; }
  const [cycleCounts, setCycleCounts] = useState<ApiCycleCount[]>([]);
  const [ccReviewModal, setCcReviewModal] = useState<{ id: string; sku: string; variance: number } | null>(null);
  const [ccReviewNote, setCcReviewNote] = useState('');

  // RMAs
  const [rmas, setRmas] = useState<RMA[]>([]);
  const [rmaResolveModal, setRmaResolveModal] = useState<{ id: string; sku: string } | null>(null);
  const [rmaResolution, setRmaResolution] = useState({ status: 'RESTOCKED' as 'RESTOCKED' | 'DAMAGED_SCRAPPED', note: '' });

  // Forecasts
  const [forecasts, setForecasts] = useState<Record<string, Forecast>>({});

  // Expanded item detail row
  const [expandedInventoryRow, setExpandedInventoryRow] = useState<string | null>(null);

  const [movementData, setMovementData] = useState({ locationId: '', targetLocationId: '', movementType: 'IN' as 'IN' | 'OUT' | 'TRANSFER', quantity: 0, reasonCode: '', updateCoords: false, aisle: '', rack: '', bin: '' });

  const userString = sessionStorage.getItem('user');
  const user = userString ? JSON.parse(userString) : null;
  const token = sessionStorage.getItem('token');

  useEffect(() => {
    if (!isManagerVoiceOpen || !token || user?.role !== 'MANAGER') return;
    const handleFactoryVoiceMessage = (event: MessageEvent) => {
      if (event.origin !== factoryVoiceOrigin || event.source !== factoryVoiceFrame.current?.contentWindow) return;
      if (event.data?.type === 'factoryvoice-ready') {
        factoryVoiceFrame.current?.contentWindow?.postMessage({ type: 'factoryvoice-auth', token }, factoryVoiceOrigin);
      } else if (event.data?.type === 'factoryvoice-manager-queue-updated') {
        fetchCycleCounts(); fetchRmas(); fetchInventory();
      } else if (event.data?.type === 'factoryvoice-manager-incident-updated') {
        void api.get('/api/orders/incidents', { headers: { Authorization: `Bearer ${token}` } })
          .then(res => setIncidents(res.data)).catch(() => toast.error('Could not refresh AIMS incidents.'));
      }
    };
    window.addEventListener('message', handleFactoryVoiceMessage);
    return () => window.removeEventListener('message', handleFactoryVoiceMessage);
  }, [factoryVoiceOrigin, isManagerVoiceOpen, token, user?.role]);

  const fetchInventory = async (search = searchTerm, category = categoryFilter, page = currentPage, sort = sortField, order = sortOrder) => {
    try {
      setLoading(true);
      setError('');
      const response = await api.get('/api/items', { headers: { Authorization: `Bearer ${token}` }, params: { search: search || undefined, category: category || undefined, page, limit: 5, sortBy: sort, sortOrder: order } });
      setItems(response.data.data);
      setTotalPages(response.data.meta?.totalPages || 1);
    } catch { setError('Failed to load inventory data.'); } finally { setLoading(false); }
  };

  const fetchCategories = async () => {
    try { const res = await api.get('/api/items/categories', { headers: { Authorization: `Bearer ${token}` } }); setCategories(res.data); } catch { /* silent */ }
  };

  const fetchAllMovements = async () => {
    try { const res = await api.get('/api/movements', { headers: { Authorization: `Bearer ${token}` } }); setAllMovements(res.data); } catch { /* silent */ }
  };

  const fetchIncomingOrdersForManager = async () => {
    try {
      const [queueResponse, statusResponse] = await Promise.all([
        api.get('/api/orders/manager-queue', { headers: { Authorization: `Bearer ${token}` } }),
        api.get('/api/orders/pipeline-status', { headers: { Authorization: `Bearer ${token}` } })
      ]);
      setPendingOrders(queueResponse.data);
      setPendingWithAdmin(statusResponse.data.pendingWithAdmin ?? 0);
    } catch { /* silent */ }
  };

  const fetchLowStockAlerts = async () => {
    try { const res = await api.get('/api/low-stock-alerts', { headers: { Authorization: `Bearer ${token}` } }); setLowStockAlerts(res.data); } catch { /* silent */ }
  };

  const refreshLowStockAlerts = async () => {
    try {
      const res = await api.post('/api/low-stock-alerts/evaluate-all', null, { headers: { Authorization: `Bearer ${token}` } });
      setLowStockAlerts(res.data.alerts ?? []);
    } catch { fetchLowStockAlerts(); }
  };

  const fetchPurchaseOrders = async () => {
    try { const res = await api.get('/api/purchase-orders', { headers: { Authorization: `Bearer ${token}` } }); setPurchaseOrders(res.data); } catch { /* silent */ }
  };

  const fetchCycleCounts = async () => {
    try { const res = await api.get('/api/cycle-counts', { headers: { Authorization: `Bearer ${token}` } }); setCycleCounts(res.data); } catch { /* silent */ }
  };

  const fetchRmas = async () => {
    try { const res = await api.get('/api/rma', { headers: { Authorization: `Bearer ${token}` } }); setRmas(res.data); } catch { /* silent */ }
  };

  const fetchIncidents = async () => {
    try { const res = await api.get('/api/orders/incidents', { headers: { Authorization: `Bearer ${token}` } }); setIncidents(res.data); } catch { /* silent */ }
  };

  const fetchMachines = async () => {
    try { const res = await api.get('/api/orders/machines', { headers: { Authorization: `Bearer ${token}` } }); setMachines(res.data); } catch { /* silent */ }
  };

  const registerMachine = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    try {
      await api.post('/api/orders/machines', machineForm, { headers: { Authorization: `Bearer ${token}` } });
      setMachineForm({ machineCode: '', machineName: '', location: '' });
      toast.success('Machine registered for incident reporting.');
      fetchMachines();
    } catch (error) {
      toast.error(isAxiosError(error) ? error.response?.data?.message || 'Could not register machine.' : 'Could not register machine.');
    }
  };

  const fetchForecastForItem = async (itemId: string) => {
    if (forecasts[itemId]) return;
    try { const res = await api.get(`/api/items/${itemId}/forecast`, { headers: { Authorization: `Bearer ${token}` } }); setForecasts(prev => ({ ...prev, [itemId]: res.data })); } catch { /* silent */ }
  };

  useEffect(() => {
    if (!token || user?.role !== 'MANAGER') { navigate('/login'); return; }
    fetchIncomingOrdersForManager();
    fetchAllMovements();
    fetchLowStockAlerts();
    fetchPurchaseOrders();
    fetchRmas();
    fetchIncidents();
    fetchMachines();
    fetchCycleCounts();
    fetchCategories();
    const interval = setInterval(() => {
      fetchIncomingOrdersForManager();
      fetchLowStockAlerts();
      fetchAllMovements();
      fetchPurchaseOrders();
      fetchRmas();
      fetchIncidents();
      fetchMachines();
      fetchCycleCounts();
    }, 10000);
    return () => clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, user?.role, navigate]);

  useEffect(() => {
    const t = setTimeout(() => { setCurrentPage(1); fetchInventory(searchTerm, categoryFilter, 1, sortField, sortOrder); }, 500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchTerm, categoryFilter, token]);

  useEffect(() => {
    if (token && user?.role === 'MANAGER') fetchInventory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPage, sortField, sortOrder]);

  // fetchForecastForItem is stable — intentionally omitted from deps to avoid infinite loops
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { items.forEach(item => fetchForecastForItem(item.id)); }, [items]);

  const handleLogout = () => { sessionStorage.removeItem('token'); sessionStorage.removeItem('user'); navigate('/login'); };
  const handleSort = (field: string) => { if (sortField === field) setSortOrder(sortOrder === 'ASC' ? 'DESC' : 'ASC'); else { setSortField(field); setSortOrder('ASC'); } };

  const handleManagerRelease = async (id: string) => {
    const order = pendingOrders.find(o => o.id === id);
    if (!order) return;
    try {
      await api.post(`/api/orders/${id}/release`, {}, { headers: { Authorization: `Bearer ${token}` } });
      setPendingOrders(pendingOrders.filter(o => o.id !== id));
      toast.success(`Order ${order.orderRef} released to Warehouse Floor!`);
      fetchAllMovements();
    } catch { toast.error('Failed to complete manager release.'); }
  };

  const fetchLocations = async () => { const res = await api.get('/api/locations', { headers: { Authorization: `Bearer ${token}` } }); setLocations(res.data); };
  const fetchMovementHistory = async (itemId: string) => { const res = await api.get('/api/movements', { headers: { Authorization: `Bearer ${token}` } }); setMovements(res.data.filter((m: Movement) => m.item.id === itemId)); setIsHistoryModalOpen(true); };

  const handleLogMovement = async (e: React.FormEvent) => {
    e.preventDefault(); if (!editingItem) return;
    try {
      const payload: Record<string, unknown> = {
        itemId: editingItem.id,
        locationId: movementData.locationId,
        targetLocationId: movementData.targetLocationId || undefined,
        movementType: movementData.movementType,
        quantity: movementData.quantity,
      };
      if (movementData.reasonCode) payload.reasonCode = movementData.reasonCode;
      await api.post('/api/movements', payload, { headers: { Authorization: `Bearer ${token}` } });
      if (movementData.updateCoords) {
        await api.put(`/api/items/${editingItem.id}`, {
          aisle: movementData.aisle || null,
          rack: movementData.rack || null,
          bin: movementData.bin || null,
        }, { headers: { Authorization: `Bearer ${token}` } });
        toast.success('Stock adjusted & warehouse location updated!');
      } else {
        toast.success('Stock adjustment recorded!');
      }
      setIsMovementModalOpen(false); fetchInventory(); fetchAllMovements();
    } catch (error) { toast.error(isAxiosError(error) ? error.response?.data?.message || 'Failed' : 'Failed'); }
  };

  const handlePoStatusUpdate = async (id: string, status: 'SENT') => {
    try { await api.patch(`/api/purchase-orders/${id}`, { status }, { headers: { Authorization: `Bearer ${token}` } }); toast.success(`PO marked ${status}.`); fetchPurchaseOrders(); }
    catch { toast.error('Failed to update PO.'); }
  };

  const handlePoFulfill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!poFulfillModal) return;
    const qty = parseInt(poReceivedQty);
    if (!Number.isInteger(qty) || qty <= 0) { toast.error('Enter a valid received quantity.'); return; }
    try {
      await api.patch(`/api/purchase-orders/${poFulfillModal.id}`, { status: 'FULFILLED', receivedQty: qty }, { headers: { Authorization: `Bearer ${token}` } });
      toast.success(`PO fulfilled — ${qty} units of ${poFulfillModal.sku} added to stock.`);
      setPoFulfillModal(null); setPoReceivedQty('');
      fetchPurchaseOrders(); fetchInventory(); fetchLowStockAlerts();
    } catch (err) { toast.error(isAxiosError(err) ? err.response?.data?.message || 'Failed to fulfill PO.' : 'Failed to fulfill PO.'); }
  };

  const handleCcReview = async (e: React.FormEvent, decision: 'APPROVED' | 'REJECTED') => {
    e.preventDefault();
    if (!ccReviewModal) return;
    try {
      await api.patch(`/api/cycle-counts/${ccReviewModal.id}/review`, { decision, reviewNote: ccReviewNote }, { headers: { Authorization: `Bearer ${token}` } });
      toast.success(`Cycle count ${decision.toLowerCase()}.`);
      setCcReviewModal(null); setCcReviewNote('');
      fetchCycleCounts(); fetchInventory(); fetchLowStockAlerts();
    } catch (err) { toast.error(isAxiosError(err) ? err.response?.data?.message || 'Failed to review cycle count.' : 'Failed to review cycle count.'); }
  };

  const handleResolveIncident = async (e: React.FormEvent) => {
    e.preventDefault(); if (!incidentResolveModal) return;
    try {
      await api.patch(`/api/orders/incidents/${incidentResolveModal.id}/resolve`, { resolutionNote: incidentNote }, { headers: { Authorization: `Bearer ${token}` } });
      toast.success('Resolution sent to the reporter for confirmation.'); setIncidentResolveModal(null); setIncidentNote(''); fetchIncidents();
    } catch (error) {
      toast.error(isAxiosError(error) ? error.response?.data?.message || 'Failed to request resolution confirmation.' : 'Failed to request resolution confirmation.');
    }
  };

  const handleRmaResolve = async (e: React.FormEvent) => {
    e.preventDefault(); if (!rmaResolveModal) return;
    try {
      await api.patch(`/api/rma/${rmaResolveModal.id}/resolve`, { status: rmaResolution.status, resolutionNote: rmaResolution.note }, { headers: { Authorization: `Bearer ${token}` } });
      toast.success('RMA resolved.'); setRmaResolveModal(null); fetchRmas();
    } catch { toast.error('Failed to resolve RMA.'); }
  };

  const slaLabel = (order: ExternalOrder) => {
    if (!order.slaDeadline) return null;
    if (order.isOverSla) return <span className="ml-2 text-[10px] text-red-700 font-bold">⚠ SLA Breached</span>;
    // eslint-disable-next-line react-hooks/purity
    const now = Date.now();
    const diff = new Date(order.slaDeadline).getTime() - now;
    const h = Math.floor(diff / 3600000);
    const m = Math.floor((diff % 3600000) / 60000);
    return <span className="ml-2 text-[10px] text-amber-600">{h}h {m}m SLA</span>;
  };

  useDashboardRealtime(() => {
    if (token) { fetchInventory(); fetchIncomingOrdersForManager(); fetchAllMovements(); fetchLowStockAlerts(); fetchPurchaseOrders(); fetchRmas(); fetchIncidents(); fetchCycleCounts(); }
  });

  return (
    <div className="dashboard-shell manager-shell">
      <nav className="dashboard-nav manager-nav border-b border-emerald-900">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex justify-between h-16 items-center">
            <div className="flex items-center gap-3">
              <h1 className="text-xl font-bold">AIMS Manager Portal</h1>
              {(pendingOrders.length > 0 || lowStockAlerts.length > 0) && (
                <span className="hidden sm:inline-flex items-center gap-1 bg-emerald-400 text-slate-900 text-[10px] font-bold px-2 py-0.5 rounded-full animate-pulse">● Action needed</span>
              )}
            </div>
            <div className="flex items-center space-x-4">
              <span className="text-sm hidden md:block">
                {pendingWithAdmin > 0 && <span className="text-amber-300 font-semibold mr-2">{pendingWithAdmin} pending admin</span>}
                {pendingOrders.length > 0 && <span className="text-emerald-300 font-semibold mr-2">{pendingOrders.length} to release</span>}
                {lowStockAlerts.length > 0 && <span className="text-red-400 font-semibold mr-2">{lowStockAlerts.length} low stock</span>}
                {pendingWithAdmin === 0 && pendingOrders.length === 0 && lowStockAlerts.length === 0 && <span className="text-emerald-400 font-semibold">All clear</span>}
              </span>
              <NotificationBell token={token} />
              <button onClick={() => setIsManagerVoiceOpen(true)} className="inline-flex items-center gap-2 rounded-md bg-emerald-500 px-3 py-2 text-sm font-semibold text-slate-900 hover:bg-emerald-400" aria-label="Open FactoryVoice Manager assistant">
                <Mic size={16} /> FactoryVoice
              </button>
              <span className="text-sm text-emerald-100 border-l border-emerald-800 pl-4"><span className="font-semibold">{user?.name || 'Manager'}</span></span>
              <button onClick={handleLogout} className="text-sm font-medium text-red-400 hover:text-red-300 transition-colors">Logout</button>
            </div>
          </div>
        </div>
      </nav>

      <div className="dashboard-body">
        {/* ── Left Sidebar Nav ── */}
        <aside className="dashboard-sidebar manager-sidebar">
          {[
            { key: 'approvals', label: 'Approvals & Releases', icon: <ShieldAlert size={15} />, badge: pendingOrders.length, badgeClass: 'bg-emerald-100 text-emerald-800' },
            { key: 'inventory', label: 'Stock Oversight', icon: <Package size={15} /> },
            { key: 'movements', label: 'Stock Movements', icon: <HistoryIcon size={15} />, badge: 0, badgeClass: '' },
            { key: 'audit', label: 'Incidents, RMAs & Cycle Counts', icon: <BarChart3 size={15} />, badge: rmas.filter(r => r.status === 'PENDING_INSPECTION').length + cycleCounts.filter(c => c.status === 'SUBMITTED').length + incidents.filter(i => i.status === 'PENDING_REVIEW').length, badgeClass: 'bg-amber-100 text-amber-800' },
            { key: 'agent', label: 'Enterprise Assistant', icon: <Mic size={15} /> },
          ].map(t => (
            <button key={t.key} onClick={() => setActiveTab(t.key as typeof activeTab)}
              className={`sidebar-item${activeTab === t.key ? ' active' : ''}`}>
              {t.icon}
              <span className="flex-1 leading-snug">{t.label}</span>
              {t.badge != null && t.badge > 0 && (
                <span className={`sidebar-badge ${t.badgeClass}`}>{t.badge}</span>
              )}
            </button>
          ))}
        </aside>

        {/* ── Main Content ── */}
        <div className="dashboard-content">
          <main className="max-w-6xl mx-auto py-6 px-6">
            <DailyDigestCard token={token} />
            <ShiftHandoverPanel token={token} />
            <div>

              {/* ===== TAB 1: APPROVALS ===== */}
              {activeTab === 'approvals' && (
                <>
                  {pendingWithAdmin > 0 && (
                    <div className="mb-5 flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                      <ShieldAlert size={18} className="mt-0.5 flex-shrink-0 text-amber-600" />
                      <span><span className="font-semibold">{pendingWithAdmin} order{pendingWithAdmin !== 1 ? 's' : ''} currently pending with the Admin</span> awaiting first-tier approval. They will appear in your release queue once the Admin signs off.</span>
                    </div>
                  )}

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
                    <div className="bg-white p-5 rounded-lg shadow-sm border border-gray-200 flex items-center justify-between">
                      <div><p className="text-xs font-medium text-gray-500 uppercase">Pending Release Queue</p><p className="text-2xl font-bold text-emerald-600 mt-1">{pendingOrders.length}</p></div>
                      <div className="bg-emerald-50 p-3 rounded-full text-emerald-600"><ShieldAlert size={22} /></div>
                    </div>
                    <div className="bg-white p-5 rounded-lg shadow-sm border border-gray-200 flex items-center justify-between">
                      <div><p className="text-xs font-medium text-gray-500 uppercase">High Priority Orders</p><p className="text-2xl font-bold text-red-600 mt-1">{pendingOrders.filter(o => o.priority === 'High').length}</p></div>
                      <div className="bg-red-50 p-3 rounded-full text-red-600"><CheckCircle2 size={22} /></div>
                    </div>
                    <div className="bg-white p-5 rounded-lg shadow-sm border border-gray-200 flex items-center justify-between">
                      <div><p className="text-xs font-medium text-gray-500 uppercase">SLA Breached</p><p className="text-2xl font-bold text-red-600 mt-1">{pendingOrders.filter(o => o.isOverSla).length}</p></div>
                      <div className="bg-red-50 p-3 rounded-full text-red-600"><Package size={22} /></div>
                    </div>
                  </div>

                  <div className="bg-white p-6 rounded-lg shadow-sm border border-gray-200">
                    <div className="flex justify-between items-center mb-4">
                      <div className="flex items-center gap-2"><ShieldAlert className="text-emerald-600" size={24} /><h3 className="text-lg font-bold text-gray-800">Orders Awaiting Manager Operational Release</h3></div>
                      <button onClick={fetchIncomingOrdersForManager} className="bg-gray-100 text-gray-700 px-3 py-1.5 rounded text-xs font-bold hover:bg-gray-200 flex items-center gap-1 border border-gray-300"><RefreshCw size={14} /> Refresh</button>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="min-w-full divide-y divide-gray-200 text-sm">
                        <thead className="bg-gray-50">
                          <tr>
                            <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Order Ref</th>
                            <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Client</th>
                            <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Target SKU</th>
                            <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Qty</th>
                            <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Priority</th>
                            <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">SLA</th>
                            <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 uppercase">Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-200">
                          {pendingOrders.length === 0 ? (
                            <tr><td colSpan={7} className="px-4 py-12 text-center text-gray-400 text-xs">No orders currently awaiting manager review.</td></tr>
                          ) : pendingOrders.map(ord => (
                            <tr key={ord.id} className={`hover:bg-gray-50 ${ord.isOverSla ? 'bg-red-50' : ''}`}>
                              <td className="px-4 py-4 font-bold text-gray-900">{ord.orderRef}<br /><span className="text-[10px] text-gray-400 font-normal">File: {ord.fileSource}</span></td>
                              <td className="px-4 py-4 text-gray-600">{ord.clientName}</td>
                              <td className="px-4 py-4 font-mono text-xs text-emerald-600 font-semibold">{ord.targetSku}</td>
                              <td className="px-4 py-4 text-gray-700 font-semibold">{ord.itemsCount}</td>
                              <td className="px-4 py-4"><span className={`px-2 py-0.5 rounded text-xs font-bold ${ord.priority === 'High' ? 'bg-red-100 text-red-800' : 'bg-emerald-100 text-emerald-800'}`}>{ord.priority}</span></td>
                              <td className="px-4 py-4">
                                {slaLabel(ord) ? (
                                  ord.isOverSla
                                    ? <span className="text-xs font-bold text-red-700">⚠ BREACHED</span>
                                    : (() => { const diff = new Date(ord.slaDeadline!).getTime() - Date.now(); const h = Math.floor(diff / 3600000); const m = Math.floor((diff % 3600000) / 60000); return <span className={`text-xs font-semibold ${h < 2 ? 'text-red-600' : 'text-amber-600'}`}>{h}h {m}m</span>; })()
                                ) : <span className="text-gray-400 text-xs">—</span>}
                              </td>
                              <td className="px-4 py-4 text-right">
                                <button onClick={() => handleManagerRelease(ord.id)} className="bg-emerald-600 text-white px-3 py-1.5 rounded text-xs font-bold hover:bg-emerald-700 inline-flex items-center gap-1 shadow-sm">
                                  <CheckCircle2 size={14} /> Release to Floor
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  {/* Purchase Orders panel */}
                  <div className="mt-8 bg-white p-6 rounded-lg shadow-sm border border-gray-200">
                    <div className="flex items-center justify-between mb-4">
                      <div className="flex items-center gap-2"><ClipboardList className="text-emerald-600" size={22} /><h3 className="text-lg font-bold text-gray-800">Purchase Orders</h3></div>
                      <button onClick={fetchPurchaseOrders} className="bg-gray-100 text-gray-700 px-3 py-1.5 rounded text-xs font-bold hover:bg-gray-200 flex items-center gap-1 border border-gray-300"><RefreshCw size={13} /> Refresh</button>
                    </div>
                    {purchaseOrders.length === 0 ? (
                      <p className="text-sm text-gray-400 italic">No purchase orders yet.</p>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="min-w-full divide-y divide-gray-200 text-sm">
                          <thead className="bg-gray-50">
                            <tr>
                              <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Item SKU</th>
                              <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Supplier</th>
                              <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Qty</th>
                              <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Status</th>
                              <th className="px-4 py-2 text-right text-xs font-medium text-gray-500 uppercase">Actions</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-200">
                            {purchaseOrders.map(po => (
                              <tr key={po.id} className="hover:bg-gray-50">
                                <td className="px-4 py-3 font-mono text-xs text-emerald-700 font-semibold">{po.item.sku}<div className="text-gray-500 font-sans font-normal">{po.item.name}</div></td>
                                <td className="px-4 py-3 text-gray-700">{po.supplier?.name || <span className="italic text-gray-400">—</span>}</td>
                                <td className="px-4 py-3 text-gray-700 font-semibold">{po.suggestedQty}</td>
                                <td className="px-4 py-3"><span className={`px-2 py-0.5 rounded text-xs font-bold ${po.status === 'DRAFT' ? 'bg-amber-100 text-amber-800' : po.status === 'SENT' ? 'bg-blue-100 text-blue-800' : 'bg-green-100 text-green-800'}`}>{po.status}</span></td>
                                <td className="px-4 py-3 text-right space-x-2">
                                  {po.status === 'DRAFT' && <button onClick={() => handlePoStatusUpdate(po.id, 'SENT')} className="text-blue-600 hover:text-blue-800 text-xs font-semibold">Mark Sent</button>}
                                  {po.status === 'SENT' && <button onClick={() => { setPoFulfillModal({ id: po.id, sku: po.item.sku, suggestedQty: po.suggestedQty }); setPoReceivedQty(String(po.suggestedQty)); }} className="text-green-600 hover:text-green-800 text-xs font-semibold">Mark Fulfilled</button>}
                                  {po.status === 'FULFILLED' && <span className="text-gray-400 text-xs">Complete</span>}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </>
              )}

              {/* ===== TAB 2: STOCK OVERSIGHT ===== */}
              {activeTab === 'inventory' && (
                <>
                  <div className="flex justify-between items-center mb-6">
                    <h2 className="text-2xl font-semibold text-gray-800">Stock Level Oversight & Exception Management</h2>
                  </div>
                  <InventoryMetrics items={items} />

                  <section className="mb-6 rounded-lg border border-red-200 bg-white p-5 shadow-sm">
                    <div className="mb-4 flex items-center justify-between">
                      <div>
                        <h2 className="text-base font-semibold text-gray-900 flex items-center gap-2"><AlertTriangle size={16} className="text-red-500" /> Open Low-Stock Alerts</h2>
                        <p className="text-xs text-gray-500 mt-0.5">Items currently below their reorder point. Refresh re-evaluates all items and creates any missing alerts immediately.</p>
                      </div>
                      <div className="flex items-center gap-2">
                        <button onClick={refreshLowStockAlerts} className="flex items-center gap-1 text-xs font-semibold text-red-600 hover:text-red-800 border border-red-200 rounded px-2 py-1 hover:bg-red-50"><RefreshCw size={11} /> Refresh</button>
                        <span className="rounded-full bg-red-100 px-3 py-1 text-sm font-semibold text-red-700">{lowStockAlerts.length}</span>
                      </div>
                    </div>
                    {lowStockAlerts.length === 0 ? (
                      <p className="text-sm text-gray-500 italic">No open alerts — all items are at or above their reorder points. Click <strong>Refresh</strong> to re-evaluate all items now.</p>
                    ) : (
                      <div className="space-y-2">
                        {lowStockAlerts.map(alert => (
                          <div key={alert.id} className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-red-50 px-4 py-3 text-sm border border-red-100">
                            <div><span className="font-mono font-semibold text-gray-900">{alert.item.sku}</span><span className="ml-2 text-gray-600">{alert.item.name}</span></div>
                            <div className="flex items-center gap-3"><span className="text-red-700 font-semibold">{alert.stockLevel} units</span><span className="text-gray-500 text-xs">/ reorder at {alert.reorderPoint}</span></div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>

                  <div className="mb-6 flex flex-col sm:flex-row gap-4 bg-white p-4 rounded-lg shadow-sm border border-gray-200">
                    <div className="flex-1"><label className="block text-xs font-medium text-gray-500 uppercase tracking-wider mb-1">Search</label><input type="text" placeholder="Search inventory..." value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} className="w-full border border-gray-300 p-2 rounded-md focus:ring-emerald-500 focus:border-emerald-500" /></div>
                    <div className="sm:w-56"><label className="block text-xs font-medium text-gray-500 uppercase tracking-wider mb-1">Category</label>
                      <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} className="w-full border border-gray-300 p-2 rounded-md focus:ring-emerald-500 focus:border-emerald-500 bg-white">
                        <option value="">All Categories</option>{categories.map(c => <option key={c} value={c}>{c}</option>)}
                      </select>
                    </div>
                  </div>

                  {error && <div className="bg-red-50 text-red-600 p-4 rounded-md mb-4">{error}</div>}

                  {loading ? (
                    <div className="flex justify-center items-center h-64 bg-white rounded-lg shadow-sm border border-gray-200"><p className="text-gray-500 animate-pulse">Loading stock data...</p></div>
                  ) : (
                    <div className="bg-white shadow-sm rounded-lg border border-gray-200 overflow-hidden flex flex-col">
                      <div className="overflow-x-auto">
                        <table className="min-w-full divide-y divide-gray-200">
                          <thead className="bg-gray-50">
                            <tr>
                              <th onClick={() => handleSort('sku')} className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase cursor-pointer hover:bg-gray-100">SKU</th>
                              <th onClick={() => handleSort('name')} className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase cursor-pointer hover:bg-gray-100">Name</th>
                              <th onClick={() => handleSort('category')} className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase cursor-pointer hover:bg-gray-100">Category</th>
                              <th onClick={() => handleSort('stockLevel')} className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase cursor-pointer hover:bg-gray-100">Stock</th>
                              <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Reorder Pt</th>
                              <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Unit Cost</th>
                              <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Est. Days Left</th>
                              <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase"><MapPin size={12} className="inline mr-1" />Coords</th>
                              <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 uppercase">Actions</th>
                            </tr>
                          </thead>
                          <tbody className="bg-white divide-y divide-gray-200">
                            {items.length === 0 ? (
                              <tr><td colSpan={9} className="px-6 py-12 text-center text-gray-500">No items found.</td></tr>
                            ) : items.map((item) => (
                              <tr key={item.id} className={`hover:bg-gray-50 ${expandedInventoryRow === item.id ? 'bg-emerald-50' : ''}`}>
                                <td className="px-4 py-4 font-mono font-medium text-gray-900 text-sm">{item.sku}</td>
                                <td className="px-4 py-4 text-sm text-gray-700 font-medium">
                                  <button
                                    onClick={() => { setExpandedInventoryRow(expandedInventoryRow === item.id ? null : item.id); fetchForecastForItem(item.id); }}
                                    className="text-left hover:text-emerald-600 transition-colors"
                                    title="Click to view full item details"
                                  >
                                    {item.name}
                                    <span className="ml-1.5 text-gray-300 hover:text-emerald-400 align-middle inline-block">
                                      {expandedInventoryRow === item.id ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                                    </span>
                                  </button>
                                </td>
                                <td className="px-4 py-4 text-sm"><span className="px-2.5 py-0.5 inline-flex text-xs font-semibold rounded-full bg-emerald-50 text-emerald-700 border border-emerald-100">{item.category}</span></td>
                                <td className="px-4 py-4 text-sm">
                                  {item.stockLevel < (item.reorderPoint ?? 10) ? (
                                    <span className="inline-flex items-center gap-1 font-bold text-red-600">{item.stockLevel}<span className="text-[10px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded-full">Low</span></span>
                                  ) : <span className="font-semibold text-emerald-600">{item.stockLevel}</span>}
                                </td>
                                <td className="px-4 py-4 text-sm text-gray-500">{item.reorderPoint ?? 10}</td>
                                <td className="px-4 py-4 text-sm text-gray-600">
                                  {item.unitCost != null ? (
                                    <span className="font-mono">₹{Number(item.unitCost).toFixed(2)}</span>
                                  ) : <span className="text-gray-300 italic text-xs">—</span>}
                                </td>
                                <td className="px-4 py-4 text-sm">
                                  {forecasts[item.id] ? (
                                    forecasts[item.id].daysRemaining === null
                                      ? <span className="text-gray-400 text-xs italic">∞</span>
                                      : <span
                                        title={forecasts[item.id].stockOutDate ? `Est. stockout: ${new Date(forecasts[item.id].stockOutDate!).toLocaleDateString()} · avg ${forecasts[item.id].avgDailyOut} units/day` : undefined}
                                        className={`text-xs font-semibold cursor-help ${forecasts[item.id].daysRemaining! <= 7 ? 'text-red-600 font-bold' : forecasts[item.id].daysRemaining! <= 30 ? 'text-amber-600' : 'text-green-600'}`}
                                      >
                                        {forecasts[item.id].daysRemaining}d{forecasts[item.id].daysRemaining! <= 7 ? ' ⚠' : ''}
                                      </span>
                                  ) : <span className="text-gray-300 text-xs">…</span>}
                                </td>
                                <td className="px-4 py-4 text-sm">
                                  {item.aisle || item.rack || item.bin ? (
                                    <span className="font-mono text-xs bg-gray-100 px-2 py-1 rounded border border-gray-200 text-gray-700 inline-block">
                                      {[item.aisle && `A${item.aisle}`, item.rack && `R${item.rack}`, item.bin && `B${item.bin}`].filter(Boolean).join('·')}
                                    </span>
                                  ) : <span className="text-gray-300 text-xs italic">unset</span>}
                                </td>
                                <td className="px-4 py-4 text-right text-sm font-medium space-x-3">
                                  <button onClick={() => { setEditingItem(item); fetchLocations(); setMovementData({ locationId: '', targetLocationId: '', movementType: 'IN', quantity: 0, reasonCode: '', updateCoords: false, aisle: item.aisle || '', rack: item.rack || '', bin: item.bin || '' }); setIsMovementModalOpen(true); }} className="text-emerald-600 hover:text-emerald-900 font-semibold">Adjust Stock</button>
                                  <button onClick={() => fetchMovementHistory(item.id)} className="text-gray-600 hover:text-gray-900" title="View history"><HistoryIcon size={16} className="inline" /></button>
                                </td>
                              </tr>
                            ))}
                            {items.map((item) => expandedInventoryRow === item.id && (
                              <tr key={`${item.id}-detail`} className="bg-emerald-50 border-t-0">
                                <td colSpan={9} className="px-6 py-4 border-b border-emerald-200">
                                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-sm">
                                    {/* Image */}
                                    {item.imageUrl && (
                                      <div className="sm:col-span-1 flex items-start gap-3">
                                        <img src={item.imageUrl} alt={item.name} className="w-20 h-20 object-cover rounded-lg border border-gray-200 flex-shrink-0" />
                                      </div>
                                    )}
                                    {/* Description */}
                                    <div className={item.imageUrl ? '' : 'sm:col-span-2'}>
                                      <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-1">Description</p>
                                      <p className="text-gray-700">{item.description || <span className="italic text-gray-400">No description provided.</span>}</p>
                                    </div>
                                    {/* Preferred Supplier */}
                                    <div>
                                      <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-1">Preferred Supplier</p>
                                      <p className="text-gray-700">{item.preferredSupplier?.name || <span className="italic text-gray-400">None linked</span>}</p>
                                    </div>
                                    {/* Auto-Approve Threshold */}
                                    <div>
                                      <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-1">Auto-Approve Threshold</p>
                                      <p className="text-gray-700">{item.autoApproveThreshold != null ? `≤ ${item.autoApproveThreshold} units` : <span className="italic text-gray-400">Disabled</span>}</p>
                                    </div>
                                    {/* Wayfinding */}
                                    <div>
                                      <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-1">Warehouse Location</p>
                                      {item.aisle || item.rack || item.bin ? (
                                        <span className="font-mono text-xs bg-white px-2 py-1 rounded border border-emerald-200 text-gray-700">
                                          {[item.aisle && `Aisle ${item.aisle}`, item.rack && `Rack ${item.rack}`, item.bin && `Bin ${item.bin}`].filter(Boolean).join(' · ')}
                                        </span>
                                      ) : <span className="italic text-gray-400">Coordinates not set</span>}
                                    </div>
                                    {/* Last updated by */}
                                    <div>
                                      <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-1">Last Updated By</p>
                                      <p className="text-gray-700">{item.lastUpdatedByUser?.name || <span className="italic text-gray-400">—</span>}</p>
                                    </div>
                                    {/* Unit cost */}
                                    <div>
                                      <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-1">Unit Cost</p>
                                      <p className="text-gray-700 font-mono">{item.unitCost != null ? `₹${Number(item.unitCost).toFixed(2)}` : <span className="italic text-gray-400">Not set</span>}</p>
                                    </div>
                                    {/* Demand Forecast */}
                                    <div>
                                      <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-1">Demand Forecast</p>
                                      {forecasts[item.id] ? (
                                        forecasts[item.id].daysRemaining === null ? (
                                          <p className="text-gray-400 italic text-xs">∞ — no outflow recorded in last 30 days</p>
                                        ) : (
                                          <p className={`font-semibold text-sm ${forecasts[item.id].daysRemaining! <= 7 ? 'text-red-600' : forecasts[item.id].daysRemaining! <= 30 ? 'text-amber-600' : 'text-green-600'}`}>
                                            {forecasts[item.id].daysRemaining}d remaining
                                            {forecasts[item.id].stockOutDate && <span className="text-xs font-normal text-gray-500 ml-1">(est. stockout {new Date(forecasts[item.id].stockOutDate!).toLocaleDateString()})</span>}
                                            <span className="block text-xs font-normal text-gray-500 mt-0.5">Avg daily consumption: {forecasts[item.id].avgDailyOut} units/day</span>
                                          </p>
                                        )
                                      ) : <p className="text-gray-300 text-xs">Loading…</p>}
                                    </div>
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <div className="bg-gray-50 px-6 py-3 border-t border-gray-200 flex items-center justify-between">
                        <span className="text-sm text-gray-700">Page <span className="font-semibold">{currentPage}</span> of <span className="font-semibold">{totalPages}</span></span>
                        <div className="flex gap-2">
                          <button onClick={() => setCurrentPage(p => Math.max(p - 1, 1))} disabled={currentPage === 1} className="px-3 py-1 border border-gray-300 rounded-md text-sm font-medium text-gray-700 bg-white hover:bg-gray-50 disabled:opacity-50">Previous</button>
                          <button onClick={() => setCurrentPage(p => Math.min(p + 1, totalPages))} disabled={currentPage === totalPages || totalPages === 0} className="px-3 py-1 border border-gray-300 rounded-md text-sm font-medium text-gray-700 bg-white hover:bg-gray-50 disabled:opacity-50">Next</button>
                        </div>
                      </div>
                    </div>
                  )}

                </>
              )}

              {/* ===== TAB 3: STOCK MOVEMENTS ===== */}
              {activeTab === 'movements' && (
                <div className="space-y-8">
                  <div className="mb-2">
                    <h2 className="text-2xl font-semibold text-gray-800">Stock Movements</h2>
                    <p className="text-xs text-gray-400 mt-0.5">Record manual stock adjustments (IN / OUT / TRANSFER) and inspect the full movement audit trail.</p>
                  </div>

                  {/* Log Stock Movement */}
                  <div className="bg-white p-6 rounded-lg shadow-sm border border-gray-200">
                    <div className="flex items-center gap-2 mb-1"><Package className="text-emerald-600" size={22} /><h3 className="text-lg font-bold text-gray-800">Log Stock Movement</h3></div>
                    <p className="text-xs text-gray-500 mb-4">Select an inventory item and open the movement form to record an IN, OUT, or TRANSFER and optionally update its warehouse coordinates.</p>
                    <div className="flex flex-wrap items-end gap-3">
                      <div className="flex-1 min-w-[220px]">
                        <label className="block text-xs font-medium text-gray-500 uppercase tracking-wider mb-1">Select Item</label>
                        <select
                          value={editingItem?.id || ''}
                          onChange={e => {
                            const found = items.find(i => i.id === e.target.value) ?? null;
                            setEditingItem(found);
                            if (found) fetchLocations();
                            setMovementData({ locationId: '', targetLocationId: '', movementType: 'IN', quantity: 0, reasonCode: '', updateCoords: false, aisle: found?.aisle || '', rack: found?.rack || '', bin: found?.bin || '' });
                          }}
                          className="w-full border border-gray-300 p-2 rounded-md focus:ring-emerald-500 focus:border-emerald-500 bg-white text-sm"
                        >
                          <option value="">— Choose an item —</option>
                          {items.map(i => <option key={i.id} value={i.id}>{i.sku} — {i.name} (stock: {i.stockLevel})</option>)}
                        </select>
                      </div>
                      <button
                        disabled={!editingItem}
                        onClick={() => { if (editingItem) setIsMovementModalOpen(true); }}
                        className="px-4 py-2 bg-emerald-600 text-white rounded-md text-sm font-semibold hover:bg-emerald-700 disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1.5 shadow-sm"
                      >
                        <Package size={14} /> Open Movement Form
                      </button>
                    </div>
                    {editingItem && (
                      <p className="mt-3 text-xs text-gray-500">Selected: <span className="font-semibold font-mono text-gray-700">{editingItem.sku}</span> — {editingItem.name} · current stock <span className="font-semibold">{editingItem.stockLevel}</span></p>
                    )}
                  </div>

                  {/* Movement Audit Trail */}
                  <div className="bg-white p-6 rounded-lg shadow-sm border border-gray-200">
                    <div className="flex items-center justify-between mb-4">
                      <div className="flex items-center gap-2"><BarChart3 className="text-emerald-600" size={24} /><h3 className="text-lg font-bold text-gray-800">Full Movement Audit Trail</h3></div>
                      <button onClick={fetchAllMovements} className="flex items-center gap-1 text-xs font-semibold text-gray-600 hover:text-gray-800 border border-gray-200 rounded px-2 py-1 hover:bg-gray-50"><RefreshCw size={11} /> Refresh</button>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="min-w-full divide-y divide-gray-200 text-sm">
                        <thead className="bg-gray-50">
                          <tr>
                            <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Type</th>
                            <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">SKU / Item</th>
                            <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Qty</th>
                            <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Location</th>
                            <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Operator</th>
                            <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Reason</th>
                            <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Timestamp</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-gray-200">
                          {allMovements.length === 0 ? (
                            <tr><td colSpan={7} className="px-4 py-6 text-center text-gray-400 text-xs">No movement logs yet.</td></tr>
                          ) : allMovements.map(m => (
                            <tr key={m.id} className="hover:bg-gray-50">
                              <td className="px-4 py-3"><span className={`px-2 py-0.5 rounded text-xs font-bold ${m.movementType === 'IN' ? 'bg-emerald-100 text-emerald-800' : m.movementType === 'TRANSFER' ? 'bg-blue-100 text-blue-800' : 'bg-red-100 text-red-800'}`}>{m.movementType}</span></td>
                              <td className="px-4 py-3 text-gray-900 font-medium">{m.item?.sku}<span className="ml-1 text-gray-500 text-xs font-normal">— {m.item?.name}</span></td>
                              <td className="px-4 py-3 font-semibold">{m.quantity}</td>
                              <td className="px-4 py-3 text-gray-600">{m.item?.aisle || m.item?.rack || m.item?.bin ? <span className="font-mono text-xs bg-gray-100 px-2 py-1 rounded border">A:{m.item?.aisle || '?'} R:{m.item?.rack || '?'} B:{m.item?.bin || '?'}</span> : m.location?.name || 'N/A'}</td>
                              <td className="px-4 py-3 text-gray-600 italic">{m.user?.name || 'System'}</td>
                              <td className="px-4 py-3 text-gray-500 text-xs">{m.reasonCode || <span className="text-gray-300">—</span>}</td>
                              <td className="px-4 py-3 text-gray-400 text-xs">{new Date(m.createdAt).toLocaleString()}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}

              {/* ===== TAB 4: INCIDENTS, RMAs & CYCLE COUNTS ===== */}
              {activeTab === 'agent' && <EnterpriseAgentPanel token={token} role="MANAGER" />}

              {activeTab === 'audit' && (
                <div className="space-y-8">
                  {/* RMA Panel */}
                  <div className="bg-white p-6 rounded-lg shadow-sm border border-gray-200">
                    <div className="flex items-center justify-between mb-4">
                      <div className="flex items-center gap-2"><RotateCw className="text-amber-600" size={22} /><h3 className="text-lg font-bold text-gray-800">Return Merchandise Authorisations (RMA)</h3></div>
                      <span className="rounded-full bg-amber-100 px-3 py-1 text-sm font-semibold text-amber-700">{rmas.filter(r => r.status === 'PENDING_INSPECTION').length} pending</span>
                    </div>
                    {rmas.length === 0 ? (
                      <p className="text-sm text-gray-400 italic">No RMAs filed yet.</p>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="min-w-full divide-y divide-gray-200 text-sm">
                          <thead className="bg-gray-50">
                            <tr>
                              <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Item SKU</th>
                              <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Reported By</th>
                              <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Qty</th>
                              <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Reason</th>
                              <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Status</th>
                              <th className="px-4 py-2 text-right text-xs font-medium text-gray-500 uppercase">Actions</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-200">
                            {rmas.map(rma => (
                              <tr key={rma.id} className="hover:bg-gray-50">
                                <td className="px-4 py-3 font-mono text-xs text-emerald-700 font-semibold">{rma.item.sku}<div className="text-gray-500 font-sans font-normal">{rma.item.name}</div><div className="text-gray-400 font-sans font-normal">{rma.source === 'FACTORYVOICE' ? 'FactoryVoice' : 'Manual'}</div></td>
                                <td className="px-4 py-3 text-gray-600 italic">{rma.reportedBy.name}</td>
                                <td className="px-4 py-3 font-semibold">{rma.quantity}</td>
                                <td className="px-4 py-3 text-gray-700 max-w-xs truncate" title={rma.reason}>{rma.reason}</td>
                                <td className="px-4 py-3"><span className={`px-2 py-0.5 rounded text-xs font-bold ${rma.status === 'PENDING_INSPECTION' ? 'bg-amber-100 text-amber-800' : rma.status === 'RESTOCKED' ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'}`}>{rma.status.replace('_', ' ')}</span></td>
                                <td className="px-4 py-3 text-right">{rma.status === 'PENDING_INSPECTION' ? <button onClick={() => { setRmaResolveModal({ id: rma.id, sku: rma.item.sku }); setRmaResolution({ status: 'RESTOCKED', note: '' }); }} className="text-amber-600 hover:text-amber-800 text-xs font-semibold">Resolve</button> : <span className="text-gray-400 text-xs italic">{rma.resolutionNote || '—'}</span>}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  <div className="bg-white p-6 rounded-lg shadow-sm border border-gray-200 mb-6">
                    <div className="flex items-center justify-between mb-4">
                      <div><h3 className="text-lg font-bold text-gray-800">Machine Registry</h3><p className="text-sm text-gray-500">Register active warehouse machines so operators can verify them before reporting.</p></div>
                      <span className="rounded-full bg-indigo-50 px-3 py-1 text-sm font-semibold text-indigo-700">{machines.filter(machine => machine.isActive).length} active</span>
                    </div>
                    <form onSubmit={registerMachine} className="grid grid-cols-1 gap-3 md:grid-cols-4 mb-5">
                      <input aria-label="Machine code" required maxLength={80} value={machineForm.machineCode} onChange={event => setMachineForm({ ...machineForm, machineCode: event.target.value })} placeholder="Machine code (e.g. M102)" className="rounded border border-gray-300 px-3 py-2 text-sm" />
                      <input aria-label="Machine name" required maxLength={150} value={machineForm.machineName} onChange={event => setMachineForm({ ...machineForm, machineName: event.target.value })} placeholder="Machine name" className="rounded border border-gray-300 px-3 py-2 text-sm" />
                      <input aria-label="Machine location" maxLength={150} value={machineForm.location} onChange={event => setMachineForm({ ...machineForm, location: event.target.value })} placeholder="Warehouse location (optional)" className="rounded border border-gray-300 px-3 py-2 text-sm" />
                      <button className="rounded bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700">Register machine</button>
                    </form>
                    {machines.length === 0 ? <p className="text-sm text-gray-400">No machines registered yet.</p> : (
                      <div className="overflow-x-auto"><table className="min-w-full divide-y divide-gray-200 text-sm"><thead className="bg-gray-50"><tr><th className="px-3 py-2 text-left text-xs font-medium uppercase text-gray-500">Code</th><th className="px-3 py-2 text-left text-xs font-medium uppercase text-gray-500">Machine</th><th className="px-3 py-2 text-left text-xs font-medium uppercase text-gray-500">Location</th><th className="px-3 py-2 text-left text-xs font-medium uppercase text-gray-500">Status</th></tr></thead><tbody className="divide-y divide-gray-100">{machines.map(machine => <tr key={machine.id}><td className="px-3 py-2 font-mono font-semibold">{machine.machineCode}</td><td className="px-3 py-2">{machine.machineName}</td><td className="px-3 py-2 text-gray-600">{machine.location || '—'}</td><td className="px-3 py-2">{machine.isActive ? 'Active' : 'Inactive'}</td></tr>)}</tbody></table></div>
                    )}
                  </div>

                  {/* Incidents Panel */}
                  <div className="bg-white p-6 rounded-lg shadow-sm border border-gray-200">
                    <div className="flex items-center justify-between mb-4">
                      <div className="flex items-center gap-2"><AlertTriangle className="text-rose-500" size={22} /><h3 className="text-lg font-bold text-gray-800">Floor Incident Reports</h3></div>
                      <span className="rounded-full bg-rose-100 px-3 py-1 text-sm font-semibold text-rose-700">{incidents.filter(i => i.status === 'PENDING_REVIEW').length} pending</span>
                    </div>
                    {incidents.length === 0 ? (
                      <p className="text-sm text-gray-400 italic">No incidents filed yet.</p>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="min-w-full divide-y divide-gray-200 text-sm">
                          <thead className="bg-gray-50">
                            <tr>
                              <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">
                                Reported Against
                              </th>
                              <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Reported By</th>
                              <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Message</th>
                              <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Status</th>
                              <th className="px-4 py-2 text-right text-xs font-medium text-gray-500 uppercase">Actions</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-200">
                            {(() => {
                              const renderRow = (inc: ApiIncidentFull) => (
                              <tr key={inc.id} className="hover:bg-gray-50">
                                <td className="px-4 py-3 font-mono text-xs font-semibold">
                                  {inc.incidentType === 'MACHINE' ? (
                                    <>
                                      <span className="text-indigo-700">
                                        {inc.machine?.machineCode || 'Unknown machine'}
                                      </span>
                                      <div className="text-gray-500 font-sans font-normal">
                                        {inc.machine?.machineName || '—'}
                                      </div>
                                    </>
                                  ) : inc.incidentType === 'SKU' ? (
                                    <>
                                      <span className="text-emerald-700">
                                        {inc.item?.sku || 'Unknown SKU'}
                                      </span>
                                      <div className="text-gray-500 font-sans font-normal">
                                        {inc.item?.name || '—'}
                                      </div>
                                    </>
                                  ) : inc.incidentType === 'LOCATION' ? (
                                    <>
                                      <span className="text-violet-700">{inc.warehouseLocation || 'Unknown warehouse location'}</span>
                                      <div className="text-gray-500 font-sans font-normal">Warehouse location</div>
                                    </>
                                  ) : (
                                    <>
                                      <span className="text-slate-700">General warehouse</span>
                                      <div className="text-gray-500 font-sans font-normal">Other incident</div>
                                    </>
                                  )}
                                </td>
                                <td className="px-4 py-3 text-gray-600 italic">
                                  {inc.reportedBy?.name || 'Unknown'}
                                </td>
                                <td className="px-4 py-3 text-gray-700 max-w-xs" title={inc.message}>
                                  <div className="truncate">{inc.message}</div>
                                  {inc.resolutionNote && <div className="mt-1 text-xs text-gray-500">Manager update: {inc.resolutionNote}</div>}
                                  {inc.resolutionFeedback && <div className="mt-1 text-xs font-medium text-rose-700">Reporter feedback: {inc.resolutionFeedback}</div>}
                                </td>
                                <td className="px-4 py-3"><span className={`px-2 py-0.5 rounded text-xs font-bold ${
                                  inc.status === 'PENDING_REVIEW' ? 'bg-rose-100 text-rose-800' :
                                  inc.status === 'AWAITING_VIEWER_CONFIRMATION' ? 'bg-violet-100 text-violet-800' :
                                  inc.status === 'RESOLVED' ? 'bg-green-100 text-green-800' : 'bg-blue-100 text-blue-800'
                                }`}>{inc.status.replaceAll('_', ' ')}</span></td>
                                <td className="px-4 py-3 text-right">
                                  {inc.status === 'PENDING_REVIEW' ? (
                                    <button onClick={() => {
                                      setIncidentResolveModal({
                                        id: inc.id,
                                        sku: inc.incidentType === 'MACHINE'
                                          ? inc.machine?.machineCode || 'Unknown machine'
                                          : inc.incidentType === 'SKU'
                                            ? inc.item?.sku || 'Unknown SKU'
                                            : inc.incidentType === 'LOCATION'
                                              ? inc.warehouseLocation || 'Unknown warehouse location'
                                              : 'General warehouse'
                                      }); setIncidentNote('');
                                    }} className="text-emerald-600 hover:text-emerald-800 text-xs font-semibold">Resolve</button>
                                  ) : inc.status === 'AWAITING_VIEWER_CONFIRMATION' ? (
                                    <span className="text-violet-700 text-xs italic">Awaiting reporter</span>
                                  ) : inc.status === 'RESOLVED' ? (
                                    <span className="text-gray-400 text-xs italic">Confirmed</span>
                                  ) : <span className="text-gray-400 text-xs italic">—</span>}
                                </td>
                              </tr>
                              );
                              const activeIncidents = incidents.filter(i => i.status !== 'RESOLVED');
                              const inactiveIncidents = incidents.filter(i => i.status === 'RESOLVED');
                              return (<>
                                {activeIncidents.length > 0 && (
                                  <tr className="bg-rose-50"><td colSpan={5} className="px-4 py-2 text-xs font-semibold uppercase text-rose-700">Active ({activeIncidents.length})</td></tr>
                                )}
                                {activeIncidents.map(renderRow)}
                                {inactiveIncidents.length > 0 && (<>
                                  <tr className="bg-gray-50"><td colSpan={5} className="px-4 py-2">
                                    <button type="button" onClick={() => setShowInactiveIncidents(v => !v)} className="flex items-center gap-1 text-xs font-semibold text-gray-600 hover:text-gray-900">
                                      {showInactiveIncidents ? <ChevronUp size={14} /> : <ChevronDown size={14} />} Inactive — resolved ({inactiveIncidents.length})
                                    </button>
                                  </td></tr>
                                  {showInactiveIncidents && inactiveIncidents.map(renderRow)}
                                </>)}
                              </>);
                            })()}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  {/* Cycle Counts Review Panel */}
                  <div className="bg-white p-6 rounded-lg shadow-sm border border-gray-200">
                    <div className="flex items-center justify-between mb-4">
                      <div className="flex items-center gap-2"><CheckSquare className="text-blue-600" size={22} /><h3 className="text-lg font-bold text-gray-800">Cycle Count Review</h3></div>
                      <span className="rounded-full bg-blue-100 px-3 py-1 text-sm font-semibold text-blue-700">{cycleCounts.filter(c => c.status === 'SUBMITTED').length} pending</span>
                    </div>
                    {cycleCounts.length === 0 ? (
                      <p className="text-sm text-gray-400 italic">No cycle counts submitted yet.</p>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="min-w-full divide-y divide-gray-200 text-sm">
                          <thead className="bg-gray-50">
                            <tr>
                              <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Item</th>
                              <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Submitted By</th>
                              <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">System</th>
                              <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Physical</th>
                              <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Variance</th>
                              <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Status</th>
                              <th className="px-4 py-2 text-right text-xs font-medium text-gray-500 uppercase">Actions</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-200">
                            {cycleCounts.map(cc => (
                              <tr key={cc.id} className="hover:bg-gray-50">
                                <td className="px-4 py-3 font-mono text-xs text-emerald-700 font-semibold">{cc.item.sku}<div className="text-gray-500 font-sans font-normal">{cc.item.name}</div></td>
                                <td className="px-4 py-3 text-gray-600 italic">{cc.submittedBy.name}</td>
                                <td className="px-4 py-3 text-gray-700">{cc.systemCount}</td>
                                <td className="px-4 py-3 text-gray-700">{cc.physicalCount}</td>
                                <td className={`px-4 py-3 font-semibold ${cc.variance === 0 ? 'text-gray-500' : cc.variance > 0 ? 'text-green-700' : 'text-red-700'}`}>
                                  {cc.variance > 0 ? '+' : ''}{cc.variance}
                                </td>
                                <td className="px-4 py-3">
                                  <span className={`px-2 py-0.5 rounded text-xs font-bold ${cc.status === 'SUBMITTED' ? 'bg-blue-100 text-blue-800' : cc.status === 'APPROVED' ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'}`}>
                                    {cc.status}
                                  </span>
                                </td>
                                <td className="px-4 py-3 text-right">
                                  {cc.status === 'SUBMITTED' ? (
                                    <button onClick={() => { setCcReviewModal({ id: cc.id, sku: cc.item.sku, variance: cc.variance }); setCcReviewNote(''); }} className="text-blue-600 hover:text-blue-800 text-xs font-semibold">Review</button>
                                  ) : <span className="text-gray-400 text-xs italic">{cc.reviewedBy?.name || '—'}</span>}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                </div>
              )}

            </div>
          </main>
        </div>
      </div>

      {/* Stock Adjustment Modal */}
      {isMovementModalOpen && editingItem && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-lg w-full max-w-md shadow-xl max-h-[90vh] overflow-y-auto">
            <div className="px-7 pt-6 pb-4 border-b border-emerald-100">
              <h3 className="text-lg font-bold text-gray-900">Stock Adjustment</h3>
              <p className="text-sm text-gray-500 mt-0.5">
                <span className="font-mono font-semibold text-gray-700">{editingItem.sku}</span>
                <span className="mx-1.5 text-gray-300">·</span>
                {editingItem.name}
                {(editingItem.aisle || editingItem.rack || editingItem.bin) && (
                  <span className="ml-2 font-mono text-xs bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-200 text-emerald-700">
                    {[editingItem.aisle && `A${editingItem.aisle}`, editingItem.rack && `R${editingItem.rack}`, editingItem.bin && `B${editingItem.bin}`].filter(Boolean).join('·')}
                  </span>
                )}
              </p>
            </div>
            <form onSubmit={handleLogMovement} className="px-7 py-5 space-y-4">
              <select value={movementData.movementType} onChange={(e) => setMovementData({ ...movementData, movementType: e.target.value as 'IN' | 'OUT' | 'TRANSFER', targetLocationId: '' })} className="w-full border border-gray-300 rounded p-2 focus:ring-emerald-500 focus:border-emerald-500">
                <option value="IN">Stock IN</option><option value="OUT">Stock OUT</option><option value="TRANSFER">Transfer</option>
              </select>
              <select value={movementData.locationId} onChange={(e) => setMovementData({ ...movementData, locationId: e.target.value })} className="w-full border border-gray-300 rounded p-2 focus:ring-emerald-500 focus:border-emerald-500" required>
                <option value="">Select Warehouse Zone</option>{locations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
              {movementData.movementType === 'TRANSFER' && (
                <select value={movementData.targetLocationId} onChange={(e) => setMovementData({ ...movementData, targetLocationId: e.target.value })} className="w-full border border-gray-300 rounded p-2 focus:ring-emerald-500 focus:border-emerald-500" required>
                  <option value="">Select Target Zone</option>{locations.filter(l => l.id !== movementData.locationId).map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
                </select>
              )}
              <input type="number" placeholder="Quantity" min="1" value={movementData.quantity || ''} onChange={(e) => setMovementData({ ...movementData, quantity: +e.target.value })} className="w-full border border-gray-300 rounded p-2 focus:ring-emerald-500 focus:border-emerald-500" required />
              <div>
                <label className="block text-xs font-medium text-gray-500 mb-1">Reason Code <span className="font-normal text-gray-400">(optional)</span></label>
                <select value={movementData.reasonCode} onChange={(e) => setMovementData({ ...movementData, reasonCode: e.target.value })} className="w-full border border-gray-300 rounded p-2 focus:ring-emerald-500 focus:border-emerald-500">
                  <option value="">— Select reason —</option>
                  <option value="RECEIVING">RECEIVING — inbound shipment</option>
                  <option value="SALE">SALE — customer order fulfilment</option>
                  <option value="DAMAGED">DAMAGED — goods written off</option>
                  <option value="RETURN">RETURN — goods returned to stock</option>
                  <option value="CYCLE_COUNT">CYCLE_COUNT — physical count adjustment</option>
                  <option value="ADJUSTMENT">ADJUSTMENT — manual correction</option>
                </select>
              </div>

              {/* ── Update Warehouse Coordinates ── */}
              <div className="rounded-lg border border-gray-200 bg-gray-50 p-3">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={movementData.updateCoords}
                    onChange={e => setMovementData({ ...movementData, updateCoords: e.target.checked })}
                    className="w-4 h-4 rounded text-emerald-600"
                  />
                  <span className="text-sm font-semibold text-gray-700">Also update warehouse location (Aisle · Rack · Bin)</span>
                </label>
                {movementData.updateCoords && (
                  <div className="mt-3 space-y-2">
                    <p className="text-xs text-gray-500">Set or change the physical shelf coordinates for <span className="font-semibold font-mono">{editingItem.sku}</span>. Leave a field blank to clear it.</p>
                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label className="block text-[10px] font-semibold text-gray-500 uppercase mb-0.5">Aisle</label>
                        <input placeholder={editingItem.aisle || 'e.g. 01'} value={movementData.aisle} onChange={e => setMovementData({ ...movementData, aisle: e.target.value })} className="w-full border border-gray-300 rounded p-2 text-sm focus:ring-emerald-500 focus:border-emerald-500" />
                      </div>
                      <div>
                        <label className="block text-[10px] font-semibold text-gray-500 uppercase mb-0.5">Rack</label>
                        <input placeholder={editingItem.rack || 'e.g. A'} value={movementData.rack} onChange={e => setMovementData({ ...movementData, rack: e.target.value })} className="w-full border border-gray-300 rounded p-2 text-sm focus:ring-emerald-500 focus:border-emerald-500" />
                      </div>
                      <div>
                        <label className="block text-[10px] font-semibold text-gray-500 uppercase mb-0.5">Bin</label>
                        <input placeholder={editingItem.bin || 'e.g. 03'} value={movementData.bin} onChange={e => setMovementData({ ...movementData, bin: e.target.value })} className="w-full border border-gray-300 rounded p-2 text-sm focus:ring-emerald-500 focus:border-emerald-500" />
                      </div>
                    </div>
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <button type="button" onClick={() => setIsMovementModalOpen(false)} className="px-4 py-2 bg-gray-200 text-gray-800 rounded hover:bg-gray-300">Cancel</button>
                <button type="submit" className="px-4 py-2 bg-emerald-600 text-white rounded hover:bg-emerald-700">Confirm Adjustment</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Incident Resolve Modal */}
      {incidentResolveModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white p-8 rounded-lg w-full max-w-md shadow-xl">
            <h3 className="text-lg font-bold mb-1">Resolve Incident</h3>
            <p className="text-sm text-gray-500 mb-4">Reported Against: <span className="font-mono font-semibold">{incidentResolveModal.sku}</span></p>
            <IncidentTriageBox incidentId={incidentResolveModal.id} token={token} onUseNote={note => setIncidentNote(note.slice(0, 1000))} />
            <p className="text-sm text-violet-700 mb-4">The incident will remain open until its original reporter confirms the fix.</p>
            <form onSubmit={handleResolveIncident} className="space-y-3">
              <textarea placeholder="Resolution note (optional — sent to the reporter)" value={incidentNote} onChange={(e) => setIncidentNote(e.target.value)} maxLength={1000} className="w-full border border-gray-300 rounded p-2 h-24" />
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setIncidentResolveModal(null)} className="px-4 py-2 bg-gray-200 text-gray-800 rounded hover:bg-gray-300">Cancel</button>
                <button type="submit" className="px-4 py-2 bg-emerald-600 text-white rounded hover:bg-emerald-700">Request confirmation</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Audit Trail Modal */}
      {isHistoryModalOpen && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-white p-8 rounded-lg w-full max-w-2xl max-h-[80vh] overflow-y-auto shadow-xl">
            <h3 className="text-lg font-bold mb-4 border-b pb-2">Audit Trail</h3>
            {movements.length === 0 ? <p className="text-gray-500 italic py-4">No movement history found.</p> : (
              <table className="w-full text-sm"><thead><tr className="border-b text-left text-gray-600 uppercase text-xs"><th className="py-2">Type</th><th className="py-2">Qty</th><th className="py-2">Location</th><th className="py-2">By</th></tr></thead>
                <tbody>{movements.map(m => <tr key={m.id} className="border-b hover:bg-gray-50"><td className="py-3"><span className={m.movementType === 'IN' ? 'text-emerald-600 font-semibold' : 'text-red-600 font-semibold'}>{m.movementType}</span></td><td className="py-3">{m.quantity}</td><td className="py-3 text-gray-700">{m.location.name}</td><td className="py-3 text-gray-500 italic">{m.user.name}</td></tr>)}</tbody>
              </table>
            )}
            <div className="mt-6 flex justify-end"><button onClick={() => setIsHistoryModalOpen(false)} className="px-4 py-2 bg-gray-500 text-white rounded hover:bg-gray-600">Close</button></div>
          </div>
        </div>
      )}

      {/* RMA Resolve Modal */}
      {rmaResolveModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white p-8 rounded-lg w-full max-w-md shadow-xl">
            <h3 className="text-lg font-bold mb-1">Resolve RMA</h3>
            <p className="text-sm text-gray-500 mb-4">SKU: <span className="font-mono font-semibold">{rmaResolveModal.sku}</span></p>
            <RmaAdviceBox rmaId={rmaResolveModal.id} token={token} onUse={(status, note) => setRmaResolution({ status, note })} />
            <form onSubmit={handleRmaResolve} className="space-y-3">
              <select value={rmaResolution.status} onChange={(e) => setRmaResolution({ ...rmaResolution, status: e.target.value as 'RESTOCKED' | 'DAMAGED_SCRAPPED' })} className="w-full border border-gray-300 rounded p-2">
                <option value="RESTOCKED">RESTOCKED — return units to inventory</option>
                <option value="DAMAGED_SCRAPPED">DAMAGED / SCRAPPED — write-off</option>
              </select>
              <textarea placeholder="Resolution note (optional)" value={rmaResolution.note} onChange={(e) => setRmaResolution({ ...rmaResolution, note: e.target.value })} className="w-full border border-gray-300 rounded p-2 h-20" />
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setRmaResolveModal(null)} className="px-4 py-2 bg-gray-200 text-gray-800 rounded hover:bg-gray-300">Cancel</button>
                <button type="submit" className="px-4 py-2 bg-amber-600 text-white rounded hover:bg-amber-700">Resolve</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* PO Fulfill Modal */}
      {poFulfillModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white p-8 rounded-lg w-full max-w-md shadow-xl">
            <h3 className="text-lg font-bold mb-1">Confirm Goods Receipt</h3>
            <p className="text-sm text-gray-500 mb-4">SKU: <span className="font-mono font-semibold">{poFulfillModal.sku}</span> · Suggested qty: <span className="font-semibold">{poFulfillModal.suggestedQty}</span></p>
            <form onSubmit={handlePoFulfill} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-gray-500 uppercase mb-1">Actual Received Quantity</label>
                <input type="number" min="1" required value={poReceivedQty} onChange={e => setPoReceivedQty(e.target.value)} className="w-full border border-gray-300 rounded p-2 focus:ring-emerald-500 focus:border-emerald-500" placeholder={String(poFulfillModal.suggestedQty)} />
                <p className="text-xs text-gray-400 mt-1">Stock will be incremented by this amount. Leave as suggested qty for full delivery.</p>
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => { setPoFulfillModal(null); setPoReceivedQty(''); }} className="px-4 py-2 bg-gray-200 text-gray-800 rounded hover:bg-gray-300">Cancel</button>
                <button type="submit" className="px-4 py-2 bg-emerald-600 text-white rounded hover:bg-emerald-700">Confirm Receipt</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Cycle Count Review Modal */}
      {ccReviewModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white p-8 rounded-lg w-full max-w-md shadow-xl">
            <h3 className="text-lg font-bold mb-1">Review Cycle Count</h3>
            <p className="text-sm text-gray-500 mb-1">SKU: <span className="font-mono font-semibold">{ccReviewModal.sku}</span></p>
            <p className="text-sm text-gray-500 mb-4">
              Variance: <span className={`font-semibold ${ccReviewModal.variance === 0 ? 'text-gray-700' : ccReviewModal.variance > 0 ? 'text-green-700' : 'text-red-700'}`}>
                {ccReviewModal.variance > 0 ? '+' : ''}{ccReviewModal.variance}
              </span>
              {ccReviewModal.variance !== 0 && <span className="text-xs text-gray-400 ml-1">(approving will adjust stock by this amount)</span>}
            </p>
            <CycleCountAdviceBox cycleCountId={ccReviewModal.id} token={token} onUseNote={setCcReviewNote} />
            <form onSubmit={(e) => handleCcReview(e, 'APPROVED')} className="space-y-3">
              <textarea placeholder="Review note (optional — sent to the submitting viewer)" value={ccReviewNote} onChange={e => setCcReviewNote(e.target.value)} className="w-full border border-gray-300 rounded p-2 h-20" />
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => { setCcReviewModal(null); setCcReviewNote(''); }} className="px-4 py-2 bg-gray-200 text-gray-800 rounded hover:bg-gray-300">Cancel</button>
                <button type="button" onClick={(e) => { e.preventDefault(); handleCcReview(e as unknown as React.FormEvent, 'REJECTED'); }} className="px-4 py-2 bg-red-100 text-red-800 rounded hover:bg-red-200 font-semibold">Reject</button>
                <button type="submit" className="px-4 py-2 bg-emerald-600 text-white rounded hover:bg-emerald-700 font-semibold">Approve</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {isManagerVoiceOpen && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-3 sm:p-6" role="dialog" aria-modal="true" aria-label="FactoryVoice Manager assistant">
          <div className="w-full max-w-6xl rounded-lg bg-white p-4 shadow-xl">
            <div className="mb-3 flex items-center justify-between">
              <div><h2 className="font-bold text-gray-900">FactoryVoice Manager Assistant</h2><p className="text-sm text-gray-500">AIMS validates all incident data and updates.</p></div>
              <button onClick={() => setIsManagerVoiceOpen(false)} className="rounded px-3 py-2 text-sm text-gray-600 hover:bg-gray-100" aria-label="Close FactoryVoice">Close</button>
            </div>
            <iframe
              ref={factoryVoiceFrame}
              src={(() => { const url = new URL(factoryVoiceUrl, window.location.origin); url.searchParams.set('flow', 'manager'); return url.toString(); })()}
              title="FactoryVoice AIMS Manager assistant"
              allow="microphone; autoplay"
              referrerPolicy="strict-origin"
              className="w-full rounded border border-gray-200"
              style={{ height: 'min(900px, 82vh)' }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
