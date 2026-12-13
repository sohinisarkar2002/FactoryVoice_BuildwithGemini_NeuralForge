import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { isAxiosError } from 'axios';
import api from '../api';
import toast from 'react-hot-toast';
import {
  ShieldCheck, RefreshCw, XCircle, Package, BarChart3,
  AlertTriangle, RotateCcw, Trash2, Download, ChevronDown, ChevronUp, Info,
  MapPin, Truck, ClipboardList, RotateCw, CheckSquare, Building2, Users, PlusCircle,
  TrendingUp, Activity, Edit2, Sparkles
} from 'lucide-react';
import {
  BarChart, Bar, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, Cell, ReferenceLine
} from 'recharts';
import InventoryMetrics from '../components/InventoryMetrics';
import NotificationBell from '../components/NotificationBell';
import { useDashboardRealtime } from '../hooks/useDashboardRealtime';
import { AskFactoryVoicePanel, EnterpriseAgentPanel, DailyDigestCard, ForecastInsightBox, PoSuggestionsPanel, QuarantineFixBox, SupplierInsightsPanel } from '../components/AiAssist';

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
  itemName?: string;
  category?: string;
  itemsCount: number;
  priority: 'High' | 'Normal';
  adminApproved: boolean;
  managerApproved: boolean;
  status: 'Awaiting Admin Approval' | 'Awaiting Manager Review' | 'Released to Floor' | 'Rejected';
  fileSource?: string;
  slaDeadline?: string | null;
}

interface QuarantinedError {
  id: string;
  fileName: string;
  errorReason: string;
  rawPayload: string;
  timestamp: string;
  resolved?: boolean;
}

interface LowStockAlert {
  id: string;
  stockLevel: number;
  reorderPoint: number;
  emailSentAt: string | null;
  emailError: string | null;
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
  createdAt: string;
}

interface Supplier {
  id: string;
  name: string;
  contactEmail: string | null;
  leadTimeDays: number;
}

interface PurchaseOrder {
  id: string;
  status: 'DRAFT' | 'SENT' | 'FULFILLED';
  suggestedQty: number;
  receivedQty: number | null;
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

interface PendingUser {
  id: string;
  name: string;
  email: string;
  role: 'ADMIN' | 'MANAGER' | 'VIEWER';
  createdAt: string;
}

export default function AdminDashboard() {
  const navigate = useNavigate();

  const [activeTab, setActiveTab] = useState<'inventory' | 'orders' | 'quarantine' | 'audit' | 'suppliers' | 'users' | 'locations' | 'analytics' | 'ask' | 'agent'>('inventory');

  const [items, setItems] = useState<Item[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [searchTerm, setSearchTerm] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [sortField, setSortField] = useState('name');
  const [sortOrder, setSortOrder] = useState<'ASC' | 'DESC'>('ASC');

  const [allMovements, setAllMovements] = useState<Movement[]>([]);
  const [locations, setLocations] = useState<{ id: string; name: string; description?: string; createdAt?: string }[]>([]);
  const [locationForm, setLocationForm] = useState({ name: '', description: '' });
  const [locationSubmitting, setLocationSubmitting] = useState(false);
  const [editingLocation, setEditingLocation] = useState<{ id: string; name: string; description: string } | null>(null);
  const [locationEditForm, setLocationEditForm] = useState({ name: '', description: '' });
  const [locationEditSubmitting, setLocationEditSubmitting] = useState(false);

  // Analytics state
  interface AnalyticsData {
    topMovers: { sku: string; name: string; totalOut: number }[];
    orderThroughput: { date: string; count: number }[];
    stockSnapshot: { sku: string; name: string; stockLevel: number; reorderPoint: number; unitCost: number | null }[];
    totalInventoryValue: number;
    movementBreakdown: { in: number; out: number };
  }
  const [analytics, setAnalytics] = useState<AnalyticsData | null>(null);
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [categories, setCategories] = useState<string[]>([]);

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<Item | null>(null);
  const [formData, setFormData] = useState({ sku: '', name: '', category: '', stockLevel: 0, reorderPoint: 10, unitCost: '' as string | number, autoApproveThreshold: '' as string | number, description: '', imageUrl: '', aisle: '', rack: '', bin: '', preferredSupplierId: '' });
  const [selectedImage, setSelectedImage] = useState<File | null>(null);

  // Full SKU→stockLevel map used by checkStockAllocation — independent of the
  // paginated inventory table so orders always resolve correctly regardless of
  // which inventory page is currently visible.
  const [skuStockMap, setSkuStockMap] = useState<Record<string, number>>({});

  const [incomingOrders, setIncomingOrders] = useState<ExternalOrder[]>([]);
  const [isPollingFiles, setIsPollingFiles] = useState(false);

  const [quarantinedErrors, setQuarantinedErrors] = useState<QuarantinedError[]>([]);
  const [lowStockAlerts, setLowStockAlerts] = useState<LowStockAlert[]>([]);

  const [expandedQuarantine, setExpandedQuarantine] = useState<string | null>(null);
  const [expandedInventoryRow, setExpandedInventoryRow] = useState<string | null>(null);

  // Suppliers
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [isSupplierModalOpen, setIsSupplierModalOpen] = useState(false);
  const [editingSupplier, setEditingSupplier] = useState<Supplier | null>(null);
  const [supplierForm, setSupplierForm] = useState({ name: '', contactEmail: '', leadTimeDays: 7 });

  // Purchase Orders
  const [purchaseOrders, setPurchaseOrders] = useState<PurchaseOrder[]>([]);
  const [poFulfillModal, setPoFulfillModal] = useState<{ id: string; sku: string; suggestedQty: number } | null>(null);
  const [poReceivedQty, setPoReceivedQty] = useState('');

  // RMAs
  const [rmas, setRmas] = useState<RMA[]>([]);
  const [rmaResolveModal, setRmaResolveModal] = useState<{ id: string; sku: string } | null>(null);
  const [rmaResolution, setRmaResolution] = useState({ status: 'RESTOCKED' as 'RESTOCKED' | 'DAMAGED_SCRAPPED', note: '' });

  // Forecasts cache
  const [forecasts, setForecasts] = useState<Record<string, Forecast>>({});

  // Multi-select state for inventory rows
  const [selectedItemIds, setSelectedItemIds] = useState<Set<string>>(new Set());
  const [pendingUsers, setPendingUsers] = useState<PendingUser[]>([]);

  const userString = sessionStorage.getItem('user');
  const user = userString ? JSON.parse(userString) : null;
  const token = sessionStorage.getItem('token');

  // ── Fetch helpers ──────────────────────────────────────────────────────────
  const fetchInventory = async (search = searchTerm, category = categoryFilter, page = currentPage, sort = sortField, order = sortOrder) => {
    try {
      setLoading(true);
      setError('');
      const response = await api.get('/api/items', {
        headers: { Authorization: `Bearer ${token}` },
        params: { search: search || undefined, category: category || undefined, page, limit: 5, sortBy: sort, sortOrder: order }
      });
      setItems(response.data.data);
      setTotalPages(response.data.meta?.totalPages || 1);
    } catch (err: unknown) {
      const msg = isAxiosError(err) ? (err.response?.data?.message || err.message) : 'Failed to load inventory data.';
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  // Fetches all SKUs with their stock levels for order stock-check badges.
  // Uses limit=100 (server max) and is separate from the paginated inventory table.
  const fetchSkuStockMap = async () => {
    try {
      const res = await api.get('/api/items', {
        headers: { Authorization: `Bearer ${token}` },
        params: { limit: 100, sortBy: 'sku', sortOrder: 'ASC' }
      });
      const map: Record<string, number> = {};
      for (const item of (res.data.data as Array<{ sku: string; stockLevel: number }>)) {
        map[item.sku] = item.stockLevel;
      }
      setSkuStockMap(map);
    } catch { /* silent */ }
  };

  const fetchAllMovements = async () => {
    try {
      const res = await api.get('/api/movements', { headers: { Authorization: `Bearer ${token}` } });
      setAllMovements(res.data);
    } catch { /* silent */ }
  };

  const fetchIncomingFileOrders = async () => {
    try {
      setIsPollingFiles(true);
      const response = await api.get('/api/orders/incoming', { headers: { Authorization: `Bearer ${token}` } });
      setIncomingOrders(response.data);
    } catch { /* silent */ } finally {
      setIsPollingFiles(false);
    }
  };

  const fetchQuarantinedErrors = async () => {
    try {
      const response = await api.get('/api/orders/quarantine', { headers: { Authorization: `Bearer ${token}` } });
      setQuarantinedErrors(response.data);
    } catch { /* silent */ }
  };

  const fetchLowStockAlerts = async () => {
    try {
      const response = await api.get('/api/low-stock-alerts', { headers: { Authorization: `Bearer ${token}` } });
      setLowStockAlerts(response.data);
    } catch { /* silent */ }
  };

  // Refresh button: force-evaluate all items first, then show live results
  const refreshLowStockAlerts = async () => {
    try {
      const response = await api.post('/api/low-stock-alerts/evaluate-all', null, { headers: { Authorization: `Bearer ${token}` } });
      setLowStockAlerts(response.data.alerts ?? []);
    } catch {
      // Fallback to plain fetch if evaluate-all fails
      fetchLowStockAlerts();
    }
  };

  const fetchSuppliers = async () => {
    try {
      const res = await api.get('/api/suppliers', { headers: { Authorization: `Bearer ${token}` } });
      setSuppliers(res.data);
    } catch { /* silent */ }
  };

  const fetchCategories = async () => {
    try {
      const res = await api.get('/api/items/categories', { headers: { Authorization: `Bearer ${token}` } });
      setCategories(res.data);
    } catch { /* silent */ }
  };

  const fetchPurchaseOrders = async () => {
    try {
      const res = await api.get('/api/purchase-orders', { headers: { Authorization: `Bearer ${token}` } });
      setPurchaseOrders(res.data);
    } catch { /* silent */ }
  };

  const fetchRmas = async () => {
    try {
      const res = await api.get('/api/rma', { headers: { Authorization: `Bearer ${token}` } });
      setRmas(res.data);
    } catch { /* silent */ }
  };

  const fetchPendingUsers = async () => {
    try {
      const res = await api.get('/api/auth/pending-users', { headers: { Authorization: `Bearer ${token}` } });
      setPendingUsers(res.data);
    } catch { /* silent */ }
  };

  const fetchForecastForItem = async (itemId: string) => {
    if (forecasts[itemId]) return;
    try {
      const res = await api.get(`/api/items/${itemId}/forecast`, { headers: { Authorization: `Bearer ${token}` } });
      setForecasts(prev => ({ ...prev, [itemId]: res.data }));
    } catch { /* silent */ }
  };

  // ── Boot ──────────────────────────────────────────────────────────────────
  const fetchAllLocations = async () => {
    try {
      const res = await api.get('/api/locations', { headers: { Authorization: `Bearer ${token}` } });
      setLocations(res.data);
    } catch { /* silent */ }
  };

  const handleCreateLocation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!locationForm.name.trim()) return;
    setLocationSubmitting(true);
    try {
      await api.post('/api/locations', { name: locationForm.name.trim(), description: locationForm.description.trim() || undefined }, { headers: { Authorization: `Bearer ${token}` } });
      toast.success('Location created.');
      setLocationForm({ name: '', description: '' });
      fetchAllLocations();
    } catch (err) {
      toast.error(isAxiosError(err) ? err.response?.data?.message || 'Failed to create location.' : 'Failed to create location.');
    } finally {
      setLocationSubmitting(false);
    }
  };

  const handleEditLocation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingLocation || !locationEditForm.name.trim()) return;
    setLocationEditSubmitting(true);
    try {
      await api.put(`/api/locations/${editingLocation.id}`, { name: locationEditForm.name.trim(), description: locationEditForm.description.trim() || undefined }, { headers: { Authorization: `Bearer ${token}` } });
      toast.success('Location updated.');
      setEditingLocation(null);
      fetchAllLocations();
    } catch (err) {
      toast.error(isAxiosError(err) ? err.response?.data?.message || 'Failed to update location.' : 'Failed to update location.');
    } finally {
      setLocationEditSubmitting(false);
    }
  };

