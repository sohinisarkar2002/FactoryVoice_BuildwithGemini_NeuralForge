import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { isAxiosError } from 'axios';
import api from '../api';
import { QrCode, ChevronDown, ChevronUp, Download, PackageOpen, AlertTriangle, FileText, Layers, ClipboardList, ShieldAlert, CheckCircle, PlusCircle, ScanBarcode, Play, RotateCcw } from 'lucide-react';
import { QRCodeCanvas } from 'qrcode.react';
import toast from 'react-hot-toast';
import NotificationBell from '../components/NotificationBell';
import { DailyDigestCard, OperatorNudgeBanner } from '../components/AiAssist';
import { useDashboardRealtime } from '../hooks/useDashboardRealtime';

interface Item {
  id: string;
  sku: string;
  name: string;
  category: string;
  stockLevel: number;
  reorderPoint?: number;
  description?: string;
  imageUrl?: string;
  aisle?: string;
  rack?: string;
  bin?: string;
  lastUpdatedByUser?: {
    name: string;
  };
}

interface IncidentReport {
  id: string;
  incidentType: 'SKU' | 'MACHINE' | 'LOCATION' | 'OTHER';
  sku: string;
  itemName: string;
  warehouseLocation?: string | null;
  message: string;
  status: 'Pending Review' | 'In Progress' | 'Escalated' | 'Awaiting Reporter Confirmation' | 'Resolved';
  source: 'MANUAL' | 'FACTORYVOICE';
  timestamp: string;
  reportedById?: string;
  canReviewResolution?: boolean;
  resolutionNote?: string | null;
  resolutionFeedback?: string | null;
}

const INCIDENT_FAULT_CATEGORIES = [
  'OVERHEATING',
  'ABNORMAL_NOISE',
  'VIBRATION',
  'LEAK',
  'ELECTRICAL_FAULT',
  'SMOKE_OR_BURNING',
  'UNEXPECTED_STOP',
  'PERFORMANCE_DEGRADED',
  'OTHER'
] as const;

type IncidentFaultCategory = typeof INCIDENT_FAULT_CATEGORIES[number];

interface PickQueueItem {
  id: string;
  orderRef: string;
  itemsCount: number;
  priority: 'High' | 'Normal';
  status: 'Pending' | 'In Progress' | 'Completed';
  targetSku: string;
  assignedToName: string | null;
}

interface ApiPickTask { id: string; status: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED'; assignedTo: { id: string; name: string } | null; order: { orderRef: string; quantity: number; priority: 'HIGH' | 'NORMAL'; targetSku: string }; }
// interface ApiIncident { id: string; message: string; status: 'PENDING_REVIEW' | 'RESOLVED'; createdAt: string; item: { sku: string; name: string }; }
interface ApiIncident {
  id: string;
  incidentType?: 'SKU' | 'MACHINE' | 'LOCATION' | 'OTHER';
  warehouseLocation?: string | null;
  message: string;
  status: 'PENDING_REVIEW' | 'IN_PROGRESS' | 'ESCALATED' | 'AWAITING_VIEWER_CONFIRMATION' | 'RESOLVED';
  source?: 'MANUAL' | 'FACTORYVOICE';
  createdAt: string;
  canReviewResolution?: boolean;
  reportedBy?: { id: string; name: string } | null;
  resolutionNote?: string | null;
  resolutionFeedback?: string | null;
  item?: {
    sku: string;
    name: string;
  } | null;
  machine?: {
    machineCode?: string;
    machineName?: string;
    machine_id?: string;
    machine_name?: string;
  } | null;
}
interface CycleCount { id: string; physicalCount: number; systemCount: number | null; variance: number | null; notes: string | null; status: 'SUBMITTED' | 'APPROVED' | 'REJECTED'; createdAt: string; item: { id: string; sku: string; name: string }; }

interface RMA {
  id: string;
  quantity: number;
  reason: string;
  status: 'PENDING_INSPECTION' | 'RESTOCKED' | 'DAMAGED_SCRAPPED';
  source?: 'MANUAL' | 'FACTORYVOICE';
  createdAt: string;
  item: { sku: string; name: string };
}

export default function ViewerDashboard() {
  const navigate = useNavigate();
  
  // Navigation & Sub-Tab System state
  const [activeTab, setActiveTab] = useState<'directory' | 'queue' | 'incidents' | 'returns' | 'counts'>('directory');

  const [items, setItems] = useState<Item[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Search, Filter, Pagination & Sorting State
  const [searchTerm, setSearchTerm] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [categories, setCategories] = useState<string[]>([]);
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [sortField, setSortField] = useState('name');
  const [sortOrder, setSortOrder] = useState<'ASC' | 'DESC'>('ASC');

  // RF Handheld Scanner Simulation State
  const [scannerInput, setScannerInput] = useState('');

  // Interactive Floor Tools State
  const [expandedRow, setExpandedRow] = useState<string | null>(null);
  const [selectedItemIds, setSelectedItemIds] = useState<string[]>([]);
  const [qrModalItem, setQrModalItem] = useState<Item | null>(null);

  // Incident Reporting State
  const [isAlertModalOpen, setIsAlertModalOpen] = useState(false);
  const [selectedSkuForAlert, setSelectedSkuForAlert] = useState('');
  const [selectedMachineCodeForAlert, setSelectedMachineCodeForAlert] = useState('');
  const [selectedIncidentType, setSelectedIncidentType] = useState<'SKU' | 'MACHINE' | 'LOCATION' | 'OTHER'>('SKU');
  const [selectedWarehouseLocation, setSelectedWarehouseLocation] = useState('');
  const [alertMessage, setAlertMessage] = useState('');
  const [selectedFaultCategories, setSelectedFaultCategories] = useState<IncidentFaultCategory[]>(['OTHER']);
  const [reportedOperatingState, setReportedOperatingState] = useState<'RUNNING' | 'STOPPED' | 'UNKNOWN'>('UNKNOWN');
  const [safetyConcern, setSafetyConcern] = useState(false);
  const [operatorLanguage, setOperatorLanguage] = useState<'English' | 'Hindi' | 'Bengali'>('English');

const [incidentReportingMode, setIncidentReportingMode] =
  useState<'manual' | 'voice' | null>(null);
  const factoryVoiceFrame = useRef<HTMLIFrameElement>(null);
  const returnFactoryVoiceFrame = useRef<HTMLIFrameElement>(null);
  const countFactoryVoiceFrame = useRef<HTMLIFrameElement>(null);
  const factoryVoiceUrl = import.meta.env.VITE_FACTORYVOICE_URL || 'http://localhost:8000';
  const factoryVoiceOrigin = new URL(factoryVoiceUrl, window.location.origin).origin;
  const returnFactoryVoiceUrl = new URL(factoryVoiceUrl, window.location.origin);
  returnFactoryVoiceUrl.searchParams.set('flow', 'return');
  const countFactoryVoiceUrl = new URL(factoryVoiceUrl, window.location.origin);
  countFactoryVoiceUrl.searchParams.set('flow', 'count');

  // RMA filing state
  const [isRmaModalOpen, setIsRmaModalOpen] = useState(false);
  const [rmaForm, setRmaForm] = useState({ itemId: '', quantity: 1, reason: '' });
  const [rmaSku, setRmaSku] = useState('');
  const [isReturnVoiceOpen, setIsReturnVoiceOpen] = useState(false);
  const [isCountVoiceOpen, setIsCountVoiceOpen] = useState(false);
  const [myRmas, setMyRmas] = useState<RMA[]>([]);
  const [isCycleCountModalOpen, setIsCycleCountModalOpen] = useState(false);
  const [cycleCountForm, setCycleCountForm] = useState({ itemId: '', physicalCount: '', notes: '' });
  const [cycleCounts, setCycleCounts] = useState<CycleCount[]>([]);
  
  const [incidents, setIncidents] = useState<IncidentReport[]>([]);
  const [showInactiveIncidents, setShowInactiveIncidents] = useState(false);
  const [resolutionReviewIncident, setResolutionReviewIncident] = useState<{ id: string; sku: string } | null>(null);
  const [resolutionFeedback, setResolutionFeedback] = useState('');
  const [isResolutionReviewSubmitting, setIsResolutionReviewSubmitting] = useState(false);

  // Enhanced Active Fulfillment Queue State with Workflow Staging
  const [pickQueue, setPickQueue] = useState<PickQueueItem[]>([]);

  // Pipeline visibility: counts of orders held at tiers above Viewer
  const [pendingWithAdmin, setPendingWithAdmin] = useState<number>(0);
  const [pendingWithManager, setPendingWithManager] = useState<number>(0);

  const userString = sessionStorage.getItem('user');
  const user = userString ? JSON.parse(userString) : null;
  const token = sessionStorage.getItem('token');
  const pendingResolutionReviews = incidents.filter(
    incident => incident.canReviewResolution
  );
  const incidentActionCount = incidents.filter(
    incident => incident.status === 'Pending Review'
      || incident.canReviewResolution
  ).length;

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
    } catch {
      setError('Failed to load inventory data.');
    } finally {
      setLoading(false);
    }
  };

