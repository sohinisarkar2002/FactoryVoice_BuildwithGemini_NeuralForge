import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { isAxiosError } from 'axios';
import { Eye, EyeOff } from 'lucide-react';
import api from '../api';
import AuthShell from '../components/AuthShell';

export default function Register() {
  const [form, setForm] = useState({ name: '', email: '', password: '', confirmPassword: '', role: '' });
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    if (form.password.length < 8) return setError('Use at least 8 characters for your password.');
    if (form.password !== form.confirmPassword) return setError('Passwords do not match.');
    setLoading(true);
    try {
      if (!form.role) return setError('Select the role you are requesting.');
      const response = await api.post('/api/auth/register', { name: form.name, email: form.email, password: form.password, role: form.role });
      const message = response.data.approvalStatus === 'APPROVED'
        ? 'Initial Admin account created. Sign in to continue.'
        : 'Account request submitted. An Admin must approve it before you can sign in.';
      navigate('/login', { replace: true, state: { message } });
    } catch (error) {
      setError(isAxiosError(error) ? error.response?.data?.message || 'Registration failed.' : 'Registration failed.');
    } finally { setLoading(false); }
  };

  return <AuthShell title="Request an AIMS account" subtitle="Choose the role you need. Existing Admins review and approve every account request before access is granted.">
    <form onSubmit={handleSubmit} className="space-y-5">
      {error && <p role="alert" className="rounded-lg border border-red-400/30 bg-red-950/40 px-4 py-3 text-sm text-red-200">{error}</p>}
      <label className="block text-sm text-slate-300">Full name
        <input value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} className="auth-input" autoComplete="name" required />
      </label>
      <label className="block text-sm text-slate-300">Work email
        <input type="email" value={form.email} onChange={e => setForm({ ...form, email: e.target.value })} className="auth-input" autoComplete="email" required />
      </label>
      <label className="block text-sm text-slate-300">Requested role
        <select value={form.role} onChange={e => setForm({ ...form, role: e.target.value })} className="auth-input" required>
          <option value="">Select a role…</option>
          <option value="VIEWER">Viewer — floor operations</option>
          <option value="MANAGER">Manager — operations review</option>
          <option value="ADMIN">Admin — system administration</option>
        </select>
      </label>
      <label className="block text-sm text-slate-300">Password
        <div className="relative">
          <input
            type={showPassword ? 'text' : 'password'}
            value={form.password}
            onChange={e => setForm({ ...form, password: e.target.value })}
            className="auth-input pr-11"
            autoComplete="new-password"
            minLength={8}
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
      <label className="block text-sm text-slate-300">Confirm password
        <div className="relative">
          <input
            type={showConfirm ? 'text' : 'password'}
            value={form.confirmPassword}
            onChange={e => setForm({ ...form, confirmPassword: e.target.value })}
            className="auth-input pr-11"
            autoComplete="new-password"
            required
          />
          <button
            type="button"
            onClick={() => setShowConfirm(v => !v)}
            className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-200 transition-colors"
            tabIndex={-1}
            aria-label={showConfirm ? 'Hide password' : 'Show password'}
          >
            {showConfirm ? <EyeOff size={17} /> : <Eye size={17} />}
          </button>
        </div>
      </label>
      <button disabled={loading} className="auth-button">{loading ? 'Submitting request...' : 'Request account approval'}</button>
      <p className="text-center text-sm text-slate-400">Already registered? <Link className="font-medium text-cyan-300 hover:text-cyan-200" to="/login">Sign in</Link></p>
    </form>
  </AuthShell>;
}
