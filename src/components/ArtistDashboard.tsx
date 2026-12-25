import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  LayoutDashboard, Compass, User as UserIcon, Music, PlusCircle, Palette,
  Sparkles, Wallet, TrendingUp, CreditCard, MessageSquare, Bell, HelpCircle,
  LogOut, Home, Upload, Copy, Check, Trash2, Download, Users, Menu, X, Send,
} from 'lucide-react';
import { apiRequest, uploadFileResumable } from '../lib/api';
import { VerifiedTick } from './BrandMarks';
import { Workflow325Timer, SmokedCompetitionModal } from './WorkflowTimer';
import type { NotificationItem, PlatformSettings, ReleaseItem, TrackItem, User } from '../types';

type ArtistTab =
  | 'overview' | 'journey' | 'profile' | 'new-release' | 'releases'
  | 'artwork' | 'promo-graphics' | 'promo' | 'earnings' | 'payments'
  | 'social' | 'notifications' | 'messages' | 'helpdesk';

const NAV_ITEMS: Array<{ id: ArtistTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'journey', label: 'Your Journey', icon: Compass },
  { id: 'new-release', label: 'Create New Release', icon: PlusCircle },
  { id: 'releases', label: 'My Music', icon: Music },
  { id: 'artwork', label: 'Artwork Services', icon: Palette },
  { id: 'payments', label: 'Payments', icon: CreditCard },
  { id: 'promo', label: 'Promo Wallet', icon: Wallet },
  { id: 'earnings', label: 'Earnings', icon: TrendingUp },
  { id: 'promo-graphics', label: 'Promo Graphics', icon: Sparkles },
  { id: 'social', label: 'Community', icon: Users },
  { id: 'messages', label: 'Messages', icon: MessageSquare },
  { id: 'notifications', label: 'Notifications', icon: Bell },
  { id: 'profile', label: 'My Profile', icon: UserIcon },
  { id: 'helpdesk', label: 'Help Desk', icon: HelpCircle },
];