  const fetchCategories = async () => {
    try {
      const res = await api.get('/api/items/categories', { headers: { Authorization: `Bearer ${token}` } });
      setCategories(res.data);
    } catch { /* silent */ }
  };

  const fetchWorkflow = async () => {
    try {
      const headers = { Authorization: `Bearer ${token}` };
      const [tasksResponse, incidentsResponse, statusResponse] = await Promise.all([
        api.get('/api/orders/pick-tasks', { headers }),
        api.get('/api/orders/incidents', { headers }),
        api.get('/api/orders/pipeline-status', { headers })
      ]);
      setPendingWithAdmin(statusResponse.data.pendingWithAdmin ?? 0);
      setPendingWithManager(statusResponse.data.pendingWithManager ?? 0);
      setPickQueue((tasksResponse.data as ApiPickTask[]).map(task => ({
        id: task.id,
        orderRef: task.order.orderRef,
        itemsCount: task.order.quantity,
        priority: task.order.priority === 'HIGH' ? 'High' : 'Normal',
        status: task.status === 'IN_PROGRESS' ? 'In Progress' : task.status === 'COMPLETED' ? 'Completed' : 'Pending',
        targetSku: task.order.targetSku,
        assignedToName: task.assignedTo?.name ?? null
      })));
      setIncidents((incidentsResponse.data as ApiIncident[]).map(incident => ({
        id: incident.id,
        incidentType: incident.incidentType ?? (incident.item ? 'SKU' : incident.machine ? 'MACHINE' : 'OTHER'),
        sku: incident.item?.sku
          ?? incident.machine?.machineCode
          ?? incident.machine?.machine_id
          ?? 'General warehouse',
        itemName: incident.item?.name
          ?? incident.machine?.machineName
          ?? incident.machine?.machine_name
          ?? incident.warehouseLocation
          ?? 'General incident',
        warehouseLocation: incident.warehouseLocation,
        message: incident.message,
        status:
          incident.status === 'RESOLVED' ? 'Resolved' :
          incident.status === 'AWAITING_VIEWER_CONFIRMATION' ? 'Awaiting Reporter Confirmation' :
          incident.status === 'ESCALATED' ? 'Escalated' :
          incident.status === 'IN_PROGRESS' ? 'In Progress' :
          'Pending Review',
        source: incident.source ?? 'MANUAL',
        timestamp: new Date(incident.createdAt).toLocaleString(),
        reportedById: incident.reportedBy?.id,
        // Derive the action visibility from the reporter identity in this
        // response. The API also returns canReviewResolution, but an older API
        // revision may omit or stale that presentation hint. The review PATCH
        // still enforces the original-reporter check server-side.
        canReviewResolution:
          incident.status === 'AWAITING_VIEWER_CONFIRMATION'
          && Boolean(user?.id)
          && incident.reportedBy?.id === user.id,
        resolutionNote: incident.resolutionNote,
        resolutionFeedback: incident.resolutionFeedback
      })));
    } catch {
      setError('Failed to load warehouse workflow data.');
    }
  };

  const reviewIncidentResolution = async (incidentId: string, resolved: boolean, feedback?: string) => {
    setIsResolutionReviewSubmitting(true);
    try {
      await api.patch(
        `/api/orders/incidents/${incidentId}/review-resolution`,
        { resolved, feedback },
        { headers: { Authorization: `Bearer ${token}` } }
      );
      toast.success(resolved ? 'Resolution confirmed. Thank you.' : 'Incident reopened for manager review.');
      setResolutionReviewIncident(null);
      setResolutionFeedback('');
      await fetchWorkflow();
    } catch (error) {
      toast.error(isAxiosError(error) ? error.response?.data?.message || 'Could not update the incident.' : 'Could not update the incident.');
    } finally {
      setIsResolutionReviewSubmitting(false);
    }
  };