  const handleDeleteLocation = async (id: string, name: string) => {
    if (!window.confirm(`Delete location "${name}"? This cannot be undone.`)) return;
    try {
      await api.delete(`/api/locations/${id}`, { headers: { Authorization: `Bearer ${token}` } });
      toast.success(`Location "${name}" deleted.`);
      fetchAllLocations();
    } catch (err) {
      toast.error(isAxiosError(err) ? err.response?.data?.message || 'Failed to delete location.' : 'Failed to delete location.');
    }
  };

  const fetchAnalytics = async () => {
    setAnalyticsLoading(true);
    try {
      const res = await api.get('/api/analytics', { headers: { Authorization: `Bearer ${token}` } });
      setAnalytics(res.data);
    } catch { /* silent */ } finally {
      setAnalyticsLoading(false);
    }
  };

  useEffect(() => {
    if (!token || user?.role !== 'ADMIN') { navigate('/login'); return; }
    fetchIncomingFileOrders();
    fetchAllMovements();
    fetchQuarantinedErrors();
    fetchLowStockAlerts();
    fetchInventory();
    fetchSkuStockMap();
    fetchSuppliers();
    fetchPurchaseOrders();
    fetchRmas();
    fetchPendingUsers();
    fetchCategories();
    fetchAllLocations();
    const interval = setInterval(() => {
      fetchIncomingFileOrders();
      fetchQuarantinedErrors();
      fetchLowStockAlerts();
      fetchAllMovements();
      fetchSkuStockMap();
      fetchPurchaseOrders();
      fetchRmas();
      fetchPendingUsers();
    }, 10000);
    return () => clearInterval(interval);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, user?.role]);

  useEffect(() => {
    const t = setTimeout(() => { setCurrentPage(1); fetchInventory(searchTerm, categoryFilter, 1, sortField, sortOrder); }, 500);
    return () => clearTimeout(t);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchTerm, categoryFilter]);

  useEffect(() => {
    if (token) fetchInventory();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPage, sortField, sortOrder]);

  // Fetch forecasts whenever inventory page changes
  useEffect(() => {
    items.forEach(item => fetchForecastForItem(item.id));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items]);

  // Re-fetch low-stock alerts whenever the inventory tab is activated
  useEffect(() => {
    if (activeTab === 'inventory' && token) fetchLowStockAlerts();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  // Fetch analytics when the analytics tab is opened (lazy — not on boot)
  useEffect(() => {
    if (activeTab === 'analytics' && token && !analytics) fetchAnalytics();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  const handleLogout = () => { sessionStorage.removeItem('token'); sessionStorage.removeItem('user'); navigate('/login'); };

  const reviewPendingUser = async (id: string, decision: 'APPROVED' | 'REJECTED') => {
    try {
      await api.patch(`/api/auth/pending-users/${id}`, { decision }, { headers: { Authorization: `Bearer ${token}` } });
      toast.success(`Account request ${decision.toLowerCase()}.`);
      fetchPendingUsers();
    } catch (reviewError) {
      toast.error(isAxiosError(reviewError) ? reviewError.response?.data?.message || 'Could not review account request.' : 'Could not review account request.');
    }
  };

  const exportInventoryCsv = async (ids?: string[]) => {
    try {
      const params: Record<string, string> = {};
      if (ids && ids.length > 0) {
        params.ids = ids.join(',');
      } else {
        if (searchTerm) params.search = searchTerm;
        if (categoryFilter) params.category = categoryFilter;
      }
      const response = await api.get('/api/items/export.csv', {
        headers: { Authorization: `Bearer ${token}` },
        params,
        responseType: 'blob'
      });
      const url = URL.createObjectURL(response.data);
      const link = document.createElement('a');
      link.href = url;
      link.download = ids && ids.length > 0 ? 'aims-inventory-selection.csv' : 'aims-inventory.csv';
      link.click();
      URL.revokeObjectURL(url);
      toast.success(ids && ids.length > 0 ? `Exported ${ids.length} selected item${ids.length !== 1 ? 's' : ''}.` : 'Inventory CSV downloaded.');
    } catch { toast.error('Failed to export inventory.'); }
  };

  const toggleSelectItem = (id: string) => {
    setSelectedItemIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (items.every(item => selectedItemIds.has(item.id))) {
      // All visible selected → deselect all visible
      setSelectedItemIds(prev => {
        const next = new Set(prev);
        items.forEach(item => next.delete(item.id));
        return next;
      });
    } else {
      // Some or none selected → select all visible
      setSelectedItemIds(prev => {
        const next = new Set(prev);
        items.forEach(item => next.add(item.id));
        return next;
      });
    }
  };

  const clearSelection = () => setSelectedItemIds(new Set());

  const handleSort = (field: string) => {
    if (sortField === field) setSortOrder(sortOrder === 'ASC' ? 'DESC' : 'ASC');
    else { setSortField(field); setSortOrder('ASC'); }
  };

  // ── Two-Tier Approval ─────────────────────────────────────────────────────
  const [skuPromptModal, setSkuPromptModal] = useState<{ orderId: string; sku: string; category: string } | null>(null);
  const [skuCreateForm, setSkuCreateForm] = useState({ name: '', category: '', stockLevel: 0, reorderPoint: 10, unitCost: '' as string | number, description: '', aisle: '', rack: '', bin: '' });
  const [skuCreateSubmitting, setSkuCreateSubmitting] = useState(false);

  const handleAdminApprove = async (id: string, skipSkuCheck = false) => {
    try {
      await api.post(`/api/orders/${id}/approve`, {}, { headers: { Authorization: `Bearer ${token}` } });
      setIncomingOrders(prev => prev.filter(o => o.id !== id));
      toast.success('Admin Sign-Off complete. Forwarded to Manager review.');
    } catch (err: unknown) {
      if (isAxiosError(err) && err.response?.status === 400 && !skipSkuCheck) {
        // SKU doesn't exist — open inline create-and-approve prompt
        const order = incomingOrders.find(o => o.id === id);
        if (order) {
          setSkuCreateForm({ name: order.itemName || '', category: order.category || '', stockLevel: 0, reorderPoint: 10, unitCost: '', description: '', aisle: '', rack: '', bin: '' });
          setSkuPromptModal({ orderId: id, sku: order.targetSku, category: order.category || '' });
          return;
        }
      }
      toast.error('Failed to process admin approval.');
    }
  };

  // Inline SKU create + auto-approve (called from the prompt modal's own form)
  const handleSkuCreateAndApprove = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!skuPromptModal) return;
    setSkuCreateSubmitting(true);
    try {
      await api.post('/api/items', {
        sku: skuPromptModal.sku,
        name: skuCreateForm.name,
        category: skuCreateForm.category || skuPromptModal.category,
        stockLevel: skuCreateForm.stockLevel,
        reorderPoint: skuCreateForm.reorderPoint,
        unitCost: skuCreateForm.unitCost === '' ? null : Number(skuCreateForm.unitCost),
        description: skuCreateForm.description || null,
        aisle: skuCreateForm.aisle || null,
        rack: skuCreateForm.rack || null,
        bin: skuCreateForm.bin || null,
      }, { headers: { Authorization: `Bearer ${token}` } });
      toast.success(`SKU ${skuPromptModal.sku} created.`);
      const orderId = skuPromptModal.orderId;
      setSkuPromptModal(null);
      fetchInventory(); fetchSkuStockMap();
      // Brief delay so DB write is committed before approve re-checks the SKU
      await new Promise(r => setTimeout(r, 400));
      await handleAdminApprove(orderId, true);
    } catch (err) {
      toast.error(isAxiosError(err) ? err.response?.data?.message || 'Failed to create SKU.' : 'Failed to create SKU.');
    } finally {
      setSkuCreateSubmitting(false);
    }
  };

  const handleRejectOrder = async (id: string) => {
    const orderToReject = incomingOrders.find(o => o.id === id);
    if (!orderToReject) return;
    try {
      await api.post(`/api/orders/${id}/reject`, {}, { headers: { Authorization: `Bearer ${token}` } });
      setIncomingOrders(prev => prev.filter(o => o.id !== id));
      toast.error(`Order ${orderToReject.orderRef} has been rejected.`);
    } catch { toast.error('Failed to process order rejection on server.'); }
  };

  // ── Quarantine ────────────────────────────────────────────────────────────
  const handleRetryQuarantine = async (id: string, fileName: string) => {
    // Optimistic removal so count and list stay in sync immediately
    setQuarantinedErrors(prev => prev.filter(e => e.id !== id));
    setExpandedQuarantine(null);
    try {
      await api.post(`/api/orders/quarantine/${id}/retry`, {}, { headers: { Authorization: `Bearer ${token}` } });
      toast.success(`"${fileName}" moved back to the ingestion pipeline.`);
      setTimeout(() => fetchIncomingFileOrders(), 6000);
    } catch {
      toast.error('Re-queue failed.');
      fetchQuarantinedErrors(); // revert on failure
    }
  };

  const handleDismissQuarantine = async (id: string, fileName: string) => {
    // Optimistic removal so count and list stay in sync immediately
    setQuarantinedErrors(prev => prev.filter(e => e.id !== id));
    setExpandedQuarantine(null);
    try {
      await api.delete(`/api/orders/quarantine/${id}`, { headers: { Authorization: `Bearer ${token}` } });
      toast.success(`"${fileName}" dismissed.`);
    } catch {
      toast.error('Failed to dismiss log.');
      fetchQuarantinedErrors(); // revert on failure
    }
  };

  const isMissingSkuError = (reason: string) => reason.toLowerCase().includes('sku') && reason.toLowerCase().includes('missing');

  // ── Item CRUD ─────────────────────────────────────────────────────────────
  const openCreateModal = () => { setEditingItem(null); setSelectedImage(null); setFormData({ sku: '', name: '', category: '', stockLevel: 0, reorderPoint: 10, unitCost: '', autoApproveThreshold: '', description: '', imageUrl: '', aisle: '', rack: '', bin: '', preferredSupplierId: '' }); setIsModalOpen(true); };
  const openEditModal = (item: Item) => { setEditingItem(item); setSelectedImage(null); setFormData({ sku: item.sku, name: item.name, category: item.category, stockLevel: item.stockLevel, reorderPoint: item.reorderPoint ?? 10, unitCost: item.unitCost ?? '', autoApproveThreshold: item.autoApproveThreshold ?? '', description: item.description || '', imageUrl: item.imageUrl || '', aisle: item.aisle || '', rack: item.rack || '', bin: item.bin || '', preferredSupplierId: item.preferredSupplier?.id || '' }); setIsModalOpen(true); };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      let itemPayload: Record<string, unknown> = {
        ...formData,
        unitCost: formData.unitCost === '' ? null : Number(formData.unitCost),
        autoApproveThreshold: formData.autoApproveThreshold === '' ? null : Number(formData.autoApproveThreshold),
        preferredSupplierId: formData.preferredSupplierId || null,
      };
      if (selectedImage) {
        const uploadData = new FormData(); uploadData.append('file', selectedImage);
        const uploadResponse = await api.post('/api/uploads/item-image', uploadData, { headers: { Authorization: `Bearer ${token}` } });
        itemPayload = { ...itemPayload, imageUrl: `${api.defaults.baseURL || ''}${uploadResponse.data.url}` };
      }
      if (editingItem) await api.put(`/api/items/${editingItem.id}`, itemPayload, { headers: { Authorization: `Bearer ${token}` } });
      else await api.post('/api/items', itemPayload, { headers: { Authorization: `Bearer ${token}` } });
      toast.success(editingItem ? 'Item updated!' : 'New item created!');
      setIsModalOpen(false); setSelectedImage(null); fetchInventory(); fetchSkuStockMap(); fetchCategories();
    } catch (err) { toast.error(isAxiosError(err) ? err.response?.data?.message || (editingItem ? 'Failed to update item.' : 'Failed to create item.') : (editingItem ? 'Failed to update item.' : 'Failed to create item.')); }
  };

  const handleDelete = async (id: string) => {
    if (!window.confirm('Are you sure you want to delete this item?')) return;
    try { await api.delete(`/api/items/${id}`, { headers: { Authorization: `Bearer ${token}` } }); toast.success('Item deleted.'); fetchInventory(); fetchSkuStockMap(); }
    catch { toast.error('Failed to delete item.'); }
  };

