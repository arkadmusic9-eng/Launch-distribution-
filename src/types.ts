export type UserRole = 'primary_admin' | 'admin' | 'artist' | 'listener' | 'label';

export interface User {
  id: string;
  sota_id: string;
  email: string;
  phone: string;
  full_name: string;
  stage_name: string;
  role: UserRole;
  status: 'pending' | 'active' | 'suspended';
  bio: string;
  city: string;
  country: string;
  genre: string;
  avatar_url: string;
  birthday: string;
  verified: boolean;
  verification_comment: string;
  promo_code: string;
  permissions: Record<string, boolean>;
}

export interface PricingRules {
  singlePriceZmw: number;
  epBaseTracks: number;
  epBasePriceZmw: number;
  additionalTrackPriceZmw: number;
}

export interface PaymentInstructions {
  method: string;
  accountNumber: string;
  accountName: string;
  notes: string;
}

export interface PromoRules {
  buyerDiscountPercent: number;
  referrerCommissionPercent: number;
  maxUsesPerBuyerPerCode: number;
}

export interface EarningsConfig {
  withdrawalThresholdUsd: number;
  exchangeRateUsdZmw: number;
}

export interface HelpDeskConfig {
  whatsapp: string;
  email: string;
  hours: string;
  faqs: Array<{ q: string; a: string }>;
}

export interface BrandLogosConfig {
  sotaLogoUrl: string;
  arkadLogoUrl: string;
}

export interface PlatformSettings {
  pricing: PricingRules;
  paymentInstructions: PaymentInstructions;
  promoRules: PromoRules;
  earnings: EarningsConfig;
  workflowTimer: { enabled: boolean; milestoneSeconds: number };
  helpDesk: HelpDeskConfig;
  brandLogos: BrandLogosConfig;
}

export interface PackageItem {
  id: string;
  name: string;
  category: string;
  billing_cycle: string;
  price_zmw: number;
  description: string;
  features: string[];
  tier: string;
  discount_percent: number;
  visible: number;
}

export interface ShowcaseItem {
  id: string;
  section: string;
  title: string;
  subtitle: string;
  body: string;
  image_url: string;
  link_url: string;
  verified: number;
  is_sample: number;
  sort_order: number;
}

export interface TrackItem {
  id?: string;
  track_number?: number;
  title: string;
  featured_artists?: string;
  featuredArtists?: string;
  songwriters?: string;
  producers?: string;
  contributors?: string;
  isrc?: string;
  explicit?: boolean;
  audio_file_id?: string;
  audioFileId?: string;
  audio_filename?: string;
  audioFilename?: string;
  audio_size_bytes?: number;
  audioSizeBytes?: number;
}

export interface ReleaseItem {
  id: string;
  artist_user_id: string;
  sota_id: string;
  title: string;
  release_type: 'Single' | 'EP' | 'Album';
  main_artist: string;
  featured_artists: string;
  genre: string;
  language: string;
  explicit: boolean;
  release_date: string;
  upc: string;
  is_existing_catalog: boolean;
  already_paid: boolean;
  status: string;
  upload_status: string;
  payment_status: string;
  quoted_price_zmw: number;
  artwork_file_id: string;
  artwork_preview_url: string;
  admin_notes: string;
  artist_feedback: string;
  timer_elapsed_seconds: number;
  submitted_at?: string;
  updated_at: string;
  tracks: TrackItem[];
}

export interface PublicBootstrap {
  settings: PlatformSettings;
  packages: PackageItem[];
  showcase: ShowcaseItem[];
  inspiration: Array<{
    id: string;
    title: string;
    description: string;
    tags: string[];
    image_url: string;
  }>;
  creators: Array<{
    id: string;
    sota_id: string;
    full_name: string;
    stage_name: string;
    city: string;
    country: string;
    genre: string;
    bio: string;
    avatar_url: string;
    verified: boolean;
    verification_comment: string;
  }>;
}

export interface NotificationItem {
  id: string;
  title: string;
  body: string;
  category: string;
  link_tab: string;
  read: boolean;
  created_at: string;
}
