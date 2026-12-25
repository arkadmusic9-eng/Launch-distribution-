/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest, getSessionToken, setSessionToken } from './lib/api';
import { PublicSite } from './components/PublicSite';
import { AuthModal } from './components/AuthModal';
import { ArtistDashboard } from './components/ArtistDashboard';
import { AdminDashboard } from './components/AdminDashboard';
import { PWAInstallPromptBanner, OfflineIndicator } from './components/PWAInstall';
import type { NotificationItem, PublicBootstrap, User } from './types';

const INACTIVITY_LOGOUT_MS = 30 * 60 * 1000; // 30 minutes

export default function App() {
  const [bootstrap, setBootstrap] = useState<PublicBootstrap | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [view, setView] = useState<'public' | 'dashboard'>('public');
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authInitialMode, setAuthInitialMode] = useState<'login' | 'register'>('login');
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [inactivityNotice, setInactivityNotice] = useState('');
  const inactivityTimer = useRef<number | null>(null);

  const loadBootstrap = useCallback(async () => {
    try {
      const data = await apiRequest<PublicBootstrap>('/api/public/bootstrap');
      setBootstrap(data);
    } catch {
      // keep existing state on transient error
    }
  }, []);

  const loadNotifications = useCallback(async () => {
    if (!getSessionToken()) return;
    try {
      const res = await apiRequest<{ notifications: NotificationItem[]; unreadCount: number }>('/api/notifications');
      setNotifications(res.notifications);
      setUnreadCount(res.unreadCount);
    } catch {
      // ignore if session expired
    }
  }, []);

  useEffect(() => {
    loadBootstrap();
  }, [loadBootstrap]);

  // Poll notifications every 30 seconds while signed in
  useEffect(() => {
    if (!user) return;
    loadNotifications();
    const id = window.setInterval(loadNotifications, 30000);
    return () => window.clearInterval(id);
  }, [user, loadNotifications]);

  const handleLogout = useCallback(async (reason?: string) => {
    try {
      if (getSessionToken()) await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore logout error
    }
    setSessionToken(null);
    setUser(null);
    setNotifications([]);
    setUnreadCount(0);
    setView('public');
    if (reason) setInactivityNotice(reason);
  }, []);

  // Client-side 30-minute inactivity auto-logout (paired with server enforcement)
  useEffect(() => {
    if (!user) return;
    const resetTimer = () => {
      if (inactivityTimer.current) window.clearTimeout(inactivityTimer.current);
      inactivityTimer.current = window.setTimeout(() => {
        handleLogout('You were signed out after 30 minutes of inactivity for account security.');
      }, INACTIVITY_LOGOUT_MS);
    };
    resetTimer();
    const events = ['mousedown', 'keydown', 'scroll', 'touchstart'];
    events.forEach((ev) => window.addEventListener(ev, resetTimer));
    return () => {
      if (inactivityTimer.current) window.clearTimeout(inactivityTimer.current);
      events.forEach((ev) => window.removeEventListener(ev, resetTimer));
    };
  }, [user, handleLogout]);

  const openAuth = (mode: 'login' | 'register') => {
    setInactivityNotice('');
    setAuthInitialMode(mode);
    setAuthModalOpen(true);
  };

  const isAdmin = user?.role === 'primary_admin' || user?.role === 'admin';

  return (
    <>
      {inactivityNotice && (
        <div className="bg-[#D7192A] text-white text-sm font-medium px-5 py-3 text-center">
          {inactivityNotice}
        </div>
      )}

      {view === 'dashboard' && user && bootstrap ? (
        isAdmin ? (
          <AdminDashboard
            user={user}
            notifications={notifications}
            unreadCount={unreadCount}
            onRefreshBootstrap={loadBootstrap}
            onBackToSite={() => setView('public')}
            onLogout={() => handleLogout()}
          />
        ) : (
          <ArtistDashboard
            user={user}
            settings={bootstrap.settings}
            notifications={notifications}
            unreadCount={unreadCount}
            onRefreshNotifications={loadNotifications}
            onUserUpdated={setUser}
            onBackToSite={() => setView('public')}
            onLogout={() => handleLogout()}
          />
        )
      ) : (
        <PublicSite
          data={bootstrap}
          user={user}
          onOpenAuth={openAuth}
          onEnterDashboard={() => setView('dashboard')}
        />
      )}

      <AuthModal
        open={authModalOpen}
        initialMode={authInitialMode}
        helpDesk={bootstrap?.settings.helpDesk}
        onClose={() => setAuthModalOpen(false)}
        onAuthenticated={(authedUser) => {
          setUser(authedUser);
          setView('dashboard');
          loadBootstrap();
        }}
      />

      <PWAInstallPromptBanner />
      <OfflineIndicator />
    </>
  );
}