  const checkStockAllocation = (targetSku: string, requestedQty: number) => {
    if (!(targetSku in skuStockMap)) return { available: 0, status: 'SKU Not Found', color: 'bg-gray-100 text-gray-800 border-gray-300' };
    const stock = skuStockMap[targetSku];
    if (stock >= requestedQty) return { available: stock, status: `In Stock (${stock})`, color: 'bg-green-100 text-green-800 border-green-200' };
    return { available: stock, status: `Low Stock (${stock} avail)`, color: 'bg-red-100 text-red-800 border-red-200' };
  };

  // ── Supplier CRUD ─────────────────────────────────────────────────────────
  const handleSupplierSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editingSupplier) {
        await api.put(`/api/suppliers/${editingSupplier.id}`, supplierForm, { headers: { Authorization: `Bearer ${token}` } });
        toast.success('Supplier updated.');
      } else {
        await api.post('/api/suppliers', supplierForm, { headers: { Authorization: `Bearer ${token}` } });
        toast.success('Supplier created.');
      }
      setIsSupplierModalOpen(false); fetchSuppliers();
    } catch { toast.error('Failed to save supplier.'); }
  };

  const handleDeleteSupplier = async (id: string) => {
    if (!window.confirm('Delete this supplier?')) return;
    try { await api.delete(`/api/suppliers/${id}`, { headers: { Authorization: `Bearer ${token}` } }); toast.success('Supplier deleted.'); fetchSuppliers(); }
    catch { toast.error('Failed to delete supplier.'); }
  };

  // ── Purchase Order status update ──────────────────────────────────────────
  const handlePoStatusUpdate = async (id: string, status: 'SENT') => {
    try {
      await api.patch(`/api/purchase-orders/${id}`, { status }, { headers: { Authorization: `Bearer ${token}` } });
      toast.success(`PO marked as ${status}.`); fetchPurchaseOrders();
    } catch { toast.error('Failed to update PO status.'); }
  };

  const handlePoFulfill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!poFulfillModal) return;
    const qty = parseInt(poReceivedQty);
    if (!Number.isInteger(qty) || qty <= 0) { toast.error('Enter a valid received quantity.'); return; }
    try {
      await api.patch(`/api/purchase-orders/${poFulfillModal.id}`, { status: 'FULFILLED', receivedQty: qty }, { headers: { Authorization: `Bearer ${token}` } });
      toast.success(`✅ PO fulfilled — ${qty} units of ${poFulfillModal.sku} added to stock.`);
      setPoFulfillModal(null); setPoReceivedQty('');
      fetchPurchaseOrders(); fetchInventory(); fetchSkuStockMap(); refreshLowStockAlerts();
    } catch { toast.error('Failed to fulfill PO.'); }
  };

  // ── RMA resolve ───────────────────────────────────────────────────────────
  const handleRmaResolve = async (e: React.FormEvent) => {
    e.preventDefault(); if (!rmaResolveModal) return;
    try {
      await api.patch(`/api/rma/${rmaResolveModal.id}/resolve`, { status: rmaResolution.status, resolutionNote: rmaResolution.note }, { headers: { Authorization: `Bearer ${token}` } });
      toast.success('RMA resolved.'); setRmaResolveModal(null); fetchRmas();
    } catch { toast.error('Failed to resolve RMA.'); }
  };

  // ── SLA helpers ───────────────────────────────────────────────────────────
  const slaLabel = (deadline: string | null | undefined) => {
    if (!deadline) return null;
    // eslint-disable-next-line react-hooks/purity
    const now = Date.now();
    const diff = new Date(deadline).getTime() - now;
    if (diff < 0) return <span className="text-red-700 font-bold text-[10px]">⚠ SLA Breached</span>;
    const h = Math.floor(diff / 3600000);
    const m = Math.floor((diff % 3600000) / 60000);
    return <span className="text-amber-700 text-[10px]">{h}h {m}m left</span>;
  };

  useDashboardRealtime(() => {
    if (token) { fetchInventory(); fetchSkuStockMap(); fetchIncomingFileOrders(); fetchAllMovements(); fetchLowStockAlerts(); fetchPurchaseOrders(); fetchRmas(); fetchPendingUsers(); fetchQuarantinedErrors(); }
  });

  return (
    <div className="dashboard-shell admin-shell">
      <nav className="dashboard-nav admin-nav border-b border-slate-800">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex justify-between h-16 items-center">
            <div className="flex-shrink-0 flex items-center gap-3">
              <h1 className="text-xl font-bold">AIMS Admin Control Centre</h1>
              {(incomingOrders.length > 0 || quarantinedErrors.length > 0 || lowStockAlerts.length > 0) && (
                <span className="hidden sm:inline-flex items-center gap-1 bg-amber-500 text-slate-900 text-[10px] font-bold px-2 py-0.5 rounded-full animate-pulse">● Attention needed</span>
              )}
            </div>
            <div className="flex items-center space-x-4">
              <span className="text-sm text-slate-400 hidden md:block">
                {incomingOrders.length > 0 && <span className="text-amber-400 font-semibold mr-2">{incomingOrders.length} pending</span>}
                {quarantinedErrors.length > 0 && <span className="text-rose-400 font-semibold mr-2">{quarantinedErrors.length} quarantine</span>}
                {lowStockAlerts.length > 0 && <span className="text-red-400 font-semibold mr-2">{lowStockAlerts.length} low stock</span>}
                {incomingOrders.length === 0 && quarantinedErrors.length === 0 && lowStockAlerts.length === 0 && <span className="text-emerald-400 font-semibold">All clear</span>}
              </span>
              <NotificationBell token={token} />
              <span className="text-sm text-slate-300 border-l border-slate-700 pl-4"><span className="font-semibold">{user?.name || 'Admin'}</span></span>
              <button onClick={handleLogout} className="text-sm font-medium text-red-500 hover:text-red-400 transition-colors">Logout</button>
            </div>
          </div>
        </div>
      </nav>

      <div className="dashboard-body">
        {/* ── Left Sidebar Nav ── */}
        <aside className="dashboard-sidebar admin-sidebar">
          {[
            { key: 'inventory',  label: 'Inventory & Metrics',        icon: <Package size={15} /> },
            { key: 'orders',     label: 'EDI Approvals',               icon: <ShieldCheck size={15} />, badge: incomingOrders.length, badgeClass: 'bg-blue-100 text-blue-800' },
            { key: 'quarantine', label: 'EDI Quarantine',              icon: <AlertTriangle size={15} />, badge: quarantinedErrors.length, badgeClass: 'bg-rose-100 text-rose-800' },
            { key: 'suppliers',  label: 'Suppliers & POs',             icon: <Truck size={15} />, badge: purchaseOrders.filter(p => p.status === 'DRAFT').length, badgeClass: 'bg-blue-100 text-blue-800' },
            { key: 'users',      label: 'User Approvals',              icon: <Users size={15} />, badge: pendingUsers.length, badgeClass: 'bg-violet-100 text-violet-800' },
            { key: 'audit',      label: 'Audit Trail & RMAs',          icon: <BarChart3 size={15} />, badge: rmas.filter(r => r.status === 'PENDING_INSPECTION').length, badgeClass: 'bg-amber-100 text-amber-800' },
            { key: 'locations',  label: 'Warehouse Locations',         icon: <Building2 size={15} />, badge: locations.length, badgeClass: 'bg-slate-100 text-slate-600' },
            { key: 'analytics',  label: 'Analytics',                   icon: <TrendingUp size={15} /> },
            { key: 'ask',        label: 'Ask FactoryVoice',            icon: <Sparkles size={15} /> },
            { key: 'agent',      label: 'Enterprise Assistant',        icon: <Sparkles size={15} /> },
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
        <div>

          {/* ===== TAB 1: INVENTORY ===== */}
          {activeTab === 'inventory' && (
            <>
              <div className="mb-6 flex items-center justify-between">
                <div>
                  <h2 className="text-2xl font-semibold text-gray-800">System Overview</h2>
                  <p className="text-xs text-gray-400 mt-0.5">Live status across the full pipeline · auto-refreshes every 10 s</p>
                </div>
                <button onClick={openCreateModal} className="bg-blue-600 text-white px-4 py-2 rounded-md text-sm font-medium hover:bg-blue-700 shadow-sm flex items-center gap-1.5">
                  <Package size={15} /> Add New Item
                </button>
              </div>

              {/* 4-card status strip */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
                <button onClick={() => setActiveTab('orders')} className={`text-left bg-white rounded-lg border p-4 shadow-sm hover:shadow-md transition-shadow group ${incomingOrders.length > 0 ? 'border-amber-300' : 'border-gray-200'}`}>
                  <div className="flex items-center justify-between mb-2"><span className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Awaiting Sign-Off</span><ShieldCheck size={18} className={incomingOrders.length > 0 ? 'text-amber-500' : 'text-gray-300'} /></div>
                  <p className={`text-3xl font-bold ${incomingOrders.length > 0 ? 'text-amber-600' : 'text-gray-700'}`}>{incomingOrders.length}</p>
                  <p className="text-xs text-gray-400 mt-1">{incomingOrders.length === 0 ? 'Pipeline clear' : `order${incomingOrders.length !== 1 ? 's' : ''} need approval`}</p>
                  <p className="text-[10px] text-blue-500 font-semibold mt-2 group-hover:underline">Go to EDI →</p>
                </button>
                <button onClick={() => setActiveTab('quarantine')} className={`text-left bg-white rounded-lg border p-4 shadow-sm hover:shadow-md transition-shadow group ${quarantinedErrors.length > 0 ? 'border-rose-300' : 'border-gray-200'}`}>
                  <div className="flex items-center justify-between mb-2"><span className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Quarantined Files</span><AlertTriangle size={18} className={quarantinedErrors.length > 0 ? 'text-rose-500' : 'text-gray-300'} /></div>
                  <p className={`text-3xl font-bold ${quarantinedErrors.length > 0 ? 'text-rose-600' : 'text-gray-700'}`}>{quarantinedErrors.length}</p>
                  <p className="text-xs text-gray-400 mt-1">{quarantinedErrors.length === 0 ? 'EDI pipeline clean' : `file${quarantinedErrors.length !== 1 ? 's' : ''} need investigation`}</p>
                  <p className="text-[10px] text-blue-500 font-semibold mt-2 group-hover:underline">Go to Quarantine →</p>
                </button>
                <button onClick={() => { setActiveTab('inventory'); setTimeout(() => document.getElementById('low-stock-panel')?.scrollIntoView({ behavior: 'smooth' }), 50); }}
                  className={`text-left bg-white rounded-lg border p-4 shadow-sm hover:shadow-md transition-shadow group ${lowStockAlerts.length > 0 ? 'border-red-300' : 'border-gray-200'}`}>
                  <div className="flex items-center justify-between mb-2"><span className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Low-Stock Alerts</span><AlertTriangle size={18} className={lowStockAlerts.length > 0 ? 'text-red-500' : 'text-gray-300'} /></div>
                  <p className={`text-3xl font-bold ${lowStockAlerts.length > 0 ? 'text-red-600' : 'text-gray-700'}`}>{lowStockAlerts.length}</p>
                  <p className="text-xs text-gray-400 mt-1">{lowStockAlerts.length === 0 ? 'All items above reorder' : `item${lowStockAlerts.length !== 1 ? 's' : ''} below reorder point`}</p>
                  <p className="text-[10px] text-blue-500 font-semibold mt-2 group-hover:underline">Scroll to alerts ↓</p>
                </button>
                <button onClick={() => setActiveTab('audit')} className="text-left bg-white rounded-lg border border-gray-200 p-4 shadow-sm hover:shadow-md transition-shadow group">
                  <div className="flex items-center justify-between mb-2"><span className="text-xs font-semibold text-gray-500 uppercase tracking-wider">Total Movements</span><BarChart3 size={18} className="text-gray-300" /></div>
                  <p className="text-3xl font-bold text-gray-700">{allMovements.length}</p>
                  <p className="text-xs text-gray-400 mt-1">stock IN / OUT / transfers logged</p>
                  <p className="text-[10px] text-blue-500 font-semibold mt-2 group-hover:underline">Go to Audit Trail →</p>
                </button>
              </div>

              <InventoryMetrics items={items} />

              {/* Low-stock panel */}
              <section id="low-stock-panel" className="mb-6 rounded-lg border border-red-200 bg-white p-5 shadow-sm">
                <div className="mb-4 flex items-center justify-between">
                  <div>
                    <h3 className="text-base font-semibold text-gray-900 flex items-center gap-2"><AlertTriangle size={15} className="text-red-500" /> Open Low-Stock Alerts</h3>
                    <p className="text-xs text-gray-500 mt-0.5">DB alerts triggered when <code className="bg-gray-100 px-1 rounded text-[11px]">stockLevel &lt; reorderPoint</code> after any stock change. Refresh re-evaluates <em>all</em> items and creates any missing alerts immediately.</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button onClick={refreshLowStockAlerts} className="flex items-center gap-1 text-xs font-semibold text-red-600 hover:text-red-800 border border-red-200 rounded px-2 py-1 hover:bg-red-50"><RefreshCw size={11} /> Refresh</button>
                    <span className="rounded-full bg-red-100 px-3 py-1 text-sm font-semibold text-red-700">{lowStockAlerts.length}</span>
                  </div>
                </div>
                {lowStockAlerts.length === 0 ? (
                  <p className="text-sm text-gray-400 italic">No open alerts — all items are at or above their reorder points. Click <strong>Refresh</strong> to re-evaluate all items now.</p>
                ) : (
                  <div className="space-y-2">
                    {lowStockAlerts.map(alert => (
                      <div key={alert.id} className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-red-50 px-4 py-3 text-sm border border-red-100">
                        <div><span className="font-mono font-semibold text-gray-900">{alert.item.sku}</span><span className="ml-2 text-gray-600">{alert.item.name}</span></div>
                        <div className="flex items-center gap-4">
                          <span className="text-red-700 font-semibold">{alert.stockLevel} units remaining</span>
                          <span className="text-gray-500 text-xs">/ reorder at {alert.reorderPoint}</span>
                          <span className="text-xs text-gray-400">{alert.emailSentAt ? '✉ Email sent' : alert.emailError ? `⚠ ${alert.emailError}` : '⏳ Email pending'}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Inventory table */}
              <div className="flex items-center gap-3 mt-6 mb-4">
                <h3 className="text-sm font-bold text-gray-500 uppercase tracking-wider">Inventory Directory</h3>
                <div className="flex-1 h-px bg-gray-200"></div>
                <span className="text-xs text-gray-400 italic">page {currentPage} of {totalPages}</span>
              </div>

              <div className="mb-4 flex flex-col sm:flex-row gap-4 bg-white p-4 rounded-lg shadow-sm border border-gray-200">
                <div className="flex-1">
                  <label className="block text-xs font-medium text-gray-500 uppercase tracking-wider mb-1">Search Items</label>
                  <input type="text" placeholder="Search by name or SKU..." value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} className="w-full border border-gray-300 p-2 rounded-md focus:ring-blue-500 focus:border-blue-500" />
                </div>
                <div className="sm:w-56">
                  <label className="block text-xs font-medium text-gray-500 uppercase tracking-wider mb-1">Filter by Category</label>
                  <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} className="w-full border border-gray-300 p-2 rounded-md focus:ring-blue-500 focus:border-blue-500 bg-white">
                    <option value="">All Categories</option>
                    {categories.map(cat => <option key={cat} value={cat}>{cat}</option>)}
                  </select>
                </div>
                <div className="flex items-end gap-2">
                  {selectedItemIds.size > 0 && (
                    <button
                      type="button"
                      onClick={() => exportInventoryCsv(Array.from(selectedItemIds))}
                      className="flex items-center gap-2 rounded-md bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 shadow-sm"
                    >
                      <CheckSquare size={15} /> Export {selectedItemIds.size} Selected
                    </button>
                  )}
                  <button type="button" onClick={() => exportInventoryCsv()} className="flex items-center gap-2 rounded-md bg-slate-800 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-700"><Download size={16} /> Export All</button>
                </div>
              </div>

              {error && <div className="bg-red-50 text-red-600 p-4 rounded-md mb-4">{error}</div>}

              {loading ? (
                <div className="flex justify-center items-center h-64 bg-white rounded-lg shadow-sm border border-gray-200">
                  <p className="text-gray-500 text-lg animate-pulse">Loading inventory...</p>
                </div>
              ) : (
                <div className="bg-white shadow-sm rounded-lg border border-gray-200 overflow-hidden flex flex-col">
                  <div className="overflow-x-auto">
                    <table className="min-w-full divide-y divide-gray-200">
                      <thead className="bg-gray-50">
                        <tr>
                          <th className="w-10 px-3 py-3">
                            <input
                              type="checkbox"
                              checked={items.length > 0 && items.every(i => selectedItemIds.has(i.id))}
                              ref={el => { if (el) el.indeterminate = items.some(i => selectedItemIds.has(i.id)) && !items.every(i => selectedItemIds.has(i.id)); }}
                              onChange={toggleSelectAll}
                              className="w-4 h-4 text-blue-600 rounded border-gray-300 cursor-pointer"
                              title="Select / deselect all on this page"
                            />
                          </th>
                          <th onClick={() => handleSort('sku')} className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase cursor-pointer hover:bg-gray-100">SKU {sortField === 'sku' && (sortOrder === 'ASC' ? '↑' : '↓')}</th>
                          <th onClick={() => handleSort('name')} className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase cursor-pointer hover:bg-gray-100">Name {sortField === 'name' && (sortOrder === 'ASC' ? '↑' : '↓')}</th>
                          <th onClick={() => handleSort('category')} className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase cursor-pointer hover:bg-gray-100">Category</th>
                          <th onClick={() => handleSort('stockLevel')} className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase cursor-pointer hover:bg-gray-100">Stock</th>
                          <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Reorder Pt</th>
                          <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Unit Cost</th>
                          <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase"><MapPin size={12} className="inline mr-1" />Coords</th>
                          <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 uppercase">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="bg-white divide-y divide-gray-200">
                        {items.map((item) => (
                          <tr key={item.id} className={`hover:bg-gray-50 ${selectedItemIds.has(item.id) ? 'bg-blue-50' : expandedInventoryRow === item.id ? 'bg-blue-50' : ''}`}>
                            <td className="px-3 py-4">
                              <input
                                type="checkbox"
                                checked={selectedItemIds.has(item.id)}
                                onChange={() => toggleSelectItem(item.id)}
                                className="w-4 h-4 text-blue-600 rounded border-gray-300 cursor-pointer"
                              />
                            </td>
                            <td className="px-4 py-4 text-sm text-gray-900 font-mono font-medium">{item.sku}</td>
                            <td className="px-4 py-4 text-sm text-gray-700 font-medium">
                              <button
                                onClick={() => setExpandedInventoryRow(expandedInventoryRow === item.id ? null : item.id)}
                                className="text-left hover:text-blue-600 transition-colors"
                                title="Click to view full item details"
                              >
                                {item.name}
                                <span className="ml-1.5 text-gray-300 hover:text-blue-400 align-middle inline-block">
                                  {expandedInventoryRow === item.id ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                                </span>
                              </button>
                            </td>
                            <td className="px-4 py-4 text-sm text-gray-500">
                              <span className="px-2 inline-flex text-xs font-semibold rounded-full bg-blue-100 text-blue-800">{item.category}</span>
                            </td>
                            <td className="px-4 py-4 text-sm text-gray-700 font-semibold">
                              {item.stockLevel < (item.reorderPoint ?? 10) ? (
                                <span className="inline-flex items-center gap-1 text-red-600 font-bold">
                                  {item.stockLevel}
                                  <span className="text-[10px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded-full font-semibold">Low</span>
                                </span>
                              ) : (
                                <span className="text-green-600">{item.stockLevel}</span>
                              )}
                            </td>
                            <td className="px-4 py-4 text-sm text-gray-500">{item.reorderPoint ?? 10}</td>
                            <td className="px-4 py-4 text-sm text-gray-600">
                              {item.unitCost != null ? (
                                <span className="font-mono">₹{Number(item.unitCost).toFixed(2)}</span>
                              ) : <span className="text-gray-300 italic text-xs">—</span>}
                            </td>
                            <td className="px-4 py-4 text-sm">
                              {item.aisle || item.rack || item.bin ? (
                                <span className="font-mono text-xs bg-gray-100 px-2 py-1 rounded border border-gray-200 text-gray-700 inline-block">
                                  {[item.aisle && `A${item.aisle}`, item.rack && `R${item.rack}`, item.bin && `B${item.bin}`].filter(Boolean).join('·')}
                                </span>
                              ) : <span className="text-gray-300 text-xs italic">unset</span>}
                            </td>
                            <td className="px-4 py-4 text-right text-sm font-medium space-x-2">
                              <button onClick={() => openEditModal(item)} className="text-green-600 hover:text-green-900">Edit</button>
                              <button onClick={() => handleDelete(item.id)} className="text-red-600 hover:text-red-900">Del</button>
                            </td>
                          </tr>
                        ))}
                        {items.map((item) => expandedInventoryRow === item.id && (
                          <tr key={`${item.id}-desc`} className="bg-slate-50 border-t-0">
                            <td colSpan={9} className="px-6 py-4 border-b border-slate-200">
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
                                    <span className="font-mono text-xs bg-gray-100 px-2 py-1 rounded border border-gray-200 text-gray-700">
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
                                  <ForecastInsightBox itemId={item.id} token={token} />
                                </div>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="bg-gray-50 px-6 py-3 border-t border-gray-200 flex items-center justify-between">
                    <div className="flex items-center gap-4">
                      <span className="text-sm text-gray-700">Page <span className="font-semibold">{currentPage}</span> of <span className="font-semibold">{totalPages}</span></span>
                      {selectedItemIds.size > 0 && (
                        <span className="text-xs font-semibold text-blue-700 bg-blue-50 border border-blue-200 px-2.5 py-1 rounded-full">
                          {selectedItemIds.size} item{selectedItemIds.size !== 1 ? 's' : ''} selected
                          <button onClick={clearSelection} className="ml-2 text-blue-400 hover:text-blue-700 font-bold" title="Clear selection">×</button>
                        </span>
                      )}
                    </div>
                    <div className="flex gap-2">
                      <button onClick={() => setCurrentPage(p => Math.max(p - 1, 1))} disabled={currentPage === 1} className="px-3 py-1 border border-gray-300 rounded-md text-sm font-medium text-gray-700 bg-white hover:bg-gray-50 disabled:opacity-50">Previous</button>
                      <button onClick={() => setCurrentPage(p => Math.min(p + 1, totalPages))} disabled={currentPage === totalPages || totalPages === 0} className="px-3 py-1 border border-gray-300 rounded-md text-sm font-medium text-gray-700 bg-white hover:bg-gray-50 disabled:opacity-50">Next</button>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}

          {/* ===== TAB 2: EDI INGESTION & APPROVALS ===== */}
          {activeTab === 'orders' && (
            <div className="bg-white p-6 rounded-lg shadow-sm border border-gray-200">
              <div className="flex justify-between items-center mb-4">
                <div className="flex items-center gap-2"><ShieldCheck className="text-blue-600" size={24} /><h3 className="text-lg font-bold text-gray-800">Incoming Orders & EDI Pipeline</h3></div>
                <button onClick={fetchIncomingFileOrders} className="bg-gray-100 text-gray-700 px-3 py-1.5 rounded text-xs font-bold hover:bg-gray-200 flex items-center gap-1 border border-gray-300">
                  <RefreshCw size={14} className={isPollingFiles ? 'animate-spin' : ''} /> Check Folder Now
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-gray-200 text-sm">
                  <thead className="bg-gray-50">
                    <tr>
                      <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Order Ref</th>
                      <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Client</th>
                      <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Target SKU</th>
                      <th className="px-4 py-2 text-center text-xs font-medium text-gray-500 uppercase">Category</th>
                      <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Qty</th>
                      <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Priority</th>
                      <th className="px-4 py-2 text-center text-xs font-medium text-gray-500 uppercase">Status</th>
                      <th className="px-4 py-2 text-center text-xs font-medium text-gray-500 uppercase">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-200">
                    {incomingOrders.length === 0 ? (
                      <tr><td colSpan={8} className="px-4 py-6 text-center text-gray-400 text-xs">No orders currently awaiting Admin approval.</td></tr>
                    ) : incomingOrders.map(ord => (
                      <tr key={ord.id} className="hover:bg-gray-50">
                        <td className="px-4 py-4 align-top">
                          <div className="font-bold text-gray-900">{ord.orderRef}</div>
                          <div className="text-[11px] text-gray-400 font-mono mt-0.5 break-all max-w-[150px]">{ord.fileSource}</div>
                          {slaLabel(ord.slaDeadline) && <div className="mt-1">{slaLabel(ord.slaDeadline)}</div>}
                        </td>
                        <td className="px-4 py-4 align-top text-gray-700 font-medium">{ord.clientName}</td>
                        <td className="px-4 py-4 align-top">
                          <div className="font-mono text-xs font-semibold text-blue-600">{ord.targetSku}</div>
                          <div className="mt-1">{(() => { const s = checkStockAllocation(ord.targetSku, ord.itemsCount); return <span className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold border ${s.color}`}>{s.status}</span>; })()}</div>
                        </td>
                        <td className="px-4 py-4 align-top text-center">
                          <span className="px-2.5 py-1 inline-flex text-xs font-semibold rounded-full bg-blue-50 text-blue-700 border border-blue-100">{ord.category || 'None'}</span>
                        </td>
                        <td className="px-4 py-4 align-top text-gray-800 font-bold">{ord.itemsCount}</td>
                        <td className="px-4 py-4 align-top">
                          <span className={`px-2 py-0.5 rounded text-xs font-bold ${ord.priority === 'High' ? 'bg-red-100 text-red-800' : 'bg-blue-100 text-blue-800'}`}>{ord.priority}</span>
                        </td>
                        <td className="px-4 py-4 align-top text-center">
                          <span className="px-2.5 py-1 rounded-md bg-amber-50 text-amber-800 border border-amber-200 text-xs font-semibold inline-block">{ord.status}</span>
                        </td>
                        <td className="px-4 py-4 align-top text-right">
                          {!ord.adminApproved ? (
                            <div className="flex items-center justify-end gap-2">
                              <button onClick={() => handleAdminApprove(ord.id)} className="bg-blue-600 text-white px-3 py-1.5 rounded text-xs font-bold hover:bg-blue-700 shadow-sm">Admin Sign-Off</button>
                              <button onClick={() => handleRejectOrder(ord.id)} className="bg-red-600 text-white px-3 py-1.5 rounded text-xs font-bold hover:bg-red-700 inline-flex items-center gap-1 shadow-sm"><XCircle size={13} /> Reject</button>
                            </div>
                          ) : (
                            <span className="px-2.5 py-1 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs font-semibold inline-block">Sent to Manager</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ===== TAB 3: EDI ERROR QUARANTINE ===== */}
          {activeTab === 'quarantine' && (
            <div className="bg-white p-6 rounded-lg shadow-sm border border-gray-200">
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2"><AlertTriangle className="text-rose-600" size={24} /><h3 className="text-lg font-bold text-gray-800">EDI Dead-Letter & Error Quarantine</h3></div>
                <button onClick={fetchQuarantinedErrors} className="bg-gray-100 text-gray-700 px-3 py-1.5 rounded text-xs font-bold hover:bg-gray-200 flex items-center gap-1 border border-gray-300"><RefreshCw size={14} /> Refresh</button>
              </div>
              <div className="mb-6 rounded-md border border-blue-200 bg-blue-50 px-4 py-3 text-xs text-blue-800">
                <span className="font-semibold">Resolution workflow: </span>
                <span className="font-medium text-blue-700">Missing SKU?</span> → Go to <strong>Inventory</strong> tab, create the item, then <strong>Re-queue</strong>. &nbsp;|&nbsp;
                <span className="font-medium text-blue-700">Bad format?</span> → Fix the file in <code className="font-mono bg-blue-100 px-1 rounded">incoming_orders/quarantine/</code>, then <strong>Re-queue</strong>. &nbsp;|&nbsp;
                <span className="font-medium text-blue-700">Unrecoverable?</span> → <strong>Dismiss</strong>.
              </div>
              <div className="space-y-3">
                {quarantinedErrors.length === 0 ? (
                  <div className="flex flex-col items-center justify-center py-16 text-gray-400"><AlertTriangle size={40} className="mb-3 text-gray-200" /><p className="text-sm font-medium">No quarantined files. EDI pipeline is clean.</p></div>
                ) : quarantinedErrors.map(err => (
                  <div key={err.id} className={`rounded-lg border ${expandedQuarantine === err.id ? 'border-rose-300 bg-rose-50' : 'border-gray-200 bg-white hover:border-rose-200'} overflow-hidden`}>
                    <div className="flex items-start justify-between gap-4 px-4 py-3 cursor-pointer" onClick={() => setExpandedQuarantine(expandedQuarantine === err.id ? null : err.id)}>
                      <div className="flex items-start gap-3 min-w-0">
                        <AlertTriangle size={16} className="mt-0.5 flex-shrink-0 text-rose-500" />
                        <div className="min-w-0">
                          <p className="font-mono text-sm font-bold text-gray-900 truncate">{err.fileName}</p>
                          <p className="text-xs text-rose-600 font-semibold mt-0.5 break-words">{err.errorReason}</p>
                          <p className="text-[10px] text-gray-400 mt-0.5">{new Date(err.timestamp).toLocaleString()}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 flex-shrink-0">
                        {isMissingSkuError(err.errorReason) && <span className="hidden sm:inline-flex items-center gap-1 text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200 px-2 py-0.5 rounded-full"><Info size={10} /> Create SKU first</span>}
                        {expandedQuarantine === err.id ? <ChevronUp size={18} className="text-gray-400" /> : <ChevronDown size={18} className="text-gray-400" />}
                      </div>
                    </div>
                    {expandedQuarantine === err.id && (
                      <div className="border-t border-rose-200 bg-white px-4 py-4">
                        {isMissingSkuError(err.errorReason) && (
                          <div className="mb-3 flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                            <Info size={14} className="mt-0.5 flex-shrink-0 text-amber-600" />
                            <span>This file references a SKU that does not exist in the inventory directory. Switch to the <strong>Inventory</strong> tab, create the item, then click <strong>Re-queue</strong> below.</span>
                          </div>
                        )}
                        <QuarantineFixBox entryId={err.id} token={token} onApplied={fetchQuarantinedErrors} />
                        <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1">Raw File Payload</p>
                        <pre className="bg-gray-900 text-green-400 text-[11px] font-mono rounded-md p-3 overflow-x-auto whitespace-pre-wrap break-words max-h-56 mb-4">{err.rawPayload || '(empty)'}</pre>
                        <div className="flex items-center justify-end gap-2">
                          <button onClick={() => handleRetryQuarantine(err.id, err.fileName)} className="bg-blue-600 text-white px-3 py-1.5 rounded text-xs font-bold hover:bg-blue-700 inline-flex items-center gap-1 shadow-sm">
                            <RotateCcw size={13} /> Re-queue for Ingestion
                          </button>
                          <button onClick={() => handleDismissQuarantine(err.id, err.fileName)} className="bg-gray-200 text-gray-700 px-3 py-1.5 rounded text-xs font-bold hover:bg-gray-300 inline-flex items-center gap-1 shadow-sm">
                            <Trash2 size={13} /> Dismiss Log
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* ===== TAB 4: SUPPLIERS & PURCHASE ORDERS ===== */}
          {activeTab === 'suppliers' && (
            <div className="space-y-8">
              <SupplierInsightsPanel token={token} />
              {/* Suppliers section */}
              <div className="bg-white p-6 rounded-lg shadow-sm border border-gray-200">
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2"><Truck className="text-blue-600" size={22} /><h3 className="text-lg font-bold text-gray-800">Supplier Directory</h3></div>
                  <button onClick={() => { setEditingSupplier(null); setSupplierForm({ name: '', contactEmail: '', leadTimeDays: 7 }); setIsSupplierModalOpen(true); }}
                    className="bg-blue-600 text-white px-3 py-1.5 rounded text-xs font-bold hover:bg-blue-700 flex items-center gap-1 shadow-sm">
                    + Add Supplier
                  </button>
                </div>
                {suppliers.length === 0 ? (
                  <p className="text-sm text-gray-400 italic py-4">No suppliers yet. Add one above.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="min-w-full divide-y divide-gray-200 text-sm">
                      <thead className="bg-gray-50">
                        <tr>
                          <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Name</th>
                          <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Contact Email</th>
                          <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Lead Time (days)</th>
                          <th className="px-4 py-2 text-right text-xs font-medium text-gray-500 uppercase">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-200">
                        {suppliers.map(s => (
                          <tr key={s.id} className="hover:bg-gray-50">
                            <td className="px-4 py-3 font-semibold text-gray-900">{s.name}</td>
                            <td className="px-4 py-3 text-gray-600">{s.contactEmail || <span className="italic text-gray-400">—</span>}</td>
                            <td className="px-4 py-3 text-gray-600">{s.leadTimeDays}d</td>
                            <td className="px-4 py-3 text-right space-x-3">
                              <button onClick={() => { setEditingSupplier(s); setSupplierForm({ name: s.name, contactEmail: s.contactEmail || '', leadTimeDays: s.leadTimeDays }); setIsSupplierModalOpen(true); }} className="text-green-600 hover:text-green-800 text-xs font-semibold">Edit</button>
                              <button onClick={() => handleDeleteSupplier(s.id)} className="text-red-600 hover:text-red-800 text-xs font-semibold">Delete</button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <PoSuggestionsPanel token={token} onCreated={fetchPurchaseOrders} />

              {/* Purchase Orders section */}
              <div className="bg-white p-6 rounded-lg shadow-sm border border-gray-200">
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2"><ClipboardList className="text-blue-600" size={22} /><h3 className="text-lg font-bold text-gray-800">Purchase Orders</h3></div>
                  <button onClick={fetchPurchaseOrders} className="bg-gray-100 text-gray-700 px-3 py-1.5 rounded text-xs font-bold hover:bg-gray-200 flex items-center gap-1 border border-gray-300"><RefreshCw size={13} /> Refresh</button>
                </div>
                <p className="text-xs text-gray-500 mb-4">Auto-drafted when stock falls below reorder point (if item has a preferred supplier). <strong>Mark Sent</strong> once the order is placed with the supplier. <strong>Mark Fulfilled</strong> when goods physically arrive — this increments the item's stock level automatically and re-evaluates the low-stock alert.</p>
                {purchaseOrders.length === 0 ? (
                  <p className="text-sm text-gray-400 italic">No purchase orders yet.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="min-w-full divide-y divide-gray-200 text-sm">
                      <thead className="bg-gray-50">
                        <tr>
                          <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Item SKU</th>
                          <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Supplier</th>
                          <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Suggested Qty</th>
                          <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Received</th>
                          <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Status</th>
                          <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Created</th>
                          <th className="px-4 py-2 text-right text-xs font-medium text-gray-500 uppercase">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-200">
                        {purchaseOrders.map(po => (
                          <tr key={po.id} className="hover:bg-gray-50">
                            <td className="px-4 py-3 font-mono text-xs text-blue-700 font-semibold">{po.item.sku}<div className="text-gray-500 font-sans font-normal">{po.item.name}</div></td>
                            <td className="px-4 py-3 text-gray-700">{po.supplier?.name || <span className="italic text-gray-400">—</span>}</td>
                            <td className="px-4 py-3 text-gray-700 font-semibold">{po.suggestedQty}</td>
                            <td className="px-4 py-3 text-gray-700 font-semibold">{po.receivedQty ?? <span className="text-gray-400 italic text-xs">—</span>}</td>
                            <td className="px-4 py-3">
                              <span className={`px-2 py-0.5 rounded text-xs font-bold ${po.status === 'DRAFT' ? 'bg-amber-100 text-amber-800' : po.status === 'SENT' ? 'bg-blue-100 text-blue-800' : 'bg-green-100 text-green-800'}`}>{po.status}</span>
                            </td>
                            <td className="px-4 py-3 text-gray-400 text-xs">{new Date(po.createdAt).toLocaleDateString()}</td>
                            <td className="px-4 py-3 text-right space-x-2">
                              {po.status === 'DRAFT' && <button onClick={() => handlePoStatusUpdate(po.id, 'SENT')} className="text-blue-600 hover:text-blue-800 text-xs font-semibold">Mark Sent</button>}
                              {po.status === 'SENT' && <button onClick={() => { setPoFulfillModal({ id: po.id, sku: po.item.sku, suggestedQty: po.suggestedQty }); setPoReceivedQty(String(po.suggestedQty)); }} className="text-green-600 hover:text-green-800 text-xs font-semibold">Mark Fulfilled</button>}
                              {po.status === 'FULFILLED' && <span className="text-gray-400 text-xs">✓ {po.receivedQty} received</span>}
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

          {/* ===== USER ACCOUNT APPROVALS ===== */}
          {activeTab === 'users' && (
            <div className="bg-white p-6 rounded-lg shadow-sm border border-gray-200">
              <div className="flex items-start justify-between mb-5">
                <div>
                  <h2 className="text-xl font-bold text-gray-800">User Account Approvals</h2>
                  <p className="text-sm text-gray-500 mt-1">Review the requested role and account details before granting system access.</p>
                </div>
                <span className="rounded-full bg-violet-100 text-violet-800 px-3 py-1 text-sm font-semibold">{pendingUsers.length} pending</span>
              </div>
              {pendingUsers.length === 0 ? (
                <p className="text-sm text-gray-400 italic py-8 text-center">No account requests are awaiting review.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="min-w-full divide-y divide-gray-200 text-sm">
                    <thead className="bg-gray-50"><tr><th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Applicant</th><th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Requested role</th><th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Requested</th><th className="px-4 py-3 text-right text-xs font-medium text-gray-500 uppercase">Decision</th></tr></thead>
                    <tbody className="divide-y divide-gray-200">
                      {pendingUsers.map(request => (
                        <tr key={request.id} className="hover:bg-gray-50">
                          <td className="px-4 py-3"><div className="font-semibold text-gray-900">{request.name}</div><div className="text-gray-500">{request.email}</div></td>
                          <td className="px-4 py-3"><span className={`px-2 py-1 rounded text-xs font-bold ${request.role === 'ADMIN' ? 'bg-rose-100 text-rose-800' : request.role === 'MANAGER' ? 'bg-blue-100 text-blue-800' : 'bg-emerald-100 text-emerald-800'}`}>{request.role}</span></td>
                          <td className="px-4 py-3 text-gray-500">{new Date(request.createdAt).toLocaleString()}</td>
                          <td className="px-4 py-3 text-right space-x-3"><button onClick={() => reviewPendingUser(request.id, 'REJECTED')} className="text-rose-600 hover:text-rose-800 text-xs font-semibold">Reject</button><button onClick={() => reviewPendingUser(request.id, 'APPROVED')} className="text-emerald-600 hover:text-emerald-800 text-xs font-semibold">Approve</button></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* ===== TAB 5: AUDIT TRAIL + RMAs ===== */}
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
                            <td className="px-4 py-3 font-mono text-xs text-blue-700 font-semibold">{rma.item.sku}<div className="text-gray-500 font-sans font-normal">{rma.item.name}</div></td>
                            <td className="px-4 py-3 text-gray-600 italic">{rma.reportedBy.name}</td>
                            <td className="px-4 py-3 font-semibold text-gray-700">{rma.quantity}</td>
                            <td className="px-4 py-3 text-gray-700 max-w-xs truncate" title={rma.reason}>{rma.reason}</td>
                            <td className="px-4 py-3">
                              <span className={`px-2 py-0.5 rounded text-xs font-bold ${rma.status === 'PENDING_INSPECTION' ? 'bg-amber-100 text-amber-800' : rma.status === 'RESTOCKED' ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'}`}>
                                {rma.status.replace('_', ' ')}
                              </span>
                            </td>
                            <td className="px-4 py-3 text-right">
                              {rma.status === 'PENDING_INSPECTION' ? (
                                <button onClick={() => { setRmaResolveModal({ id: rma.id, sku: rma.item.sku }); setRmaResolution({ status: 'RESTOCKED', note: '' }); }} className="text-amber-600 hover:text-amber-800 text-xs font-semibold">Resolve</button>
                              ) : (
                                <span className="text-gray-400 text-xs italic">{rma.resolutionNote || '—'}</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* Movement Audit Trail */}
              <div className="bg-white p-6 rounded-lg shadow-sm border border-gray-200">
                <div className="flex items-center gap-2 mb-4"><BarChart3 className="text-blue-600" size={24} /><h3 className="text-lg font-bold text-gray-800">System-Wide Stock Movement Audit Trail</h3></div>
                <div className="overflow-x-auto">
                  <table className="min-w-full divide-y divide-gray-200 text-sm">
                    <thead className="bg-gray-50">
                      <tr>
                        <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Type</th>
                        <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">SKU / Item</th>
                        <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Qty</th>
                        <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Location</th>
                        <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Operator</th>
                        <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase">Timestamp</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-200">
                      {allMovements.length === 0 ? (
                        <tr><td colSpan={6} className="px-4 py-6 text-center text-gray-400 text-xs">No movement audit logs recorded yet.</td></tr>
                      ) : allMovements.map(m => (
                        <tr key={m.id} className="hover:bg-gray-50">
                          <td className="px-4 py-3"><span className={`px-2 py-0.5 rounded text-xs font-bold ${m.movementType === 'IN' ? 'bg-green-100 text-green-800' : 'bg-red-100 text-red-800'}`}>{m.movementType}</span></td>
                          <td className="px-4 py-3 text-gray-900 font-medium">{m.item?.sku} — <span className="text-gray-500 text-xs">{m.item?.name}</span></td>
                          <td className="px-4 py-3 text-gray-700 font-semibold">{m.quantity}</td>
                          <td className="px-4 py-3 text-gray-600">
                            {m.item?.aisle || m.item?.rack || m.item?.bin ? (
                              <span className="font-mono text-xs bg-gray-100 px-2 py-1 rounded border border-gray-200 text-gray-800">Aisle:{m.item?.aisle||'?'} Rack:{m.item?.rack||'?'} Bin:{m.item?.bin||'?'}</span>
                            ) : m.location?.name || 'N/A'}
                          </td>
                          <td className="px-4 py-3 text-gray-600 italic">{m.user?.name || 'System'}</td>
                          <td className="px-4 py-3 text-gray-400 text-xs">{new Date(m.createdAt).toLocaleString()}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* ===== TAB: WAREHOUSE LOCATIONS ===== */}
          {activeTab === 'locations' && (
            <div className="space-y-6">
              {/* Create new location */}
              <div className="bg-white p-6 rounded-lg shadow-sm border border-gray-200">
                <div className="flex items-center gap-2 mb-4">
                  <Building2 className="text-blue-600" size={22} />
                  <h3 className="text-lg font-bold text-gray-800">Add Warehouse Location</h3>
                </div>
                <form onSubmit={handleCreateLocation} className="flex flex-wrap items-end gap-3">
                  <div className="flex-1 min-w-[200px]">
                    <label className="block text-xs font-medium text-gray-500 uppercase tracking-wider mb-1">Location Name *</label>
                    <input required value={locationForm.name}
                      onChange={e => setLocationForm(f => ({ ...f, name: e.target.value }))}
                      placeholder="e.g. Receiving Dock, Aisle B Cold Storage"
                      className="w-full border border-gray-300 rounded-md p-2 text-sm focus:ring-blue-500 focus:border-blue-500"
                    />
                  </div>
                  <div className="flex-1 min-w-[200px]">
                    <label className="block text-xs font-medium text-gray-500 uppercase tracking-wider mb-1">Description</label>
                    <input value={locationForm.description}
                      onChange={e => setLocationForm(f => ({ ...f, description: e.target.value }))}
                      placeholder="Optional — brief zone description"
                      className="w-full border border-gray-300 rounded-md p-2 text-sm focus:ring-blue-500 focus:border-blue-500"
                    />
                  </div>
                  <button type="submit" disabled={locationSubmitting || !locationForm.name.trim()}
                    className="flex items-center gap-1.5 bg-blue-600 text-white px-4 py-2 rounded-md text-sm font-semibold hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed shadow-sm">
                    <PlusCircle size={15} /> {locationSubmitting ? 'Saving…' : 'Add Location'}
                  </button>
                </form>
              </div>

              {/* Existing locations list */}
              <div className="bg-white p-6 rounded-lg shadow-sm border border-gray-200">
                <div className="flex items-center justify-between mb-4">
                  <div className="flex items-center gap-2">
                    <MapPin className="text-blue-600" size={22} />
                    <h3 className="text-lg font-bold text-gray-800">Warehouse Locations Directory</h3>
                  </div>
                  <button onClick={fetchAllLocations} className="flex items-center gap-1 text-xs font-semibold text-gray-600 hover:text-gray-800 border border-gray-200 rounded px-2 py-1 hover:bg-gray-50">
                    <RefreshCw size={11} /> Refresh
                  </button>
                </div>
                {locations.length === 0 ? (
                  <p className="text-sm text-gray-400 italic py-6 text-center">No warehouse locations defined yet. Add one above.</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="min-w-full divide-y divide-gray-200 text-sm">
                      <thead className="bg-gray-50">
                        <tr>
                          <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Name</th>
                          <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Description</th>
                          <th className="px-4 py-2 text-left text-xs font-medium text-gray-500 uppercase">Created</th>
                          <th className="px-4 py-2 text-right text-xs font-medium text-gray-500 uppercase">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-200">
                        {locations.map(loc => (
                          editingLocation?.id === loc.id ? (
                            <tr key={loc.id} className="bg-blue-50">
                              <td colSpan={4} className="px-4 py-3">
                                <form onSubmit={handleEditLocation} className="flex flex-wrap items-end gap-3">
                                  <div className="flex-1 min-w-[160px]">
                                    <label className="block text-xs font-medium text-gray-500 mb-1">Name *</label>
                                    <input required value={locationEditForm.name}
                                      onChange={e => setLocationEditForm(f => ({ ...f, name: e.target.value }))}
                                      className="w-full border border-blue-300 rounded-md p-2 text-sm focus:ring-blue-500 focus:border-blue-500"
                                    />
                                  </div>
                                  <div className="flex-1 min-w-[160px]">
                                    <label className="block text-xs font-medium text-gray-500 mb-1">Description</label>
                                    <input value={locationEditForm.description}
                                      onChange={e => setLocationEditForm(f => ({ ...f, description: e.target.value }))}
                                      className="w-full border border-blue-300 rounded-md p-2 text-sm focus:ring-blue-500 focus:border-blue-500"
                                    />
                                  </div>
                                  <div className="flex items-end gap-2">
                                    <button type="submit" disabled={locationEditSubmitting || !locationEditForm.name.trim()}
                                      className="px-3 py-2 bg-blue-600 text-white rounded-md text-xs font-semibold hover:bg-blue-700 disabled:opacity-40">
                                      {locationEditSubmitting ? 'Saving…' : 'Save'}
                                    </button>
                                    <button type="button" onClick={() => setEditingLocation(null)}
                                      className="px-3 py-2 bg-gray-200 text-gray-700 rounded-md text-xs font-semibold hover:bg-gray-300">
                                      Cancel
                                    </button>
                                  </div>
                                </form>
                              </td>
                            </tr>
                          ) : (
                            <tr key={loc.id} className="hover:bg-gray-50">
                              <td className="px-4 py-3 font-semibold text-gray-900">
                                <span className="flex items-center gap-2"><MapPin size={13} className="text-blue-400 flex-shrink-0" />{loc.name}</span>
                              </td>
                              <td className="px-4 py-3 text-gray-500">{loc.description || <span className="italic text-gray-400">—</span>}</td>
                              <td className="px-4 py-3 text-gray-400 text-xs">{loc.createdAt ? new Date(loc.createdAt).toLocaleDateString() : '—'}</td>
                              <td className="px-4 py-3 text-right space-x-3">
                                <button onClick={() => { setEditingLocation({ id: loc.id, name: loc.name, description: loc.description || '' }); setLocationEditForm({ name: loc.name, description: loc.description || '' }); }}
                                  className="text-blue-600 hover:text-blue-800 text-xs font-semibold inline-flex items-center gap-1">
                                  <Edit2 size={11} /> Edit
                                </button>
                                <button onClick={() => handleDeleteLocation(loc.id, loc.name)}
                                  className="text-red-600 hover:text-red-800 text-xs font-semibold inline-flex items-center gap-1">
                                  <Trash2 size={11} /> Delete
                                </button>
                              </td>
                            </tr>
                          )
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ===== TAB: ASK FACTORYVOICE ===== */}
          {activeTab === 'ask' && <AskFactoryVoicePanel token={token} />}
          {activeTab === 'agent' && <EnterpriseAgentPanel token={token} role="ADMIN" />}

          {/* ===== TAB: ANALYTICS ===== */}
          {activeTab === 'analytics' && (
            <div className="space-y-6">
              <div className="flex items-center justify-between mb-2">
                <div>
                  <h2 className="text-2xl font-semibold text-gray-800">Operations Analytics</h2>
                  <p className="text-xs text-gray-400 mt-0.5">30-day movement trends · 14-day order throughput · live stock snapshot</p>
                </div>
                <button onClick={fetchAnalytics} className="flex items-center gap-1 text-xs font-semibold text-gray-600 hover:text-gray-800 border border-gray-200 rounded px-2 py-1 hover:bg-gray-50">
                  <RefreshCw size={11} className={analyticsLoading ? 'animate-spin' : ''} /> Refresh
                </button>
              </div>

              {/* Data freshness note */}
              <div className="rounded-md border border-blue-100 bg-blue-50 px-4 py-2 text-xs text-blue-700">
                <span className="font-semibold">Note:</span> Charts reflect the last 30 days of stock movements and the last 14 days of completed orders.
                On a freshly seeded database (no picks completed yet) <strong>Top Movers and Throughput will show zeros</strong> — run through the full order pipeline (seed → approve → release → pick) to see live data.
                Click <strong>Refresh</strong> above to reload at any time.
              </div>

              {analyticsLoading && !analytics && (
                <div className="flex items-center justify-center h-48 bg-white rounded-lg border border-gray-200">
                  <p className="text-gray-400 animate-pulse">Loading analytics…</p>
                </div>
              )}

              {analytics && (
                <>
                  {/* ── KPI strip ── */}
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                    <div className="bg-white rounded-lg border border-gray-200 p-4 shadow-sm">
                      <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1">Total Inventory Value</p>
                      <p className="text-2xl font-bold text-violet-600">₹{analytics.totalInventoryValue.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
                      <p className="text-xs text-gray-400 mt-1">priced items only</p>
                    </div>
                    <div className="bg-white rounded-lg border border-gray-200 p-4 shadow-sm">
                      <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1">Units In (30 d)</p>
                      <p className="text-2xl font-bold text-green-600">{analytics.movementBreakdown.in.toLocaleString()}</p>
                      <p className="text-xs text-gray-400 mt-1">stock received</p>
                    </div>
                    <div className="bg-white rounded-lg border border-gray-200 p-4 shadow-sm">
                      <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1">Units Out (30 d)</p>
                      <p className="text-2xl font-bold text-red-500">{analytics.movementBreakdown.out.toLocaleString()}</p>
                      <p className="text-xs text-gray-400 mt-1">shipped / picked</p>
                    </div>
                    <div className="bg-white rounded-lg border border-gray-200 p-4 shadow-sm">
                      <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1">SKUs Tracked</p>
                      <p className="text-2xl font-bold text-blue-600">{analytics.stockSnapshot.length}</p>
                      <p className="text-xs text-gray-400 mt-1">active items</p>
                    </div>
                  </div>

                  {/* ── Top 5 movers ── */}
                  <div className="bg-white rounded-lg border border-gray-200 p-5 shadow-sm">
                    <h3 className="text-sm font-bold text-gray-700 mb-1 flex items-center gap-2">
                      <Activity size={15} className="text-red-500" /> Top 5 Movers — Last 30 Days (by Units OUT)
                    </h3>
                    <p className="text-xs text-gray-400 mb-4">SKUs with the highest total outbound movement (sales, picks, transfers) in the last 30 days.</p>
                    {analytics.topMovers.length === 0 ? (
                      <p className="text-sm text-gray-400 italic py-8 text-center">No outbound movements recorded in the last 30 days.</p>
                    ) : (
                      <ResponsiveContainer width="100%" height={220}>
                        <BarChart data={analytics.topMovers} layout="vertical" margin={{ left: 8, right: 24, top: 4, bottom: 4 }}>
                          <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#f0f0f0" />
                          <XAxis type="number" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
                          <YAxis type="category" dataKey="sku" width={130} tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
                          <Tooltip
                            contentStyle={{ fontSize: 12, borderRadius: 6, border: '1px solid #e5e7eb' }}
                            formatter={(value: unknown) => [`${Number(value) || 0} units`, 'Total OUT']}
                            labelFormatter={(label) => {
                              const item = analytics.topMovers.find(m => m.sku === label);
                              return item ? `${item.sku} — ${item.name}` : label;
                            }}
                          />
                          <Bar dataKey="totalOut" radius={[0, 4, 4, 0]} maxBarSize={28}>
                            {analytics.topMovers.map((_, i) => (
                              <Cell key={i} fill={['#ef4444', '#f97316', '#f59e0b', '#3b82f6', '#8b5cf6'][i] ?? '#3b82f6'} />
                            ))}
                          </Bar>
                        </BarChart>
                      </ResponsiveContainer>
                    )}
                  </div>

                  {/* ── 14-day order throughput ── */}
                  <div className="bg-white rounded-lg border border-gray-200 p-5 shadow-sm">
                    <h3 className="text-sm font-bold text-gray-700 mb-1 flex items-center gap-2">
                      <TrendingUp size={15} className="text-blue-500" /> Order Throughput — Last 14 Days
                    </h3>
                    <p className="text-xs text-gray-400 mb-4">Number of orders reaching COMPLETED status per calendar day.</p>
                    <ResponsiveContainer width="100%" height={200}>
                      <LineChart data={analytics.orderThroughput} margin={{ left: 0, right: 16, top: 8, bottom: 4 }}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#f0f0f0" />
                        <XAxis dataKey="date"
                          tickFormatter={d => { const dt = new Date(d); return `${dt.getDate()}/${dt.getMonth() + 1}`; }}
                          tick={{ fontSize: 10 }} tickLine={false} axisLine={false} />
                        <YAxis allowDecimals={false} tick={{ fontSize: 11 }} tickLine={false} axisLine={false} width={28} />
                        <Tooltip
                          contentStyle={{ fontSize: 12, borderRadius: 6, border: '1px solid #e5e7eb' }}
                          formatter={(value: unknown) => [`${Number(value) || 0} order${Number(value) !== 1 ? 's' : ''}`, 'Completed']}
                          labelFormatter={d => new Date(d).toLocaleDateString()}
                        />
                        <ReferenceLine y={0} stroke="#e5e7eb" />
                        <Line type="monotone" dataKey="count" stroke="#3b82f6" strokeWidth={2} dot={{ r: 3, fill: '#3b82f6' }} activeDot={{ r: 5 }} />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>

                  {/* ── Stock snapshot ── */}
                  <div className="bg-white rounded-lg border border-gray-200 p-5 shadow-sm">
                    <h3 className="text-sm font-bold text-gray-700 mb-1 flex items-center gap-2">
                      <Package size={15} className="text-emerald-500" /> Stock Snapshot — All Items
                    </h3>
                    <p className="text-xs text-gray-400 mb-4">Current stock level vs. reorder point for every active SKU. Red bars indicate items below their reorder point.</p>
                    {analytics.stockSnapshot.length === 0 ? (
                      <p className="text-sm text-gray-400 italic py-8 text-center">No items in inventory yet.</p>
                    ) : (
                      <ResponsiveContainer width="100%" height={Math.max(180, analytics.stockSnapshot.length * 36)}>
                        <BarChart data={analytics.stockSnapshot} layout="vertical" margin={{ left: 8, right: 24, top: 4, bottom: 4 }}>
                          <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="#f0f0f0" />
                          <XAxis type="number" tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
                          <YAxis type="category" dataKey="sku" width={130} tick={{ fontSize: 11 }} tickLine={false} axisLine={false} />
                          <Tooltip
                            contentStyle={{ fontSize: 12, borderRadius: 6, border: '1px solid #e5e7eb' }}
                            formatter={(value: unknown, name: unknown) => [String(value ?? 0), String(name) === 'stockLevel' ? 'Stock' : 'Reorder Pt']}
                            labelFormatter={(label) => {
                              const item = analytics.stockSnapshot.find(s => s.sku === label);
                              return item ? `${item.sku} — ${item.name}` : label;
                            }}
                          />
                          <Bar dataKey="reorderPoint" name="reorderPoint" fill="#fee2e2" radius={[0, 4, 4, 0]} maxBarSize={22} />
                          <Bar dataKey="stockLevel" name="stockLevel" radius={[0, 4, 4, 0]} maxBarSize={22}>
                            {analytics.stockSnapshot.map((s, i) => (
                              <Cell key={i} fill={s.stockLevel < s.reorderPoint ? '#ef4444' : '#10b981'} />
                            ))}
                          </Bar>
                        </BarChart>
                      </ResponsiveContainer>
                    )}
                    <div className="mt-3 flex items-center gap-5 text-xs text-gray-500">
                      <span className="flex items-center gap-1.5"><span className="inline-block w-3 h-3 rounded-sm bg-emerald-500"></span>At or above reorder point</span>
                      <span className="flex items-center gap-1.5"><span className="inline-block w-3 h-3 rounded-sm bg-red-500"></span>Below reorder point</span>
                      <span className="flex items-center gap-1.5"><span className="inline-block w-3 h-3 rounded-sm bg-red-100 border border-red-200"></span>Reorder point</span>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

        </div>
        </main>
        </div>
      </div>

      {/* ── SKU Not Found — Create & Auto-Approve (inline single modal) ── */}
      {skuPromptModal && (
        <div className="fixed inset-0 bg-black bg-opacity-60 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-xl w-full max-w-lg shadow-2xl max-h-[90vh] overflow-y-auto">
            {/* Header */}
            <div className="px-7 pt-7 pb-4 border-b border-gray-100">
              <div className="flex items-center gap-3 mb-2">
                <span className="flex items-center justify-center w-9 h-9 rounded-full bg-amber-100 text-amber-600 text-lg">⚠️</span>
                <div>
                  <h3 className="text-base font-bold text-gray-900">SKU Not Found — Create &amp; Auto-Approve</h3>
                  <p className="text-xs text-gray-500">The order references a SKU that doesn't exist yet. Fill in the details below to create it and the order will be approved automatically.</p>
                </div>
              </div>
              <div className="flex items-center gap-2 mt-3 bg-blue-50 border border-blue-200 rounded-lg px-3 py-2">
                <span className="text-xs text-blue-600 font-semibold uppercase tracking-wide">Target SKU</span>
                <span className="font-mono font-bold text-blue-700 text-sm ml-1">{skuPromptModal.sku}</span>
                <span className="ml-auto text-xs text-blue-500">will be created &amp; approved</span>
              </div>
            </div>

            {/* Form */}
            <form onSubmit={handleSkuCreateAndApprove} className="px-7 py-5 space-y-4">
              {/* SKU (read-only) */}
              <div>
                <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1">SKU <span className="font-normal text-gray-400">(from order — read only)</span></label>
                <input value={skuPromptModal.sku} readOnly className="w-full border border-gray-200 rounded-lg p-2.5 bg-gray-50 font-mono text-sm text-gray-600 cursor-not-allowed" />
              </div>

              {/* Name */}
              <div>
                <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1">Item Name <span className="text-red-500">*</span></label>
                <input
                  placeholder="e.g. Wireless Headset Pro"
                  value={skuCreateForm.name}
                  onChange={e => setSkuCreateForm(f => ({ ...f, name: e.target.value }))}
                  className="w-full border border-gray-300 rounded-lg p-2.5 focus:ring-blue-500 focus:border-blue-500"
                  required
                />
              </div>

              {/* Category */}
              <div>
                <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1">Category <span className="text-red-500">*</span></label>
                <input
                  placeholder="e.g. Electronics"
                  value={skuCreateForm.category || skuPromptModal.category}
                  onChange={e => setSkuCreateForm(f => ({ ...f, category: e.target.value }))}
                  list="sku-category-list"
                  className="w-full border border-gray-300 rounded-lg p-2.5 focus:ring-blue-500 focus:border-blue-500"
                  required
                />
                <datalist id="sku-category-list">{categories.map(c => <option key={c} value={c} />)}</datalist>
              </div>

              {/* Description */}
              <div>
                <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1">Description <span className="font-normal text-gray-400">(optional)</span></label>
                <input
                  placeholder="Short description"
                  value={skuCreateForm.description}
                  onChange={e => setSkuCreateForm(f => ({ ...f, description: e.target.value }))}
                  className="w-full border border-gray-300 rounded-lg p-2.5 focus:ring-blue-500 focus:border-blue-500"
                />
              </div>

              {/* Initial stock + reorder */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1">Initial Stock <span className="text-red-500">*</span></label>
                  <input
                    type="number" min={0}
                    placeholder="0"
                    value={skuCreateForm.stockLevel}
                    onChange={e => setSkuCreateForm(f => ({ ...f, stockLevel: +e.target.value }))}
                    className="w-full border border-gray-300 rounded-lg p-2.5 focus:ring-blue-500 focus:border-blue-500"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1">Reorder Point</label>
                  <input
                    type="number" min={0}
                    value={skuCreateForm.reorderPoint}
                    onChange={e => setSkuCreateForm(f => ({ ...f, reorderPoint: +e.target.value }))}
                    className="w-full border border-gray-300 rounded-lg p-2.5 focus:ring-blue-500 focus:border-blue-500"
                  />
                </div>
              </div>

              {/* Unit cost */}
              <div>
                <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1">Unit Cost ₹ <span className="font-normal text-gray-400">(optional)</span></label>
                <input
                  type="number" min={0} step="0.01"
                  placeholder="e.g. 1500.00"
                  value={skuCreateForm.unitCost}
                  onChange={e => setSkuCreateForm(f => ({ ...f, unitCost: e.target.value }))}
                  className="w-full border border-gray-300 rounded-lg p-2.5 focus:ring-blue-500 focus:border-blue-500"
                />
              </div>

              {/* Warehouse location */}
              <div>
                <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wide mb-1">Warehouse Location <span className="font-normal text-gray-400">(Aisle · Rack · Bin — optional)</span></label>
                <div className="grid grid-cols-3 gap-2">
                  <input placeholder="Aisle" value={skuCreateForm.aisle} onChange={e => setSkuCreateForm(f => ({ ...f, aisle: e.target.value }))} className="border border-gray-300 rounded-lg p-2.5 focus:ring-blue-500 focus:border-blue-500" />
                  <input placeholder="Rack" value={skuCreateForm.rack} onChange={e => setSkuCreateForm(f => ({ ...f, rack: e.target.value }))} className="border border-gray-300 rounded-lg p-2.5 focus:ring-blue-500 focus:border-blue-500" />
                  <input placeholder="Bin" value={skuCreateForm.bin} onChange={e => setSkuCreateForm(f => ({ ...f, bin: e.target.value }))} className="border border-gray-300 rounded-lg p-2.5 focus:ring-blue-500 focus:border-blue-500" />
                </div>
              </div>

              {/* Actions */}
              <div className="flex gap-3 pt-2">
                <button
                  type="submit"
                  disabled={skuCreateSubmitting}
                  className="flex-1 px-4 py-2.5 bg-blue-600 text-white rounded-lg font-semibold text-sm hover:bg-blue-700 disabled:opacity-60 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                >
                  {skuCreateSubmitting ? <><span className="animate-spin inline-block w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full" /> Creating…</> : '✅ Create SKU & Auto-Approve Order'}
                </button>
                <button
                  type="button"
                  onClick={() => setSkuPromptModal(null)}
                  disabled={skuCreateSubmitting}
                  className="px-4 py-2.5 bg-gray-100 text-gray-700 border border-gray-300 rounded-lg font-semibold text-sm hover:bg-gray-200 disabled:opacity-50"
                >
                  Cancel
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {isModalOpen && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white p-8 rounded-lg w-full max-w-lg shadow-xl max-h-[90vh] overflow-y-auto">
            <h3 className="text-lg font-bold mb-4">{editingItem ? 'Edit Item' : skuPromptModal ? `Create SKU for Order` : 'Create New Item'}</h3>
            <form onSubmit={handleSubmit} className="space-y-3">
              <input placeholder="SKU *" value={formData.sku} onChange={(e) => setFormData({ ...formData, sku: e.target.value })} className="w-full border border-gray-300 rounded p-2" required />
              <input placeholder="Name *" value={formData.name} onChange={(e) => setFormData({ ...formData, name: e.target.value })} className="w-full border border-gray-300 rounded p-2" required />
              <input placeholder="Category *" value={formData.category} onChange={(e) => setFormData({ ...formData, category: e.target.value })} list="category-list" className="w-full border border-gray-300 rounded p-2" required />
              <datalist id="category-list">{categories.map(c => <option key={c} value={c} />)}</datalist>
              <input placeholder="Description" value={formData.description} onChange={(e) => setFormData({ ...formData, description: e.target.value })} className="w-full border border-gray-300 rounded p-2" />
              {!editingItem && <input type="number" placeholder="Initial Stock Level *" value={formData.stockLevel} onChange={(e) => setFormData({ ...formData, stockLevel: +e.target.value })} className="w-full border border-gray-300 rounded p-2" required />}
              <div className="grid grid-cols-2 gap-2">
                <input type="number" min="0" step="0.01" placeholder="Reorder Point" value={formData.reorderPoint} onChange={(e) => setFormData({ ...formData, reorderPoint: +e.target.value })} className="border border-gray-300 rounded p-2" />
                <input type="number" min="0" step="0.01" placeholder="Unit Cost (₹)" value={formData.unitCost} onChange={(e) => setFormData({ ...formData, unitCost: e.target.value })} className="border border-gray-300 rounded p-2" />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-500 mb-1">Auto-Approve Threshold <span className="font-normal text-gray-400">(qty ≤ this skips Admin queue)</span></label>
                <input type="number" min="0" placeholder="Leave blank to disable" value={formData.autoApproveThreshold} onChange={(e) => setFormData({ ...formData, autoApproveThreshold: e.target.value })} className="w-full border border-gray-300 rounded p-2" />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-500 mb-1">Preferred Supplier <span className="font-normal text-gray-400">(for auto-PO drafting)</span></label>
                <select value={formData.preferredSupplierId} onChange={(e) => setFormData({ ...formData, preferredSupplierId: e.target.value })} className="w-full border border-gray-300 rounded p-2">
                  <option value="">— None —</option>
                  {suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <input placeholder="Aisle" value={formData.aisle} onChange={(e) => setFormData({ ...formData, aisle: e.target.value })} className="border border-gray-300 rounded p-2" />
                <input placeholder="Rack" value={formData.rack} onChange={(e) => setFormData({ ...formData, rack: e.target.value })} className="border border-gray-300 rounded p-2" />
                <input placeholder="Bin" value={formData.bin} onChange={(e) => setFormData({ ...formData, bin: e.target.value })} className="border border-gray-300 rounded p-2" />
              </div>
              <div>
                <label className="block text-xs font-medium text-gray-500 mb-1">Item Image (optional)</label>
                <input type="file" accept="image/*" onChange={(e) => setSelectedImage(e.target.files?.[0] || null)} className="w-full text-sm" />
              </div>
              <div className="flex justify-end gap-2 mt-4">
                <button type="button" onClick={() => setIsModalOpen(false)} className="px-4 py-2 bg-gray-200 text-gray-800 rounded hover:bg-gray-300">Cancel</button>
                <button type="submit" className="px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-700">{editingItem ? 'Save Changes' : 'Create Item'}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Supplier Create/Edit Modal ── */}
      {isSupplierModalOpen && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white p-8 rounded-lg w-full max-w-md shadow-xl">
            <h3 className="text-lg font-bold mb-4">{editingSupplier ? 'Edit Supplier' : 'New Supplier'}</h3>
            <form onSubmit={handleSupplierSubmit} className="space-y-3">
              <input placeholder="Supplier Name *" value={supplierForm.name} onChange={(e) => setSupplierForm({ ...supplierForm, name: e.target.value })} className="w-full border border-gray-300 rounded p-2" required />
              <input placeholder="Contact Email" type="email" value={supplierForm.contactEmail} onChange={(e) => setSupplierForm({ ...supplierForm, contactEmail: e.target.value })} className="w-full border border-gray-300 rounded p-2" />
              <input type="number" placeholder="Lead Time (days)" value={supplierForm.leadTimeDays} min={1} onChange={(e) => setSupplierForm({ ...supplierForm, leadTimeDays: +e.target.value })} className="w-full border border-gray-300 rounded p-2" />
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setIsSupplierModalOpen(false)} className="px-4 py-2 bg-gray-200 text-gray-800 rounded hover:bg-gray-300">Cancel</button>
                <button type="submit" className="px-4 py-2 bg-blue-600 text-white rounded hover:bg-blue-700">Save</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── PO Fulfill Modal ── */}
      {poFulfillModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white p-8 rounded-lg w-full max-w-sm shadow-xl">
            <h3 className="text-lg font-bold mb-1">Goods Receipt — Mark Fulfilled</h3>
            <p className="text-sm text-gray-500 mb-1">SKU: <span className="font-mono font-semibold">{poFulfillModal.sku}</span></p>
            <p className="text-xs text-gray-400 mb-4">Suggested order qty: <strong>{poFulfillModal.suggestedQty}</strong>. Enter the actual quantity received from the supplier — this will be added directly to the item's stock.</p>
            <form onSubmit={handlePoFulfill} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-gray-500 mb-1">Quantity Received <span className="text-red-500">*</span></label>
                <input
                  type="number" min={1} step={1}
                  value={poReceivedQty}
                  onChange={e => setPoReceivedQty(e.target.value)}
                  className="w-full border border-gray-300 rounded p-2 focus:ring-green-500 focus:border-green-500"
                  placeholder={`e.g. ${poFulfillModal.suggestedQty}`}
                  autoFocus
                />
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => { setPoFulfillModal(null); setPoReceivedQty(''); }} className="px-4 py-2 bg-gray-200 text-gray-800 rounded hover:bg-gray-300">Cancel</button>
                <button type="submit" className="px-4 py-2 bg-green-600 text-white rounded hover:bg-green-700">Confirm Receipt</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── RMA Resolve Modal ── */}
      {rmaResolveModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-white p-8 rounded-lg w-full max-w-md shadow-xl">
            <h3 className="text-lg font-bold mb-1">Resolve RMA</h3>
            <p className="text-sm text-gray-500 mb-4">SKU: <span className="font-mono font-semibold">{rmaResolveModal.sku}</span></p>
            <form onSubmit={handleRmaResolve} className="space-y-3">
              <select value={rmaResolution.status} onChange={(e) => setRmaResolution({ ...rmaResolution, status: e.target.value as 'RESTOCKED' | 'DAMAGED_SCRAPPED' })} className="w-full border border-gray-300 rounded p-2">
                <option value="RESTOCKED">RESTOCKED — return units to inventory</option>
                <option value="DAMAGED_SCRAPPED">DAMAGED / SCRAPPED — write-off</option>
              </select>
              <textarea placeholder="Resolution note (optional)" value={rmaResolution.note} onChange={(e) => setRmaResolution({ ...rmaResolution, note: e.target.value })} className="w-full border border-gray-300 rounded p-2 h-20" />
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setRmaResolveModal(null)} className="px-4 py-2 bg-gray-200 text-gray-800 rounded hover:bg-gray-300">Cancel</button>
                <button type="submit" className="px-4 py-2 bg-amber-600 text-white rounded hover:bg-amber-700">Resolve RMA</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
