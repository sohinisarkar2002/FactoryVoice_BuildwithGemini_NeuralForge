import { useState } from 'react';
import { Link } from 'react-router-dom';
import { isAxiosError } from 'axios';
import api from '../api';
import AuthShell from '../components/AuthShell';

export default function ForgotPassword() {
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault(); setError(''); setMessage(''); setResetToken(''); setLoading(true);
    try {
      const response = await api.post('/api/auth/forgot-password', { email });
      setMessage(response.data.message);
      if (response.data.resetToken) setResetToken(response.data.resetToken);
    } catch (error) {
      setError(isAxiosError(error) ? error.response?.data?.message || 'Unable to start password recovery.' : 'Unable to start password recovery.');
    } finally { setLoading(false); }
  };

  return <AuthShell title="Recover access" subtitle="Enter your work email. If it belongs to an account, we will create a time-limited reset link.">
    <form onSubmit={handleSubmit} className="space-y-5">
      {error && <p role="alert" className="rounded-lg border border-red-400/30 bg-red-950/40 px-4 py-3 text-sm text-red-200">{error}</p>}
      {message && <div className="space-y-3 rounded-lg border border-emerald-400/30 bg-emerald-950/30 px-4 py-3 text-sm text-emerald-200"><p>{message}</p>{resetToken && <Link className="block break-all text-cyan-300 underline" to={`/reset-password?token=${resetToken}`}>Continue to password reset</Link>}</div>}
      <label className="block text-sm text-slate-300">Work email<input type="email" value={email} onChange={e => setEmail(e.target.value)} className="auth-input" autoComplete="email" required /></label>
      <button disabled={loading} className="auth-button">{loading ? 'Preparing reset...' : 'Send reset instructions'}</button>
      <p className="text-center text-sm text-slate-400"><Link className="text-cyan-300 hover:text-cyan-200" to="/login">Return to sign in</Link></p>
    </form>
  </AuthShell>;
}
