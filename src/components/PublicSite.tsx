import React, { useState } from 'react';
import { ArrowRight, Menu, X, Mail, Phone, Clock, ChevronDown } from 'lucide-react';
import { BrandLogoPair, EditorialImage, VerifiedTick } from './BrandMarks';
import type { PublicBootstrap, User } from '../types';

export const PublicSite: React.FC<{
  data: PublicBootstrap | null;
  user: User | null;
  onOpenAuth: (mode: 'login' | 'register') => void;
  onEnterDashboard: () => void;
}> = ({ data, user, onOpenAuth, onEnterDashboard }) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [calcType, setCalcType] = useState<'Single' | 'EP' | 'Album'>('Single');
  const [calcTracks, setCalcTracks] = useState(1);
  const [openFaq, setOpenFaq] = useState<number | null>(0);

  const pricing = data?.settings.pricing || {
    singlePriceZmw: 200,
    epBaseTracks: 2,
    epBasePriceZmw: 200,
    additionalTrackPriceZmw: 85,
  };

  const computeQuote = () => {
    if (calcType === 'Single' || calcTracks === 1) return pricing.singlePriceZmw;
    if (calcTracks <= pricing.epBaseTracks) return pricing.epBasePriceZmw;
    return pricing.epBasePriceZmw + (calcTracks - pricing.epBaseTracks) * pricing.additionalTrackPriceZmw;
  };

  const featuredArtists = (data?.showcase || []).filter((s) => s.section === 'featured_artist');
  const latestReleases = (data?.showcase || []).filter((s) => s.section === 'latest_release' || s.section === 'out_now');
  const distWork = (data?.showcase || []).filter((s) => s.section === 'distribution_work');
  const inspiration = data?.inspiration || [];
  const activeCreators = data?.creators || [];

  return (
    <div className="min-h-screen bg-[#222427] text-white">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-40 bg-[#222427]/95 backdrop-blur-sm border-b border-[#3C4046]">
        <div className="max-w-[1440px] mx-auto px-5 sm:px-10 h-16 flex items-center justify-between gap-8">
          <a href="#top" className="shrink-0">
            <BrandLogoPair logos={data?.settings.brandLogos} compact />
          </a>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-[#A6ABB2]">
            <a href="#story" className="hover:text-white transition-colors whitespace-nowrap shrink-0">Story</a>
            <a href="#distribution" className="hover:text-white transition-colors whitespace-nowrap shrink-0">Distribution</a>
            <a href="#services" className="hover:text-white transition-colors whitespace-nowrap shrink-0">Services</a>
            <a href="#roster" className="hover:text-white transition-colors whitespace-nowrap shrink-0">Roster</a>
            <a href="#contact" className="hover:text-white transition-colors whitespace-nowrap shrink-0">Help</a>
          </nav>

          <div className="hidden md:flex items-center shrink-0">
            <button
              onClick={() => (user ? onEnterDashboard() : onOpenAuth('login'))}
              className="btn-sota-primary text-sm whitespace-nowrap shrink-0 min-h-[42px] py-2 px-5"
            >
              {user ? 'Open Dashboard' : 'Sign In'}
            </button>
          </div>

          <button
            onClick={() => setMobileMenuOpen((v) => !v)}
            aria-label="Toggle menu"
            className="md:hidden p-2 text-white cursor-pointer"
          >
            {mobileMenuOpen ? <X className="w-6 h-6" /> : <Menu className="w-6 h-6" />}
          </button>
        </div>

        {mobileMenuOpen && (
          <div className="md:hidden bg-[#181A1C] border-b border-[#3C4046] px-5 py-5 space-y-4">
            <div className="flex flex-col space-y-3 text-base font-medium">
              <a href="#story" onClick={() => setMobileMenuOpen(false)} className="text-[#E2E3E6] py-1">Story</a>
              <a href="#distribution" onClick={() => setMobileMenuOpen(false)} className="text-[#E2E3E6] py-1">Distribution</a>
              <a href="#services" onClick={() => setMobileMenuOpen(false)} className="text-[#E2E3E6] py-1">Services</a>
              <a href="#roster" onClick={() => setMobileMenuOpen(false)} className="text-[#E2E3E6] py-1">Roster</a>
              <a href="#contact" onClick={() => setMobileMenuOpen(false)} className="text-[#E2E3E6] py-1">Help & Contact</a>
            </div>
            <button
              onClick={() => {
                setMobileMenuOpen(false);
                if (user) onEnterDashboard();
                else onOpenAuth('register');
              }}
              className="btn-sota-primary w-full"
            >
              {user ? 'Open Dashboard' : 'JOIN SOTA 325'}
            </button>
          </div>
        )}
      </header>

      {/* HERO — Full-Width Editorial Magazine Opener */}
      <section id="top" className="relative w-full min-h-[82vh] flex items-end bg-[#181A1C] overflow-hidden">
        <div className="absolute inset-0">
          <EditorialImage
            src="/src/assets/images/hero_sota_editorial_1798241506522.jpg"
            alt="SOTA 325 artist beside classic dark sports coupe at brutalist architectural courtyard"
            className="w-full h-full object-cover object-center"
          />
          <div className="absolute inset-0 bg-gradient-to-r from-[#181A1C]/95 via-[#181A1C]/70 to-[#181A1C]/20" />
          <div className="absolute inset-0 bg-gradient-to-t from-[#222427] via-transparent to-transparent" />
        </div>

        <div className="relative z-10 max-w-[1440px] mx-auto w-full px-5 sm:px-10 py-16 sm:py-24">
          <div className="max-w-3xl">
            <p className="text-sm font-semibold text-[#D7192A] tracking-wide mb-4">
              GET HEARD. GET PAID.
            </p>
            <h1 className="font-display font-bold text-white leading-[0.95] tracking-tight text-[clamp(2.85rem,6vw,5.25rem)] [text-wrap:balance]">
              3 MINUTES 25 SECONDS ICHALO CHONSE!
            </h1>
            <p className="mt-6 text-base sm:text-lg text-[#E2E3E6] max-w-2xl leading-relaxed">
              ENGINEERED FOR SPEED. BUILT FOR RELIABILITY. DESIGNED FOR PREDICTABILITY.
            </p>
            <div className="mt-9 flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-4">
              <button
                onClick={() => (user ? onEnterDashboard() : onOpenAuth('register'))}
                className="btn-sota-primary whitespace-nowrap"
              >
                JOIN SOTA 325
                <ArrowRight className="w-4 h-4 ml-2" />
              </button>
              <button
                onClick={() => (user ? onEnterDashboard() : onOpenAuth('register'))}
                className="btn-sota-secondary whitespace-nowrap"
              >
                DISTRIBUTE YOUR MUSIC
              </button>
              <a href="#services" className="btn-sota-secondary whitespace-nowrap">
                EXPLORE ARTIST SERVICES
              </a>
            </div>
          </div>
        </div>
      </section>

      {/* THE BRAND STORY — Asymmetric Editorial Spread (Light Surface Contrast) */}
      <section id="story" className="bg-white text-[#222427] py-20 sm:py-28">
        <div className="max-w-[1440px] mx-auto px-5 sm:px-10">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-16 items-stretch">
            <div className="lg:col-span-6 flex flex-col justify-center">
              <p className="text-sm font-semibold text-[#D7192A]">The Origin Story</p>
              <h2 className="mt-3 font-display font-bold text-[clamp(2.2rem,4vw,3.5rem)] leading-[1.02] tracking-tight text-[#222427] [text-wrap:balance]">
                THE STORY BEHIND SOTA 325 — FROM SOWETO TO THE WHOLE WORLD.
              </h2>
              <div className="mt-7 space-y-5 text-base text-[#34383D] leading-[1.7] max-w-[65ch]">
                <p>
                  The SOTA 325 name was inspired by the BMW 325iS. During a conversation between the founder and his young friend Mac—who is Lesotho-born and bred and also lives in South Africa—Mac made a statement that stuck:
                </p>
                <blockquote className="py-5 px-6 bg-[#F5F5F6] border-t border-b border-[#D0D2D6]">
                  <p className="font-display font-bold text-2xl sm:text-3xl text-[#222427] tracking-tight">
                    &ldquo;3 MINUTES 25 SECONDS INTO SOWETO, BABA!&rdquo;
                  </p>
                </blockquote>
                <p>
                  He was describing the speed of the BMW 325iS with humour—meaning that if someone took your belongings and drove away in that car, by the time it reached three minutes and twenty-five seconds into Soweto, you would probably never see them again.
                </p>
                <p>
                  The statement sparked a bigger question: what if we built something capable of taking African music and creativity three minutes and twenty-five seconds into the world? That question became SOTA 325, and the expression evolved into <strong>3 MINUTES 25 SECONDS ICHALO CHONSE!</strong>
                </p>
                <p className="text-sm text-[#5A5E66]">
                  BMW is simply part of the inspiration behind the name and story. SOTA 325 is not owned, sponsored, or endorsed by BMW.
                </p>
              </div>
            </div>

            <div className="lg:col-span-6">
              <div className="h-full min-h-[380px] overflow-hidden bg-[#181A1C]">
                <EditorialImage
                  src="/src/assets/images/story_studio_session_1798241507947.jpg"
                  alt="African music producers collaborating over analog studio console"
                  className="w-full h-full object-cover"
                />
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* MUSIC DISTRIBUTION & LIVE PRICING CALCULATOR */}
      <section id="distribution" className="bg-[#222427] text-white py-20 sm:py-28 border-t border-[#3C4046]">
        <div className="max-w-[1440px] mx-auto px-5 sm:px-10">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 lg:gap-16 items-start">
            <div className="lg:col-span-7">
              <p className="text-sm font-semibold text-[#D7192A]">Music Distribution</p>
              <h2 className="mt-3 font-display font-bold text-[clamp(2.2rem,4vw,3.5rem)] leading-[1.02] tracking-tight [text-wrap:balance]">
                Self-Service Release Management, Built for Precision
              </h2>
              <p className="mt-5 text-base text-[#A6ABB2] leading-relaxed max-w-[65ch]">
                Upload Singles, EPs, or Albums with autosaved drafts, resilient chunked uploads for large audio masters, private storage vault protection, and real-time step-by-step tracking inside Your Journey.
              </p>

              <div className="mt-10 divide-y divide-[#3C4046] border-t border-b border-[#3C4046]">
                {[
                  { n: '01.', title: 'Create & Autosave', body: 'Start any release as an Unpaid Draft. Metadata, contributor credits, ISRC/UPC details, and tracklists save automatically.' },
                  { n: '02.', title: 'Upload Masters Privately', body: 'Audio masters (WAV/lossless) and cover artwork upload into private storage with integrity checks and duplicate detection.' },
                  { n: '03.', title: 'Transparent Manual Payment', body: 'Review clear Kwacha pricing, transfer via Airtel Money, and upload your proof for manual Administration confirmation.' },
                  { n: '04.', title: 'Track Every Milestone', body: 'Follow Your Journey from Admin review through processing to verified Live delivery—always showing who owns the next step.' },
                ].map((item) => (
                  <div key={item.n} className="py-6 grid grid-cols-12 gap-4 items-baseline">
                    <span className="col-span-2 sm:col-span-1 font-display font-bold text-xl text-[#D7192A] tabular-nums">{item.n}</span>
                    <div className="col-span-10 sm:col-span-11">
                      <h3 className="text-lg font-semibold text-white">{item.title}</h3>
                      <p className="mt-1.5 text-base text-[#A6ABB2] leading-relaxed">{item.body}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Interactive Pricing Calculator */}
            <div className="lg:col-span-5 bg-[#181A1C] border border-[#3C4046] p-7 sm:p-9">
              <p className="text-sm font-semibold text-[#D7192A]">Distribution Calculator</p>
              <h3 className="mt-2 font-display font-bold text-3xl tracking-tight text-white">
                Transparent Kwacha Pricing
              </h3>
              <p className="mt-2 text-sm text-[#A6ABB2]">
                Single: K{pricing.singlePriceZmw} · EP/Album: K{pricing.epBasePriceZmw} covers the first {pricing.epBaseTracks} tracks, then +K{pricing.additionalTrackPriceZmw} per additional track.
              </p>

              <div className="mt-6 grid grid-cols-3 border border-[#3C4046]">
                {(['Single', 'EP', 'Album'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => {
                      setCalcType(t);
                      if (t === 'Single') setCalcTracks(1);
                      else if (t === 'EP' && calcTracks < 2) setCalcTracks(3);
                      else if (t === 'Album' && calcTracks < 6) setCalcTracks(10);
                    }}
                    className={`min-h-[48px] text-sm font-semibold transition-colors cursor-pointer ${
                      calcType === t ? 'bg-[#D7192A] text-white' : 'bg-[#222427] text-[#A6ABB2] hover:text-white'
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>

              <div className="mt-6">
                <div className="flex items-center justify-between text-sm mb-2">
                  <span className="text-[#A6ABB2]">Number of tracks</span>
                  <span className="font-bold text-white tabular-nums">{calcType === 'Single' ? 1 : calcTracks}</span>
                </div>
                <input
                  type="range"
                  min={calcType === 'Single' ? 1 : 2}
                  max={calcType === 'Single' ? 1 : 20}
                  disabled={calcType === 'Single'}
                  value={calcType === 'Single' ? 1 : calcTracks}
                  onChange={(e) => setCalcTracks(Number(e.target.value))}
                  className="w-full accent-[#D7192A]"
                />
                <div className="mt-2 flex justify-between text-xs text-[#A6ABB2] tabular-nums">
                  <span>1 track: K{pricing.singlePriceZmw}</span>
                  <span>5 tracks: K{pricing.epBasePriceZmw + Math.max(0, 5 - pricing.epBaseTracks) * pricing.additionalTrackPriceZmw}</span>
                  <span>10 tracks: K{pricing.epBasePriceZmw + Math.max(0, 10 - pricing.epBaseTracks) * pricing.additionalTrackPriceZmw}</span>
                </div>
              </div>

              <div className="mt-8 border-t border-[#3C4046] pt-6 flex items-baseline justify-between">
                <span className="text-sm text-[#A6ABB2]">Estimated Distribution Total</span>
                <span className="font-display font-bold text-5xl text-white tabular-nums">
                  K{computeQuote()}
                </span>
              </div>

              <button
                onClick={() => (user ? onEnterDashboard() : onOpenAuth('register'))}
                className="btn-sota-primary w-full mt-6"
              >
                Start Your Release
                <ArrowRight className="w-4 h-4 ml-2" />
              </button>
              <p className="mt-3 text-xs text-[#A6ABB2]">
                Historic transactions lock the price active at purchase. Admin alone confirms manual payments.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* ARTIST SERVICES & PACKAGES */}
      <section id="services" className="bg-[#F5F5F6] text-[#222427] py-20 sm:py-28">
        <div className="max-w-[1440px] mx-auto px-5 sm:px-10">
          <div className="max-w-2xl">
            <p className="text-sm font-semibold text-[#D7192A]">Artist Services</p>
            <h2 className="mt-3 font-display font-bold text-[clamp(2.2rem,4vw,3.5rem)] leading-[1.02] tracking-tight [text-wrap:balance]">
              Artwork, Promo Tools & Release Support
            </h2>
            <p className="mt-4 text-base text-[#34383D] leading-relaxed">
              Every service package is editable by Administration without changing code. Request custom sleeve designs, track revisions, and approve final deliverables securely.
            </p>
          </div>

          <div className="mt-12 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {(data?.packages || []).map((pkg) => (
              <div key={pkg.id} className="bg-white border border-[#D0D2D6] p-7 flex flex-col justify-between">
                <div>
                  <div className="flex items-center justify-between text-xs text-[#5A5E66]">
                    <span className="capitalize">{pkg.category}</span>
                    <span aria-hidden="true">·</span>
                    <span className="capitalize">{pkg.billing_cycle.replace('_', ' ')}</span>
                  </div>
                  <h3 className="mt-2 font-display font-bold text-3xl text-[#222427] tracking-tight">{pkg.name}</h3>
                  <p className="mt-3 text-sm text-[#34383D] leading-relaxed">{pkg.description}</p>
                  <ul className="mt-5 space-y-2 border-t border-[#E2E3E6] pt-4 text-sm text-[#222427]">
                    {pkg.features.map((f, idx) => (
                      <li key={idx} className="flex items-start gap-2">
                        <span className="text-[#D7192A] font-bold">–</span>
                        <span>{f}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <div className="mt-7 pt-5 border-t border-[#E2E3E6] flex items-center justify-between">
                  <span className="font-display font-bold text-3xl text-[#222427] tabular-nums">K{pkg.price_zmw}</span>
                  <button
                    onClick={() => (user ? onEnterDashboard() : onOpenAuth('register'))}
                    className="btn-sota-dark text-sm min-h-[44px] py-2 px-4"
                  >
                    Select
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* FEATURED ARTISTS, LATEST RELEASES & WHO'S ON SOTA 325 */}
      <section id="roster" className="bg-[#222427] text-white py-20 sm:py-28">
        <div className="max-w-[1440px] mx-auto px-5 sm:px-10 space-y-20">
          {/* Featured Artists Asymmetric Editorial */}
          <div>
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#3C4046] pb-6">
              <div>
                <p className="text-sm font-semibold text-[#D7192A]">Featured Artists</p>
                <h2 className="mt-2 font-display font-bold text-[clamp(2rem,3.6vw,3.2rem)] tracking-tight leading-none">
                  Editorial Spotlights
                </h2>
              </div>
              <p className="text-sm text-[#A6ABB2] max-w-md">
                Managed by Administration. Sample editorial placeholders remain labeled until verified releases and roster entries are published.
              </p>
            </div>

            <div className="mt-10 grid grid-cols-1 md:grid-cols-12 gap-8 items-stretch">
              {featuredArtists.map((item, i) => (
                <article
                  key={item.id}
                  className={i === 0 ? 'md:col-span-7 flex flex-col' : 'md:col-span-5 flex flex-col'}
                >
                  <div className="aspect-[4/3] overflow-hidden bg-[#181A1C]">
                    <EditorialImage src={item.image_url} alt={item.title} fallbackTitle={item.title} />
                  </div>
                  <div className="pt-5">
                    <p className="text-xs text-[#A6ABB2]">{item.subtitle}</p>
                    <h3 className="mt-1 font-display font-bold text-3xl text-white tracking-tight flex items-center gap-2">
                      <span>{item.title}</span>
                      {Boolean(item.verified) && <VerifiedTick />}
                    </h3>
                    <p className="mt-2 text-base text-[#A6ABB2] leading-relaxed max-w-[60ch]">{item.body}</p>
                  </div>
                </article>
              ))}
            </div>
          </div>

          {/* Latest Releases & Out Now + Our Distribution Work */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 border-t border-[#3C4046] pt-16 items-stretch">
            <div className="lg:col-span-5 flex flex-col">
              <p className="text-sm font-semibold text-[#D7192A]">Latest Releases · Out Now</p>
              {latestReleases[0] && (
                <div className="mt-5 flex-1 flex flex-col">
                  <div className="aspect-square overflow-hidden bg-[#181A1C]">
                    <EditorialImage src={latestReleases[0].image_url} alt={latestReleases[0].title} />
                  </div>
                  <p className="mt-4 text-xs text-[#A6ABB2]">{latestReleases[0].subtitle}</p>
                  <h3 className="mt-1 font-display font-bold text-3xl tracking-tight">{latestReleases[0].title}</h3>
                  <p className="mt-2 text-base text-[#A6ABB2] leading-relaxed">{latestReleases[0].body}</p>
                </div>
              )}
            </div>

            <div className="lg:col-span-7 flex flex-col">
              <p className="text-sm font-semibold text-[#D7192A]">Our Distribution Work</p>
              {distWork[0] && (
                <div className="mt-5 flex-1 flex flex-col">
                  <div className="aspect-[16/9] overflow-hidden bg-[#181A1C]">
                    <EditorialImage src={distWork[0].image_url} alt={distWork[0].title} />
                  </div>
                  <p className="mt-4 text-xs text-[#A6ABB2]">{distWork[0].subtitle}</p>
                  <h3 className="mt-1 font-display font-bold text-3xl tracking-tight">{distWork[0].title}</h3>
                  <p className="mt-2 text-base text-[#A6ABB2] leading-relaxed">{distWork[0].body}</p>
                </div>
              )}
            </div>
          </div>

          {/* Who's On SOTA 325 (Real Active Creators) */}
          {activeCreators.length > 0 && (
            <div className="border-t border-[#3C4046] pt-14">
              <p className="text-sm font-semibold text-[#D7192A]">Who&apos;s on SOTA 325</p>
              <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
                {activeCreators.map((c) => (
                  <div key={c.id} className="bg-[#181A1C] border border-[#3C4046] p-5">
                    <div className="flex items-center gap-2">
                      <h3 className="font-semibold text-lg text-white truncate">{c.stage_name || c.full_name}</h3>
                      {c.verified && <VerifiedTick comment={c.verification_comment} />}
                    </div>
                    <p className="mt-1 text-xs text-[#A6ABB2]">
                      {c.sota_id} · {c.city || c.country}
                    </p>
                    {c.verified && c.verification_comment && (
                      <p className="mt-2 text-xs text-[#E2E3E6]">{c.verification_comment}</p>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Artwork Inspiration Preview */}
          {inspiration.length > 0 && (
            <div className="border-t border-[#3C4046] pt-14">
              <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                <div>
                  <p className="text-sm font-semibold text-[#D7192A]">Promotional & Artwork Direction</p>
                  <h2 className="mt-2 font-display font-bold text-3xl sm:text-4xl tracking-tight">Inspiration Library</h2>
                </div>
                <button onClick={() => (user ? onEnterDashboard() : onOpenAuth('register'))} className="btn-sota-secondary whitespace-nowrap">
                  Request Custom Artwork
                </button>
              </div>
              <div className="mt-8 grid grid-cols-1 md:grid-cols-3 gap-6">
                {inspiration.slice(0, 3).map((item) => (
                  <div key={item.id} className="bg-[#181A1C] border border-[#3C4046] overflow-hidden">
                    <div className="aspect-[4/3]">
                      <EditorialImage src={item.image_url} alt={item.title} />
                    </div>
                    <div className="p-5">
                      <p className="font-semibold text-base text-white">{item.title}</p>
                      <p className="mt-1 text-sm text-[#A6ABB2]">{item.description}</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* HELP & CONTACT */}
      <section id="contact" className="bg-[#181A1C] text-white py-20 border-t border-[#3C4046]">
        <div className="max-w-[1440px] mx-auto px-5 sm:px-10 grid grid-cols-1 lg:grid-cols-12 gap-12">
          <div className="lg:col-span-5">
            <p className="text-sm font-semibold text-[#D7192A]">Help & Contact</p>
            <h2 className="mt-3 font-display font-bold text-4xl tracking-tight">Direct Artist Support</h2>
            <p className="mt-3 text-base text-[#A6ABB2] leading-relaxed">
              Need help preparing your release, confirming a manual payment, or recovering your account? Reach the SOTA 325 Help Desk directly.
            </p>
            <div className="mt-8 space-y-4 text-base">
              <div className="flex items-center gap-3">
                <Phone className="w-5 h-5 text-[#D7192A] shrink-0" />
                <span>WhatsApp: {data?.settings.helpDesk.whatsapp || '+260976151102'}</span>
              </div>
              <div className="flex items-center gap-3">
                <Mail className="w-5 h-5 text-[#D7192A] shrink-0" />
                <span>Email: {data?.settings.helpDesk.email || 'support@sota325.com'}</span>
              </div>
              <div className="flex items-center gap-3">
                <Clock className="w-5 h-5 text-[#D7192A] shrink-0" />
                <span>{data?.settings.helpDesk.hours || 'Monday – Saturday, 08:00 – 18:00 CAT'}</span>
              </div>
            </div>
          </div>

          <div className="lg:col-span-7 divide-y divide-[#3C4046] border-t border-b border-[#3C4046]">
            {(data?.settings.helpDesk.faqs || []).map((faq, idx) => (
              <div key={idx} className="py-5">
                <button
                  type="button"
                  onClick={() => setOpenFaq(openFaq === idx ? null : idx)}
                  className="w-full flex items-center justify-between gap-4 text-left text-base font-semibold text-white cursor-pointer"
                >
                  <span>{faq.q}</span>
                  <ChevronDown className={`w-5 h-5 text-[#A6ABB2] shrink-0 transition-transform ${openFaq === idx ? 'rotate-180' : ''}`} />
                </button>
                {openFaq === idx && (
                  <p className="mt-3 text-base text-[#A6ABB2] leading-relaxed">{faq.a}</p>
                )}
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* QUIET EDITORIAL FOOTER WITH OFFICIAL ARKAD ATTRIBUTION */}
      <footer className="bg-[#181A1C] border-t border-[#3C4046] py-12 text-[#A6ABB2]">
        <div className="max-w-[1440px] mx-auto px-5 sm:px-10">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-6">
            <div>
              <p className="font-display font-bold text-2xl text-white tracking-tight">
                SOTA <span className="text-[#D7192A]">325</span>
              </p>
              <p className="mt-1 text-sm">GET HEARD. GET PAID.</p>
            </div>
            <div className="flex flex-wrap items-center gap-6 text-sm">
              <a href="#story" className="hover:text-white">Story</a>
              <a href="#distribution" className="hover:text-white">Distribution</a>
              <a href="#services" className="hover:text-white">Services</a>
              <a href="#roster" className="hover:text-white">Roster</a>
              <a href="#contact" className="hover:text-white">Help</a>
            </div>
          </div>
          <div className="mt-10 pt-6 border-t border-[#2B2E32] flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs tracking-wide text-[#A6ABB2]">
            <span>&copy; {new Date().getFullYear()} SOTA 325. All rights reserved.</span>
            <span className="uppercase">DESIGNED AND POWERED BY ARKAD FOR SOUNDTRACK TALENT AGENCY</span>
          </div>
        </div>
      </footer>
    </div>
  );
};
