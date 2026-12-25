import React, { useCallback, useEffect, useState } from 'react';
import {
  LayoutDashboard, UploadCloud, Disc, Users, KeyRound, CreditCard, Settings,
  Palette, ShieldCheck, TrendingUp, HelpCircle, Globe, FileText, Database,
  LogOut, Home, Download, Menu, X, Bell,
} from 'lucide-react';
import { apiRequest, downloadAuthenticatedBlob } from '../lib/api';
import type { NotificationItem, PlatformSettings, ReleaseItem, User } from '../types';

type AdminTab =
  | 'overview' | 'submissions' | 'distribution' | 'users' | 'recovery'
  | 'payments' | 'settings' | 'artwork' | 'verification' | 'earnings'
  | 'helpdesk' | 'showcase' | 'audit' | 'backups';

const RELEASE_FILTERS = [
  'All Projects', 'Unpaid Draft', 'New Project', 'Awaiting Payment', 'Paid',
  'Awaiting Artist Information', 'Under Review', 'Approved', 'Processing',
  'Submitted', 'Under Streaming-Platform Review', 'Delivered', 'Live', 'Rejected', 'Cancelled',
];

const NAV: Array<{ id: AdminTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'overview', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'submissions', label: 'New Music Submissions', icon: UploadCloud },
  { id: 'distribution', label: 'Distribution Control', icon: Disc },
  { id: 'payments', label: 'Payments', icon: CreditCard },
  { id: 'recovery', label: 'Password Recovery', icon: KeyRound },
  { id: 'users', label: 'Users & Existing Catalog', icon: Users },
  { id: 'artwork', label: 'Artwork Queue', icon: Palette },
  { id: 'verification', label: 'Verification', icon: ShieldCheck },
  { id: 'earnings', label: 'Earnings & Payouts', icon: TrendingUp },
  { id: 'settings', label: 'Pricing & Settings', icon: Settings },
  { id: 'showcase', label: 'Public Website', icon: Globe },
  { id: 'helpdesk', label: 'Help Desk', icon: HelpCircle },
  { id: 'audit', label: 'Audit Logs', icon: FileText },
  { id: 'backups', label: 'Backups & Storage', icon: Database },
];

