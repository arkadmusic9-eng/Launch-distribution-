export interface PricingRules {
  singlePriceZmw: number;
  epBaseTracks: number;
  epBasePriceZmw: number;
  additionalTrackPriceZmw: number;
}

export function calculateDistributionPrice(
  releaseType: 'Single' | 'EP' | 'Album',
  trackCount: number,
  rules: PricingRules
): { amountZmw: number; breakdown: string } {
  const count = Math.max(1, Math.floor(trackCount || 1));
  if (releaseType === 'Single' || count === 1) {
    return {
      amountZmw: rules.singlePriceZmw,
      breakdown: `Single (1 track) = K${rules.singlePriceZmw}`,
    };
  }
  if (count <= rules.epBaseTracks) {
    return {
      amountZmw: rules.epBasePriceZmw,
      breakdown: `${releaseType} (${count} tracks covered by base fee) = K${rules.epBasePriceZmw}`,
    };
  }
  const extra = count - rules.epBaseTracks;
  const total = rules.epBasePriceZmw + extra * rules.additionalTrackPriceZmw;
  return {
    amountZmw: total,
    breakdown: `Base (first ${rules.epBaseTracks} tracks): K${rules.epBasePriceZmw} + ${extra} additional × K${rules.additionalTrackPriceZmw} = K${total}`,
  };
}

export const RELEASE_STATUSES = [
  'Unpaid Draft',
  'New Project',
  'Awaiting Payment',
  'Paid',
  'Awaiting Artist Information',
  'Under Review',
  'Approved',
  'Processing',
  'Submitted',
  'Under Streaming-Platform Review',
  'Delivered',
  'Live',
  'Rejected',
  'Cancelled',
] as const;

export const UPLOAD_STATUSES = [
  'Upload In Progress',
  'Upload Failed',
  'Upload Complete',
  'Awaiting Admin Download',
  'Download Initiated',
  'Downloaded by Admin',
  'Ready for Processing',
  'Under Review',
  'Information Required',
  'Processing',
] as const;

const ALLOWED_TRANSITIONS: Record<string, string[]> = {
  'Unpaid Draft': ['New Project', 'Awaiting Payment', 'Cancelled'],
  'New Project': ['Awaiting Payment', 'Paid', 'Under Review', 'Awaiting Artist Information', 'Cancelled'],
  'Awaiting Payment': ['Paid', 'Under Review', 'Cancelled'],
  'Paid': ['Under Review', 'Awaiting Artist Information', 'Approved', 'Processing', 'Cancelled'],
  'Awaiting Artist Information': ['Under Review', 'Paid', 'Cancelled'],
  'Under Review': ['Approved', 'Awaiting Artist Information', 'Processing', 'Rejected', 'Cancelled'],
  'Approved': ['Processing', 'Submitted', 'Cancelled'],
  'Processing': ['Submitted', 'Under Streaming-Platform Review', 'Awaiting Artist Information', 'Rejected'],
  'Submitted': ['Under Streaming-Platform Review', 'Delivered', 'Rejected'],
  'Under Streaming-Platform Review': ['Delivered', 'Live', 'Awaiting Artist Information', 'Rejected'],
  'Delivered': ['Live'],
  'Live': [],
  'Rejected': ['Under Review', 'Cancelled'],
  'Cancelled': ['Unpaid Draft'],
};

export function isValidStatusTransition(fromStatus: string, toStatus: string): boolean {
  if (fromStatus === toStatus) return true;
  const allowed = ALLOWED_TRANSITIONS[fromStatus];
  if (!allowed) return false;
  return allowed.includes(toStatus);
}
