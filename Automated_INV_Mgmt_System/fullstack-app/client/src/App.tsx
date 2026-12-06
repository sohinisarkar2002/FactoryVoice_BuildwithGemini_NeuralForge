import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import type { ReactNode } from 'react';
import { Toaster } from 'react-hot-toast';
import Login from './pages/Login';
import Register from './pages/Register';
import ForgotPassword from './pages/ForgotPassword';
import ResetPassword from './pages/ResetPassword';
import AdminDashboard from './pages/AdminDashboard';
import ViewerDashboard from './pages/ViewerDashboard';
import ManagerDashboard from './pages/ManagerDashboard';

type Role = 'ADMIN' | 'MANAGER' | 'VIEWER';

function ProtectedRoute({ role, children }: { role: Role; children: ReactNode }) {
  const token = sessionStorage.getItem('token');
  const user = JSON.parse(sessionStorage.getItem('user') || 'null') as { role?: Role } | null;
  return token && user?.role === role ? <>{children}</> : <Navigate to="/login" replace />;
}

function App() {
  return (
    <>
      <Toaster position="top-right" reverseOrder={false} />
      <Router>
        <Routes>
          {/* Default route points to Login */}
          <Route path="/" element={<Navigate to="/login" replace />} />

          {/* Login Page */}
          <Route path="/login" element={<Login />} />
          <Route path="/register" element={<Register />} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="/reset-password" element={<ResetPassword />} />

          {/* Role-specific Dashboards */}
          <Route path="/admin-dashboard" element={<ProtectedRoute role="ADMIN"><AdminDashboard /></ProtectedRoute>} />
          <Route path="/manager-dashboard" element={<ProtectedRoute role="MANAGER"><ManagerDashboard /></ProtectedRoute>} />
          <Route path="/viewer-dashboard" element={<ProtectedRoute role="VIEWER"><ViewerDashboard /></ProtectedRoute>} />

        </Routes>
      </Router>
    </>
  );
}

export default App;