  const submitResolutionFeedback = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!resolutionReviewIncident || !resolutionFeedback.trim()) return;
    await reviewIncidentResolution(resolutionReviewIncident.id, false, resolutionFeedback.trim());
  };

  const fetchReturnsAndCounts = useCallback(async () => {
    try {
      const headers = { Authorization: `Bearer ${token}` };
      const [rmasResponse, countsResponse] = await Promise.all([
        api.get('/api/rma', { headers }),
        api.get('/api/cycle-counts', { headers })
      ]);
      setMyRmas(rmasResponse.data);
      setCycleCounts(countsResponse.data);
    } catch {
      setError('Failed to load returns or cycle counts.');
    }
  }, [token]);

  useEffect(() => {
    if (!token || user?.role !== 'VIEWER') {
      navigate('/login');
      return;
    }
    const delayDebounceFn = setTimeout(() => {
      setCurrentPage(1);
      fetchInventory(searchTerm, categoryFilter, 1, sortField, sortOrder);
    }, 500);
    fetchWorkflow();
    fetchReturnsAndCounts();
    fetchCategories();
    // Poll pick queue, incidents, and pipeline counts every 10 s so the tab badges
    // and pipeline banners stay live without depending solely on WebSocket events.
    const interval = setInterval(() => fetchWorkflow(), 10000);
    return () => {
      clearTimeout(delayDebounceFn);
      clearInterval(interval);
    };
  // These functions intentionally use the latest dashboard state through their timer callbacks.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchTerm, categoryFilter, token, navigate]);

  useEffect(() => {
    if (incidentReportingMode !== 'voice' || !token) return;
    const handleFactoryVoiceMessage = (event: MessageEvent) => {
      if (
        event.origin !== factoryVoiceOrigin
        || event.source !== factoryVoiceFrame.current?.contentWindow
        || event.data?.type !== 'factoryvoice-ready'
      ) return;
      factoryVoiceFrame.current?.contentWindow?.postMessage(
        { type: 'factoryvoice-auth', token },
        factoryVoiceOrigin
      );
    };
    window.addEventListener('message', handleFactoryVoiceMessage);
    return () => window.removeEventListener('message', handleFactoryVoiceMessage);
  }, [factoryVoiceOrigin, incidentReportingMode, token]);

  useEffect(() => {
    if (!isReturnVoiceOpen || !token) return;
    const handleFactoryVoiceMessage = (event: MessageEvent) => {
      if (
        event.origin !== factoryVoiceOrigin
        || event.source !== returnFactoryVoiceFrame.current?.contentWindow
      ) return;
      if (event.data?.type === 'factoryvoice-ready') {
        returnFactoryVoiceFrame.current?.contentWindow?.postMessage(
          { type: 'factoryvoice-auth', token },
          factoryVoiceOrigin
        );
      } else if (event.data?.type === 'factoryvoice-return-submitted') {
        void fetchReturnsAndCounts();
      }
    };
    window.addEventListener('message', handleFactoryVoiceMessage);
    return () => window.removeEventListener('message', handleFactoryVoiceMessage);
  }, [factoryVoiceOrigin, isReturnVoiceOpen, token, fetchReturnsAndCounts]);

  useEffect(() => {
    if (!isCountVoiceOpen || !token) return;
    const handleFactoryVoiceMessage = (event: MessageEvent) => {
      if (
        event.origin !== factoryVoiceOrigin
        || event.source !== countFactoryVoiceFrame.current?.contentWindow
      ) return;
      if (event.data?.type === 'factoryvoice-ready') {
        countFactoryVoiceFrame.current?.contentWindow?.postMessage(
          { type: 'factoryvoice-auth', token },
          factoryVoiceOrigin
        );
      } else if (event.data?.type === 'factoryvoice-count-submitted') {
        void fetchReturnsAndCounts();
      }
    };
    window.addEventListener('message', handleFactoryVoiceMessage);
    return () => window.removeEventListener('message', handleFactoryVoiceMessage);
  }, [factoryVoiceOrigin, isCountVoiceOpen, token, fetchReturnsAndCounts]);

  useEffect(() => {
    if (token && user?.role === 'VIEWER') fetchInventory();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPage, sortField, sortOrder]);

  const handleLogout = () => {
    sessionStorage.removeItem('token');
    sessionStorage.removeItem('user');
    navigate('/login');
  };

  const handleSort = (field: string) => {
    if (sortField === field) setSortOrder(sortOrder === 'ASC' ? 'DESC' : 'ASC');
    else { setSortField(field); setSortOrder('ASC'); }
  };

  // RF Handheld Scanner Simulation Handler
  const handleScanSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!scannerInput.trim()) return;
    
    try {
      const response = await api.get('/api/items/lookup', { headers: { Authorization: `Bearer ${token}` }, params: { code: scannerInput.trim() } });
      const target = response.data as Item;
      setExpandedRow(target.id);
      setSearchTerm(target.sku);
      toast.success(`Scanned & located SKU: ${target.sku}`);
    } catch (scanError) {
      toast.error(isAxiosError(scanError) ? scanError.response?.data?.message || 'Scan lookup failed.' : 'Scan lookup failed.');
    }
    setScannerInput('');
  };

  const claimPickTask = async (id: string) => {
    try {
      await api.post(`/api/orders/pick-tasks/${id}/claim`, {}, { headers: { Authorization: `Bearer ${token}` } });
      await fetchWorkflow();
      toast.success('Pick task claimed. You can now start picking.');
    } catch (claimError) {
      toast.error(isAxiosError(claimError) ? claimError.response?.data?.message || 'Failed to claim pick task.' : 'Failed to claim pick task.');
    }
  };

  const submitRma = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.post('/api/rma', { itemId: rmaForm.itemId, quantity: Number(rmaForm.quantity), reason: rmaForm.reason }, { headers: { Authorization: `Bearer ${token}` } });
      await fetchReturnsAndCounts();
      setIsRmaModalOpen(false);
      setRmaForm({ itemId: '', quantity: 1, reason: '' });
      setRmaSku('');
      toast.success('Return request submitted for inspection.');
    } catch (rmaError) {
      toast.error(isAxiosError(rmaError) ? rmaError.response?.data?.message || 'Failed to submit return.' : 'Failed to submit return.');
    }
  };

  const lookupReturnSku = async () => {
    const sku = rmaSku.trim();
    if (!sku) {
      toast.error('Enter an exact SKU to look up.');
      return;
    }
    try {
      const response = await api.get('/api/items/lookup', {
        headers: { Authorization: `Bearer ${token}` },
        params: { code: sku },
      });
      setRmaForm(current => ({ ...current, itemId: response.data.id }));
      setRmaSku(response.data.sku);
      toast.success(`Return item selected: ${response.data.sku}`);
    } catch (lookupError) {
      toast.error(isAxiosError(lookupError) ? lookupError.response?.data?.message || 'SKU lookup failed.' : 'SKU lookup failed.');
    }
  };

  const submitCycleCount = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.post('/api/cycle-counts', { itemId: cycleCountForm.itemId, physicalCount: Number(cycleCountForm.physicalCount), notes: cycleCountForm.notes }, { headers: { Authorization: `Bearer ${token}` } });
      await fetchReturnsAndCounts();
      setIsCycleCountModalOpen(false);
      setCycleCountForm({ itemId: '', physicalCount: '', notes: '' });
      toast.success('Cycle count submitted for manager review.');
    } catch (countError) {
      toast.error(isAxiosError(countError) ? countError.response?.data?.message || 'Failed to submit cycle count.' : 'Failed to submit cycle count.');
    }
  };

  const toggleSelection = (id: string) => {
    setSelectedItemIds(prev => 
      prev.includes(id) ? prev.filter(itemId => itemId !== id) : [...prev, id]
    );
  };

  const exportPickList = () => {
    const selectedItems = items.filter(i => selectedItemIds.includes(i.id));
    const textContent = selectedItems.map(i => `[ ] SKU: ${i.sku} | Name: ${i.name} | Category: ${i.category} | Stock: ${i.stockLevel}`).join('\n\n');
    
    const blob = new Blob([`--- AIMS WAREHOUSE PICK LIST ---\nGenerated For: ${user?.name || 'Staff'}\nDate: ${new Date().toLocaleString()}\n\n${textContent}`], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `PickList_${new Date().getTime()}.txt`;
    link.click();
    
    URL.revokeObjectURL(url);
    setSelectedItemIds([]);
  };

  const exportBlindAudit = () => {
    const selectedItems = items.filter(i => selectedItemIds.includes(i.id));
    const textContent = selectedItems.map(i => `SKU: ${i.sku} | Name: ${i.name}\nPhysical Count: _________  |  Notes: ____________________`).join('\n\n------------------------------------------------------\n\n');
    
    const blob = new Blob([`--- AIMS BLIND CYCLE COUNT ---\nAuditor: ${user?.name || 'Staff'}\nDate: ${new Date().toLocaleString()}\n* Count actual physical items only. Do not estimate.\n\n${textContent}`], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `BlindAudit_${new Date().getTime()}.txt`;
    link.click();
    
    URL.revokeObjectURL(url);
    setSelectedItemIds([]);
  };

  const submitAlert = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!alertMessage.trim()) {
      toast.error('Enter a description of the incident.');
      return;
    }
    if (selectedFaultCategories.length === 0) {
      toast.error('Select at least one fault category.');
      return;
    }

    try {
      const message = [
        `Description: ${alertMessage.trim()}`,
        `Fault categories: ${selectedFaultCategories.join(', ')}`,
        `Reported operating state: ${reportedOperatingState}`,
        `Safety concern reported: ${safetyConcern ? 'Yes' : 'No'}`
      ].join('\n');
      let payload: Record<string, string> = {
        incidentType: selectedIncidentType,
        message,
        operatorLanguage
      };

      if (selectedIncidentType === 'SKU') {
        const matchedItem = items.find(i => i.sku === selectedSkuForAlert);
        if (!matchedItem) {
          toast.error('Select a valid SKU.');
          return;
        }
        payload = { ...payload, itemId: matchedItem.id };
      } else if (selectedIncidentType === 'MACHINE') {
        const code = selectedMachineCodeForAlert.trim();
        if (!code) {
          toast.error('Enter a machine code.');
          return;
        }
        const machineResponse = await api.get(
          `/api/orders/machines/${encodeURIComponent(code)}`,
          { headers: { Authorization: `Bearer ${token}` } }
        );
        if (machineResponse.data.status !== 'VERIFIED' || !machineResponse.data.machine?.id) {
          toast.error(machineResponse.data.message || 'Machine could not be verified.');
          return;
        }
        payload = { ...payload, machineId: machineResponse.data.machine.id };
      } else if (selectedIncidentType === 'LOCATION') {
        const location = selectedWarehouseLocation.trim();
        if (!location) {
          toast.error('Enter the affected warehouse location.');
          return;
        }
        payload = { ...payload, warehouseLocation: location };
      }

      await api.post('/api/orders/incidents', payload, { headers: { Authorization: `Bearer ${token}` } });
      await fetchWorkflow();
      toast.success('Incident reported. Managers have been notified.');
      setIsAlertModalOpen(false);
      resetAlertForm();
    } catch (submitError) {
      toast.error(isAxiosError(submitError) ? submitError.response?.data?.message || 'Failed to submit incident.' : 'Failed to submit incident.');
    }
  };

  const resetAlertForm = () => {
    setSelectedSkuForAlert('');
    setSelectedMachineCodeForAlert('');
    setSelectedWarehouseLocation('');
    setSelectedIncidentType('SKU');
    setAlertMessage('');
    setSelectedFaultCategories(['OTHER']);
    setReportedOperatingState('UNKNOWN');
    setSafetyConcern(false);
    setOperatorLanguage('English');
  };

  // Workflow Handlers for Pick Queue
  const updatePickStatus = async (id: string, newStatus: 'Pending' | 'In Progress' | 'Completed') => {
    try {
      const status = newStatus === 'In Progress' ? 'IN_PROGRESS' : newStatus.toUpperCase();
      await api.patch(`/api/orders/pick-tasks/${id}`, { status }, { headers: { Authorization: `Bearer ${token}` } });
      await fetchWorkflow();
      toast.success(newStatus === 'Completed' ? 'Fulfillment completed and stock updated.' : `Task status updated to ${newStatus}.`);
    } catch (error) {
      toast.error(isAxiosError(error) ? error.response?.data?.message || 'Failed to update pick task.' : 'Failed to update pick task.');
    }
  };

  useDashboardRealtime(() => {
    if (token) {
      fetchInventory();
      fetchWorkflow();
      fetchReturnsAndCounts();
    }
  });

  return (
    <div className="dashboard-shell viewer-shell relative pb-24">
      <nav className="dashboard-nav viewer-nav border-b border-sky-900">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex justify-between h-16 items-center">
            <div className="flex items-center gap-3">
              <h1 className="text-xl font-bold">AIMS Floor Portal</h1>
              {pickQueue.length > 0 && (
                <span className="hidden sm:inline-flex items-center gap-1 bg-sky-400 text-slate-900 text-[10px] font-bold px-2 py-0.5 rounded-full">
                  {pickQueue.length} task{pickQueue.length !== 1 ? 's' : ''} assigned
                </span>
              )}
            </div>
            <div className="flex items-center space-x-4">
              <NotificationBell token={token} />
              <span className="text-sm hidden md:block">
                {(pendingWithAdmin > 0 || pendingWithManager > 0) && (
                  <span className="text-sky-300 font-semibold mr-2">
                    {pendingWithAdmin + pendingWithManager} order{(pendingWithAdmin + pendingWithManager) !== 1 ? 's' : ''} in pipeline
                  </span>
                )}
                {incidents.filter(i => i.status === 'Pending Review').length > 0 && (
                  <span className="text-amber-300 font-semibold mr-2">
                    {incidents.filter(i => i.status === 'Pending Review').length} open incident{incidents.filter(i => i.status === 'Pending Review').length !== 1 ? 's' : ''}
                  </span>
                )}
                {pickQueue.length === 0 && pendingWithAdmin === 0 && pendingWithManager === 0 && (
                  <span className="text-sky-400 font-semibold">Shift clear</span>
                )}
              </span>
              <span className="text-sm text-sky-100 border-l border-sky-800 pl-4">
                <span className="font-semibold">{user?.name || 'Viewer'}</span>
              </span>
              <button onClick={handleLogout} className="text-sm font-medium text-red-400 hover:text-red-300 transition-colors">Logout</button>
            </div>
          </div>
        </div>
      </nav>

      <div className="dashboard-body">
        {/* ── Left Sidebar Nav ── */}
        <aside className="dashboard-sidebar viewer-sidebar">
          {[
            { key: 'directory', label: 'Inventory Directory',  icon: <Layers size={15} /> },
            { key: 'queue',     label: 'Active Pick Queue',     icon: <ClipboardList size={15} />, badge: pickQueue.length, badgeClass: 'bg-sky-100 text-sky-800' },
            { key: 'incidents', label: 'Incident Reports',      icon: <ShieldAlert size={15} />, badge: incidentActionCount, badgeClass: 'bg-amber-100 text-amber-800' },
            { key: 'returns',   label: 'Returns',               icon: <RotateCcw size={15} />, badge: myRmas.filter(r => r.status === 'PENDING_INSPECTION').length, badgeClass: 'bg-amber-100 text-amber-800' },
            { key: 'counts',    label: 'Cycle Counts',          icon: <CheckCircle size={15} />, badge: cycleCounts.filter(c => c.status === 'SUBMITTED').length, badgeClass: 'bg-blue-100 text-blue-800' },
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
        <OperatorNudgeBanner token={token} onOpenIncidents={() => setActiveTab('incidents')} />
        <DailyDigestCard token={token} />
        
        {/* TAB 1: DIRECTORY & PICKING */}
        {activeTab === 'directory' && (
          <div className="px-4 py-2 sm:px-0">
            <div className="flex flex-col md:flex-row justify-between items-start md:items-center mb-6 gap-4">
              <h2 className="text-2xl font-semibold text-gray-800">Inventory Directory & Bin Locator</h2>
              
              {/* RF Handheld Barcode Scanner Terminal Input */}
              <form onSubmit={handleScanSubmit} className="flex items-center bg-white border border-gray-300 rounded-md overflow-hidden shadow-sm w-full md:w-80">
                <div className="bg-gray-50 px-3 py-2 text-gray-500 border-r border-gray-300 flex items-center gap-1">
                  <ScanBarcode size={18} />
                  <span className="text-xs font-bold uppercase tracking-wider">Scan</span>
                </div>
                <input 
                  type="text" 
                  placeholder="Scan SKU / Barcode..." 
                  value={scannerInput} 
                  onChange={(e) => setScannerInput(e.target.value)}
                  className="w-full px-3 py-2 text-sm focus:outline-none"
                />
              </form>
            </div>
            
            {/* Search and Filter Bar */}
            <div className="mb-6 flex flex-col sm:flex-row gap-4 bg-white p-4 rounded-lg shadow-sm border border-gray-200">
              <div className="flex-1">
                <label className="block text-xs font-medium text-gray-500 uppercase tracking-wider mb-1">Search Items</label>
                <input type="text" placeholder="Search by name or SKU..." value={searchTerm} onChange={(e) => setSearchTerm(e.target.value)} className="w-full border border-gray-300 p-2 rounded-md focus:ring-blue-500 focus:border-blue-500" />
              </div>
              <div className="sm:w-56">
                <label className="block text-xs font-medium text-gray-500 uppercase tracking-wider mb-1">Filter by Category</label>
                <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)} className="w-full border border-gray-300 p-2 rounded-md focus:ring-blue-500 focus:border-blue-500 bg-white">
                  <option value="">All Categories</option>
                  {categories.map(c => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>
            </div>

            {error && <div className="bg-red-50 text-red-600 p-4 rounded-md mb-4">{error}</div>}

            {loading ? (
              <div className="flex justify-center items-center h-64 bg-white rounded-lg shadow-sm border border-gray-200">
                <p className="text-gray-500 animate-pulse">Loading directory...</p>
              </div>
            ) : (
              <div className="bg-white shadow-sm rounded-lg border border-gray-200 overflow-hidden flex flex-col">
                <div className="overflow-x-auto">
                  <table className="min-w-full divide-y divide-gray-200">
                    <thead className="bg-gray-50">
                      <tr>
                        <th className="px-6 py-3 text-left w-12"></th>
                        <th onClick={() => handleSort('sku')} className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase cursor-pointer hover:bg-gray-100">SKU {sortField === 'sku' && (sortOrder === 'ASC' ? '↑' : '↓')}</th>
                        <th onClick={() => handleSort('name')} className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase cursor-pointer hover:bg-gray-100">Name {sortField === 'name' && (sortOrder === 'ASC' ? '↑' : '↓')}</th>
                        <th onClick={() => handleSort('category')} className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase cursor-pointer hover:bg-gray-100">Category {sortField === 'category' && (sortOrder === 'ASC' ? '↑' : '↓')}</th>
                        <th onClick={() => handleSort('stockLevel')} className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase cursor-pointer hover:bg-gray-100">Stock & Status {sortField === 'stockLevel' && (sortOrder === 'ASC' ? '↑' : '↓')}</th>
                        <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">Last Updated By</th>
                        <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 uppercase">Details</th>
                      </tr>
                    </thead>
                    <tbody className="bg-white divide-y divide-gray-200">
                      {items.length === 0 ? (
                        <tr><td colSpan={7} className="px-6 py-12 text-center text-gray-500">No items found.</td></tr>
                      ) : (
                        items.map((item) => (
                          <React.Fragment key={item.id}>
                            <tr className={`hover:bg-blue-50 transition-colors ${selectedItemIds.includes(item.id) ? 'bg-blue-50' : ''}`}>
                              <td className="px-6 py-4">
                                <input 
                                  type="checkbox" 
                                  checked={selectedItemIds.includes(item.id)}
                                  onChange={() => toggleSelection(item.id)}
                                  className="w-4 h-4 text-blue-600 rounded border-gray-300 focus:ring-blue-500 cursor-pointer"
                                />
                              </td>
                              <td className="px-6 py-4 whitespace-nowrap text-sm font-medium text-gray-900">{item.sku}</td>
                              <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-700">{item.name}</td>
                              <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500"><span className="px-2 inline-flex text-xs font-semibold rounded-full bg-blue-100 text-blue-800">{item.category}</span></td>
                              <td className="px-6 py-4 whitespace-nowrap text-sm">
                                <div className="flex items-center gap-2">
                                  <span className={`font-semibold ${item.stockLevel === 0 ? 'text-red-600' : item.stockLevel < (item.reorderPoint ?? 10) ? 'text-amber-600' : 'text-green-600'}`}>
                                    {item.stockLevel} units
                                  </span>
                                  {item.stockLevel === 0 ? (
                                    <span className="px-2 py-0.5 text-xs font-bold bg-red-100 text-red-800 rounded-full">Out of Stock</span>
                                  ) : item.stockLevel < (item.reorderPoint ?? 10) ? (
                                    <span className="px-2 py-0.5 text-xs font-bold bg-amber-100 text-amber-800 rounded-full">Low Stock</span>
                                  ) : (
                                    <span className="px-2 py-0.5 text-xs font-bold bg-green-100 text-green-800 rounded-full">Optimal</span>
                                  )}
                                </div>
                              </td>
                              <td className="px-6 py-4 whitespace-nowrap text-sm text-gray-500 italic">{item.lastUpdatedByUser?.name || 'System'}</td>
                              <td className="px-6 py-4 whitespace-nowrap text-right text-sm flex justify-end items-center gap-3">
                                <button onClick={() => setQrModalItem(item)} className="text-gray-400 hover:text-blue-600" title="Generate QR Code"><QrCode size={18} /></button>
                                <button onClick={() => setExpandedRow(expandedRow === item.id ? null : item.id)} className="text-gray-500 hover:text-gray-800 focus:outline-none ml-2">
                                  {expandedRow === item.id ? <ChevronUp size={20} /> : <ChevronDown size={20} />}
                                </button>
                              </td>
                            </tr>

                            {/* Expanded Specifications & Wayfinding Row */}
                            {expandedRow === item.id && (
                              <tr className="bg-gray-50">
                                <td colSpan={7} className="px-6 py-6 border-b border-gray-200">
                                  <div className="flex gap-6 items-start">
                                    <div className="w-24 h-24 bg-white border rounded flex items-center justify-center text-gray-300 flex-shrink-0 shadow-inner overflow-hidden">
                                      {item.imageUrl ? <img src={item.imageUrl} alt={item.name} className="max-w-full max-h-full object-cover" /> : <PackageOpen size={32} />}
                                    </div>
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-8 w-full">
                                      <div>
                                        <h4 className="text-sm font-bold text-gray-500 uppercase tracking-wider mb-2">Item Specifications & Metadata</h4>
                                        <p className="text-gray-800 text-sm mb-1"><span className="font-medium text-gray-500">System ID:</span> <span className="font-mono text-xs">{item.id}</span></p>
                                        <p className="text-gray-800 text-sm mt-2"><span className="font-medium text-gray-500">Description:</span> {item.description || 'No additional specifications provided.'}</p>
                                      </div>
                                      
                                      <div className="bg-white p-4 rounded border border-gray-200">
                                        <h4 className="text-sm font-bold text-gray-500 uppercase tracking-wider mb-3">Physical Location</h4>
                                        <div className="grid grid-cols-3 gap-2 text-center">
                                          <div className="bg-gray-100 p-2 rounded">
                                            <p className="text-xs text-gray-500 uppercase">Aisle</p>
                                            <p className="font-bold text-lg text-gray-800">{item.aisle || 'N/A'}</p>
                                          </div>
                                          <div className="bg-gray-100 p-2 rounded">
                                            <p className="text-xs text-gray-500 uppercase">Rack</p>
                                            <p className="font-bold text-lg text-gray-800">{item.rack || 'N/A'}</p>
                                          </div>
                                          <div className="bg-gray-100 p-2 rounded">
                                            <p className="text-xs text-gray-500 uppercase">Bin</p>
                                            <p className="font-bold text-lg text-gray-800">{item.bin || 'N/A'}</p>
                                          </div>
                                        </div>
                                      </div>
                                    </div>
                                  </div>
                                </td>
                              </tr>
                            )}
                          </React.Fragment>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
                
                {/* Pagination Controls */}
                <div className="bg-gray-50 px-6 py-3 border-t border-gray-200 flex items-center justify-between">
                  <span className="text-sm text-gray-700">Page <span className="font-semibold">{currentPage}</span> of <span className="font-semibold">{totalPages}</span></span>
                  <div className="flex gap-2">
                    <button onClick={() => setCurrentPage(prev => Math.max(prev - 1, 1))} disabled={currentPage === 1} className="px-3 py-1 border border-gray-300 rounded-md text-sm font-medium text-gray-700 bg-white hover:bg-gray-50 disabled:opacity-50">Previous</button>
                    <button onClick={() => setCurrentPage(prev => Math.min(prev + 1, totalPages))} disabled={currentPage === totalPages || totalPages === 0} className="px-3 py-1 border border-gray-300 rounded-md text-sm font-medium text-gray-700 bg-white hover:bg-gray-50 disabled:opacity-50">Next</button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 2: ACTIVE PICK QUEUE (Upgraded with Staged Workflow & Target SKU visibility) */}
        {activeTab === 'queue' && (
          <div className="px-4 py-2 sm:px-0">
            <h2 className="text-2xl font-semibold text-gray-800 mb-2">Available &amp; My Fulfillment Queue</h2>
            <p className="text-xs text-gray-500 mb-4">
              <span className="font-semibold">How picks work:</span> Claim a task → Start Picking → Mark Completed.
              Completing a pick automatically records a <span className="font-mono bg-gray-100 px-1 rounded">PICK_FULFILLMENT</span> stock-OUT movement and decrements inventory.
              Viewers do not have a separate movement form — all stock changes happen through this workflow.
            </p>

            {/* Pipeline visibility banners: Viewer can see counts of orders held above them */}
            {(pendingWithAdmin > 0 || pendingWithManager > 0) && (
              <div className="mb-5 space-y-2">
                {pendingWithAdmin > 0 && (
                  <div className="flex items-start gap-3 rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-800">
                    <ShieldAlert size={16} className="mt-0.5 flex-shrink-0 text-sky-500" />
                    <span>
                      <span className="font-semibold">{pendingWithAdmin} order{pendingWithAdmin !== 1 ? 's' : ''} pending Admin approval</span> — not yet visible to you; awaiting first-tier sign-off.
                    </span>
                  </div>
                )}
                {pendingWithManager > 0 && (
                  <div className="flex items-start gap-3 rounded-lg border border-purple-200 bg-purple-50 px-4 py-3 text-sm text-purple-800">
                    <ShieldAlert size={16} className="mt-0.5 flex-shrink-0 text-purple-500" />
                    <span>
                      <span className="font-semibold">{pendingWithManager} order{pendingWithManager !== 1 ? 's' : ''} pending Manager release</span> — waiting for the Manager to approve and push to your pick queue.
                    </span>
                  </div>
                )}
              </div>
            )}

            <div className="bg-white shadow-sm rounded-lg border border-gray-200 overflow-hidden">
              <table className="min-w-full divide-y divide-gray-200">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">Order Reference</th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">Target SKU / Item</th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">Qty</th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">Priority</th>
                    <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">Workflow Status</th>
                    <th className="px-6 py-3 text-right text-xs font-medium text-gray-500 uppercase">Floor Actions</th>
                  </tr>
                </thead>
                <tbody className="bg-white divide-y divide-gray-200">
                  {pickQueue.length === 0 ? (
                    <tr><td colSpan={6} className="px-6 py-12 text-center text-gray-500">All assigned pick lists completed for this shift!</td></tr>
                  ) : (
                    pickQueue.map(q => {
                      const inventoryItem = items.find(i => i.sku === q.targetSku);
                      return (
                      <tr key={q.id} className="hover:bg-gray-50">
                        <td className="px-6 py-4 text-sm font-bold text-gray-900">{q.orderRef}</td>
                        <td className="px-6 py-4 text-sm">
                          <span className="font-mono text-blue-600 font-semibold">{q.targetSku}</span>
                          {inventoryItem && <div className="text-xs text-gray-500 mt-0.5">{inventoryItem.name}</div>}
                        </td>
                        <td className="px-6 py-4 text-sm text-gray-700">{q.itemsCount}</td>
                        <td className="px-6 py-4 text-sm">
                          <span className={`px-2 py-1 rounded text-xs font-bold ${q.priority === 'High' ? 'bg-red-100 text-red-800' : 'bg-blue-100 text-blue-800'}`}>
                            {q.priority}
                          </span>
                        </td>
                        <td className="px-6 py-4 text-sm">
                          <span className={`px-2 py-1 rounded text-xs font-bold ${
                            q.status === 'Completed' ? 'bg-green-100 text-green-800' : 
                            q.status === 'In Progress' ? 'bg-amber-100 text-amber-800' : 'bg-gray-100 text-gray-800'
                          }`}>
                            {q.status}
                          </span>
                        </td>
                        <td className="px-6 py-4 text-right text-sm space-x-2">
                          {q.status === 'Pending' && !q.assignedToName && (
                            <button
                              onClick={() => claimPickTask(q.id)}
                              className="bg-slate-700 text-white px-3 py-1.5 rounded text-xs font-bold hover:bg-slate-800 inline-flex items-center gap-1"
                            >
                              Claim Task
                            </button>
                          )}
                          {q.status === 'Pending' && q.assignedToName && (
                            <button 
                              onClick={() => updatePickStatus(q.id, 'In Progress')} 
                              className="bg-blue-600 text-white px-3 py-1.5 rounded text-xs font-bold hover:bg-blue-700 inline-flex items-center gap-1"
                            >
                              <Play size={12} /> Start Picking
                            </button>
                          )}
                          {q.status === 'In Progress' && (
                          <button 
                            onClick={() => updatePickStatus(q.id, 'Completed')} 
                            className="bg-green-600 text-white px-3 py-1.5 rounded text-xs font-bold hover:bg-green-700 inline-flex items-center gap-1"
                          >
                            <CheckCircle size={12} /> Mark Completed
                          </button>
                          )}
                        </td>
                      </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 3: INCIDENT REPORTS */}
        {activeTab === 'incidents' && (
          <div className="px-4 py-2 sm:px-0">
            <div className="mb-6">
              <h2 className="text-2xl font-semibold text-gray-800">
                Floor Incident & Anomaly History
              </h2>
              <p className="text-sm text-gray-500 mt-1">
                Report an issue manually or use the FactoryVoice assistant.
              </p>
            </div>

            {/* Reporting options */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-6">
              <button
                onClick={() => {
                  setIncidentReportingMode('manual');
                  setIsAlertModalOpen(true);
                }}
                className="bg-white border border-gray-200 hover:border-amber-400 rounded-lg p-5 text-left shadow-sm transition-colors"
              >
                <div className="flex items-center gap-3 mb-2">
                  <PlusCircle className="text-amber-600" size={24} />
                  <h3 className="font-bold text-gray-800">Manual Reporting</h3>
                </div>
                <p className="text-sm text-gray-500">
                  Enter an SKU, machine, warehouse location, or other issue and submit an incident report.
                </p>
              </button>

              <button
                onClick={() => setIncidentReportingMode('voice')}
                className="bg-white border border-gray-200 hover:border-blue-400 rounded-lg p-5 text-left shadow-sm transition-colors"
              >
                <div className="flex items-center gap-3 mb-2">
                  <Play className="text-blue-600" size={24} />
                  <h3 className="font-bold text-gray-800">FactoryVoice Assistant</h3>
                </div>
                <p className="text-sm text-gray-500">
                  Report an incident by speaking naturally with the AI assistant.
                </p>
              </button>
            </div>

            {/* Voice Assistant area */}
            {incidentReportingMode === 'voice' && (
              <div className="bg-white border border-gray-200 rounded-lg shadow-sm p-5 mb-6">
                <div className="flex justify-between items-center mb-3">
                  <div>
                    <h3 className="text-lg font-bold text-gray-800">
                      FactoryVoice Assistant
                    </h3>
                    <p className="text-sm text-gray-500">
                      Voice-based incident reporting
                    </p>
                  </div>
                  <button
                    onClick={() => setIncidentReportingMode(null)}
                    className="text-sm text-gray-500 hover:text-gray-800"
                  >
                    Close
                  </button>
                </div>

                <iframe
                  ref={factoryVoiceFrame}
                  src={factoryVoiceUrl}
                  title="FactoryVoice incident reporting assistant"
                  allow="microphone; autoplay"
                  referrerPolicy="strict-origin"
                  onLoad={() => factoryVoiceFrame.current?.contentWindow?.postMessage(
                    { type: 'factoryvoice-auth', token },
                    factoryVoiceOrigin
                  )}
                  className="w-full rounded-md border border-gray-200"
                  style={{ height: 'min(900px, 85vh)' }}
                />
              </div>
            )}

            {/* Incident history */}
            <div id="incident-history" className="bg-white shadow-sm rounded-lg border border-gray-200 overflow-hidden">
              <div className="px-5 py-4 border-b border-gray-200">
                <h3 className="font-semibold text-gray-800">Incident History</h3>
                {pendingResolutionReviews.length > 0 && (
                  <p role="status" className="mt-2 text-sm text-violet-800">
                    {pendingResolutionReviews.length} incident{pendingResolutionReviews.length === 1 ? '' : 's'} marked resolved by a manager need{pendingResolutionReviews.length === 1 ? 's' : ''} your confirmation. Review the manager update and choose “Confirm resolved” or “Still unresolved” below.
                  </p>
                )}
              </div>

              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-gray-200">
                  <thead className="bg-gray-50">
                    <tr>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        Category / Target
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        Anomaly Description
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        Source
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        Timestamp
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        Status
                      </th>
                      <th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">
                        Resolution review
                      </th>
                    </tr>
                  </thead>

                  <tbody className="bg-white divide-y divide-gray-200">
                    {incidents.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-6 py-12 text-center text-gray-500">
                          No incident reports filed.
                        </td>
                      </tr>
                    ) : (
                      (() => {
                        const renderRow = (inc: IncidentReport) => (
                        <tr key={inc.id} className={`hover:bg-gray-50 ${
                          inc.canReviewResolution
                            ? 'bg-violet-50'
                            : ''
                        }`}>
                          <td className="px-6 py-4 text-sm font-bold text-gray-900">
                            <span className="text-[10px] font-semibold uppercase tracking-wide text-gray-400">{inc.incidentType}</span>
                            <br />
                            {inc.incidentType === 'LOCATION' ? inc.warehouseLocation : inc.sku}
                            <br />
                            <span className="text-xs font-normal text-gray-500">
                              {inc.incidentType === 'LOCATION' ? 'Warehouse location' : inc.itemName}
                            </span>
                          </td>

                          <td className="px-6 py-4 text-sm text-gray-700">
                            {inc.message}
                            {inc.resolutionNote && (
                              <p className="mt-2 text-xs text-gray-500">Manager update: {inc.resolutionNote}</p>
                            )}
                            {inc.resolutionFeedback && (
                              <p className="mt-2 text-xs font-medium text-rose-700">Still unresolved: {inc.resolutionFeedback}</p>
                            )}
                          </td>

                          <td className="px-6 py-4 text-sm">
                            <span className={`px-2 py-1 rounded text-xs font-bold ${
                              inc.source === 'FACTORYVOICE'
                                ? 'bg-blue-100 text-blue-800'
                                : 'bg-gray-100 text-gray-700'
                            }`}>
                              {inc.source === 'FACTORYVOICE' ? 'FactoryVoice' : 'Manual'}
                            </span>
                          </td>

                          <td className="px-6 py-4 text-sm text-gray-500">
                            {inc.timestamp}
                          </td>

                          <td className="px-6 py-4 text-sm">
                            <span className={`px-2 py-1 rounded text-xs font-bold ${
                              inc.status === 'Resolved'
                                ? 'bg-green-100 text-green-800'
                                : inc.status === 'Awaiting Reporter Confirmation'
                                ? 'bg-violet-100 text-violet-800'
                                : inc.status === 'Escalated'
                                ? 'bg-red-100 text-red-800'
                                : inc.status === 'In Progress'
                                ? 'bg-blue-100 text-blue-800'
                                : 'bg-amber-100 text-amber-800'
                            }`}>
                              {inc.status}
                            </span>
                          </td>
                          <td className="px-6 py-4 text-sm">
                            {inc.canReviewResolution ? (
                              <div className="flex flex-col items-start gap-2">
                                <span className="text-xs font-medium text-violet-800">Please confirm the manager’s update:</span>
                                <button
                                  type="button"
                                  onClick={() => void reviewIncidentResolution(inc.id, true)}
                                  disabled={isResolutionReviewSubmitting}
                                  className="text-xs font-semibold text-emerald-700 hover:text-emerald-900"
                                >
                                  Confirm
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setResolutionReviewIncident({ id: inc.id, sku: inc.sku });
                                    setResolutionFeedback('');
                                  }}
                                  className="text-xs font-semibold text-rose-700 hover:text-rose-900"
                                >
                                  Reopen Incident
                                </button>
                              </div>
                            ) : inc.status === 'Awaiting Reporter Confirmation' ? (
                              <span className="text-xs text-gray-500">Awaiting reporter</span>
                            ) : (
                              <span className="text-xs text-gray-400">—</span>
                            )}
                          </td>
                        </tr>
                        );
                        const activeIncidents = incidents.filter(i => i.status !== 'Resolved');
                        const inactiveIncidents = incidents.filter(i => i.status === 'Resolved');
                        return (<>
                          {activeIncidents.length > 0 && (
                            <tr className="bg-amber-50"><td colSpan={6} className="px-6 py-2 text-xs font-semibold uppercase text-amber-700">Active ({activeIncidents.length})</td></tr>
                          )}
                          {activeIncidents.map(renderRow)}
                          {inactiveIncidents.length > 0 && (<>
                            <tr className="bg-gray-50"><td colSpan={6} className="px-6 py-2">
                              <button type="button" onClick={() => setShowInactiveIncidents(v => !v)} className="flex items-center gap-1 text-xs font-semibold text-gray-600 hover:text-gray-900">
                                {showInactiveIncidents ? <ChevronUp size={14} /> : <ChevronDown size={14} />} Inactive — resolved ({inactiveIncidents.length})
                              </button>
                            </td></tr>
                            {showInactiveIncidents && inactiveIncidents.map(renderRow)}
                          </>)}
                        </>);
                      })()
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {activeTab === 'returns' && (
          <div className="px-4 py-2 sm:px-0">
            <div className="flex justify-between items-center mb-6">
              <div><h2 className="text-2xl font-semibold text-gray-800">My Return Requests</h2><p className="text-sm text-gray-500 mt-1">Log damaged, incorrect, or customer-returned stock for inspection.</p></div>
              <div className="flex gap-2">
                <button onClick={() => setIsReturnVoiceOpen(open => !open)} className="bg-violet-600 hover:bg-violet-700 text-white px-4 py-2 rounded-md text-sm font-semibold flex items-center gap-2"><Play size={18} /> FactoryVoice</button>
                <button onClick={() => setIsRmaModalOpen(true)} className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-md text-sm font-semibold flex items-center gap-2"><PlusCircle size={18} /> New Return</button>
              </div>
            </div>
            {isReturnVoiceOpen && (
              <div className="bg-white border border-gray-200 rounded-lg shadow-sm p-5 mb-6">
                <div className="flex justify-between items-center mb-3">
                  <div>
                    <h3 className="text-lg font-bold text-gray-800">FactoryVoice Return Assistant</h3>
                    <p className="text-sm text-gray-500">Verify any AIMS SKU, quantity, and defect reason by voice.</p>
                  </div>
                  <button onClick={() => setIsReturnVoiceOpen(false)} className="text-sm text-gray-500 hover:text-gray-800">Close</button>
                </div>
                <iframe
                  ref={returnFactoryVoiceFrame}
                  src={returnFactoryVoiceUrl.toString()}
                  title="FactoryVoice return request assistant"
                  allow="microphone; autoplay"
                  referrerPolicy="strict-origin"
                  onLoad={() => returnFactoryVoiceFrame.current?.contentWindow?.postMessage(
                    { type: 'factoryvoice-auth', token },
                    factoryVoiceOrigin
                  )}
                  className="w-full rounded-md border border-gray-200"
                  style={{ height: 'min(900px, 85vh)' }}
                />
              </div>
            )}
            <div className="bg-white shadow-sm rounded-lg border border-gray-200 overflow-hidden">
              <table className="min-w-full divide-y divide-gray-200"><thead className="bg-gray-50"><tr><th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">Item</th><th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">Qty</th><th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">Reason</th><th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">Status</th><th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">Submitted</th></tr></thead>
                <tbody className="divide-y divide-gray-200">{myRmas.length === 0 ? <tr><td colSpan={5} className="px-6 py-12 text-center text-gray-500">No return requests submitted.</td></tr> : myRmas.map(rma => <tr key={rma.id}><td className="px-6 py-4 text-sm font-semibold">{rma.item.sku}<div className="font-normal text-gray-500">{rma.item.name}</div></td><td className="px-6 py-4 text-sm">{rma.quantity}</td><td className="px-6 py-4 text-sm text-gray-700">{rma.reason}</td><td className="px-6 py-4 text-sm"><span className="px-2 py-1 rounded text-xs font-bold bg-amber-100 text-amber-800">{rma.status.replace('_', ' ')}</span></td><td className="px-6 py-4 text-sm text-gray-500">{new Date(rma.createdAt).toLocaleString()}</td></tr>)}</tbody>
              </table>
            </div>
          </div>
        )}

        {activeTab === 'counts' && (
          <div className="px-4 py-2 sm:px-0">
            <div className="flex justify-between items-center mb-6"><div><h2 className="text-2xl font-semibold text-gray-800">Cycle Counts</h2><p className="text-sm text-gray-500 mt-1">Submit a physical count; management reviews it before inventory is adjusted.</p></div>
              <div className="flex gap-2">
                <button onClick={() => setIsCountVoiceOpen(open => !open)} className="bg-violet-600 hover:bg-violet-700 text-white px-4 py-2 rounded-md text-sm font-semibold flex items-center gap-2"><Play size={18} /> FactoryVoice</button>
                <button onClick={() => setIsCycleCountModalOpen(true)} className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded-md text-sm font-semibold flex items-center gap-2"><CheckCircle size={18} /> Submit Count</button>
              </div>
            </div>
            {isCountVoiceOpen && (
              <div className="bg-white border border-gray-200 rounded-lg shadow-sm p-5 mb-6">
                <div className="flex justify-between items-center mb-3">
                  <div>
                    <h3 className="text-lg font-bold text-gray-800">FactoryVoice Cycle Count Assistant</h3>
                    <p className="text-sm text-gray-500">Say the SKU and the quantity you physically counted. The system stock is never read out.</p>
                  </div>
                  <button onClick={() => setIsCountVoiceOpen(false)} className="text-sm text-gray-500 hover:text-gray-800">Close</button>
                </div>
                <iframe
                  ref={countFactoryVoiceFrame}
                  src={countFactoryVoiceUrl.toString()}
                  title="FactoryVoice cycle count assistant"
                  allow="microphone; autoplay"
                  referrerPolicy="strict-origin"
                  onLoad={() => countFactoryVoiceFrame.current?.contentWindow?.postMessage(
                    { type: 'factoryvoice-auth', token },
                    factoryVoiceOrigin
                  )}
                  className="w-full rounded-md border border-gray-200"
                  style={{ height: 'min(900px, 85vh)' }}
                />
              </div>
            )}
            <div className="bg-white shadow-sm rounded-lg border border-gray-200 overflow-hidden"><table className="min-w-full divide-y divide-gray-200"><thead className="bg-gray-50"><tr><th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">Item</th><th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">System</th><th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">Physical</th><th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">Variance</th><th className="px-6 py-3 text-left text-xs font-medium text-gray-500 uppercase">Status</th></tr></thead><tbody className="divide-y divide-gray-200">{cycleCounts.length === 0 ? <tr><td colSpan={5} className="px-6 py-12 text-center text-gray-500">No cycle counts submitted.</td></tr> : cycleCounts.map(count => <tr key={count.id}><td className="px-6 py-4 text-sm font-semibold">{count.item.sku}<div className="font-normal text-gray-500">{count.item.name}</div></td><td className="px-6 py-4 text-sm text-gray-500">{count.systemCount ?? 'Hidden until review'}</td><td className="px-6 py-4 text-sm">{count.physicalCount}</td><td className={`px-6 py-4 text-sm font-semibold ${count.variance === null || count.variance === 0 ? 'text-gray-600' : count.variance > 0 ? 'text-green-700' : 'text-red-700'}`}>{count.variance === null ? 'Pending review' : <>{count.variance > 0 ? '+' : ''}{count.variance}</>}</td><td className="px-6 py-4 text-sm"><span className="px-2 py-1 rounded text-xs font-bold bg-blue-100 text-blue-800">{count.status}</span></td></tr>)}</tbody></table></div>
          </div>
        )}

      </main>
      </div>
      </div>

      {/* Floating Action Bar for Exports (Only visible on Directory tab) */}
      {activeTab === 'directory' && selectedItemIds.length > 0 && (
        <div className="fixed bottom-0 left-0 right-0 bg-gray-900 text-white p-4 shadow-2xl border-t-4 border-blue-500 z-40">
          <div className="max-w-7xl mx-auto px-4 flex justify-between items-center">
            <div className="flex items-center gap-3">
              <span className="bg-blue-600 text-white px-3 py-1 rounded-full font-bold text-sm">{selectedItemIds.length}</span>
              <span className="font-medium">Items Selected</span>
            </div>
            <div className="flex gap-4 items-center">
              <button onClick={() => setSelectedItemIds([])} className="text-gray-300 hover:text-white text-sm px-3 py-1">Clear</button>
              <button onClick={exportBlindAudit} className="bg-amber-600 hover:bg-amber-700 text-white px-4 py-2 rounded-md font-semibold text-sm flex items-center gap-2 transition-colors shadow-md">
                <FileText size={16} /> Blind Audit
              </button>
              <button onClick={exportPickList} className="bg-blue-600 hover:bg-blue-700 text-white px-5 py-2 rounded-md font-semibold text-sm flex items-center gap-2 transition-colors shadow-md">
                <Download size={16} /> Download Pick List
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Issue Ticketing Modal */}
      {isAlertModalOpen && (
        <div className="fixed inset-0 bg-black bg-opacity-60 flex items-center justify-center z-50 p-4">
          <div className="bg-white p-6 rounded-lg w-full max-w-xl max-h-[90vh] overflow-y-auto shadow-2xl">
            <div className="flex items-center gap-3 mb-4 text-amber-600">
              <AlertTriangle size={28} />
              <h3 className="text-xl font-bold text-gray-800">Report Floor Incident</h3>
            </div>
            <p className="text-sm text-gray-600 mb-4">
              Choose the incident category and provide enough detail for management review.
            </p>
            <form onSubmit={submitAlert}>
              <div className="mb-4">
                <label className="block text-xs font-medium text-gray-500 uppercase mb-1">Incident type</label>
                <select
                  value={selectedIncidentType}
                  onChange={(e) => setSelectedIncidentType(e.target.value as 'SKU' | 'MACHINE' | 'LOCATION' | 'OTHER')}
                  className="w-full border border-gray-300 rounded p-2 text-sm bg-white focus:ring-amber-500 focus:border-amber-500"
                >
                  <option value="SKU">SKU / inventory</option>
                  <option value="MACHINE">Machine</option>
                  <option value="LOCATION">Warehouse location</option>
                  <option value="OTHER">Other warehouse issue</option>
                </select>
              </div>
              {selectedIncidentType === 'SKU' && (
                <div className="mb-4">
                  <label className="block text-xs font-medium text-gray-500 uppercase mb-1">Target SKU</label>
                  <select
                    value={selectedSkuForAlert}
                    onChange={(e) => setSelectedSkuForAlert(e.target.value)}
                    className="w-full border border-gray-300 rounded p-2 text-sm bg-white focus:ring-amber-500 focus:border-amber-500"
                    required
                  >
                    <option value="">Select SKU...</option>
                    {items.map(i => (
                      <option key={i.id} value={i.sku}>{i.sku} - {i.name}</option>
                    ))}
                  </select>
                </div>
              )}
              {selectedIncidentType === 'MACHINE' && (
                <div className="mb-4">
                  <label className="block text-xs font-medium text-gray-500 uppercase mb-1">Machine code</label>
                  <input
                    value={selectedMachineCodeForAlert}
                    onChange={(e) => setSelectedMachineCodeForAlert(e.target.value)}
                    className="w-full border border-gray-300 rounded p-2 text-sm"
                    placeholder="e.g. M-102"
                    required
                  />
                </div>
              )}
              {selectedIncidentType === 'LOCATION' && (
                <div className="mb-4">
                  <label className="block text-xs font-medium text-gray-500 uppercase mb-1">Affected warehouse location</label>
                  <input
                    value={selectedWarehouseLocation}
                    onChange={(e) => setSelectedWarehouseLocation(e.target.value)}
                    className="w-full border border-gray-300 rounded p-2 text-sm"
                    placeholder="e.g. Aisle 4, Rack B, Bin 12"
                    maxLength={150}
                    required
                  />
                </div>
              )}
              <fieldset className="mb-4">
                <legend className="block text-xs font-medium text-gray-500 uppercase mb-2">Fault categories</legend>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {INCIDENT_FAULT_CATEGORIES.map(category => (
                    <label key={category} className="flex items-center gap-2 text-sm text-gray-700">
                      <input
                        type="checkbox"
                        checked={selectedFaultCategories.includes(category)}
                        onChange={(e) => setSelectedFaultCategories(current => (
                          e.target.checked
                            ? [...current, category]
                            : current.filter(value => value !== category)
                        ))}
                      />
                      {category.replaceAll('_', ' ')}
                    </label>
                  ))}
                </div>
              </fieldset>
              <div className="mb-4">
                <label className="block text-xs font-medium text-gray-500 uppercase mb-1">Reported operating state</label>
                <select
                  value={reportedOperatingState}
                  onChange={(e) => setReportedOperatingState(e.target.value as 'RUNNING' | 'STOPPED' | 'UNKNOWN')}
                  className="w-full border border-gray-300 rounded p-2 text-sm bg-white"
                >
                  <option value="UNKNOWN">Unknown / not applicable</option>
                  <option value="RUNNING">Running</option>
                  <option value="STOPPED">Stopped</option>
                </select>
              </div>
              <label className="mb-4 flex items-center gap-2 text-sm text-gray-700">
                <input
                  type="checkbox"
                  checked={safetyConcern}
                  onChange={(e) => setSafetyConcern(e.target.checked)}
                />
                A safety concern was observed
              </label>
              <div className="mb-4">
                <label className="block text-xs font-medium text-gray-500 uppercase mb-1">Report language</label>
                <select
                  value={operatorLanguage}
                  onChange={(e) => setOperatorLanguage(e.target.value as 'English' | 'Hindi' | 'Bengali')}
                  className="w-full border border-gray-300 rounded p-2 text-sm bg-white"
                >
                  <option value="English">English</option>
                  <option value="Hindi">Hindi</option>
                  <option value="Bengali">Bengali</option>
                </select>
              </div>
              <div className="mb-4">
                <label className="block text-xs font-medium text-gray-500 uppercase mb-1">Description</label>
                <textarea
                  value={alertMessage}
                  onChange={(e) => setAlertMessage(e.target.value)}
                  className="w-full border border-gray-300 rounded p-3 text-sm focus:ring-amber-500 focus:border-amber-500 h-28"
                  placeholder="Details of the issue (e.g. damaged goods, misplaced inventory)..."
                  maxLength={1500}
                  required
                />
              </div>
              <div className="flex justify-end gap-3">
                <button type="button" onClick={() => {setIsAlertModalOpen(false); resetAlertForm(); setIncidentReportingMode(null);}} className="px-4 py-2 bg-gray-100 text-gray-700 rounded hover:bg-gray-200 text-sm font-medium">Cancel</button>
                <button type="submit" className="px-4 py-2 bg-amber-600 text-white rounded hover:bg-amber-700 text-sm font-bold">Submit Report</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {resolutionReviewIncident && (
        <div className="fixed inset-0 bg-black bg-opacity-60 flex items-center justify-center z-50 p-4">
          <div className="bg-white p-6 rounded-lg w-full max-w-md shadow-2xl">
            <h3 className="text-xl font-bold text-gray-800 mb-2">Report that it is still unresolved</h3>
            <p className="text-sm text-gray-600 mb-4">
              The same incident will return to the manager for review; a new incident will not be created.
            </p>
            <p className="text-xs text-gray-500 mb-2">Reported against: {resolutionReviewIncident.sku}</p>
            <form onSubmit={submitResolutionFeedback} className="space-y-4">
              <textarea
                value={resolutionFeedback}
                onChange={(event) => setResolutionFeedback(event.target.value)}
                className="w-full border border-gray-300 rounded p-3 text-sm h-28"
                placeholder="Describe what is still wrong"
                maxLength={1000}
                required
              />
              <div className="flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setResolutionReviewIncident(null)}
                  className="px-4 py-2 bg-gray-100 text-gray-700 rounded hover:bg-gray-200 text-sm font-medium"
                  disabled={isResolutionReviewSubmitting}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-rose-600 text-white rounded hover:bg-rose-700 text-sm font-bold disabled:opacity-50"
                  disabled={isResolutionReviewSubmitting || !resolutionFeedback.trim()}
                >
                  {isResolutionReviewSubmitting ? 'Sending…' : 'Reopen incident'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {isRmaModalOpen && (
        <div className="fixed inset-0 bg-black bg-opacity-60 flex items-center justify-center z-50 p-4">
          <div className="bg-white p-6 rounded-lg w-full max-w-md shadow-2xl">
            <h3 className="text-xl font-bold text-gray-800 mb-2">Create Return Request</h3>
            <p className="text-sm text-gray-600 mb-4">Returns remain pending until a manager inspects and resolves them.</p>
            <form onSubmit={submitRma} className="space-y-4">
              <label className="block text-sm font-medium text-gray-700">
                Look up any exact SKU
                <div className="flex gap-2 mt-1">
                  <input value={rmaSku} onChange={e => setRmaSku(e.target.value)} className="min-w-0 flex-1 border border-gray-300 rounded p-2" placeholder="Enter SKU" />
                  <button type="button" onClick={lookupReturnSku} className="px-3 py-2 bg-gray-100 rounded text-sm font-semibold">Find SKU</button>
                </div>
              </label>
              <select value={rmaForm.itemId} onChange={e => setRmaForm({ ...rmaForm, itemId: e.target.value })} required className="w-full border border-gray-300 rounded p-2">
                <option value="">Or select an item from this page…</option>
                {items.map(item => <option key={item.id} value={item.id}>{item.sku} — {item.name}</option>)}
              </select>
              <input type="number" min="1" required value={rmaForm.quantity} onChange={e => setRmaForm({ ...rmaForm, quantity: Number(e.target.value) })} className="w-full border border-gray-300 rounded p-2" placeholder="Quantity" />
              <textarea required value={rmaForm.reason} onChange={e => setRmaForm({ ...rmaForm, reason: e.target.value })} className="w-full border border-gray-300 rounded p-2 h-24" placeholder="Reason for return / damage details" />
              <div className="flex justify-end gap-3">
                <button type="button" onClick={() => setIsRmaModalOpen(false)} className="px-4 py-2 bg-gray-100 rounded">Cancel</button>
                <button type="submit" className="px-4 py-2 bg-blue-600 text-white rounded">Submit Return</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {isCycleCountModalOpen && (
        <div className="fixed inset-0 bg-black bg-opacity-60 flex items-center justify-center z-50 p-4"><div className="bg-white p-6 rounded-lg w-full max-w-md shadow-2xl"><h3 className="text-xl font-bold text-gray-800 mb-2">Submit Physical Count</h3><p className="text-sm text-gray-600 mb-4">Enter the count observed on the floor. Do not use the system stock as an estimate.</p><form onSubmit={submitCycleCount} className="space-y-4"><select value={cycleCountForm.itemId} onChange={e => setCycleCountForm({ ...cycleCountForm, itemId: e.target.value })} required className="w-full border border-gray-300 rounded p-2"><option value="">Select item…</option>{items.map(item => <option key={item.id} value={item.id}>{item.sku} — {item.name}</option>)}</select><input type="number" min="0" step="1" required value={cycleCountForm.physicalCount} onChange={e => setCycleCountForm({ ...cycleCountForm, physicalCount: e.target.value })} className="w-full border border-gray-300 rounded p-2" placeholder="Physical count" /><textarea value={cycleCountForm.notes} onChange={e => setCycleCountForm({ ...cycleCountForm, notes: e.target.value })} className="w-full border border-gray-300 rounded p-2 h-20" placeholder="Notes (optional)" /><div className="flex justify-end gap-3"><button type="button" onClick={() => setIsCycleCountModalOpen(false)} className="px-4 py-2 bg-gray-100 rounded">Cancel</button><button type="submit" className="px-4 py-2 bg-blue-600 text-white rounded">Submit Count</button></div></form></div></div>
      )}

      {/* QR Code Scanner View Modal */}
      {qrModalItem && (
        <div className="fixed inset-0 bg-black bg-opacity-60 flex items-center justify-center z-50 p-4">
          <div className="bg-white p-8 rounded-xl shadow-2xl text-center max-w-sm w-full">
            <h3 className="text-xl font-bold text-gray-800 mb-1">{qrModalItem.sku}</h3>
            <p className="text-gray-500 text-sm mb-6">{qrModalItem.name}</p>
            <div className="bg-white p-4 inline-block border-2 border-gray-100 rounded-lg shadow-inner mb-6">
              <QRCodeCanvas value={JSON.stringify({ id: qrModalItem.id, sku: qrModalItem.sku })} size={180} level={"H"} />
            </div>
            <button onClick={() => setQrModalItem(null)} className="w-full bg-gray-800 text-white py-2.5 rounded-lg font-semibold text-sm hover:bg-gray-700 transition-colors">
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
