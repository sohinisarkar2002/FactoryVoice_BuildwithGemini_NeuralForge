import { Package, AlertTriangle, TrendingUp, DollarSign } from 'lucide-react';

interface MetricsProps {
  items: { stockLevel: number; reorderPoint?: number; unitCost?: number | null }[];
}

export default function InventoryMetrics({ items }: MetricsProps) {
  const totalItems = items.length;
  const lowStockCount = items.filter(item => item.stockLevel < (item.reorderPoint ?? 10)).length;
  const totalUnits = items.reduce((sum, item) => sum + item.stockLevel, 0);
  const valuedItems = items.filter(i => i.unitCost != null);
  const totalValue = valuedItems.reduce((sum, i) => sum + i.stockLevel * (i.unitCost ?? 0), 0);
  const hasValue = valuedItems.length > 0;

  return (
    <div className={`grid grid-cols-1 md:grid-cols-${hasValue ? 4 : 3} gap-6 mb-6`}>
      <div className="bg-white p-6 rounded-lg shadow-sm border border-gray-200 flex items-center">
        <div className="p-3 rounded-full bg-blue-100 text-blue-600 mr-4">
          <Package size={24} />
        </div>
        <div>
          <p className="text-sm font-medium text-gray-500">Unique SKUs</p>
          <p className="text-2xl font-bold text-gray-900">{totalItems}</p>
        </div>
      </div>

      <div className="bg-white p-6 rounded-lg shadow-sm border border-gray-200 flex items-center">
        <div className="p-3 rounded-full bg-green-100 text-green-600 mr-4">
          <TrendingUp size={24} />
        </div>
        <div>
          <p className="text-sm font-medium text-gray-500">Total Units in Stock</p>
          <p className="text-2xl font-bold text-gray-900">{totalUnits}</p>
        </div>
      </div>

      <div className="bg-white p-6 rounded-lg shadow-sm border border-gray-200 flex items-center">
        <div className="p-3 rounded-full bg-red-100 text-red-600 mr-4">
          <AlertTriangle size={24} />
        </div>
        <div>
          <p className="text-sm font-medium text-gray-500">Low Stock Items</p>
          <p className="text-2xl font-bold text-gray-900">{lowStockCount}</p>
        </div>
      </div>

      {hasValue && (
        <div className="bg-white p-6 rounded-lg shadow-sm border border-gray-200 flex items-center">
          <div className="p-3 rounded-full bg-purple-100 text-purple-600 mr-4">
            <DollarSign size={24} />
          </div>
          <div>
            <p className="text-sm font-medium text-gray-500">Inventory Value</p>
            <p className="text-2xl font-bold text-gray-900">₹{totalValue.toLocaleString('en-IN', { maximumFractionDigits: 0 })}</p>
          </div>
        </div>
      )}
    </div>
  );
}
