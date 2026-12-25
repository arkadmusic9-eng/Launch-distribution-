import React, { useEffect, useState } from 'react';
import { Download, WifiOff, X } from 'lucide-react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isIOS, setIsIOS] = useState(false);
  const [isAndroid, setIsAndroid] = useState(false);

  useEffect(() => {
    const isStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    setIsInstalled(isStandalone);

    const ua = window.navigator.userAgent.toLowerCase();
    setIsIOS(/iphone|ipad|ipod/.test(ua));
    setIsAndroid(/android/.test(ua));

    const handleBefore = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    const handleInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', handleBefore);
    window.addEventListener('appinstalled', handleInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', handleBefore);
      window.removeEventListener('appinstalled', handleInstalled);
    };
  }, []);

  const install = async () => {
    if (!deferredPrompt) return false;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setIsInstalled(true);
      setDeferredPrompt(null);
      return true;
    }
    return false;
  };

  return { isInstallable: !!deferredPrompt, isInstalled, isIOS, isAndroid, install };
}

export const PWAInstallPromptBanner: React.FC<{ onClose?: () => void }> = ({ onClose }) => {
  const { isInstallable, isInstalled, isIOS, isAndroid, install } = usePWAInstall();
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem('sota325_pwa_dismissed') === '1';
    } catch {
      return false;
    }
  });
  const [showGuide, setShowGuide] = useState(false);
  const [dwellReady, setDwellReady] = useState(false);

  // Never show arrival popup immediately; respect >= 10s dwell rule
  useEffect(() => {
    const timer = window.setTimeout(() => setDwellReady(true), 12000);
    return () => window.clearTimeout(timer);
  }, []);

  if (isInstalled || dismissed || !dwellReady) return null;

  const dismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem('sota325_pwa_dismissed', '1');
    } catch {
      // ignore storage errors
    }
    onClose?.();
  };

  const handleInstallClick = async () => {
    if (isInstallable) {
      await install();
      dismiss();
    } else {
      setShowGuide(true);
    }
  };

  return (
    <>
      <div className="fixed bottom-4 right-4 z-40 w-[calc(100%-2rem)] max-w-sm bg-[#181A1C] border border-[#3C4046] p-5 text-white">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="font-display font-bold text-xl tracking-tight text-white">
              TAKE SOTA 325 WITH YOU.
            </p>
            <p className="mt-1.5 text-sm text-[#A6ABB2] leading-relaxed">
              Install the SOTA 325 app for a more convenient experience, easier access and supported notifications.
            </p>
          </div>
          <button
            onClick={dismiss}
            aria-label="Dismiss install prompt"
            className="text-[#A6ABB2] hover:text-white p-1 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="mt-4 flex items-center gap-3">
          <button onClick={handleInstallClick} className="btn-sota-primary flex-1 text-sm whitespace-nowrap">
            <Download className="w-4 h-4 mr-2" />
            INSTALL APP
          </button>
          <button onClick={dismiss} className="btn-sota-secondary text-sm whitespace-nowrap">
            NOT NOW
          </button>
        </div>
      </div>

      {showGuide && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="w-full max-w-md bg-[#222427] border border-[#3C4046] p-6 text-white">
            <h3 className="font-display text-2xl font-bold tracking-tight">Install SOTA 325</h3>
            <p className="mt-3 text-base text-[#A6ABB2] leading-relaxed">
              {isIOS
                ? 'On iPhone or iPad, tap the Share icon in Safari, then choose Add to Home Screen.'
                : isAndroid
                ? 'On Android Chrome, tap the browser menu (three dots) in the top right and select Add to Home screen or Install app.'
                : 'Open your browser address bar menu and select Install SOTA 325 to add it to your desktop or home screen.'}
            </p>
            <p className="mt-3 text-sm text-[#A6ABB2]">
              This is an installable Progressive Web App running in standalone mode where supported.
            </p>
            <button onClick={() => setShowGuide(false)} className="btn-sota-primary w-full mt-5">
              Got It
            </button>
          </div>
        </div>
      )}
    </>
  );
};

export const OfflineIndicator: React.FC = () => {
  const [online, setOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
    };
  }, []);

  if (online) return null;
  return (
    <div className="fixed bottom-4 left-4 z-50 flex items-center gap-2 bg-[#D7192A] text-white px-4 py-2.5 text-sm font-semibold">
      <WifiOff className="w-4 h-4" />
      <span>Offline — Showing cached content</span>
    </div>
  );
};
