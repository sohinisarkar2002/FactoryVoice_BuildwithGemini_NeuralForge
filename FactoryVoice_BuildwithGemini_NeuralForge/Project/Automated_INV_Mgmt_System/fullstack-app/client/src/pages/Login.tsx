import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { isAxiosError } from 'axios';
import { Eye, EyeOff } from 'lucide-react';
import api from '../api';
import AuthShell from '../components/AuthShell';

type Role = 'ADMIN' | 'MANAGER' | 'VIEWER';

export default function Login() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const successMessage = (location.state as { message?: string } | null)?.message;

  const handleLogin = async (event: React.FormEvent) => {
    event.preventDefault(); setError(''); setLoading(true);
    try {
      const response = await api.post('/api/auth/login', { email, password });
      const { token, user } = response.data as { token: string; user: { id: string; email: string; role: Role } };
      sessionStorage.setItem('token', token);
      sessionStorage.setItem('user', JSON.stringify(user));
      navigate(user.role === 'ADMIN' ? '/admin-dashboard' : user.role === 'MANAGER' ? '/manager-dashboard' : '/viewer-dashboard', { replace: true });
    } catch (error) {
      setError(isAxiosError(error) ? error.response?.data?.message || 'Unable to sign in.' : 'Unable to sign in.');
    } finally { setLoading(false); }
  };

  return <AuthShell title="Welcome back" subtitle="Sign in to access your role-aware warehouse workspace.">
    <form onSubmit={handleLogin} className="space-y-5">
      {successMessage && <p role="status" className="rounded-lg border border-emerald-400/30 bg-emerald-950/30 px-4 py-3 text-sm text-emerald-200">{successMessage}</p>}
      {error && <p role="alert" className="rounded-lg border border-red-400/30 bg-red-950/40 px-4 py-3 text-sm text-red-200">{error}</p>}
      <label className="block text-sm text-slate-300">Email
        <input type="email" value={email} onChange={e => setEmail(e.target.value)} className="auth-input" autoComplete="email" required />
      </label>
      <label className="block text-sm text-slate-300">Password
        <div className="relative">
          <input
            type={showPassword ? 'text' : 'password'}
            value={password}
            onChange={e => setPassword(e.target.value)}
            className="auth-input pr-11"
            autoComplete="current-password"
            required
          />
          <button
            type="button"
            onClick={() => setShowPassword(v => !v)}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 transition-colors"
            tabIndex={-1}
            aria-label={showPassword ? 'Hide password' : 'Show password'}
          >
            {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
          </button>
        </div>
      </label>
      <div className="flex justify-end"><Link className="text-sm text-cyan-300 hover:text-cyan-200" to="/forgot-password">Forgot password?</Link></div>
      <button type="submit" disabled={loading} className="auth-button">{loading ? 'Signing in...' : 'Sign in'}</button>
      <p className="text-center text-sm text-slate-400">Need the first workspace account? <Link className="font-medium text-cyan-300 hover:text-cyan-200" to="/register">Create Admin account</Link></p>
    </form>
  </AuthShell>;
}
