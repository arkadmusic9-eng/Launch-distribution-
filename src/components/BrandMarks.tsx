import React from 'react';
import type { BrandLogosConfig } from '../types';

export const BrandLogoPair: React.FC<{
  logos?: BrandLogosConfig;
  compact?: boolean;
}> = ({ logos, compact = false }) => {
  const sizeClass = compact ? 'h-8' : 'h-10';
  return (
    <div className="flex items-center gap-3 shrink-0 whitespace-nowrap" aria-label="ARKAD and SOTA 325">
      {/* ARKAD Wolf Logo Slot (replaceable in Admin; zero attribution text beside it) */}
      {logos?.arkadLogoUrl ? (
        <img
          src={logos.arkadLogoUrl}
          alt="ARKAD"
          referrerPolicy="no-referrer"
          className={`${sizeClass} w-auto object-contain`}
        />
      ) : (
        <div
          className={`${sizeClass} w-8 flex items-center justify-center border border-[#3C4046] bg-[#181A1C]`}
          title="ARKAD logo placeholder — replaceable in Admin Settings"
        >
          <svg viewBox="0 0 32 32" className="w-5 h-5" fill="none" aria-hidden="true">
            <path d="M5 6L11 12L16 9L21 12L27 6L25 20L16 27L7 20L5 6Z" stroke="#FFFFFF" strokeWidth="1.75" strokeLinejoin="miter" />
            <path d="M12 16L14 17.5M20 16L18 17.5" stroke="#D7192A" strokeWidth="1.75" />
          </svg>
        </div>
      )}

      <span className="h-5 w-px bg-[#3C4046]" aria-hidden="true" />

      {/* SOTA 325 Official Logo Slot (replaceable in Admin) */}
      {logos?.sotaLogoUrl ? (
        <img
          src={logos.sotaLogoUrl}
          alt="SOTA 325"
          referrerPolicy="no-referrer"
          className={`${sizeClass} w-auto object-contain`}
        />
      ) : (
        <span className="font-display font-bold tracking-tight text-white text-2xl leading-none flex items-baseline gap-1">
          <span>SOTA</span>
          <span className="text-[#D7192A]">325</span>
        </span>
      )}
    </div>
  );
};

export const VerifiedTick: React.FC<{ comment?: string }> = ({ comment }) => (
  <span
    className="inline-flex items-center shrink-0 align-middle"
    title={comment || 'Verified SOTA 325 Creator'}
    aria-label="Verified Creator"
  >
    <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="10" fill="#1D9BF0" />
      <path d="M8.5 12.2L10.8 14.5L15.8 9.5" stroke="#FFFFFF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  </span>
);

export const EditorialImage: React.FC<{
  src?: string;
  alt: string;
  className?: string;
  fallbackTitle?: string;
}> = ({ src, alt, className = 'w-full h-full object-cover', fallbackTitle }) => {
  const [failed, setFailed] = React.useState(false);

  if (!src || failed) {
    return (
      <div className="w-full h-full bg-gradient-to-br from-[#2B2E32] to-[#181A1C] flex flex-col items-center justify-center p-6 text-center">
        <span className="font-display font-bold text-2xl text-white tracking-tight">
          SOTA <span className="text-[#D7192A]">325</span>
        </span>
        {fallbackTitle && <span className="mt-2 text-sm text-[#A6ABB2]">{fallbackTitle}</span>}
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
};
