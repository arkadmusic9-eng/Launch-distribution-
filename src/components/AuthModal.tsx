import React, { useEffect, useState } from 'react';
import { X, ShieldCheck, ArrowRight, KeyRound } from 'lucide-react';
import { apiRequest, setSessionToken } from '../lib/api';
import type { HelpDeskConfig, User } from '../types';

type AuthMode = 'login' | 'register' | 'confirm' | 'recover' | 'reset' | 'claim_admin';

export const AuthModal: React.FC<{
  open: boolean;
  initialMode?: AuthMode;
  helpDesk?: HelpDeskConfig;
  onClose: () => void;
  onAuthenticated: (user: User) => void;
}> = ({ open, initialMode = 'login', helpDesk, onClose, onAuthenticated }) => {
  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [needsAdminClaim, setNeedsAdminClaim] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [stageName, setStageName] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<'artist' | 'listener' | 'label'>('artist');
  const [city, setCity] = useState('');
  const [genre, setGenre] = useState('');
  const [regCode, setRegCode] = useState('');
  const [issuedCodeDisplay, setIssuedCodeDisplay] = useState('');
  const [resetCode, setResetCode] = useState('');

  useEffect(() => {
    if (!open) return;
    setError('');
    setInfo('');
    apiRequest<{ needsAdminClaim: boolean }>('/api/auth/setup-status')
      .then((res) => {
        setNeedsAdminClaim(res.needsAdminClaim);
        if (initialMode === 'login' && res.needsAdminClaim) {
          setMode('login');
        } else {
          setMode(initialMode);
        }
      })
      .catch(() => setMode(initialMode));
  }, [open, initialMode]);

  if (!open) return null;

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      const res = await apiRequest<{ token: string; user: User }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      setSessionToken(res.token);
      onAuthenticated(res.user);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign in failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      const res = await apiRequest<{ registrationCode: string; sotaId?: string; notice: string }>('/api/auth/register', {
        method: 'POST',
        body: JSON.stringify({ email, fullName, stageName, phone, role, city, genre }),
      });
      setIssuedCodeDisplay(res.registrationCode);
      setRegCode(res.registrationCode);
      setInfo(res.notice);
      setMode('confirm');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Registration failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleCompleteReg = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await apiRequest<{ token: string; user: User }>('/api/auth/complete-registration', {
        method: 'POST',
        body: JSON.stringify({ email, code: regCode, password }),
      });
      setSessionToken(res.token);
      onAuthenticated(res.user);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Account activation failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleClaimAdmin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await apiRequest<{ token: string; user: User }>('/api/auth/claim-admin', {
        method: 'POST',
        body: JSON.stringify({ email, fullName, phone, password }),
      });
      setSessionToken(res.token);
      onAuthenticated(res.user);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not set up Primary Administrator.');
    } finally {
      setLoading(false);
    }
  };

  const handleRecoveryRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      const res = await apiRequest<{ message: string }>('/api/auth/recovery-request', {
        method: 'POST',
        body: JSON.stringify({ email, phone }),
      });
      setInfo(res.message);
      setMode('reset');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Recovery request failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password !== confirmPassword) {
      setError('New passwords do not match.');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await apiRequest<{ message: string }>('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ email, code: resetCode, newPassword: password }),
      });
      setInfo(res.message);
      setPassword('');
      setConfirmPassword('');
      setMode('login');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Password reset failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 overflow-y-auto">
      <div className="relative w-full max-w-lg bg-[#222427] border border-[#3C4046] p-7 sm:p-9 text-white my-8">
        <button
          onClick={onClose}
          aria-label="Close authentication modal"
          className="absolute right-5 top-5 text-[#A6ABB2] hover:text-white p-1 cursor-pointer"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="mb-6">
          <p className="font-display font-bold text-lg text-[#D7192A] tracking-wide">
            SOTA 325
          </p>
          <h2 className="font-display font-bold text-3xl sm:text-4xl tracking-tight text-white mt-1">
            {mode === 'login' && 'Sign In to Your Account'}
            {mode === 'register' && 'Join SOTA 325'}
            {mode === 'confirm' && 'Confirm & Set Password'}
            {mode === 'recover' && 'Password Recovery'}
            {mode === 'reset' && 'Enter Reset Code'}
            {mode === 'claim_admin' && 'Claim Primary Administrator'}
          </h2>
        </div>

        {/* Mode Switch Tabs */}
        {(mode === 'login' || mode === 'register') && (
          <div className="grid grid-cols-2 border border-[#3C4046] mb-6">
            <button
              type="button"
              onClick={() => { setMode('login'); setError(''); }}
              className={`min-h-[48px] text-sm font-semibold transition-colors cursor-pointer ${
                mode === 'login' ? 'bg-[#D7192A] text-white' : 'bg-[#181A1C] text-[#A6ABB2] hover:text-white'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => { setMode('register'); setError(''); }}
              className={`min-h-[48px] text-sm font-semibold transition-colors cursor-pointer ${
                mode === 'register' ? 'bg-[#D7192A] text-white' : 'bg-[#181A1C] text-[#A6ABB2] hover:text-white'
              }`}
            >
              Create Account
            </button>
          </div>
        )}

        {error && (
          <div className="mb-5 border border-[#D7192A] bg-[#D7192A]/10 px-4 py-3 text-sm text-white">
            {error}
          </div>
        )}
        {info && (
          <div className="mb-5 border border-[#3C4046] bg-[#181A1C] px-4 py-3 text-sm text-[#E2E3E6] leading-relaxed">
            {info}
          </div>
        )}

        {mode === 'login' && (
          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="block text-sm text-[#A6ABB2] mb-1.5">Email Address</label>
              <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="sota-input" placeholder="you@example.com" />
            </div>
            <div>
              <label className="block text-sm text-[#A6ABB2] mb-1.5">Password</label>
              <input type="password" required value={password} onChange={(e) => setPassword(e.target.value)} className="sota-input" placeholder="Enter your password" />
            </div>
            <button type="submit" disabled={loading} className="btn-sota-primary w-full mt-2">
              {loading ? 'Signing In...' : 'Sign In'}
              <ArrowRight className="w-4 h-4 ml-2" />
            </button>
            <div className="pt-3 flex flex-wrap items-center justify-between gap-3 text-sm">
              <button type="button" onClick={() => { setMode('recover'); setError(''); setInfo(''); }} className="text-[#A6ABB2] hover:text-white underline underline-offset-4 cursor-pointer">
                Forgot password?
              </button>
              <button type="button" onClick={() => { setMode('reset'); setError(''); setInfo(''); }} className="text-[#A6ABB2] hover:text-white underline underline-offset-4 cursor-pointer">
                I have a reset code
              </button>
            </div>
            {needsAdminClaim && (
              <div className="mt-5 border-t border-[#3C4046] pt-4">
                <button
                  type="button"
                  onClick={() => { setMode('claim_admin'); setError(''); setInfo(''); }}
                  className="w-full min-h-[48px] border border-[#3C4046] bg-[#181A1C] text-sm font-semibold text-white hover:border-[#D7192A] flex items-center justify-center gap-2 cursor-pointer"
                >
                  <ShieldCheck className="w-4 h-4 text-[#D7192A]" />
                  First-Run Setup: Claim Primary Admin Account
                </button>
              </div>
            )}
          </form>
        )}

        {mode === 'register' && (
          <form onSubmit={handleRegister} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm text-[#A6ABB2] mb-1.5">Full Name</label>
                <input required value={fullName} onChange={(e) => setFullName(e.target.value)} className="sota-input" placeholder="Your legal name" />
              </div>
              <div>
                <label className="block text-sm text-[#A6ABB2] mb-1.5">Artist / Stage Name</label>
                <input value={stageName} onChange={(e) => setStageName(e.target.value)} className="sota-input" placeholder="Public name" />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm text-[#A6ABB2] mb-1.5">Email Address</label>
                <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="sota-input" placeholder="artist@example.com" />
              </div>
              <div>
                <label className="block text-sm text-[#A6ABB2] mb-1.5">Phone Number</label>
                <input required value={phone} onChange={(e) => setPhone(e.target.value)} className="sota-input" placeholder="+260..." />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-sm text-[#A6ABB2] mb-1.5">Account Type</label>
                <select value={role} onChange={(e) => setRole(e.target.value as 'artist' | 'listener' | 'label')} className="sota-input">
                  <option value="artist">Artist</option>
                  <option value="listener">Listener</option>
                  <option value="label">Label / Rep</option>
                </select>
              </div>
              <div>
                <label className="block text-sm text-[#A6ABB2] mb-1.5">City</label>
                <input value={city} onChange={(e) => setCity(e.target.value)} className="sota-input" placeholder="Lusaka" />
              </div>
              <div>
                <label className="block text-sm text-[#A6ABB2] mb-1.5">Primary Genre</label>
                <input value={genre} onChange={(e) => setGenre(e.target.value)} className="sota-input" placeholder="Afrobeats" />
              </div>
            </div>
            <button type="submit" disabled={loading} className="btn-sota-primary w-full mt-2">
              {loading ? 'Generating Code...' : 'Generate Registration Code'}
            </button>
          </form>
        )}

        {mode === 'confirm' && (
          <form onSubmit={handleCompleteReg} className="space-y-4">
            {issuedCodeDisplay && (
              <div className="bg-[#181A1C] border border-[#D7192A] p-4 text-center">
                <p className="text-xs text-[#A6ABB2]">Your Private Registration Code</p>
                <p className="mt-1 text-2xl font-bold text-white tracking-wider tabular-nums">{issuedCodeDisplay}</p>
              </div>
            )}
            <div>
              <label className="block text-sm text-[#A6ABB2] mb-1.5">Confirmation Code</label>
              <input required value={regCode} onChange={(e) => setRegCode(e.target.value)} className="sota-input uppercase" />
            </div>
            <div>
              <label className="block text-sm text-[#A6ABB2] mb-1.5">Create Permanent Password (min 8 chars)</label>
              <input type="password" minLength={8} required value={password} onChange={(e) => setPassword(e.target.value)} className="sota-input" />
            </div>
            <div>
              <label className="block text-sm text-[#A6ABB2] mb-1.5">Confirm Password</label>
              <input type="password" minLength={8} required value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} className="sota-input" />
            </div>
            <button type="submit" disabled={loading} className="btn-sota-primary w-full">
              {loading ? 'Activating...' : 'Activate Account & Sign In'}
            </button>
          </form>
        )}

        {mode === 'recover' && (
          <form onSubmit={handleRecoveryRequest} className="space-y-4">
            <p className="text-sm text-[#A6ABB2] leading-relaxed">
              Submit your registered email and phone number. An Administrator will verify your identity before issuing a single-use reset code valid for exactly 30 minutes.
            </p>
            <div>
              <label className="block text-sm text-[#A6ABB2] mb-1.5">Registered Email</label>
              <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="sota-input" />
            </div>
            <div>
              <label className="block text-sm text-[#A6ABB2] mb-1.5">Registered Phone Number</label>
              <input required value={phone} onChange={(e) => setPhone(e.target.value)} className="sota-input" placeholder="+260..." />
            </div>
            <button type="submit" disabled={loading} className="btn-sota-primary w-full">
              {loading ? 'Sending...' : 'SEND RECOVERY REQUEST TO ADMIN.'}
            </button>
            <div className="pt-2 flex items-center justify-between text-sm">
              <a
                href={`mailto:${helpDesk?.email || 'support@sota325.com'}?subject=Password%20Recovery%20Assistance`}
                className="text-[#A6ABB2] hover:text-white underline underline-offset-4"
              >
                CONTACT HELP DESK.
              </a>
              <button type="button" onClick={() => setMode('login')} className="text-[#A6ABB2] hover:text-white cursor-pointer">
                Back to Sign In
              </button>
            </div>
          </form>
        )}

        {mode === 'reset' && (
          <form onSubmit={handleResetPassword} className="space-y-4">
            <div>
              <label className="block text-sm text-[#A6ABB2] mb-1.5">Account Email</label>
              <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="sota-input" />
            </div>
            <div>
              <label className="block text-sm text-[#A6ABB2] mb-1.5">Admin-Issued Reset Code</label>
              <input required value={resetCode} onChange={(e) => setResetCode(e.target.value)} className="sota-input uppercase" placeholder="RST-XXXXXXXX" />
            </div>
            <div>
              <label className="block text-sm text-[#A6ABB2] mb-1.5">New Password (min 8 chars)</label>
              <input type="password" minLength={8} required value={password} onChange={(e) => setPassword(e.target.value)} className="sota-input" />
            </div>
            <div>
              <label className="block text-sm text-[#A6ABB2] mb-1.5">Confirm New Password</label>
              <input type="password" minLength={8} required value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} className="sota-input" />
            </div>
            <button type="submit" disabled={loading} className="btn-sota-primary w-full">
              <KeyRound className="w-4 h-4 mr-2" />
              {loading ? 'Updating Password...' : 'Set New Password'}
            </button>
            <button type="button" onClick={() => setMode('login')} className="w-full text-sm text-[#A6ABB2] hover:text-white pt-1 cursor-pointer">
              Back to Sign In
            </button>
          </form>
        )}

        {mode === 'claim_admin' && (
          <form onSubmit={handleClaimAdmin} className="space-y-4">
            <p className="text-sm text-[#A6ABB2] leading-relaxed">
              No Primary Administrator account has been set up yet. Create the owner account below. Once claimed, this setup route locks permanently.
            </p>
            <div>
              <label className="block text-sm text-[#A6ABB2] mb-1.5">Full Name</label>
              <input required value={fullName} onChange={(e) => setFullName(e.target.value)} className="sota-input" placeholder="Owner full name" />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm text-[#A6ABB2] mb-1.5">Owner Email</label>
                <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="sota-input" />
              </div>
              <div>
                <label className="block text-sm text-[#A6ABB2] mb-1.5">Phone</label>
                <input value={phone} onChange={(e) => setPhone(e.target.value)} className="sota-input" placeholder="+260..." />
              </div>
            </div>
            <div>
              <label className="block text-sm text-[#A6ABB2] mb-1.5">Password (min 8 chars)</label>
              <input type="password" minLength={8} required value={password} onChange={(e) => setPassword(e.target.value)} className="sota-input" />
            </div>
            <div>
              <label className="block text-sm text-[#A6ABB2] mb-1.5">Confirm Password</label>
              <input type="password" minLength={8} required value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} className="sota-input" />
            </div>
            <button type="submit" disabled={loading} className="btn-sota-primary w-full">
              {loading ? 'Securing Account...' : 'Create Primary Administrator Account'}
            </button>
          </form>
        )}
      </div>
    </div>
  );
};