export const AdminDashboard: React.FC<{
  user: User;
  notifications: NotificationItem[];
  unreadCount: number;
  onRefreshBootstrap: () => void;
  onBackToSite: () => void;
  onLogout: () => void;
}> = ({ user, unreadCount, onRefreshBootstrap, onBackToSite, onLogout }) => {
  const [tab, setTab] = useState<AdminTab>('overview');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const [overview, setOverview] = useState<{ metrics: Record<string, number>; storage: { fileCount: number; totalBytes: number; mode: string } } | null>(null);
  const [releases, setReleases] = useState<ReleaseItem[]>([]);
  const [releaseFilter, setReleaseFilter] = useState('All Projects');
  const [users, setUsers] = useState<User[]>([]);
  const [recovery, setRecovery] = useState<Array<Record<string, unknown>>>([]);
  const [issuedCode, setIssuedCode] = useState<{ id: string; code: string; expiresAt: string } | null>(null);
  const [payments, setPayments] = useState<Array<Record<string, unknown>>>([]);
  const [artwork, setArtwork] = useState<Array<Record<string, unknown>>>([]);
  const [verifications, setVerifications] = useState<Array<Record<string, unknown>>>([]);
  const [earnings, setEarnings] = useState<{ records: Array<Record<string, unknown>>; withdrawals: Array<Record<string, unknown>> }>({ records: [], withdrawals: [] });
  const [tickets, setTickets] = useState<Array<Record<string, unknown>>>([]);
  const [showcase, setShowcase] = useState<Array<Record<string, unknown>>>([]);
  const [auditLogs, setAuditLogs] = useState<Array<Record<string, unknown>>>([]);
  const [settingsForm, setSettingsForm] = useState<PlatformSettings | null>(null);

  const [newUser, setNewUser] = useState({ fullName: '', stageName: '', email: '', phone: '', password: '', role: 'artist' });
  const [existingRel, setExistingRel] = useState({ artistUserId: '', title: '', releaseType: 'Single', genre: '', status: 'Live', alreadyPaid: true });
  const [csvText, setCsvText] = useState('SOTA-123456,PAY TRACK,2026-12,1200,450,2,65');
  const [newShowcase, setNewShowcase] = useState({ section: 'featured_artist', title: '', subtitle: '', body: '', imageUrl: '/src/assets/images/artist_portrait_one_1798241507156.jpg' });

  const toast = (m: string, isErr = false) => {
    if (isErr) { setErr(m); setMsg(''); } else { setMsg(m); setErr(''); }
    window.setTimeout(() => { setMsg(''); setErr(''); }, 6000);
  };

  const load = useCallback(async (activeTab: AdminTab) => {
    try {
      if (activeTab === 'overview' || activeTab === 'backups') {
        const res = await apiRequest<typeof overview>('/api/admin/overview');
        setOverview(res);
      }
      if (activeTab === 'submissions' || activeTab === 'distribution') {
        const res = await apiRequest<{ releases: ReleaseItem[] }>('/api/admin/releases');
        setReleases(res.releases);
      }
      if (activeTab === 'users') {
        const res = await apiRequest<{ users: User[] }>('/api/admin/users');
        setUsers(res.users);
      }
      if (activeTab === 'recovery') {
        const res = await apiRequest<{ requests: Array<Record<string, unknown>> }>('/api/admin/recovery-requests');
        setRecovery(res.requests);
      }
      if (activeTab === 'payments') {
        const res = await apiRequest<{ payments: Array<Record<string, unknown>> }>('/api/admin/payments');
        setPayments(res.payments);
      }
      if (activeTab === 'artwork') {
        const res = await apiRequest<{ requests: Array<Record<string, unknown>> }>('/api/admin/artwork');
        setArtwork(res.requests);
      }
      if (activeTab === 'verification') {
        const res = await apiRequest<{ applications: Array<Record<string, unknown>> }>('/api/admin/verifications');
        setVerifications(res.applications);
      }
      if (activeTab === 'earnings') {
        const res = await apiRequest<typeof earnings>('/api/admin/earnings');
        setEarnings(res);
      }
      if (activeTab === 'helpdesk') {
        const res = await apiRequest<{ tickets: Array<Record<string, unknown>> }>('/api/admin/tickets');
        setTickets(res.tickets);
      }
      if (activeTab === 'showcase') {
        const res = await apiRequest<{ showcase: Array<Record<string, unknown>> }>('/api/admin/showcase');
        setShowcase(res.showcase);
      }
      if (activeTab === 'audit') {
        const res = await apiRequest<{ logs: Array<Record<string, unknown>> }>('/api/admin/audit-logs');
        setAuditLogs(res.logs);
      }
      if (activeTab === 'settings') {
        const res = await apiRequest<{ settings: PlatformSettings }>('/api/admin/settings');
        setSettingsForm(res.settings);
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Failed to load admin data.', true);
    }
  }, []);

  useEffect(() => {
    load(tab);
  }, [tab, load]);

  const filteredReleases = releases.filter((r) => releaseFilter === 'All Projects' || r.status === releaseFilter);

  return (
    <div className="min-h-screen bg-[#181A1C] text-white flex flex-col lg:flex-row">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:shrink-0 bg-[#222427] border-r border-[#3C4046] sticky top-0 h-screen">
        <div className="p-5 border-b border-[#3C4046] flex items-center justify-between">
          <div>
            <p className="font-display font-bold text-2xl leading-none">SOTA <span className="text-[#D7192A]">325</span></p>
            <p className="mt-1 text-xs text-[#D7192A] font-semibold">Admin Control Centre</p>
          </div>
          <button onClick={onBackToSite} className="p-2 text-[#A6ABB2] hover:text-white cursor-pointer" title="Public Website"><Home className="w-4 h-4" /></button>
        </div>
        <nav className="flex-1 overflow-y-auto p-3 space-y-0.5">
          {NAV.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => setTab(id)}
              className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium transition-colors cursor-pointer ${
                tab === id ? 'bg-[#D7192A] text-white' : 'text-[#A6ABB2] hover:bg-[#2B2E32] hover:text-white'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span className="truncate">{label}</span>
            </button>
          ))}
        </nav>
        <div className="p-4 border-t border-[#3C4046]">
          <button onClick={onLogout} className="w-full flex items-center gap-2 text-sm text-[#A6ABB2] hover:text-white py-2 cursor-pointer">
            <LogOut className="w-4 h-4" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Mobile Header */}
      <header className="lg:hidden sticky top-0 z-30 h-14 bg-[#222427] border-b border-[#3C4046] px-4 flex items-center justify-between">
        <button onClick={() => setDrawerOpen(true)} className="p-2 text-white"><Menu className="w-5 h-5" /></button>
        <span className="font-display font-bold text-xl">SOTA 325 <span className="text-[#D7192A]">ADMIN</span></span>
        <div className="flex items-center gap-1 text-xs text-[#D7192A] font-bold">
          <Bell className="w-4 h-4" />
          <span className="tabular-nums">{unreadCount}</span>
        </div>
      </header>

      {drawerOpen && (
        <div className="lg:hidden fixed inset-0 z-50 bg-black/75 flex">
          <div className="w-72 max-w-[85%] bg-[#222427] h-full flex flex-col border-r border-[#3C4046]">
            <div className="p-4 border-b border-[#3C4046] flex justify-between items-center">
              <span className="font-display font-bold text-2xl">Admin</span>
              <button onClick={() => setDrawerOpen(false)}><X className="w-5 h-5" /></button>
            </div>
            <nav className="flex-1 overflow-y-auto p-3 space-y-1">
              {NAV.map(({ id, label, icon: Icon }) => (
                <button key={id} onClick={() => { setTab(id); setDrawerOpen(false); }} className={`w-full flex items-center gap-3 px-3 py-3 text-sm ${tab === id ? 'bg-[#D7192A] text-white' : 'text-[#A6ABB2]'}`}>
                  <Icon className="w-4 h-4" />{label}
                </button>
              ))}
            </nav>
            <div className="p-4 border-t border-[#3C4046] flex justify-between">
              <button onClick={onBackToSite} className="text-sm text-[#A6ABB2]">Website</button>
              <button onClick={onLogout} className="text-sm text-[#D7192A] font-semibold">Sign Out</button>
            </div>
          </div>
          <div className="flex-1" onClick={() => setDrawerOpen(false)} />
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 p-5 sm:p-8 lg:p-10 max-w-6xl w-full mx-auto">
        <div className="border-b border-[#3C4046] pb-5 mb-7">
          <p className="text-xs text-[#D7192A] font-semibold uppercase tracking-wide">{user.role.replace('_', ' ')} · {user.email}</p>
          <h1 className="font-display font-bold text-3xl sm:text-4xl tracking-tight text-white mt-1">
            {NAV.find((n) => n.id === tab)?.label}
          </h1>
        </div>

        {msg && <div className="mb-6 border border-[#3C4046] bg-[#222427] px-4 py-3 text-sm text-white">{msg}</div>}
        {err && <div className="mb-6 border border-[#D7192A] bg-[#D7192A]/10 px-4 py-3 text-sm text-white">{err}</div>}

        {/* OVERVIEW */}
        {tab === 'overview' && overview && (
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            {[
              { label: 'Total Users', value: overview.metrics.totalUsers },
              { label: 'Music Projects', value: overview.metrics.totalReleases },
              { label: 'Pending Payments', value: overview.metrics.pendingPayments, accent: true },
              { label: 'Password Recoveries', value: overview.metrics.pendingRecoveries, accent: true },
              { label: 'Active Artwork', value: overview.metrics.activeArtwork },
              { label: 'Pending Verifications', value: overview.metrics.pendingVerifications },
              { label: 'Open Tickets', value: overview.metrics.openTickets },
              { label: 'Stored Private Files', value: overview.storage.fileCount },
            ].map((m) => (
              <div key={m.label} className="bg-[#222427] border border-[#3C4046] p-5">
                <p className="text-xs text-[#A6ABB2]">{m.label}</p>
                <p className={`mt-2 font-display font-bold text-4xl tabular-nums ${m.accent && m.value > 0 ? 'text-[#D7192A]' : 'text-white'}`}>{m.value}</p>
              </div>
            ))}
          </div>
        )}

        {/* NEW MUSIC SUBMISSIONS (ZIP + Individual + Mark Ready) */}
        {tab === 'submissions' && (
          <div className="space-y-4">
            {releases.length === 0 ? <p className="text-[#A6ABB2]">No music submissions yet.</p> : releases.map((r) => (
              <div key={r.id} className="bg-[#222427] border border-[#3C4046] p-6 space-y-4">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                  <div>
                    <p className="text-xs text-[#A6ABB2]">{r.sota_id} · {r.main_artist} · {r.release_type} · {r.tracks?.length || 0} track(s)</p>
                    <h3 className="text-2xl font-display font-bold text-white mt-0.5">{r.title}</h3>
                    <p className="text-sm text-[#D7192A] mt-1">Status: {r.status} · Upload: {r.upload_status}</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      onClick={async () => {
                        try {
                          await downloadAuthenticatedBlob(`/api/admin/releases/${r.id}/download-zip`, `${r.sota_id}-${r.title}.zip`);
                          toast('Submission ZIP downloaded & logged. Original files remain safely stored.');
                          load('submissions');
                        } catch (e) { toast(e instanceof Error ? e.message : 'ZIP download failed.', true); }
                      }}
                      className="btn-sota-primary text-sm min-h-[42px] py-2 px-4"
                    >
                      <Download className="w-4 h-4 mr-2" />
                      Download ZIP
                    </button>
                    <button
                      onClick={async () => {
                        await apiRequest(`/api/admin/releases/${r.id}/status`, {
                          method: 'PUT',
                          body: JSON.stringify({ uploadStatus: 'Ready for Processing', status: r.status === 'Paid' ? 'Processing' : r.status }),
                        });
                        toast('Marked as Ready for Processing.');
                        load('submissions');
                      }}
                      className="btn-sota-secondary text-sm min-h-[42px] py-2 px-4"
                    >
                      MARK AS READY FOR PROCESSING
                    </button>
                  </div>
                </div>
                {r.tracks?.length > 0 && (
                  <div className="border-t border-[#3C4046] pt-3 space-y-1 text-xs text-[#A6ABB2]">
                    {r.tracks.map((t, idx) => (
                      <p key={idx}>Track {idx + 1}: <strong className="text-white">{t.title}</strong> · {t.audio_filename || 'No audio attached yet'}</p>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}

        {/* DISTRIBUTION CONTROL CENTRE */}
        {tab === 'distribution' && (
          <div className="space-y-5">
            <div className="flex flex-wrap gap-2">
              {RELEASE_FILTERS.map((f) => (
                <button
                  key={f}
                  onClick={() => setReleaseFilter(f)}
                  className={`px-3 py-1.5 text-xs font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
                    releaseFilter === f ? 'bg-[#D7192A] border-[#D7192A] text-white' : 'bg-[#222427] border-[#3C4046] text-[#A6ABB2] hover:text-white'
                  }`}
                >
                  {f}
                </button>
              ))}
            </div>
            <div className="divide-y divide-[#3C4046] border border-[#3C4046] bg-[#222427]">
              {filteredReleases.length === 0 ? <p className="p-6 text-sm text-[#A6ABB2]">No projects match this filter.</p> : filteredReleases.map((r) => (
                <div key={r.id} className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div>
                    <p className="text-xs text-[#A6ABB2]">{r.sota_id} · {r.main_artist} · K{r.quoted_price_zmw}</p>
                    <p className="text-lg font-semibold text-white">{r.title}</p>
                    <p className="text-xs text-[#D7192A] mt-0.5">Current: {r.status}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      defaultValue={r.status}
                      onChange={async (e) => {
                        try {
                          await apiRequest(`/api/admin/releases/${r.id}/status`, { method: 'PUT', body: JSON.stringify({ status: e.target.value }) });
                          toast(`Updated "${r.title}" to ${e.target.value}`);
                          load('distribution');
                        } catch (err) {
                          toast(err instanceof Error ? err.message : 'Invalid transition.', true);
                        }
                      }}
                      className="sota-input max-w-[240px] min-h-[42px]"
                    >
                      {RELEASE_FILTERS.filter((f) => f !== 'All Projects').map((s) => <option key={s} value={s}>{s}</option>)}
                    </select>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* PAYMENTS VERIFICATION */}
        {tab === 'payments' && (
          <div className="divide-y divide-[#3C4046] border border-[#3C4046] bg-[#222427]">
            {payments.length === 0 ? <p className="p-6 text-sm text-[#A6ABB2]">No payment records yet.</p> : payments.map((p) => (
              <div key={String(p.id)} className="p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                  <p className="text-xs text-[#A6ABB2]">{String(p.sota_id)} · {String(p.full_name)} · Ref: {String(p.payment_reference || '—')}</p>
                  <p className="font-semibold text-white">{String(p.purpose)} — K{Number(p.amount_zmw).toFixed(2)}</p>
                  <p className="text-xs text-[#D7192A] mt-0.5">Status: {String(p.status)}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={async () => {
                      await apiRequest(`/api/admin/payments/${String(p.id)}/verify`, { method: 'PUT', body: JSON.stringify({ status: 'Confirmed' }) });
                      toast('Payment manually confirmed. Eligible promo commissions credited.');
                      load('payments');
                    }}
                    className="btn-sota-primary text-xs min-h-[40px] py-1.5 px-4"
                  >
                    Confirm Payment
                  </button>
                  <button
                    onClick={async () => {
                      await apiRequest(`/api/admin/payments/${String(p.id)}/verify`, { method: 'PUT', body: JSON.stringify({ status: 'Rejected' }) });
                      toast('Payment rejected.');
                      load('payments');
                    }}
                    className="btn-sota-secondary text-xs min-h-[40px] py-1.5 px-4"
                  >
                    Reject
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* PASSWORD RECOVERY REQUESTS */}
        {tab === 'recovery' && (
          <div className="space-y-5">
            {issuedCode && (
              <div className="bg-[#181A1C] border border-[#D7192A] p-6">
                <p className="text-xs text-[#D7192A] font-semibold">Single-Use Reset Code Issued (Expires in exactly 30 minutes)</p>
                <p className="mt-2 font-display font-bold text-4xl text-white tracking-wider">{issuedCode.code}</p>
                <p className="mt-2 text-xs text-[#A6ABB2]">Share this code privately with the identity-verified user. Previous unused codes were revoked.</p>
              </div>
            )}
            <div className="divide-y divide-[#3C4046] border border-[#3C4046] bg-[#222427]">
              {recovery.length === 0 ? <p className="p-6 text-sm text-[#A6ABB2]">No password recovery requests.</p> : recovery.map((r) => (
                <div key={String(r.id)} className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div>
                    <p className="font-semibold text-white">{String(r.email)}</p>
                    <p className="text-xs text-[#A6ABB2]">Phone: {String(r.phone)} · Status: {String(r.status)}</p>
                  </div>
                  <button
                    onClick={async () => {
                      try {
                        const res = await apiRequest<{ resetCode: string; expiresAt: string }>(`/api/admin/recovery-requests/${String(r.id)}/issue-code`, { method: 'POST', body: JSON.stringify({}) });
                        setIssuedCode({ id: String(r.id), code: res.resetCode, expiresAt: res.expiresAt });
                        load('recovery');
                      } catch (e) { toast(e instanceof Error ? e.message : 'Could not issue code.', true); }
                    }}
                    className="btn-sota-primary text-sm min-h-[42px] py-2 px-4 whitespace-nowrap"
                  >
                    Generate 30-Min Reset Code
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* USERS & EXISTING CATALOG ASSIGNMENT */}
        {tab === 'users' && (
          <div className="space-y-8">
            <form
              className="bg-[#222427] border border-[#3C4046] p-6 space-y-4"
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  await apiRequest('/api/admin/users', { method: 'POST', body: JSON.stringify(newUser) });
                  setNewUser({ fullName: '', stageName: '', email: '', phone: '', password: '', role: 'artist' });
                  toast('Account created.');
                  load('users');
                } catch (err) { toast(err instanceof Error ? err.message : 'Creation failed.', true); }
              }}
            >
              <h2 className="font-display font-bold text-2xl">Create Artist or Admin Account</h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <input required value={newUser.fullName} onChange={(e) => setNewUser({ ...newUser, fullName: e.target.value })} className="sota-input" placeholder="Full name" />
                <input value={newUser.stageName} onChange={(e) => setNewUser({ ...newUser, stageName: e.target.value })} className="sota-input" placeholder="Stage name" />
                <input required type="email" value={newUser.email} onChange={(e) => setNewUser({ ...newUser, email: e.target.value })} className="sota-input" placeholder="Email" />
                <input value={newUser.phone} onChange={(e) => setNewUser({ ...newUser, phone: e.target.value })} className="sota-input" placeholder="Phone" />
                <input required type="password" minLength={8} value={newUser.password} onChange={(e) => setNewUser({ ...newUser, password: e.target.value })} className="sota-input" placeholder="Initial password (min 8)" />
                <select value={newUser.role} onChange={(e) => setNewUser({ ...newUser, role: e.target.value })} className="sota-input">
                  <option value="artist">Artist</option>
                  <option value="listener">Listener</option>
                  <option value="label">Label</option>
                  {user.role === 'primary_admin' && <option value="admin">Additional Admin</option>}
                </select>
              </div>
              <button type="submit" className="btn-sota-primary">Create Account</button>
            </form>

            <form
              className="bg-[#222427] border border-[#3C4046] p-6 space-y-4"
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  await apiRequest('/api/admin/releases/existing', { method: 'POST', body: JSON.stringify(existingRel) });
                  setExistingRel({ ...existingRel, title: '', genre: '' });
                  toast('Existing catalog project assigned to artist without double-charging.');
                } catch (err) { toast(err instanceof Error ? err.message : 'Assignment failed.', true); }
              }}
            >
              <h2 className="font-display font-bold text-2xl">Assign Existing Catalog Release</h2>
              <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                <select required value={existingRel.artistUserId} onChange={(e) => setExistingRel({ ...existingRel, artistUserId: e.target.value })} className="sota-input">
                  <option value="">Select Artist...</option>
                  {users.map((u) => <option key={u.id} value={u.id}>{u.stage_name || u.full_name} ({u.sota_id})</option>)}
                </select>
                <input required value={existingRel.title} onChange={(e) => setExistingRel({ ...existingRel, title: e.target.value })} className="sota-input" placeholder="Release title" />
                <input value={existingRel.genre} onChange={(e) => setExistingRel({ ...existingRel, genre: e.target.value })} className="sota-input" placeholder="Genre" />
                <select value={existingRel.status} onChange={(e) => setExistingRel({ ...existingRel, status: e.target.value })} className="sota-input">
                  <option value="Live">Live</option><option value="Delivered">Delivered</option><option value="Processing">Processing</option>
                </select>
              </div>
              <button type="submit" className="btn-sota-secondary">Assign Existing Release (Already Paid)</button>
            </form>

            <div className="divide-y divide-[#3C4046] border border-[#3C4046] bg-[#222427]">
              {users.map((u) => (
                <div key={u.id} className="p-4 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="font-semibold text-white">{u.stage_name || u.full_name} <span className="text-xs text-[#A6ABB2]">({u.sota_id})</span></p>
                    <p className="text-xs text-[#A6ABB2]">{u.email} · {u.role} · {u.status}</p>
                  </div>
                  {u.role !== 'primary_admin' && (
                    <button
                      onClick={async () => {
                        const next = u.status === 'active' ? 'suspended' : 'active';
                        await apiRequest(`/api/admin/users/${u.id}/status`, { method: 'PUT', body: JSON.stringify({ status: next }) });
                        load('users');
                      }}
                      className="btn-sota-secondary text-xs min-h-[38px] py-1 px-3"
                    >
                      {u.status === 'active' ? 'Suspend' : 'Activate'}
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* SETTINGS (Pricing, Payment Instructions, Promo Rules, Exchange Rate) */}
        {tab === 'settings' && settingsForm && (
          <div className="space-y-6">
            <div className="bg-[#222427] border border-[#3C4046] p-6 space-y-4">
              <h2 className="font-display font-bold text-2xl">Distribution Pricing Rules</h2>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <div><label className="text-xs text-[#A6ABB2]">Single (K)</label><input type="number" value={settingsForm.pricing.singlePriceZmw} onChange={(e) => setSettingsForm({ ...settingsForm, pricing: { ...settingsForm.pricing, singlePriceZmw: Number(e.target.value) } })} className="sota-input mt-1" /></div>
                <div><label className="text-xs text-[#A6ABB2]">EP Base Tracks</label><input type="number" value={settingsForm.pricing.epBaseTracks} onChange={(e) => setSettingsForm({ ...settingsForm, pricing: { ...settingsForm.pricing, epBaseTracks: Number(e.target.value) } })} className="sota-input mt-1" /></div>
                <div><label className="text-xs text-[#A6ABB2]">EP Base Fee (K)</label><input type="number" value={settingsForm.pricing.epBasePriceZmw} onChange={(e) => setSettingsForm({ ...settingsForm, pricing: { ...settingsForm.pricing, epBasePriceZmw: Number(e.target.value) } })} className="sota-input mt-1" /></div>
                <div><label className="text-xs text-[#A6ABB2]">Extra Track Fee (K)</label><input type="number" value={settingsForm.pricing.additionalTrackPriceZmw} onChange={(e) => setSettingsForm({ ...settingsForm, pricing: { ...settingsForm.pricing, additionalTrackPriceZmw: Number(e.target.value) } })} className="sota-input mt-1" /></div>
              </div>
              <button onClick={async () => { await apiRequest('/api/admin/settings/pricing', { method: 'PUT', body: JSON.stringify({ value: settingsForm.pricing }) }); onRefreshBootstrap(); toast('Pricing rules updated live.'); }} className="btn-sota-primary">Save Pricing</button>
            </div>

            <div className="bg-[#222427] border border-[#3C4046] p-6 space-y-4">
              <h2 className="font-display font-bold text-2xl">Manual Payment Instructions</h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <input value={settingsForm.paymentInstructions.method} onChange={(e) => setSettingsForm({ ...settingsForm, paymentInstructions: { ...settingsForm.paymentInstructions, method: e.target.value } })} className="sota-input" placeholder="Method" />
                <input value={settingsForm.paymentInstructions.accountNumber} onChange={(e) => setSettingsForm({ ...settingsForm, paymentInstructions: { ...settingsForm.paymentInstructions, accountNumber: e.target.value } })} className="sota-input" placeholder="Account Number" />
                <input value={settingsForm.paymentInstructions.accountName} onChange={(e) => setSettingsForm({ ...settingsForm, paymentInstructions: { ...settingsForm.paymentInstructions, accountName: e.target.value } })} className="sota-input" placeholder="Account Name" />
              </div>
              <button onClick={async () => { await apiRequest('/api/admin/settings/paymentInstructions', { method: 'PUT', body: JSON.stringify({ value: settingsForm.paymentInstructions }) }); onRefreshBootstrap(); toast('Payment instructions updated.'); }} className="btn-sota-primary">Save Instructions</button>
            </div>

            <div className="bg-[#222427] border border-[#3C4046] p-6 space-y-4">
              <h2 className="font-display font-bold text-2xl">Promo Rules & Earnings Exchange Rate</h2>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <div><label className="text-xs text-[#A6ABB2]">Discount %</label><input type="number" value={settingsForm.promoRules.buyerDiscountPercent} onChange={(e) => setSettingsForm({ ...settingsForm, promoRules: { ...settingsForm.promoRules, buyerDiscountPercent: Number(e.target.value) } })} className="sota-input mt-1" /></div>
                <div><label className="text-xs text-[#A6ABB2]">Commission %</label><input type="number" value={settingsForm.promoRules.referrerCommissionPercent} onChange={(e) => setSettingsForm({ ...settingsForm, promoRules: { ...settingsForm.promoRules, referrerCommissionPercent: Number(e.target.value) } })} className="sota-input mt-1" /></div>
                <div><label className="text-xs text-[#A6ABB2]">Payout Min (USD)</label><input type="number" value={settingsForm.earnings.withdrawalThresholdUsd} onChange={(e) => setSettingsForm({ ...settingsForm, earnings: { ...settingsForm.earnings, withdrawalThresholdUsd: Number(e.target.value) } })} className="sota-input mt-1" /></div>
                <div><label className="text-xs text-[#A6ABB2]">FX Rate (ZMW/USD)</label><input type="number" step="0.1" value={settingsForm.earnings.exchangeRateUsdZmw} onChange={(e) => setSettingsForm({ ...settingsForm, earnings: { ...settingsForm.earnings, exchangeRateUsdZmw: Number(e.target.value) } })} className="sota-input mt-1" /></div>
              </div>
              <button onClick={async () => {
                await apiRequest('/api/admin/settings/promoRules', { method: 'PUT', body: JSON.stringify({ value: settingsForm.promoRules }) });
                await apiRequest('/api/admin/settings/earnings', { method: 'PUT', body: JSON.stringify({ value: settingsForm.earnings }) });
                onRefreshBootstrap();
                toast('Promo and exchange rate settings saved.');
              }} className="btn-sota-primary">Save Rules</button>
            </div>
          </div>
        )}

        {/* VERIFICATION */}
        {tab === 'verification' && (
          <div className="divide-y divide-[#3C4046] border border-[#3C4046] bg-[#222427]">
            {verifications.length === 0 ? <p className="p-6 text-sm text-[#A6ABB2]">No verification applications yet.</p> : verifications.map((v) => (
              <div key={String(v.id)} className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <p className="font-semibold text-white">{String(v.stage_name || v.full_name)} ({String(v.sota_id)})</p>
                  <p className="text-xs text-[#A6ABB2]">Status: {String(v.status)}</p>
                </div>
                <div className="flex gap-2">
                  <button onClick={async () => { await apiRequest(`/api/admin/verifications/${String(v.id)}`, { method: 'PUT', body: JSON.stringify({ status: 'Approved', publicComment: 'Verified SOTA 325 Official Artist Profile' }) }); load('verification'); toast('Creator verified with blue tick.'); }} className="btn-sota-primary text-xs min-h-[40px] py-1.5 px-4">Approve</button>
                  <button onClick={async () => { await apiRequest(`/api/admin/verifications/${String(v.id)}`, { method: 'PUT', body: JSON.stringify({ status: 'Revoked' }) }); load('verification'); }} className="btn-sota-secondary text-xs min-h-[40px] py-1.5 px-4">Revoke</button>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* EARNINGS CSV IMPORT & WITHDRAWALS */}
        {tab === 'earnings' && (
          <div className="space-y-6">
            <div className="bg-[#222427] border border-[#3C4046] p-6 space-y-3">
              <h2 className="font-display font-bold text-2xl">Import Verified Earnings CSV</h2>
              <p className="text-xs text-[#A6ABB2]">Format: SOTA-ID, BUCKET (PAY TRACK|CAREER|PROMO), PERIOD, STREAMS, LISTENERS, SALES, AMOUNT_USD</p>
              <textarea value={csvText} onChange={(e) => setCsvText(e.target.value)} className="sota-input min-h-[110px]" />
              <button
                onClick={async () => {
                  const rows = csvText.split('\n').map((l) => l.trim()).filter(Boolean).map((line) => {
                    const [sotaId, bucket, period, streams, listeners, sales, amountUsd] = line.split(',').map((s) => s.trim());
                    return { sotaId, bucket, period, streams: Number(streams), listeners: Number(listeners), sales: Number(sales), amountUsd: Number(amountUsd) };
                  });
                  const res = await apiRequest<{ imported: number }>('/api/admin/earnings/import', { method: 'POST', body: JSON.stringify({ rows }) });
                  toast(`Imported ${res.imported} earnings row(s) with locked FX rate.`);
                  load('earnings');
                }}
                className="btn-sota-primary"
              >
                Import CSV Rows
              </button>
            </div>
            <div className="divide-y divide-[#3C4046] border border-[#3C4046] bg-[#222427]">
              {earnings.withdrawals.map((w) => (
                <div key={String(w.id)} className="p-5 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="font-semibold text-white">{String(w.sota_id)} · K{Number(w.amount_zmw).toFixed(2)} ({String(w.source)})</p>
                    <p className="text-xs text-[#A6ABB2]">{String(w.payout_details)} · {String(w.status)}</p>
                  </div>
                  <button onClick={async () => { await apiRequest(`/api/admin/withdrawals/${String(w.id)}`, { method: 'PUT', body: JSON.stringify({ status: 'Paid' }) }); load('earnings'); }} className="btn-sota-primary text-xs min-h-[38px] py-1 px-4">Mark Paid</button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ARTWORK QUEUE */}
        {tab === 'artwork' && (
          <div className="divide-y divide-[#3C4046] border border-[#3C4046] bg-[#222427]">
            {artwork.length === 0 ? <p className="p-6 text-sm text-[#A6ABB2]">No artwork requests yet.</p> : artwork.map((a) => (
              <div key={String(a.id)} className="p-5 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="font-semibold text-white">{String(a.release_title)} — {String(a.package_tier)}</p>
                  <p className="text-xs text-[#A6ABB2]">{String(a.sota_id)} · {String(a.full_name)} · {String(a.status)}</p>
                </div>
                <button onClick={async () => { await apiRequest(`/api/admin/artwork/${String(a.id)}`, { method: 'PUT', body: JSON.stringify({ status: 'Preview Shared', newVersionUrl: '/src/assets/images/release_cover_editorial_1798241507593.jpg', versionNote: 'Initial design preview ready for review' }) }); load('artwork'); toast('Preview shared with artist.'); }} className="btn-sota-secondary text-xs min-h-[40px] py-1.5 px-4">Share Preview</button>
              </div>
            ))}
          </div>
        )}

        {/* HELP DESK */}
        {tab === 'helpdesk' && (
          <div className="divide-y divide-[#3C4046] border border-[#3C4046] bg-[#222427]">
            {tickets.length === 0 ? <p className="p-6 text-sm text-[#A6ABB2]">No open support tickets.</p> : tickets.map((t) => (
              <div key={String(t.id)} className="p-5 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="font-semibold text-white">{String(t.subject)}</p>
                  <p className="text-xs text-[#A6ABB2]">{String(t.sota_id)} · {String(t.category)} · {String(t.status)}</p>
                </div>
                <button onClick={async () => { await apiRequest(`/api/admin/tickets/${String(t.id)}`, { method: 'PUT', body: JSON.stringify({ status: 'Resolved', replyText: 'Marked resolved by Administration.' }) }); load('helpdesk'); }} className="btn-sota-secondary text-xs min-h-[40px] py-1.5 px-4">Resolve</button>
              </div>
            ))}
          </div>
        )}

        {/* PUBLIC WEBSITE CONTENT */}
        {tab === 'showcase' && (
          <div className="space-y-6">
            <form
              className="bg-[#222427] border border-[#3C4046] p-6 space-y-3"
              onSubmit={async (e) => {
                e.preventDefault();
                await apiRequest('/api/admin/showcase', { method: 'POST', body: JSON.stringify(newShowcase) });
                setNewShowcase({ ...newShowcase, title: '', subtitle: '', body: '' });
                load('showcase');
                onRefreshBootstrap();
                toast('Showcase entry published to public website.');
              }}
            >
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <select value={newShowcase.section} onChange={(e) => setNewShowcase({ ...newShowcase, section: e.target.value })} className="sota-input">
                  <option value="featured_artist">Featured Artist</option>
                  <option value="latest_release">Latest Release</option>
                  <option value="out_now">Out Now</option>
                  <option value="distribution_work">Our Distribution Work</option>
                </select>
                <input required value={newShowcase.title} onChange={(e) => setNewShowcase({ ...newShowcase, title: e.target.value })} className="sota-input" placeholder="Title" />
                <input value={newShowcase.subtitle} onChange={(e) => setNewShowcase({ ...newShowcase, subtitle: e.target.value })} className="sota-input" placeholder="Subtitle / Location" />
              </div>
              <textarea value={newShowcase.body} onChange={(e) => setNewShowcase({ ...newShowcase, body: e.target.value })} className="sota-input min-h-[80px]" placeholder="Description..." />
              <button type="submit" className="btn-sota-primary">Publish to Website</button>
            </form>
            <div className="divide-y divide-[#3C4046] border border-[#3C4046] bg-[#222427]">
              {showcase.map((s) => (
                <div key={String(s.id)} className="p-4 flex items-center justify-between gap-3">
                  <div><p className="font-semibold text-white">{String(s.title)}</p><p className="text-xs text-[#A6ABB2]">{String(s.section)} · {String(s.subtitle)}</p></div>
                  <button onClick={async () => { await apiRequest(`/api/admin/showcase/${String(s.id)}`, { method: 'DELETE' }); load('showcase'); onRefreshBootstrap(); }} className="text-xs text-[#D7192A] cursor-pointer">Delete</button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* AUDIT LOGS */}
        {tab === 'audit' && (
          <div className="divide-y divide-[#3C4046] border border-[#3C4046] bg-[#222427]">
            {auditLogs.length === 0 ? <p className="p-6 text-sm text-[#A6ABB2]">No audit events recorded yet.</p> : auditLogs.map((l) => (
              <div key={String(l.id)} className="p-4 text-sm flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <p className="font-semibold text-white">{String(l.action)}</p>
                  <p className="text-xs text-[#A6ABB2]">By {String(l.actor_name)} · {String(l.entity_type)} ({String(l.entity_id)})</p>
                </div>
                <span className="text-xs text-[#A6ABB2] tabular-nums">{String(l.created_at).slice(0, 19).replace('T', ' ')}</span>
              </div>
            ))}
          </div>
        )}

        {/* BACKUPS & STORAGE */}
        {tab === 'backups' && (
          <div className="bg-[#222427] border border-[#3C4046] p-6 space-y-4">
            <h2 className="font-display font-bold text-2xl">Turso Database Backup & Private Storage</h2>
            <p className="text-sm text-[#A6ABB2]">Storage mode: <strong className="text-white">{overview?.storage.mode || 'Private Vault'}</strong> · {overview?.storage.fileCount ?? 0} file(s) ({Math.round(((overview?.storage.totalBytes ?? 0) / 1024))} KB).</p>
            <button
              onClick={async () => {
                await downloadAuthenticatedBlob('/api/admin/backup', `sota325-backup-${Date.now()}.json`);
                toast('Database JSON backup downloaded (password hashes & reset codes stripped).');
              }}
              className="btn-sota-primary"
            >
              <Download className="w-4 h-4 mr-2" />
              Export Turso Database Backup (JSON)
            </button>
            <p className="text-xs text-[#A6ABB2]">Keep regular off-site copies of both this database export and your Cloudflare R2 bucket objects. Test restoration on a staging database before relying on backups.</p>
          </div>
        )}
      </main>
    </div>
  );
};
