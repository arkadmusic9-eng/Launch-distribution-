import React from 'react';
import { Timer, CheckCircle2 } from 'lucide-react';

export function formatElapsed(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export const Workflow325Timer: React.FC<{
  seconds: number;
  milestoneSeconds?: number;
  label?: string;
}> = ({ seconds, milestoneSeconds = 205, label = '325 Session Timer' }) => {
  const reached = seconds >= milestoneSeconds;
  const pct = Math.min(100, Math.round((seconds / milestoneSeconds) * 100));

  return (
    <div className="bg-[#181A1C] border border-[#3C4046] px-4 py-3">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-2 text-sm text-[#A6ABB2]">
          <Timer className="w-4 h-4 text-[#D7192A]" />
          <span>{label}</span>
          <span aria-hidden="true">·</span>
          <span>3:25 Milestone</span>
        </div>
        <div className={`text-lg font-bold tabular-nums ${reached ? 'text-[#D7192A]' : 'text-white'}`}>
          {formatElapsed(seconds)}
        </div>
      </div>
      <div className="mt-2 h-1 w-full bg-[#32363B] overflow-hidden">
        <div
          className="h-full bg-[#D7192A] transition-transform duration-300 origin-left"
          style={{ transform: `scaleX(${pct / 100})` }}
        />
      </div>
      <p className="mt-2 text-xs text-[#A6ABB2]">
        {reached
          ? '3:25 brand milestone passed — timer continues recording your actual session time.'
          : 'Optional workflow milestone timer. Releases are reviewed after submission and are not guaranteed live in 3:25.'}
      </p>
    </div>
  );
};

export const SmokedCompetitionModal: React.FC<{
  open: boolean;
  elapsedSeconds: number;
  kind: 'music' | 'artwork';
  onClose: () => void;
}> = ({ open, elapsedSeconds, kind, onClose }) => {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
      <div className="w-full max-w-lg bg-[#222427] border border-[#3C4046] p-8 text-white">
        <div className="flex items-center gap-3 text-[#D7192A]">
          <CheckCircle2 className="w-6 h-6" />
          <span className="text-sm font-semibold">Submission Recorded</span>
        </div>
        <h3 className="mt-3 font-display font-bold text-4xl tracking-tight text-white">
          YOU&apos;VE SMOKED THE COMPETITION!
        </h3>
        <p className="mt-3 text-base text-[#A6ABB2] leading-relaxed">
          {kind === 'music'
            ? 'Your project has been submitted for distribution processing. Administration will review your metadata, audio masters, artwork, and payment before delivery. It is not yet live on streaming platforms.'
            : 'Your request has been submitted to the design team. You will receive notifications when previews are ready for your review.'}
        </p>
        <div className="mt-6 flex items-baseline justify-between border-t border-b border-[#3C4046] py-4">
          <span className="text-sm text-[#A6ABB2]">Actual Elapsed Time</span>
          <span className="font-display font-bold text-3xl text-[#D7192A] tabular-nums">
            {formatElapsed(elapsedSeconds)}
          </span>
        </div>
        <button onClick={onClose} className="btn-sota-primary w-full mt-6">
          Continue to Dashboard
        </button>
      </div>
    </div>
  );
};
