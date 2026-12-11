// "Book Without Payment" (temporary feature): constants shared by the React frontend and the Express backend.
// Self-contained on purpose: nothing in the paid booking flow or the Channel Partner module imports this file,
// so the whole feature can be switched off (UNPAID_BOOKINGS_ENABLED=false) or removed without touching them.
// Contains no secrets.

export const UNPAID_APPLICATION_STATUSES = ['PENDING_APPROVAL', 'APPROVED', 'REJECTED'] as const;
export type UnpaidApplicationStatus = typeof UNPAID_APPLICATION_STATUSES[number];

export const UNPAID_STATUS_LABELS: Record<UnpaidApplicationStatus, string> = {
  PENDING_APPROVAL: 'Pending Approval',
  APPROVED: 'Approved',
  REJECTED: 'Rejected'
};

/** Every booking created by this feature carries these two markers, so it can never be mistaken for a paid booking */
export const UNPAID_PAYMENT_STATUS = 'UNPAID' as const;
export const UNPAID_BOOKING_TYPE = 'UNPAID_ADMIN_APPROVED' as const;
export const UNPAID_BOOKING_TYPE_LABEL = 'Unpaid booking – approved by admin';

/** Version of the declaration text shown on the application form */
export const UNPAID_TERMS_VERSION = 'unpaid-v2026.1';

/** Most units one application may ask for (same cap as the existing booking form) */
export const UNPAID_MAX_UNITS = 4;

/** "Unit / Plot of Interest" choices on the entry pass form (stored as the application's selected_plan) */
export const UNPAID_OWNERSHIP_OPTIONS = ['Co-Own', 'Full Own'] as const;
export type UnpaidOwnershipOption = typeof UNPAID_OWNERSHIP_OPTIONS[number];
/** Matches a submitted value to one of the two options (case and dash/space differences ignored), else null */
export function normalizeUnpaidOwnership(value: unknown): UnpaidOwnershipOption | null {
  const key = (v: string) => v.replace(/[-–—\s]+/g, '').toLowerCase();
  if (typeof value !== 'string' || !value.trim()) return null;
  return UNPAID_OWNERSHIP_OPTIONS.find(o => key(o) === key(value)) || null;
}

/** Today's date in India (YYYY-MM-DD): the earliest allowed preferred visit date */
export const todayInIndia = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Kolkata' });

// Application reference: UBA-GRG-YYYYMMDD-NNNN-XXXX. The sequence keeps it unique; the random part makes it
// impractical to guess. Tracking also requires the registered mobile number.
export const UNPAID_REF_SUFFIX_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const UNPAID_REF_SUFFIX_LENGTH = 4;
export const UNPAID_REFERENCE_REGEX = /^UBA-GRG-\d{8}-\d{4,6}-[2-9A-HJKMNP-Z]{4}$/;
export const UNPAID_REFERENCE_EXAMPLE = 'UBA-GRG-20261211-0001-K7Q2';

/** Booking IDs of approved unpaid bookings contain "-UNP-", e.g. GRG-PNG-UNP-20261211-0001 (paid bookings never do) */
export const UNPAID_BOOKING_NUMBER_REGEX = /^GRG-[A-Z]{2,8}-UNP-\d{8}-\d{4,6}$/;

export const UNPAID_EMAIL_REGEX = /^[A-Za-z0-9_%+-]+(?:\.[A-Za-z0-9_%+-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24}$/;
export const isValidUnpaidEmail = (email: string) =>
  email.length <= 190 && email.split('@')[0].length <= 64 && UNPAID_EMAIL_REGEX.test(email);

export const UNPAID_PINCODE_REGEX = /^[1-9][0-9]{5}$/;

/** Indian mobile number -> +91XXXXXXXXXX, or null when invalid (accepts 10 digits, or 91 / +91 followed by 10 digits) */
export function normalizeUnpaidMobile(input: unknown): string | null {
  const digits = String(input ?? '').replace(/\D/g, '');
  if (/^[6-9]\d{9}$/.test(digits)) return `+91${digits}`;
  if (/^91[6-9]\d{9}$/.test(digits)) return `+${digits}`;
  return null;
}

/** Public configuration returned by GET /api/unpaid-applications/config */
export interface UnpaidPublicConfig {
  enabled: boolean;
  maxUnits: number;
  termsVersion: string;
  projects: {
    id: string;
    name: string;
    location?: string;
    /** available: units left when the plot's inventory is tracked, otherwise null */
    plans: { id: string; label: string; token_amount: number; available: number | null }[];
  }[];
}