export const ArtistDashboard: React.FC<{
  user: User;
  settings: PlatformSettings;
  notifications: NotificationItem[];
  unreadCount: number;
  onRefreshNotifications: () => void;
  onUserUpdated: (user: User) => void;
  onBackToSite: () => void;
  onLogout: () => void;
}> = ({
  user,
  settings,
  notifications,
  unreadCount,
  onRefreshNotifications,
  onUserUpdated,
  onBackToSite,
  onLogout,
}) => {
  const [tab, setTab] = useState<ArtistTab>('overview');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [releases, setReleases] = useState<ReleaseItem[]>([]);
  const [journey, setJourney] = useState<{
    percent: number;
    completedCount: number;
    totalCount: number;
    currentStep?: { title: string; status: string; owner: string; detail: string };
    steps: Array<{ key: string; title: string; status: string; owner: string; detail: string }>;
  } | null>(null);
  const [feedback, setFeedback] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // Persistent 325 session timer (survives switching dashboard tabs)
  const [timerSeconds, setTimerSeconds] = useState(0);
  const [timerActive, setTimerActive] = useState(false);
  const [modalKind, setModalKind] = useState<'music' | 'artwork' | null>(null);
  const [submittedElapsed, setSubmittedElapsed] = useState(0);

  useEffect(() => {
    if (!timerActive) return;
    const id = window.setInterval(() => setTimerSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(id);
  }, [timerActive]);

  const loadCore = useCallback(async () => {
    try {
      const [relRes, jRes] = await Promise.all([
        apiRequest<{ releases: ReleaseItem[] }>('/api/releases/mine'),
        apiRequest<typeof journey>('/api/journey'),
      ]);
      setReleases(relRes.releases);
      setJourney(jRes);
    } catch {
      // handled silently on background refresh
    }
  }, []);

  useEffect(() => {
    loadCore();
  }, [loadCore]);

  const notify = (msg: string, isError = false) => {
    if (isError) {
      setErrorMsg(msg);
      setFeedback('');
    } else {
      setFeedback(msg);
      setErrorMsg('');
    }
    window.setTimeout(() => {
      setFeedback('');
      setErrorMsg('');
    }, 5000);
  };

  // Profile state
  const [profileForm, setProfileForm] = useState({
    fullName: user.full_name,
    stageName: user.stage_name,
    phone: user.phone,
    bio: user.bio,
    city: user.city,
    country: user.country,
    genre: user.genre,
    birthday: user.birthday,
  });

  // New release draft state
  const [draftId, setDraftId] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');
  const [releaseTitle, setReleaseTitle] = useState('');
  const [releaseType, setReleaseType] = useState<'Single' | 'EP' | 'Album'>('Single');
  const [mainArtist, setMainArtist] = useState(user.stage_name || user.full_name);
  const [featuredArtists, setFeaturedArtists] = useState('');
  const [releaseGenre, setReleaseGenre] = useState(user.genre || '');
  const [releaseLanguage, setReleaseLanguage] = useState('English');
  const [releaseExplicit, setReleaseExplicit] = useState(false);
  const [releaseDate, setReleaseDate] = useState('');
  const [releaseUpc, setReleaseUpc] = useState('');
  const [artworkFileId, setArtworkFileId] = useState('');
  const [artworkPreviewUrl, setArtworkPreviewUrl] = useState('');
  const [artworkProgress, setArtworkProgress] = useState(0);
  const [tracks, setTracks] = useState<TrackItem[]>([{ title: '', songwriters: '', producers: '', isrc: '', explicit: false }]);
  const [trackUploadProgress, setTrackUploadProgress] = useState<Record<number, number>>({});
  const autosaveTimeout = useRef<number | null>(null);

  const calcPrice = () => {
    const p = settings.pricing;
    if (releaseType === 'Single' || tracks.length === 1) return p.singlePriceZmw;
    if (tracks.length <= p.epBaseTracks) return p.epBasePriceZmw;
    return p.epBasePriceZmw + (tracks.length - p.epBaseTracks) * p.additionalTrackPriceZmw;
  };

  const persistDraft = useCallback(async (forceCreate = false): Promise<string | null> => {
    if (!releaseTitle.trim() && !forceCreate) return draftId;
    setSaveState('saving');
    try {
      const payload = {
        title: releaseTitle.trim() || 'Untitled Draft',
        releaseType,
        mainArtist,
        featuredArtists,
        genre: releaseGenre,
        language: releaseLanguage,
        explicit: releaseExplicit,
        releaseDate,
        upc: releaseUpc,
        artworkFileId,
        artworkPreviewUrl,
        timerElapsedSeconds: timerSeconds,
        tracks,
      };
      if (!draftId) {
        const res = await apiRequest<{ release: ReleaseItem }>('/api/releases', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setDraftId(res.release.id);
        setSaveState('saved');
        loadCore();
        return res.release.id;
      } else {
        await apiRequest(`/api/releases/${draftId}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        setSaveState('saved');
        loadCore();
        return draftId;
      }
    } catch {
      setSaveState('failed');
      return draftId;
    }
  }, [draftId, releaseTitle, releaseType, mainArtist, featuredArtists, releaseGenre, releaseLanguage, releaseExplicit, releaseDate, releaseUpc, artworkFileId, artworkPreviewUrl, timerSeconds, tracks, loadCore]);

  useEffect(() => {
    if (tab !== 'new-release' || !releaseTitle.trim()) return;
    if (autosaveTimeout.current) window.clearTimeout(autosaveTimeout.current);
    autosaveTimeout.current = window.setTimeout(() => {
      persistDraft(false);
    }, 1400);
    return () => {
      if (autosaveTimeout.current) window.clearTimeout(autosaveTimeout.current);
    };
  }, [tab, releaseTitle, releaseType, releaseGenre, releaseDate, tracks, artworkFileId, persistDraft]);

  const handleResumeDraft = (r: ReleaseItem) => {
    setDraftId(r.id);
    setReleaseTitle(r.title);
    setReleaseType(r.release_type);
    setMainArtist(r.main_artist);
    setFeaturedArtists(r.featured_artists || '');
    setReleaseGenre(r.genre || '');
    setReleaseLanguage(r.language || 'English');
    setReleaseExplicit(r.explicit);
    setReleaseDate(r.release_date || '');
    setReleaseUpc(r.upc || '');
    setArtworkFileId(r.artwork_file_id || '');
    setArtworkPreviewUrl(r.artwork_preview_url || '');
    setTracks(r.tracks?.length ? r.tracks : [{ title: '' }]);
    setTimerSeconds(r.timer_elapsed_seconds || 0);
    setTimerActive(true);
    setTab('new-release');
  };

  const handleSubmitRelease = async () => {
    const id = await persistDraft(true);
    if (!id) {
      notify('Could not save draft before submitting. Please check your connection and retry.', true);
      return;
    }
    try {
      await apiRequest(`/api/releases/${id}/submit`, {
        method: 'POST',
        body: JSON.stringify({ timerElapsedSeconds: timerSeconds }),
      });
      setSubmittedElapsed(timerSeconds);
      setTimerActive(false);
      setModalKind('music');
      setDraftId(null);
      setReleaseTitle('');
      setTracks([{ title: '', songwriters: '', producers: '', isrc: '', explicit: false }]);
      setArtworkFileId('');
      setArtworkPreviewUrl('');
      await loadCore();
      onRefreshNotifications();
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Submission failed — your draft has been preserved.', true);
    }
  };

  // Payments state
  const [payments, setPayments] = useState<Array<Record<string, unknown>>>([]);
  const [payForm, setPayForm] = useState({ releaseId: '', promoCode: '', paymentReference: '', proofFileId: '' });
  const [proofProgress, setProofProgress] = useState(0);

  // Artwork services state
  const [artworkRequests, setArtworkRequests] = useState<Array<Record<string, unknown>>>([]);
  const [artForm, setArtForm] = useState({ releaseTitle: '', packageTier: 'Basic', artistNames: user.stage_name || user.full_name, instructions: '', referencesText: '' });

  // Promo wallet & earnings
  const [promoData, setPromoData] = useState<{ promoCode: string; rules: { buyerDiscountPercent: number; referrerCommissionPercent: number; maxUsesPerBuyerPerCode: number }; summary: { referralCount: number; salesTotalZmw: number; earnedCommissionZmw: number; pendingCommissionZmw: number; availableBalanceZmw: number }; transactions: Array<Record<string, unknown>> } | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [earningsData, setEarningsData] = useState<{ buckets: Record<string, number>; totalStreams: number; totalListeners: number; availableZmw: number; thresholdZmw: number; config: { withdrawalThresholdUsd: number; exchangeRateUsdZmw: number }; records: Array<Record<string, unknown>>; withdrawals: Array<Record<string, unknown>> } | null>(null);
  const [withdrawForm, setWithdrawForm] = useState({ source: 'EARNINGS', amountZmw: '', payoutDetails: '' });

  // Social, Verification, Messages, Tickets, Templates
  const [socialPosts, setSocialPosts] = useState<Array<Record<string, unknown>>>([]);
  const [newPost, setNewPost] = useState('');
  const [commentInputs, setCommentInputs] = useState<Record<string, string>>({});
  const [verApps, setVerApps] = useState<Array<Record<string, unknown>>>([]);
  const [verBio, setVerBio] = useState('');
  const [messages, setMessages] = useState<Array<Record<string, unknown>>>([]);
  const [msgForm, setMsgForm] = useState({ subject: '', body: '' });
  const [tickets, setTickets] = useState<Array<Record<string, unknown>>>([]);
  const [ticketForm, setTicketForm] = useState({ category: 'Distribution', subject: '', description: '' });
  const [promoTemplates, setPromoTemplates] = useState<Array<Record<string, unknown>>>([]);
  const [selectedTpl, setSelectedTpl] = useState<Record<string, unknown> | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (tab === 'payments') apiRequest<{ payments: Array<Record<string, unknown>> }>('/api/payments/mine').then((r) => setPayments(r.payments)).catch(() => {});
    if (tab === 'artwork') apiRequest<{ requests: Array<Record<string, unknown>> }>('/api/artwork/mine').then((r) => setArtworkRequests(r.requests)).catch(() => {});
    if (tab === 'promo') apiRequest<typeof promoData>('/api/promo/wallet').then((r) => setPromoData(r)).catch(() => {});
    if (tab === 'earnings') apiRequest<typeof earningsData>('/api/earnings/mine').then((r) => setEarningsData(r)).catch(() => {});
    if (tab === 'social') apiRequest<{ posts: Array<Record<string, unknown>> }>('/api/social/feed').then((r) => setSocialPosts(r.posts)).catch(() => {});
    if (tab === 'profile') apiRequest<{ applications: Array<Record<string, unknown>> }>('/api/verification/mine').then((r) => setVerApps(r.applications)).catch(() => {});
    if (tab === 'messages') apiRequest<{ messages: Array<Record<string, unknown>> }>('/api/messages').then((r) => setMessages(r.messages)).catch(() => {});
    if (tab === 'helpdesk') apiRequest<{ tickets: Array<Record<string, unknown>> }>('/api/tickets/mine').then((r) => setTickets(r.tickets)).catch(() => {});
    if (tab === 'promo-graphics') {
      apiRequest<{ templates: Array<Record<string, unknown>> }>('/api/promo-templates').then((r) => {
        setPromoTemplates(r.templates);
        if (r.templates.length > 0 && !selectedTpl) setSelectedTpl(r.templates[0]);
      }).catch(() => {});
    }
  }, [tab, selectedTpl]);

  // Draw personalized downloadable promotional graphic on canvas
  useEffect(() => {
    if (tab !== 'promo-graphics' || !selectedTpl || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const bgStyle = String(selectedTpl.bg_style || 'charcoal');
    const bg = bgStyle === 'crimson' ? '#D7192A' : bgStyle === 'white' ? '#FFFFFF' : '#222427';
    const fg = bgStyle === 'white' ? '#222427' : '#FFFFFF';
    const accent = bgStyle === 'crimson' ? '#FFFFFF' : '#D7192A';

    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 1080, 1080);

    // Architectural framing lines
    ctx.strokeStyle = bgStyle === 'white' ? '#D0D2D6' : 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 4;
    ctx.strokeRect(64, 64, 952, 952);

    ctx.fillStyle = accent;
    ctx.fillRect(64, 64, 240, 18);

    ctx.fillStyle = fg;
    ctx.font = '700 44px "Barlow Condensed", sans-serif';
    ctx.fillText('SOTA 325', 110, 155);

    ctx.font = '700 104px "Barlow Condensed", sans-serif';
    const headline = String(selectedTpl.headline || 'SOTA 325');
    ctx.fillText(headline.slice(0, 22), 110, 470);

    ctx.fillStyle = accent;
    ctx.fillRect(110, 510, 140, 8);

    ctx.fillStyle = fg;
    ctx.font = '600 56px "Manrope", sans-serif';
    ctx.fillText(user.stage_name || user.full_name, 110, 620);

    ctx.fillStyle = bgStyle === 'white' ? '#5A5E66' : 'rgba(255,255,255,0.82)';
    ctx.font = '400 32px "Manrope", sans-serif';
    ctx.fillText(String(selectedTpl.subline || '3 minutes 25 seconds ichalo chonse.'), 110, 700);

    ctx.font = '600 24px "Manrope", sans-serif';
    ctx.fillText(`SOTA ID: ${user.sota_id}  ·  GET HEARD. GET PAID.`, 110, 940);
  }, [tab, selectedTpl, user]);

  const downloadPromoCanvas = () => {
    if (!canvasRef.current || !selectedTpl) return;
    const a = document.createElement('a');
    a.href = canvasRef.current.toDataURL('image/png');
    a.download = `sota325-${String(selectedTpl.title || 'promo').toLowerCase().replace(/\s+/g, '-')}.png`;
    a.click();
  };

  return (
    <div className="min-h-screen bg-[#181A1C] text-white flex flex-col lg:flex-row">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col lg:w-64 lg:shrink-0 bg-[#222427] border-r border-[#3C4046] sticky top-0 h-screen">
        <div className="p-5 border-b border-[#3C4046] flex items-center justify-between">
          <div>
            <p className="font-display font-bold text-2xl leading-none">SOTA <span className="text-[#D7192A]">325</span></p>
            <p className="mt-1 text-xs text-[#A6ABB2] tabular-nums">{user.sota_id}</p>
          </div>
          <button onClick={onBackToSite} title="Public Website" className="text-[#A6ABB2] hover:text-white p-2 cursor-pointer">
            <Home className="w-4 h-4" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto p-3 space-y-0.5">
          {NAV_ITEMS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              onClick={() => {
                setTab(id);
                if (id === 'new-release' && settings.workflowTimer.enabled) setTimerActive(true);
              }}
              className={`w-full flex items-center justify-between px-3 py-2.5 text-sm font-medium transition-colors cursor-pointer ${
                tab === id
                  ? 'bg-[#D7192A] text-white'
                  : 'text-[#A6ABB2] hover:bg-[#2B2E32] hover:text-white'
              }`}
            >
              <span className="flex items-center gap-3 truncate">
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{label}</span>
              </span>
              {id === 'notifications' && unreadCount > 0 && (
                <span className="bg-white text-[#D7192A] text-xs font-bold px-1.5 py-0.5 tabular-nums">{unreadCount}</span>
              )}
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
        <button onClick={() => setDrawerOpen(true)} aria-label="Open menu" className="p-2 text-white cursor-pointer">
          <Menu className="w-5 h-5" />
        </button>
        <span className="font-display font-bold text-xl">SOTA <span className="text-[#D7192A]">325</span></span>
        <button onClick={() => setTab('notifications')} className="relative p-2 text-white cursor-pointer" aria-label="Notifications">
          <Bell className="w-5 h-5" />
          {unreadCount > 0 && (
            <span className="absolute top-1 right-1 min-w-[16px] h-4 px-1 bg-[#D7192A] text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
              {unreadCount}
            </span>
          )}
        </button>
      </header>

      {/* Mobile Drawer */}
      {drawerOpen && (
        <div className="lg:hidden fixed inset-0 z-50 bg-black/75 flex">
          <div className="w-72 max-w-[85%] bg-[#222427] h-full flex flex-col border-r border-[#3C4046]">
            <div className="p-4 border-b border-[#3C4046] flex items-center justify-between">
              <span className="font-display font-bold text-2xl">SOTA <span className="text-[#D7192A]">325</span></span>
              <button onClick={() => setDrawerOpen(false)} className="p-1 text-[#A6ABB2]"><X className="w-5 h-5" /></button>
            </div>
            <nav className="flex-1 overflow-y-auto p-3 space-y-1">
              {NAV_ITEMS.map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  onClick={() => { setTab(id); setDrawerOpen(false); }}
                  className={`w-full flex items-center justify-between px-3 py-3 text-sm font-medium ${tab === id ? 'bg-[#D7192A] text-white' : 'text-[#A6ABB2]'}`}
                >
                  <span className="flex items-center gap-3"><Icon className="w-4 h-4" />{label}</span>
                  {id === 'notifications' && unreadCount > 0 && <span className="text-xs font-bold">{unreadCount}</span>}
                </button>
              ))}
            </nav>
            <div className="p-4 border-t border-[#3C4046] flex items-center justify-between">
              <button onClick={onBackToSite} className="text-sm text-[#A6ABB2]">Website</button>
              <button onClick={onLogout} className="text-sm text-[#D7192A] font-semibold">Sign Out</button>
            </div>
          </div>
          <div className="flex-1" onClick={() => setDrawerOpen(false)} />
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1 p-5 sm:p-8 lg:p-10 max-w-6xl w-full mx-auto">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#3C4046] pb-5 mb-7">
          <div>
            <p className="text-xs text-[#A6ABB2]">{user.role.replace('_', ' ')} · {user.sota_id}</p>
            <h1 className="font-display font-bold text-3xl sm:text-4xl tracking-tight text-white flex items-center gap-2 mt-1">
              <span>{NAV_ITEMS.find((n) => n.id === tab)?.label}</span>
              {user.verified && <VerifiedTick comment={user.verification_comment} />}
            </h1>
          </div>
          <button
            onClick={() => {
              setTab('new-release');
              if (settings.workflowTimer.enabled) setTimerActive(true);
            }}
            className="btn-sota-primary text-sm whitespace-nowrap"
          >
            New Release
          </button>
        </div>

        {feedback && <div className="mb-6 border border-[#3C4046] bg-[#222427] px-4 py-3 text-sm text-white">{feedback}</div>}
        {errorMsg && <div className="mb-6 border border-[#D7192A] bg-[#D7192A]/10 px-4 py-3 text-sm text-white">{errorMsg}</div>}

        {/* OVERVIEW */}
        {tab === 'overview' && (
          <div className="space-y-8">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="bg-[#222427] border border-[#3C4046] p-6">
                <p className="text-sm text-[#A6ABB2]">Your Journey Progress</p>
                <p className="mt-2 font-display font-bold text-5xl text-white tabular-nums">{journey?.percent ?? 0}%</p>
                <p className="mt-2 text-xs text-[#A6ABB2]">{journey?.completedCount ?? 0} of {journey?.totalCount ?? 9} milestones completed</p>
              </div>
              <div className="bg-[#222427] border border-[#3C4046] p-6">
                <p className="text-sm text-[#A6ABB2]">Active Music Projects</p>
                <p className="mt-2 font-display font-bold text-5xl text-white tabular-nums">{releases.length}</p>
                <p className="mt-2 text-xs text-[#A6ABB2]">Includes drafts & assigned catalog</p>
              </div>
              <div className="bg-[#222427] border border-[#3C4046] p-6">
                <p className="text-sm text-[#A6ABB2]">Unread Notifications</p>
                <p className="mt-2 font-display font-bold text-5xl text-[#D7192A] tabular-nums">{unreadCount}</p>
                <p className="mt-2 text-xs text-[#A6ABB2]">Updates refresh every 30 seconds</p>
              </div>
            </div>

            {journey?.currentStep && (
              <div className="bg-[#222427] border border-[#3C4046] p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <p className="text-xs text-[#D7192A] font-semibold">Next Action · Responsible: {journey.currentStep.owner === 'admin' ? 'SOTA 325 Admin' : journey.currentStep.owner === 'artist' ? 'You (Artist)' : 'All Complete'}</p>
                  <h2 className="mt-1 font-display font-bold text-2xl text-white">{journey.currentStep.title}</h2>
                  <p className="mt-1 text-sm text-[#A6ABB2]">{journey.currentStep.detail}</p>
                </div>
                <button onClick={() => setTab('journey')} className="btn-sota-secondary whitespace-nowrap">View Your Journey</button>
              </div>
            )}
          </div>
        )}

        {/* YOUR JOURNEY */}
        {tab === 'journey' && journey && (
          <div className="space-y-6">
            <div className="bg-[#222427] border border-[#3C4046] p-6">
              <div className="flex items-baseline justify-between mb-3">
                <span className="text-sm text-[#A6ABB2]">Overall Completion (Calculated from real records)</span>
                <span className="font-display font-bold text-4xl text-white tabular-nums">{journey.percent}%</span>
              </div>
              <div className="h-2 bg-[#181A1C] w-full overflow-hidden">
                <div className="h-full bg-[#D7192A] transition-transform duration-300 origin-left" style={{ transform: `scaleX(${journey.percent / 100})` }} />
              </div>
            </div>

            <div className="divide-y divide-[#3C4046] border border-[#3C4046] bg-[#222427]">
              {journey.steps.map((s, i) => (
                <div key={s.key} className="p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <p className="text-xs text-[#A6ABB2] tabular-nums">0{i + 1}. {s.owner === 'admin' ? 'Waiting on Admin' : s.owner === 'artist' ? 'Artist Action' : 'Milestone Reached'}</p>
                    <h3 className="text-lg font-semibold text-white">{s.title}</h3>
                    <p className="text-sm text-[#A6ABB2] mt-0.5">{s.detail}</p>
                  </div>
                  <span className={`text-sm font-semibold whitespace-nowrap ${s.status === 'Completed' || s.status === 'Successful' ? 'text-white' : s.status === 'Action Required' || s.status === 'Awaiting Payment' ? 'text-[#D7192A]' : 'text-[#A6ABB2]'}`}>
                    {s.status}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* CREATE NEW RELEASE */}
        {tab === 'new-release' && (
          <div className="space-y-6">
            {settings.workflowTimer.enabled && (
              <Workflow325Timer seconds={timerSeconds} milestoneSeconds={settings.workflowTimer.milestoneSeconds} />
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
              <span className="text-[#A6ABB2]">
                Draft status: <strong className="text-white">Unpaid Draft</strong>
                {saveState === 'saving' && ' · Saving...'}
                {saveState === 'saved' && ' · Saved'}
                {saveState === 'failed' && ' · Save Failed (click Save Draft to retry)'}
              </span>
              <span className="font-display font-bold text-2xl text-white tabular-nums">Quoted: K{calcPrice()}</span>
            </div>

            <div className="bg-[#222427] border border-[#3C4046] p-6 space-y-5">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div>
                  <label className="block text-sm text-[#A6ABB2] mb-1.5">Release Title *</label>
                  <input value={releaseTitle} onChange={(e) => setReleaseTitle(e.target.value)} className="sota-input" placeholder="e.g. Midnight in Lusaka" />
                </div>
                <div>
                  <label className="block text-sm text-[#A6ABB2] mb-1.5">Release Type</label>
                  <select value={releaseType} onChange={(e) => {
                    const next = e.target.value as 'Single' | 'EP' | 'Album';
                    setReleaseType(next);
                    if (next === 'Single') setTracks([tracks[0] || { title: '' }]);
                  }} className="sota-input">
                    <option value="Single">Single (1 track — K{settings.pricing.singlePriceZmw})</option>
                    <option value="EP">EP (First 2 tracks K{settings.pricing.epBasePriceZmw}, +K{settings.pricing.additionalTrackPriceZmw}/extra)</option>
                    <option value="Album">Album (First 2 tracks K{settings.pricing.epBasePriceZmw}, +K{settings.pricing.additionalTrackPriceZmw}/extra)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-sm text-[#A6ABB2] mb-1.5">Release Date *</label>
                  <input type="date" value={releaseDate} onChange={(e) => setReleaseDate(e.target.value)} className="sota-input" />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                <div>
                  <label className="block text-sm text-[#A6ABB2] mb-1.5">Main Artist</label>
                  <input value={mainArtist} onChange={(e) => setMainArtist(e.target.value)} className="sota-input" />
                </div>
                <div>
                  <label className="block text-sm text-[#A6ABB2] mb-1.5">Featured Artists</label>
                  <input value={featuredArtists} onChange={(e) => setFeaturedArtists(e.target.value)} className="sota-input" placeholder="Optional" />
                </div>
                <div>
                  <label className="block text-sm text-[#A6ABB2] mb-1.5">Genre *</label>
                  <input value={releaseGenre} onChange={(e) => setReleaseGenre(e.target.value)} className="sota-input" placeholder="Afrobeats, Zed Hip-Hop..." />
                </div>
                <div>
                  <label className="block text-sm text-[#A6ABB2] mb-1.5">Language</label>
                  <input value={releaseLanguage} onChange={(e) => setReleaseLanguage(e.target.value)} className="sota-input" />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-center">
                <div>
                  <label className="block text-sm text-[#A6ABB2] mb-1.5">UPC (if already assigned)</label>
                  <input value={releaseUpc} onChange={(e) => setReleaseUpc(e.target.value)} className="sota-input" placeholder="Optional" />
                </div>
                <label className="flex items-center gap-3 text-sm text-white pt-5 cursor-pointer">
                  <input type="checkbox" checked={releaseExplicit} onChange={(e) => setReleaseExplicit(e.target.checked)} className="w-4 h-4 accent-[#D7192A]" />
                  <span>Contains explicit lyrics</span>
                </label>
              </div>

              {/* Cover Artwork Upload */}
              <div className="border-t border-[#3C4046] pt-5 flex flex-col sm:flex-row sm:items-center gap-5">
                <div className="w-28 h-28 bg-[#181A1C] border border-[#3C4046] shrink-0 overflow-hidden flex items-center justify-center">
                  {artworkPreviewUrl ? (
                    <img src={artworkPreviewUrl} alt="Cover preview" className="w-full h-full object-cover" />
                  ) : (
                    <span className="text-xs text-[#A6ABB2] text-center px-2">JPG / PNG Artwork</span>
                  )}
                </div>
                <div className="flex-1">
                  <p className="text-sm font-semibold text-white">Cover Artwork (Private Vault Upload)</p>
                  <p className="text-xs text-[#A6ABB2] mt-1">Resumable chunked upload with integrity check and duplicate detection.</p>
                  <label className="btn-sota-secondary mt-3 text-sm cursor-pointer">
                    <Upload className="w-4 h-4 mr-2" />
                    {artworkProgress > 0 && artworkProgress < 100 ? `Uploading ${artworkProgress}%` : 'Upload Artwork'}
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      className="hidden"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        try {
                          const ensuredId = await persistDraft(true);
                          const res = await uploadFileResumable({
                            file,
                            category: 'artwork',
                            releaseId: ensuredId || '',
                            onProgress: setArtworkProgress,
                          });
                          setArtworkFileId(res.fileId);
                          setArtworkPreviewUrl(res.previewUrl);
                          notify(res.duplicateWarning ? `Uploaded. Note: ${res.duplicateWarning}` : 'Cover artwork uploaded securely.');
                        } catch (err) {
                          notify(err instanceof Error ? err.message : 'Artwork upload failed.', true);
                        }
                      }}
                    />
                  </label>
                </div>
              </div>
            </div>

            {/* Tracklist & Audio Master Uploads */}
            <div className="bg-[#222427] border border-[#3C4046] p-6 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-display font-bold text-2xl">Tracklist ({tracks.length})</h2>
                {releaseType !== 'Single' && (
                  <button
                    type="button"
                    onClick={() => setTracks([...tracks, { title: '', songwriters: '', producers: '', isrc: '', explicit: false }])}
                    className="btn-sota-secondary text-sm min-h-[42px] py-2 px-4"
                  >
                    + Add Track
                  </button>
                )}
              </div>

              {tracks.map((trk, idx) => (
                <div key={idx} className="border-t border-[#3C4046] pt-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-semibold text-[#D7192A]">Track {idx + 1}</span>
                    {tracks.length > 1 && (
                      <button type="button" onClick={() => setTracks(tracks.filter((_, i) => i !== idx))} className="text-[#A6ABB2] hover:text-white cursor-pointer">
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <input value={trk.title} onChange={(e) => { const n = [...tracks]; n[idx] = { ...n[idx], title: e.target.value }; setTracks(n); }} className="sota-input" placeholder="Track title" />
                    <input value={trk.songwriters || ''} onChange={(e) => { const n = [...tracks]; n[idx] = { ...n[idx], songwriters: e.target.value }; setTracks(n); }} className="sota-input" placeholder="Songwriters" />
                    <input value={trk.producers || ''} onChange={(e) => { const n = [...tracks]; n[idx] = { ...n[idx], producers: e.target.value }; setTracks(n); }} className="sota-input" placeholder="Producers" />
                  </div>
                  <div className="flex flex-wrap items-center gap-4">
                    <input value={trk.isrc || ''} onChange={(e) => { const n = [...tracks]; n[idx] = { ...n[idx], isrc: e.target.value }; setTracks(n); }} className="sota-input max-w-xs" placeholder="ISRC (optional)" />
                    <label className="btn-sota-secondary text-sm min-h-[44px] py-2 px-4 cursor-pointer">
                      <Upload className="w-4 h-4 mr-2" />
                      {trackUploadProgress[idx] && trackUploadProgress[idx] < 100
                        ? `Uploading ${trackUploadProgress[idx]}%`
                        : trk.audioFilename || trk.audio_filename
                        ? `Master: ${trk.audioFilename || trk.audio_filename}`
                        : 'Upload Audio Master (WAV/FLAC/MP3)'}
                      <input
                        type="file"
                        accept=".wav,.flac,.mp3,.m4a,.aiff,.ogg,audio/*"
                        className="hidden"
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          try {
                            const ensuredId = await persistDraft(true);
                            const res = await uploadFileResumable({
                              file,
                              category: 'audio_master',
                              releaseId: ensuredId || '',
                              onProgress: (p) => setTrackUploadProgress((prev) => ({ ...prev, [idx]: p })),
                            });
                            const n = [...tracks];
                            n[idx] = { ...n[idx], audioFileId: res.fileId, audioFilename: res.originalName, audioSizeBytes: res.sizeBytes };
                            setTracks(n);
                            notify(res.duplicateWarning ? `Uploaded. Warning: ${res.duplicateWarning}` : `Audio master "${res.originalName}" uploaded.`);
                          } catch (err) {
                            notify(err instanceof Error ? err.message : 'Audio upload failed. You may retry safely.', true);
                          }
                        }}
                      />
                    </label>
                  </div>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-4">
              <button type="button" onClick={() => persistDraft(true)} className="btn-sota-secondary">Save Draft</button>
              <button type="button" onClick={handleSubmitRelease} className="btn-sota-primary">Submit Release for Processing</button>
            </div>
          </div>
        )}

        {/* MY MUSIC & EXISTING RELEASES */}
        {tab === 'releases' && (
          <div className="space-y-4">
            {releases.length === 0 ? (
              <div className="bg-[#222427] border border-[#3C4046] p-10 text-center">
                <p className="text-base text-[#A6ABB2]">You do not have any releases yet.</p>
                <button onClick={() => setTab('new-release')} className="btn-sota-primary mt-5">Create Your First Release</button>
              </div>
            ) : (
              releases.map((r) => (
                <div key={r.id} className="bg-[#222427] border border-[#3C4046] p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
                  <div className="flex items-start gap-4">
                    <div className="w-16 h-16 bg-[#181A1C] border border-[#3C4046] shrink-0 overflow-hidden">
                      {r.artwork_preview_url && <img src={r.artwork_preview_url} alt={r.title} className="w-full h-full object-cover" />}
                    </div>
                    <div>
                      <p className="text-xs text-[#A6ABB2]">
                        {r.release_type} · {r.tracks?.length || 0} track(s) · K{r.quoted_price_zmw}
                        {r.is_existing_catalog && ' · Existing Catalog'}
                        {r.already_paid && ' · Already Paid'}
                      </p>
                      <h3 className="text-xl font-semibold text-white mt-0.5">{r.title}</h3>
                      <p className="text-sm text-[#D7192A] mt-1 font-medium">
                        {r.status} · Upload: {r.upload_status} · Payment: {r.payment_status}
                      </p>
                      {r.artist_feedback && <p className="text-sm text-[#E2E3E6] mt-2">Admin feedback: {r.artist_feedback}</p>}
                    </div>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    {r.status === 'Unpaid Draft' && (
                      <button onClick={() => handleResumeDraft(r)} className="btn-sota-secondary text-sm min-h-[42px] py-2 px-4">Edit Draft</button>
                    )}
                    {r.payment_status !== 'Confirmed' && !r.already_paid && (
                      <button onClick={() => { setPayForm({ ...payForm, releaseId: r.id }); setTab('payments'); }} className="btn-sota-primary text-sm min-h-[42px] py-2 px-4">Pay K{r.quoted_price_zmw}</button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        )}

        {/* PAYMENTS */}
        {tab === 'payments' && (
          <div className="space-y-8">
            <div className="bg-[#222427] border border-[#3C4046] p-6">
              <p className="text-sm font-semibold text-[#D7192A]">Manual Payment Instructions</p>
              <p className="mt-2 text-2xl font-display font-bold text-white">
                {settings.paymentInstructions.method}: {settings.paymentInstructions.accountNumber} — {settings.paymentInstructions.accountName}
              </p>
              <p className="mt-2 text-sm text-[#A6ABB2]">{settings.paymentInstructions.notes || 'Upload proof after transfer. Administration manually verifies all payments.'}</p>
            </div>

            <form
              className="bg-[#222427] border border-[#3C4046] p-6 space-y-4"
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  await apiRequest('/api/payments', { method: 'POST', body: JSON.stringify(payForm) });
                  setPayForm({ releaseId: '', promoCode: '', paymentReference: '', proofFileId: '' });
                  const r = await apiRequest<{ payments: Array<Record<string, unknown>> }>('/api/payments/mine');
                  setPayments(r.payments);
                  notify('Payment proof submitted for manual Admin verification.');
                  loadCore();
                } catch (err) {
                  notify(err instanceof Error ? err.message : 'Payment submission failed.', true);
                }
              }}
            >
              <h2 className="font-display font-bold text-2xl">Submit Payment Proof</h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <select value={payForm.releaseId} onChange={(e) => setPayForm({ ...payForm, releaseId: e.target.value })} className="sota-input">
                  <option value="">Select Release...</option>
                  {releases.map((r) => (
                    <option key={r.id} value={r.id}>{r.title} (K{r.quoted_price_zmw})</option>
                  ))}
                </select>
                <input value={payForm.paymentReference} onChange={(e) => setPayForm({ ...payForm, paymentReference: e.target.value })} className="sota-input" placeholder="Transaction reference / ID" required />
                <input value={payForm.promoCode} onChange={(e) => setPayForm({ ...payForm, promoCode: e.target.value.toUpperCase() })} className="sota-input uppercase" placeholder="Promo code (optional)" />
              </div>
              <div className="flex flex-wrap items-center gap-4">
                <label className="btn-sota-secondary text-sm cursor-pointer">
                  <Upload className="w-4 h-4 mr-2" />
                  {proofProgress > 0 && proofProgress < 100 ? `Uploading ${proofProgress}%` : payForm.proofFileId ? 'Proof Attached' : 'Upload Receipt Screenshot'}
                  <input type="file" accept="image/*,.pdf" className="hidden" onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    const res = await uploadFileResumable({ file: f, category: 'payment_proof', onProgress: setProofProgress });
                    setPayForm({ ...payForm, proofFileId: res.fileId });
                    notify('Receipt uploaded for review.');
                  }} />
                </label>
                <button type="submit" className="btn-sota-primary">Submit for Admin Review</button>
              </div>
              <p className="text-xs text-[#A6ABB2]">Uploading a screenshot does not automatically confirm payment. Only an Administrator confirms payments.</p>
            </form>

            <div className="divide-y divide-[#3C4046] border border-[#3C4046] bg-[#222427]">
              {payments.length === 0 ? <p className="p-6 text-sm text-[#A6ABB2]">No payment history yet.</p> : payments.map((p) => (
                <div key={String(p.id)} className="p-5 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="font-semibold text-white">{String(p.purpose)}</p>
                    <p className="text-xs text-[#A6ABB2]">Ref: {String(p.payment_reference || '—')} · K{Number(p.amount_zmw).toFixed(2)} {Number(p.discount_zmw) > 0 ? `(Saved K${Number(p.discount_zmw).toFixed(2)})` : ''}</p>
                  </div>
                  <span className={`text-sm font-semibold ${p.status === 'Confirmed' ? 'text-white' : p.status === 'Rejected' ? 'text-[#D7192A]' : 'text-[#A6ABB2]'}`}>{String(p.status)}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ARTWORK SERVICES */}
        {tab === 'artwork' && (
          <div className="space-y-8">
            <form
              className="bg-[#222427] border border-[#3C4046] p-6 space-y-4"
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  await apiRequest('/api/artwork', { method: 'POST', body: JSON.stringify({ ...artForm, timerElapsedSeconds: timerSeconds }) });
                  setArtForm({ ...artForm, releaseTitle: '', instructions: '', referencesText: '' });
                  const r = await apiRequest<{ requests: Array<Record<string, unknown>> }>('/api/artwork/mine');
                  setArtworkRequests(r.requests);
                  setSubmittedElapsed(timerSeconds);
                  setModalKind('artwork');
                } catch (err) {
                  notify(err instanceof Error ? err.message : 'Artwork request failed.', true);
                }
              }}
            >
              <h2 className="font-display font-bold text-2xl">Request Cover Artwork</h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <input required value={artForm.releaseTitle} onChange={(e) => setArtForm({ ...artForm, releaseTitle: e.target.value })} className="sota-input" placeholder="Release title" />
                <select value={artForm.packageTier} onChange={(e) => setArtForm({ ...artForm, packageTier: e.target.value })} className="sota-input">
                  <option value="Basic">Basic Package</option>
                  <option value="Premium">Premium Package</option>
                  <option value="Custom">Custom Direction</option>
                </select>
                <input value={artForm.artistNames} onChange={(e) => setArtForm({ ...artForm, artistNames: e.target.value })} className="sota-input" placeholder="Artist names on cover" />
              </div>
              <textarea value={artForm.instructions} onChange={(e) => setArtForm({ ...artForm, instructions: e.target.value })} className="sota-input min-h-[96px]" placeholder="Visual direction, mood, colours, typography preferences..." />
              <button type="submit" className="btn-sota-primary">Submit Artwork Request</button>
            </form>

            <div className="space-y-4">
              {artworkRequests.map((req) => (
                <div key={String(req.id)} className="bg-[#222427] border border-[#3C4046] p-6">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xl font-semibold">{String(req.release_title)}</h3>
                    <span className="text-sm font-semibold text-[#D7192A]">{String(req.status)}</span>
                  </div>
                  <p className="text-xs text-[#A6ABB2] mt-1">{String(req.package_tier)} · {String(req.artist_names)}</p>
                  {Array.isArray(req.versions) && req.versions.length > 0 && (
                    <div className="mt-4 flex flex-wrap gap-3">
                      {(req.versions as Array<Record<string, unknown>>).map((v) => (
                        <div key={String(v.version)} className="bg-[#181A1C] border border-[#3C4046] p-3 text-xs space-y-2">
                          <p>Version {String(v.version)}: {String(v.note)}</p>
                          <button
                            onClick={async () => {
                              await apiRequest(`/api/artwork/${String(req.id)}/approve`, { method: 'POST', body: JSON.stringify({ version: v.version }) });
                              notify(`Version ${String(v.version)} explicitly approved.`);
                              const r = await apiRequest<{ requests: Array<Record<string, unknown>> }>('/api/artwork/mine');
                              setArtworkRequests(r.requests);
                            }}
                            className="btn-sota-primary text-xs min-h-[38px] py-1 px-3"
                          >
                            Approve Version {String(v.version)}
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}

        {/* PROMO WALLET */}
        {tab === 'promo' && promoData && (
          <div className="space-y-6">
            <div className="bg-[#222427] border border-[#3C4046] p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <p className="text-sm text-[#A6ABB2]">Your Personal Promo Code ({promoData.rules.buyerDiscountPercent}% buyer discount · {promoData.rules.referrerCommissionPercent}% commission)</p>
                <p className="mt-2 font-display font-bold text-4xl text-white tracking-wider">{promoData.promoCode}</p>
              </div>
              <button
                onClick={() => {
                  navigator.clipboard?.writeText(promoData.promoCode);
                  setCopiedCode(true);
                  window.setTimeout(() => setCopiedCode(false), 2000);
                }}
                className="btn-sota-primary whitespace-nowrap"
              >
                {copiedCode ? <Check className="w-4 h-4 mr-2" /> : <Copy className="w-4 h-4 mr-2" />}
                {copiedCode ? 'Copied' : 'Copy Code'}
              </button>
            </div>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-[#222427] border border-[#3C4046] p-5"><p className="text-xs text-[#A6ABB2]">Referrals</p><p className="text-3xl font-display font-bold tabular-nums mt-1">{promoData.summary.referralCount}</p></div>
              <div className="bg-[#222427] border border-[#3C4046] p-5"><p className="text-xs text-[#A6ABB2]">Collected Sales</p><p className="text-3xl font-display font-bold tabular-nums mt-1">K{promoData.summary.salesTotalZmw.toFixed(0)}</p></div>
              <div className="bg-[#222427] border border-[#3C4046] p-5"><p className="text-xs text-[#A6ABB2]">Pending Commission</p><p className="text-3xl font-display font-bold tabular-nums mt-1">K{promoData.summary.pendingCommissionZmw.toFixed(2)}</p></div>
              <div className="bg-[#222427] border border-[#3C4046] p-5"><p className="text-xs text-[#A6ABB2]">Available Balance</p><p className="text-3xl font-display font-bold text-[#D7192A] tabular-nums mt-1">K{promoData.summary.availableBalanceZmw.toFixed(2)}</p></div>
            </div>
            <p className="text-xs text-[#A6ABB2]">Commissions become payable only after Administration confirms payment. Self-referrals are blocked automatically.</p>
          </div>
        )}

        {/* EARNINGS */}
        {tab === 'earnings' && earningsData && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {(['PAY TRACK', 'CAREER', 'PROMO'] as const).map((b) => (
                <div key={b} className="bg-[#222427] border border-[#3C4046] p-6">
                  <p className="text-xs text-[#D7192A] font-semibold">{b}</p>
                  <p className="mt-2 font-display font-bold text-4xl tabular-nums">K{(earningsData.buckets[b] || 0).toFixed(2)}</p>
                </div>
              ))}
            </div>
            <div className="bg-[#222427] border border-[#3C4046] p-6 space-y-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="font-display font-bold text-2xl">Request Withdrawal</h2>
                <span className="text-xs text-[#A6ABB2]">Threshold: USD ${earningsData.config.withdrawalThresholdUsd} (K{earningsData.thresholdZmw.toFixed(0)} at K{earningsData.config.exchangeRateUsdZmw}/USD)</span>
              </div>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  try {
                    await apiRequest('/api/withdrawals', { method: 'POST', body: JSON.stringify({ ...withdrawForm, amountZmw: Number(withdrawForm.amountZmw) }) });
                    setWithdrawForm({ source: 'EARNINGS', amountZmw: '', payoutDetails: '' });
                    notify('Withdrawal request submitted for Admin review.');
                  } catch (err) {
                    notify(err instanceof Error ? err.message : 'Withdrawal failed.', true);
                  }
                }}
                className="grid grid-cols-1 md:grid-cols-4 gap-3"
              >
                <select value={withdrawForm.source} onChange={(e) => setWithdrawForm({ ...withdrawForm, source: e.target.value })} className="sota-input">
                  <option value="EARNINGS">Royalties / Earnings</option>
                  <option value="PROMO">Promo Wallet</option>
                </select>
                <input type="number" step="0.01" required value={withdrawForm.amountZmw} onChange={(e) => setWithdrawForm({ ...withdrawForm, amountZmw: e.target.value })} className="sota-input" placeholder="Amount (ZMW)" />
                <input required value={withdrawForm.payoutDetails} onChange={(e) => setWithdrawForm({ ...withdrawForm, payoutDetails: e.target.value })} className="sota-input" placeholder="Airtel Money / Bank details" />
                <button type="submit" className="btn-sota-primary">Request Payout</button>
              </form>
            </div>
          </div>
        )}

        {/* PROMOTIONAL GRAPHICS GENERATOR */}
        {tab === 'promo-graphics' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
            <div className="lg:col-span-5 space-y-3">
              {promoTemplates.map((t) => (
                <button
                  key={String(t.id)}
                  onClick={() => setSelectedTpl(t)}
                  className={`w-full text-left p-4 border transition-colors cursor-pointer ${
                    selectedTpl?.id === t.id ? 'bg-[#D7192A] border-[#D7192A] text-white' : 'bg-[#222427] border-[#3C4046] text-white hover:border-white'
                  }`}
                >
                  <p className="font-semibold">{String(t.title)}</p>
                  <p className="text-xs opacity-80 mt-0.5">{String(t.occasion)}</p>
                </button>
              ))}
            </div>
            <div className="lg:col-span-7 space-y-4">
              <div className="border border-[#3C4046] bg-[#181A1C] p-3">
                <canvas ref={canvasRef} width={1080} height={1080} className="w-full h-auto aspect-square" />
              </div>
              <button onClick={downloadPromoCanvas} className="btn-sota-primary w-full">
                <Download className="w-4 h-4 mr-2" />
                Download Personalised PNG Graphic
              </button>
            </div>
          </div>
        )}

        {/* SOCIAL FEED */}
        {tab === 'social' && (
          <div className="space-y-6">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!newPost.trim()) return;
                await apiRequest('/api/social/posts', { method: 'POST', body: JSON.stringify({ content: newPost }) });
                setNewPost('');
                const r = await apiRequest<{ posts: Array<Record<string, unknown>> }>('/api/social/feed');
                setSocialPosts(r.posts);
              }}
              className="bg-[#222427] border border-[#3C4046] p-5 space-y-3"
            >
              <textarea value={newPost} onChange={(e) => setNewPost(e.target.value)} className="sota-input min-h-[84px]" placeholder="Share a studio update or release announcement..." />
              <button type="submit" className="btn-sota-primary">Post Update</button>
            </form>

            {socialPosts.map((p) => (
              <div key={String(p.id)} className="bg-[#222427] border border-[#3C4046] p-6 space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-white">{String(p.stage_name || p.full_name)}</span>
                    {Boolean(p.verified) && <VerifiedTick comment={String(p.verification_comment || '')} />}
                    <span className="text-xs text-[#A6ABB2]">· {String(p.sota_id)}</span>
                  </div>
                  <button
                    onClick={async () => {
                      await apiRequest(`/api/social/posts/${String(p.id)}/like`, { method: 'POST' });
                      const r = await apiRequest<{ posts: Array<Record<string, unknown>> }>('/api/social/feed');
                      setSocialPosts(r.posts);
                    }}
                    className={`text-sm font-semibold cursor-pointer ${p.likedByMe ? 'text-[#D7192A]' : 'text-[#A6ABB2] hover:text-white'}`}
                  >
                    {p.likedByMe ? 'Liked' : 'Like'} ({Number(p.likesCount || 0)})
                  </button>
                </div>
                <p className="text-base text-[#E2E3E6] whitespace-pre-wrap">{String(p.content)}</p>
                <div className="border-t border-[#3C4046] pt-3 space-y-2">
                  {(p.comments as Array<Record<string, unknown>> || []).map((c) => (
                    <div key={String(c.id)} className="flex items-center justify-between gap-2 text-sm">
                      <p><strong className="text-white">{String(c.stage_name || c.full_name)}:</strong> <span className="text-[#A6ABB2]">{String(c.content)}</span></p>
                      {String(c.author_user_id) === user.id && (
                        <button
                          onClick={async () => {
                            await apiRequest(`/api/social/comments/${String(c.id)}`, { method: 'DELETE' });
                            const r = await apiRequest<{ posts: Array<Record<string, unknown>> }>('/api/social/feed');
                            setSocialPosts(r.posts);
                          }}
                          className="text-xs text-[#A6ABB2] hover:text-[#D7192A] cursor-pointer"
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  ))}
                  <div className="flex gap-2 pt-2">
                    <input
                      value={commentInputs[String(p.id)] || ''}
                      onChange={(e) => setCommentInputs({ ...commentInputs, [String(p.id)]: e.target.value })}
                      className="sota-input min-h-[42px]"
                      placeholder="Write a comment..."
                    />
                    <button
                      onClick={async () => {
                        const text = commentInputs[String(p.id)]?.trim();
                        if (!text) return;
                        await apiRequest(`/api/social/posts/${String(p.id)}/comments`, { method: 'POST', body: JSON.stringify({ content: text }) });
                        setCommentInputs({ ...commentInputs, [String(p.id)]: '' });
                        const r = await apiRequest<{ posts: Array<Record<string, unknown>> }>('/api/social/feed');
                        setSocialPosts(r.posts);
                      }}
                      className="btn-sota-secondary min-h-[42px] px-4"
                    >
                      Reply
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* NOTIFICATIONS */}
        {tab === 'notifications' && (
          <div className="space-y-4">
            <div className="flex justify-end">
              <button
                onClick={async () => {
                  await apiRequest('/api/notifications/read-all', { method: 'POST' });
                  onRefreshNotifications();
                }}
                className="btn-sota-secondary text-sm min-h-[40px] py-1.5 px-4"
              >
                Mark All Read
              </button>
            </div>
            <div className="divide-y divide-[#3C4046] border border-[#3C4046] bg-[#222427]">
              {notifications.length === 0 ? <p className="p-6 text-sm text-[#A6ABB2]">No notifications yet.</p> : notifications.map((n) => (
                <button
                  key={n.id}
                  onClick={async () => {
                    await apiRequest(`/api/notifications/${n.id}/read`, { method: 'POST' });
                    onRefreshNotifications();
                    if (n.link_tab && NAV_ITEMS.some((i) => i.id === n.link_tab)) setTab(n.link_tab as ArtistTab);
                  }}
                  className={`w-full text-left p-5 hover:bg-[#2B2E32] transition-colors cursor-pointer ${n.read ? 'opacity-70' : ''}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-semibold text-white">{n.title}</p>
                    {!n.read && <span className="text-xs font-semibold text-[#D7192A]">New</span>}
                  </div>
                  <p className="text-sm text-[#A6ABB2] mt-1">{n.body}</p>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* MESSAGES */}
        {tab === 'messages' && (
          <div className="space-y-6">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await apiRequest('/api/messages', { method: 'POST', body: JSON.stringify(msgForm) });
                setMsgForm({ subject: '', body: '' });
                const r = await apiRequest<{ messages: Array<Record<string, unknown>> }>('/api/messages');
                setMessages(r.messages);
                notify('Message sent to SOTA 325 Administration.');
              }}
              className="bg-[#222427] border border-[#3C4046] p-6 space-y-3"
            >
              <input value={msgForm.subject} onChange={(e) => setMsgForm({ ...msgForm, subject: e.target.value })} className="sota-input" placeholder="Subject" required />
              <textarea value={msgForm.body} onChange={(e) => setMsgForm({ ...msgForm, body: e.target.value })} className="sota-input min-h-[96px]" placeholder="Write your private message to Admin..." required />
              <button type="submit" className="btn-sota-primary"><Send className="w-4 h-4 mr-2" />Send Message</button>
            </form>
            <div className="divide-y divide-[#3C4046] border border-[#3C4046] bg-[#222427]">
              {messages.map((m) => (
                <div key={String(m.id)} className="p-5">
                  <p className="text-xs text-[#A6ABB2]">{String(m.sender_name)} &rarr; {String(m.recipient_name)}</p>
                  <p className="font-semibold text-white mt-0.5">{String(m.subject)}</p>
                  <p className="text-sm text-[#E2E3E6] mt-1">{String(m.body)}</p>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* MY PROFILE + CREATOR VERIFICATION */}
        {tab === 'profile' && (
          <div className="space-y-8">
            <form
              className="bg-[#222427] border border-[#3C4046] p-6 space-y-4"
              onSubmit={async (e) => {
                e.preventDefault();
                const res = await apiRequest<{ user: User }>('/api/profile', { method: 'PUT', body: JSON.stringify(profileForm) });
                onUserUpdated(res.user);
                loadCore();
                notify('Profile updated.');
              }}
            >
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div><label className="text-sm text-[#A6ABB2] block mb-1">Full Name</label><input value={profileForm.fullName} onChange={(e) => setProfileForm({ ...profileForm, fullName: e.target.value })} className="sota-input" /></div>
                <div><label className="text-sm text-[#A6ABB2] block mb-1">Stage / Artist Name</label><input value={profileForm.stageName} onChange={(e) => setProfileForm({ ...profileForm, stageName: e.target.value })} className="sota-input" /></div>
                <div><label className="text-sm text-[#A6ABB2] block mb-1">City</label><input value={profileForm.city} onChange={(e) => setProfileForm({ ...profileForm, city: e.target.value })} className="sota-input" /></div>
                <div><label className="text-sm text-[#A6ABB2] block mb-1">Genre</label><input value={profileForm.genre} onChange={(e) => setProfileForm({ ...profileForm, genre: e.target.value })} className="sota-input" /></div>
                <div><label className="text-sm text-[#A6ABB2] block mb-1">Phone</label><input value={profileForm.phone} onChange={(e) => setProfileForm({ ...profileForm, phone: e.target.value })} className="sota-input" /></div>
                <div><label className="text-sm text-[#A6ABB2] block mb-1">Birthday (optional for promo greetings)</label><input type="date" value={profileForm.birthday} onChange={(e) => setProfileForm({ ...profileForm, birthday: e.target.value })} className="sota-input" /></div>
              </div>
              <div><label className="text-sm text-[#A6ABB2] block mb-1">Artist Bio</label><textarea value={profileForm.bio} onChange={(e) => setProfileForm({ ...profileForm, bio: e.target.value })} className="sota-input min-h-[100px]" /></div>
              <button type="submit" className="btn-sota-primary">Save Profile</button>
            </form>

            <div className="bg-[#222427] border border-[#3C4046] p-6 space-y-4">
              <div className="flex items-center gap-2">
                <h2 className="font-display font-bold text-2xl">Creator Verification</h2>
                {user.verified && <VerifiedTick comment={user.verification_comment} />}
              </div>
              {user.verified ? (
                <p className="text-sm text-[#E2E3E6]">Your profile carries the verified blue tick. Public comment: &ldquo;{user.verification_comment}&rdquo;</p>
              ) : (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    await apiRequest('/api/verification/apply', { method: 'POST', body: JSON.stringify({ answers: { statement: verBio } }) });
                    setVerBio('');
                    const r = await apiRequest<{ applications: Array<Record<string, unknown>> }>('/api/verification/mine');
                    setVerApps(r.applications);
                    notify('Verification application submitted for Admin review.');
                  }}
                  className="space-y-3"
                >
                  <p className="text-sm text-[#A6ABB2]">Verification is never granted automatically. Explain your artist identity and links for Administration review.</p>
                  <textarea value={verBio} onChange={(e) => setVerBio(e.target.value)} className="sota-input min-h-[84px]" placeholder="Links to official profiles, press, or catalog evidence..." required />
                  <button type="submit" className="btn-sota-secondary">Apply for Verification</button>
                </form>
              )}
              {verApps.length > 0 && (
                <p className="text-xs text-[#A6ABB2]">Latest application status: {String(verApps[0].status)}</p>
              )}
            </div>
          </div>
        )}

        {/* HELP DESK */}
        {tab === 'helpdesk' && (
          <div className="space-y-6">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await apiRequest('/api/tickets', { method: 'POST', body: JSON.stringify(ticketForm) });
                setTicketForm({ category: 'Distribution', subject: '', description: '' });
                const r = await apiRequest<{ tickets: Array<Record<string, unknown>> }>('/api/tickets/mine');
                setTickets(r.tickets);
                notify('Support ticket opened.');
              }}
              className="bg-[#222427] border border-[#3C4046] p-6 space-y-3"
            >
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <select value={ticketForm.category} onChange={(e) => setTicketForm({ ...ticketForm, category: e.target.value })} className="sota-input">
                  <option>Distribution</option><option>Payments</option><option>Artwork</option><option>Account</option><option>General</option>
                </select>
                <input required value={ticketForm.subject} onChange={(e) => setTicketForm({ ...ticketForm, subject: e.target.value })} className="sota-input" placeholder="Ticket subject" />
              </div>
              <textarea required value={ticketForm.description} onChange={(e) => setTicketForm({ ...ticketForm, description: e.target.value })} className="sota-input min-h-[96px]" placeholder="Describe how our team can help..." />
              <button type="submit" className="btn-sota-primary">Open Support Ticket</button>
            </form>
            <div className="divide-y divide-[#3C4046] border border-[#3C4046] bg-[#222427]">
              {tickets.map((t) => (
                <div key={String(t.id)} className="p-5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-semibold text-white">{String(t.subject)}</p>
                    <span className="text-xs font-semibold text-[#D7192A]">{String(t.status)}</span>
                  </div>
                  <p className="text-sm text-[#A6ABB2] mt-1">{String(t.description)}</p>
                </div>
              ))}
            </div>
          </div>
        )}
      </main>

      <SmokedCompetitionModal
        open={modalKind !== null}
        elapsedSeconds={submittedElapsed}
        kind={modalKind || 'music'}
        onClose={() => setModalKind(null)}
      />
    </div>
  );
};
