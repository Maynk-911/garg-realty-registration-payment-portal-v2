// "Book Without Payment" — TEMPORARY feature, fully separate from the paid booking flow and the CP module.
//
//   Customer: /book-without-payment  -> POST /api/unpaid-applications            (application only: no booking, no payment order)
//             /track-unpaid-application -> POST /api/unpaid-applications/track (reference + registered mobile)
//   Admin:    "Unpaid Booking Applications" tab -> /api/admin/unpaid-applications/*  (approve creates the booking, reject does not)
//
// Isolation rules (do not break them when changing this file):
//   - Reads and writes ONLY its own tables (unpaid_booking_applications, unpaid_bookings) plus the shared audit log.
//   - Never writes registrations or payments, never creates a payment order, never calls the payment service.
//   - Reads registrations once, read-only, to count units held by paid bookings when an approval needs an inventory check.
//   - Bookings it creates are always payment_status UNPAID, booking_type UNPAID_ADMIN_APPROVED, Booking ID "GRG-<code>-UNP-...".
//
// Switch: UNPAID_BOOKINGS_ENABLED="false" hides the homepage section and closes new applications. Admins can still review
// and decide existing applications, and customers can still track them. Remove: see the "REMOVING THIS FEATURE" note in
// the implementation report (this file, its React pages/panel, the Store methods and migration 003).
import crypto from 'crypto';
import type { Express, Request, Response, NextFunction, RequestHandler } from 'express';
import nodemailer, { Transporter } from 'nodemailer';
import { db } from './db.js';
import { DuplicateRecordError } from './store.js';
import type { Store } from './store.js';
import { toCsv } from './csv.js';
import { Project, UnpaidBookingApplication, UnpaidBooking, UnpaidEmailStatus } from '../types.js';
import { PANGOT_ID, PUBLIC_PROJECT_IDS, UNIT_OPTIONS } from '../bookingOptions.js';
import {
  UNPAID_APPLICATION_STATUSES, UNPAID_STATUS_LABELS, UNPAID_PAYMENT_STATUS, UNPAID_BOOKING_TYPE, UNPAID_BOOKING_TYPE_LABEL,
  UNPAID_TERMS_VERSION, UNPAID_MAX_UNITS, UNPAID_REF_SUFFIX_ALPHABET, UNPAID_REF_SUFFIX_LENGTH, UNPAID_REFERENCE_REGEX,
  UNPAID_REFERENCE_EXAMPLE, UNPAID_PINCODE_REGEX, UnpaidApplicationStatus, UnpaidPublicConfig, isValidUnpaidEmail, normalizeUnpaidMobile,
  normalizeUnpaidOwnership, todayInIndia
} from '../unpaidBookingOptions.js';

/** Feature switch (default ON). Set UNPAID_BOOKINGS_ENABLED="false" to stop new applications. */
export const isUnpaidBookingsEnabled = () => (process.env.UNPAID_BOOKINGS_ENABLED ?? 'true').trim().toLowerCase() !== 'false';

// ---------- small helpers ----------
const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 24)}`;
const istDate = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Kolkata' }).replace(/-/g, '');
const refSuffix = () => Array.from({ length: UNPAID_REF_SUFFIX_LENGTH }, () => UNPAID_REF_SUFFIX_ALPHABET[crypto.randomInt(UNPAID_REF_SUFFIX_ALPHABET.length)]).join('');
const clientIp = (req: Request) => req.ip || req.socket.remoteAddress || 'unknown';
/** One-line text: collapses whitespace, trims, caps length */
const line = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
/** Multi-line text: trims, caps length */
const block = (v: unknown, max: number) => String(v ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
const httpError = (status: number, message: string, extra: Record<string, unknown> = {}) => Object.assign(new Error(message), { status, extra });
const envNumber = (name: string, fallback: number) => {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? Math.min(10000, v) : fallback;
};

// ---------- rate limits (in memory, like the existing login / lookup / CP throttles) ----------
type Counter = { count: number; expires: number };
function rateLimit(max: number, windowMs: number, message: string): RequestHandler {
  const hits = new Map<string, Counter>();
  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    for (const [key, value] of hits) if (value.expires <= now) hits.delete(key);
    const ip = clientIp(req);
    const c = hits.get(ip) || { count: 0, expires: now + windowMs };
    if (++c.count > max) return res.status(429).json({ error: message });
    hits.set(ip, c);
    next();
  };
}

// ---------- projects, plans, amounts (read-only use of the project configuration) ----------
interface PricedChoice { planLabel: string; tokenAmount: number; totalPrice: number; inventory?: number }

const activePlans = (p: Project) => (p.ownership_plans || []).filter(pl => pl.active !== false);

/**
 * "Unit / Plot of Interest" is one of two ownership types (Co-Own / Full Own), stored as selected_plan.
 * Amounts (never charged, kept for the team): Pangot uses its token per unit as before; other projects price each plot
 * separately, and no plot is chosen on this form, so 0 is recorded for them.
 */
function priceChoice(project: Project, wanted: unknown, units: number): PricedChoice | null {
  const ownership = normalizeUnpaidOwnership(wanted);
  if (!ownership) return null;
  return project.id === PANGOT_ID
    ? { planLabel: ownership, tokenAmount: project.token_amount * units, totalPrice: project.total_price }
    : { planLabel: ownership, tokenAmount: 0, totalPrice: 0 };
}

/**
 * Units still free for a plan whose inventory is tracked: inventory minus units held by paid bookings (same rule the paid
 * flow uses: verified, or UTR submitted and awaiting review) minus units of approved unpaid bookings. null = not tracked.
 * Read-only: the paid flow's own availability calculation is NOT changed by this feature.
 */
async function unitsAvailable(project: Project, planLabel: string, store: Store = db): Promise<number | null> {
  const plan = (project.ownership_plans || []).find(pl => pl.label === planLabel);
  if (!plan || typeof plan.inventory !== 'number') return null;
  const paidHeld = (await store.listRegistrations({ projectId: project.id }))
    .filter(r => r.selected_plan === planLabel && (r.payment_status === 'PAID' || (r.payment_status === 'PENDING' && Boolean(r.utr_number))))
    .reduce((n, r) => n + (r.units_count || 1), 0);
  const unpaidHeld = (await store.listUnpaidBookings(project.id))
    .filter(b => b.selected_plan === planLabel)
    .reduce((n, b) => n + (b.units_count || 1), 0);
  return Math.max(0, plan.inventory - paidHeld - unpaidHeld);
}

async function openProjects(): Promise<Project[]> {
  return (await db.listProjects(true)).filter(p => (PUBLIC_PROJECT_IDS as readonly string[]).includes(p.id) && p.booking_enabled);
}

async function publicConfig(): Promise<UnpaidPublicConfig> {
  const enabled = isUnpaidBookingsEnabled();
  if (!enabled) return { enabled, maxUnits: UNPAID_MAX_UNITS, termsVersion: UNPAID_TERMS_VERSION, projects: [] };
  const projects = await Promise.all((await openProjects()).map(async p => {
    const plans = p.id === PANGOT_ID
      ? UNIT_OPTIONS.map(label => ({ id: label, label, token_amount: p.token_amount, available: null as number | null }))
      : await Promise.all(activePlans(p).filter(pl => (pl.token_amount || 0) > 0).map(async pl => ({
          id: pl.id, label: pl.label, token_amount: pl.token_amount || 0, available: await unitsAvailable(p, pl.label)
        })));
    return { id: p.id, name: p.display_name || p.name, location: p.location, plans };
  }));
  return { enabled, maxUnits: UNPAID_MAX_UNITS, termsVersion: UNPAID_TERMS_VERSION, projects };
}

// ---------- validation of the public form ----------
interface ValidApplication {
  fields: Omit<UnpaidBookingApplication, 'id' | 'application_ref' | 'status' | 'project_name' | 'selected_plan' | 'token_amount' | 'total_price' | 'consent_at' | 'created_at' | 'updated_at'>;
  wantedPlan: string;
}

function validateApplication(body: any): { value?: ValidApplication; errors: Record<string, string> } {
  const b = body && typeof body === 'object' ? body : {};
  const errors: Record<string, string> = {};

  const fullName = line(b.fullName, 160);
  if (fullName.length < 2 || !/[A-Za-zऀ-ॿ]/.test(fullName)) errors.fullName = 'Please enter your full name';

  const mobile = normalizeUnpaidMobile(b.mobile);
  if (!mobile) errors.mobile = 'Enter a valid 10-digit Indian mobile number';

  let whatsapp: string | undefined;
  if (String(b.whatsapp ?? '').trim()) {
    whatsapp = normalizeUnpaidMobile(b.whatsapp) || undefined;
    if (!whatsapp) errors.whatsapp = 'Enter a valid 10-digit WhatsApp number, or leave it empty';
  }

  const email = line(b.email, 190).toLowerCase();
  if (!isValidUnpaidEmail(email)) errors.email = 'Please enter a valid email address';

  const dateOfBirth = line(b.dateOfBirth, 10);
  if (dateOfBirth) {
    const t = Date.parse(dateOfBirth);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth) || Number.isNaN(t) || t > Date.now() || t < Date.parse('1900-01-01')) {
      errors.dateOfBirth = 'Please enter a valid date of birth, or leave it empty';
    }
  }

  // Address is optional: any field may be left blank (stored empty, never a placeholder). A PIN code, if given, must be 6 digits.
  const state = line(b.state, 80);
  const city = line(b.city, 80);
  const pincode = line(b.pincode, 12);
  if (pincode && !UNPAID_PINCODE_REGEX.test(pincode)) errors.pincode = 'Please enter a valid 6-digit PIN code, or leave it empty';
  const address = block(b.address, 500);

  const projectId = line(b.projectId, 64);
  if (!(PUBLIC_PROJECT_IDS as readonly string[]).includes(projectId)) errors.projectId = 'Please choose a project';
  const wantedPlan = line(b.selectedPlan, 120);
  if (!wantedPlan) errors.selectedPlan = 'Please choose a unit / plot';
  const units = Number(b.numberOfUnits);
  if (!Number.isInteger(units) || units < 1 || units > UNPAID_MAX_UNITS) errors.numberOfUnits = `Choose between 1 and ${UNPAID_MAX_UNITS} units`;

  const requirement = line(b.requirement, 255);
  const notes = block(b.notes, 1000);

  const connectedEmployeeName = line(b.connectedEmployeeName, 120);
  if (connectedEmployeeName.length < 2 || !/[A-Za-z\u0900-\u097F]/.test(connectedEmployeeName)) {
    errors.connectedEmployeeName = 'Please enter the name of the Garg Realty employee you spoke with';
  }
  const preferredVisitDate = line(b.preferredVisitDate, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(preferredVisitDate) || Number.isNaN(Date.parse(preferredVisitDate)) ||
      new Date(`${preferredVisitDate}T00:00:00Z`).toISOString().slice(0, 10) !== preferredVisitDate) {
    errors.preferredVisitDate = 'Please choose your preferred date of visit';
  } else if (preferredVisitDate < todayInIndia()) {
    errors.preferredVisitDate = 'The date of visit cannot be in the past';
  }

  if (b.consent !== true) errors.consent = 'Please accept the declaration to continue';
  if (b.termsVersion !== undefined && b.termsVersion !== UNPAID_TERMS_VERSION) errors.consent = 'The form has been updated. Please reload the page and try again.';

  const clientSubmissionId = line(b.clientSubmissionId, 64);
  if (clientSubmissionId && !/^[A-Za-z0-9-]{8,64}$/.test(clientSubmissionId)) errors.form = 'Invalid form session. Please reload the page.';

  if (Object.keys(errors).length) return { errors };
  return {
    errors,
    value: {
      wantedPlan,
      fields: {
        client_submission_id: clientSubmissionId || undefined,
        project_id: projectId, units_count: units, full_name: fullName, mobile: mobile!, whatsapp, email,
        date_of_birth: dateOfBirth || undefined, country: 'India',
        state: state || undefined, city: city || undefined, pincode: pincode || undefined, address: address || undefined,
        requirement: requirement || undefined, notes: notes || undefined,
        connected_employee_name: connectedEmployeeName, preferred_visit_date: preferredVisitDate, terms_version: UNPAID_TERMS_VERSION
      }
    }
  };
}

// ---------- views ----------
const statusLabel = (s: string) => UNPAID_STATUS_LABELS[s as UnpaidApplicationStatus] || s;

const publicConfirmation = (a: UnpaidBookingApplication) => ({
  reference: a.application_ref,
  status: a.status,
  status_label: statusLabel(a.status),
  project_name: a.project_name,
  selected_plan: a.selected_plan,
  units_count: a.units_count,
  submitted_at: a.created_at
});

/** What a customer sees after proving reference + registered mobile. Never internal fields (IP, reviewer, notes). */
function publicTrackView(a: UnpaidBookingApplication, booking: UnpaidBooking | null) {
  return {
    ...publicConfirmation(a),
    full_name: a.full_name,
    token_amount: a.token_amount,
    preferred_visit_date: a.preferred_visit_date || null,
    decided_at: a.status === 'PENDING_APPROVAL' ? undefined : a.reviewed_at,
    // The admin writes the rejection reason for the visitor (the reject dialog says so); an approval note stays internal
    rejection_reason: a.status === 'REJECTED' ? a.decision_reason || null : undefined,
    booking: a.status === 'APPROVED' && booking ? {
      booking_number: booking.booking_number,
      booking_status: booking.booking_status,
      payment_status: booking.payment_status,
      booking_type: booking.booking_type,
      booking_type_label: UNPAID_BOOKING_TYPE_LABEL,
      approved_at: booking.approved_at
    } : null
  };
}

/** "+917992413537" -> "+91 ••••••3537" (enough for staff to match the visitor, not enough to reveal the number) */
const maskMobile = (m: string) => `${m.slice(0, 3)} ••••••${m.slice(-4)}`;

/**
 * Site Visit Entry Pass facts, issued only for an APPROVED application with its booking record. Only what a pass needs:
 * never e-mail, address, IP, admin notes or amounts. The verification code is an HMAC over the pass facts (like booking
 * receipts and CP certificates), so an edited copy can be detected by the team.
 */
function buildEntryPass(a: UnpaidBookingApplication, b: UnpaidBooking, project: Project | null) {
  const facts = [b.booking_number, a.application_ref, a.full_name, a.preferred_visit_date || '', b.approved_at].join('|');
  return {
    pass_number: b.booking_number,
    application_ref: a.application_ref,
    full_name: a.full_name,
    mobile_masked: maskMobile(a.mobile),
    project_name: project?.display_name || project?.name || a.project_name,
    project_location: project?.location || null,
    interested_in: a.selected_plan,
    units_count: a.units_count,
    preferred_visit_date: a.preferred_visit_date || null,
    connected_employee_name: a.connected_employee_name || null,
    approved_at: b.approved_at,
    issued_at: new Date().toISOString(),
    verification_code: crypto.createHmac('sha256', `entry-pass:${process.env.ADMIN_JWT_SECRET || ''}`).update(facts).digest('hex').slice(0, 16).toUpperCase()
  };
}

/** The booking behind an issuable entry pass: only for an APPROVED application whose own booking record exists, else null.
 *  The single rule used by both the customer pass route and the admin pass route. */
async function approvedPassBooking(a: UnpaidBookingApplication): Promise<UnpaidBooking | null> {
  if (a.status !== 'APPROVED') return null;
  const booking = await db.getUnpaidBookingByApplication(a.id);
  return booking && booking.application_id === a.id ? booking : null;
}

const adminRow = (a: UnpaidBookingApplication) => ({
  id: a.id, application_ref: a.application_ref, status: a.status, status_label: statusLabel(a.status),
  full_name: a.full_name, mobile: a.mobile, email: a.email, city: a.city, state: a.state,
  project_id: a.project_id, project_name: a.project_name, selected_plan: a.selected_plan, units_count: a.units_count,
  token_amount: a.token_amount, booking_number: a.booking_number || null, created_at: a.created_at, reviewed_at: a.reviewed_at || null
});

// ---------- e-mail (optional; same SMTP_* settings the CP module documents, own transporter) ----------
let transporter: Transporter | null = null;
let transporterKey = '';
function smtp() {
  const host = process.env.SMTP_HOST?.trim();
  const from = process.env.SMTP_FROM?.trim() || process.env.SMTP_USER?.trim();
  if (!host || !from) return null;
  const port = Number(process.env.SMTP_PORT || 465);
  const s = {
    host, port, from,
    secure: process.env.SMTP_SECURE ? process.env.SMTP_SECURE === 'true' : port === 465,
    user: process.env.SMTP_USER?.trim() || undefined,
    password: process.env.SMTP_PASSWORD || undefined
  };
  const key = `${s.host}:${s.port}:${s.secure}:${s.user || ''}`;
  if (!transporter || transporterKey !== key) {
    transporter = nodemailer.createTransport({
      host: s.host, port: s.port, secure: s.secure, auth: s.user ? { user: s.user, pass: s.password || '' } : undefined,
      connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000
    });
    transporterKey = key;
  }
  return { transporter, from: s.from };
}
const emailConfigured = () => Boolean(process.env.SMTP_HOST?.trim() && (process.env.SMTP_FROM?.trim() || process.env.SMTP_USER?.trim()));

async function sendEmail(to: string | undefined, subject: string, text: string, logRef: string): Promise<UnpaidEmailStatus> {
  if (!to) return 'NO_RECIPIENT';
  const s = smtp();
  if (!s) return 'NOT_CONFIGURED';
  try {
    await s.transporter.sendMail({ from: s.from, to, subject, text });
    return 'SENT';
  } catch (err: any) {
    // Reference only: no personal data in logs
    console.error(`[Unpaid Booking] e-mail for ${logRef} failed: ${err?.code || err?.message || err}`);
    return 'FAILED';
  }
}

const company = () => process.env.COMPANY_NAME || 'Garg Realty Group';
const contactLine = () => {
  const bits = [process.env.CP_CONTACT_EMAIL?.trim(), process.env.CP_CONTACT_PHONE?.trim()].filter(Boolean);
  return bits.length ? `\nFor any questions, please contact us: ${bits.join(' · ')}\n` : '\nFor any questions, simply reply to this e-mail.\n';
};

// Customer-facing wording: Site Visit Entry Pass (the record behind it is the unpaid booking; the pass number is its Booking ID)
function approvalEmail(a: UnpaidBookingApplication, b: UnpaidBooking) {
  return {
    subject: `Site visit entry pass confirmed – ${b.booking_number} | ${company()}`,
    text: `Dear ${a.full_name},

Your site visit entry pass request ${a.application_ref} has been reviewed and APPROVED by our team.

Entry pass number:  ${b.booking_number}
Project:            ${b.project_name}
Interested in:      ${b.selected_plan} × ${b.units_count}
Status:             Confirmed

Please keep your entry pass number handy for your visit. Our team will contact you to arrange the visit.
This pass is for a site visit only; it is not a payment receipt.
${contactLine()}
Regards,
${company()}
`
  };
}

function rejectionEmail(a: UnpaidBookingApplication, reason: string) {
  return {
    subject: `Update on your site visit entry pass request ${a.application_ref} | ${company()}`,
    text: `Dear ${a.full_name},

Thank you for your interest in ${a.project_name}. After review, we are unable to approve your site visit entry pass
request ${a.application_ref} at this time, so no visit has been confirmed.

Reason: ${reason}

Please contact us if you would still like to visit the property.
${contactLine()}
Regards,
${company()}
`
  };
}

// ---------- routes ----------
interface AdminDeps {
  authenticateAdmin: RequestHandler;
  sendFailure: (res: Response, err: unknown, message: string) => unknown;
}

export function registerUnpaidBookingRoutes(app: Express, { authenticateAdmin, sendFailure }: AdminDeps) {
  const submitLimit = rateLimit(envNumber('UNPAID_APPLICATIONS_PER_HOUR', 10), 60 * 60 * 1000, 'Too many applications from this connection. Please try again in an hour.');
  const trackLimit = rateLimit(envNumber('UNPAID_TRACK_LOOKUPS_PER_15MIN', 30), 15 * 60 * 1000, 'Too many lookups. Please try again in 15 minutes.');
  const passLimit = rateLimit(envNumber('UNPAID_PASS_REQUESTS_PER_15MIN', 20), 15 * 60 * 1000, 'Too many entry pass requests. Please try again in 15 minutes.');
  const NOT_AVAILABLE = 'Site visit entry passes are not available at the moment. Please contact us to arrange a visit.';

  // ---------------- PUBLIC ----------------
  app.get('/api/unpaid-applications/config', async (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await publicConfig());
  });

  // Submit an application. Creates ONLY an application record (Pending Approval): no booking, no payment order.
  app.post('/api/unpaid-applications', submitLimit, async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!isUnpaidBookingsEnabled()) return res.status(404).json({ error: NOT_AVAILABLE });

    const { value, errors } = validateApplication(req.body);
    if (!value) return res.status(400).json({ error: 'Please correct the highlighted fields.', fields: errors });
    const f = value.fields;

    // The same form sent twice (double click, network retry): return the application already created
    const earlierBySubmission = async () => {
      if (!f.client_submission_id) return null;
      const earlier = await db.getUnpaidApplicationBySubmissionId(f.client_submission_id);
      return earlier && earlier.mobile === f.mobile ? earlier : null;
    };
    const earlier = await earlierBySubmission();
    if (earlier) return res.json({ success: true, duplicateRequest: true, application: publicConfirmation(earlier) });

    const project = await db.getProject(f.project_id);
    if (!project || !project.booking_enabled) {
      return res.status(409).json({ error: 'Bookings for this project are not open at the moment. Please choose another project.', fields: { projectId: 'Not open for bookings' } });
    }
    const choice = priceChoice(project, value.wantedPlan, f.units_count);
    if (!choice) return res.status(400).json({ error: 'Please correct the highlighted fields.', fields: { selectedPlan: 'Please choose Co-Own or Full Own' } });
    const available = await unitsAvailable(project, choice.planLabel);
    if (available !== null && f.units_count > available) {
      return res.status(409).json({
        error: available === 0 ? `${choice.planLabel} is sold out.` : `Only ${available} unit(s) of ${choice.planLabel} are available.`,
        fields: { numberOfUnits: available === 0 ? 'Sold out' : `Maximum ${available}` }
      });
    }

    const pending = await db.findPendingUnpaidApplication(project.id, f.mobile, f.email);
    if (pending) {
      return res.status(409).json({
        code: 'DUPLICATE_PENDING',
        error: `An entry pass request with this mobile number or email address is already pending approval for ${project.short_name || project.name}. ` +
          'You can check it on the Track Entry Pass page with your request reference, or contact us.'
      });
    }

    const now = new Date().toISOString();
    let application!: UnpaidBookingApplication;
    try {
      await db.transaction(async tx => {
        const seq = await tx.nextUnpaidSequence('unpaid_application_seq');
        application = {
          ...f,
          id: newId('uba'),
          application_ref: `UBA-GRG-${istDate()}-${String(seq).padStart(4, '0')}-${refSuffix()}`,
          status: 'PENDING_APPROVAL',
          project_name: project.short_name || project.name,
          selected_plan: choice.planLabel,
          token_amount: choice.tokenAmount,
          total_price: choice.totalPrice,
          consent_at: now,
          ip_address: clientIp(req),
          user_agent: line(req.headers['user-agent'], 512),
          created_at: now,
          updated_at: now
        };
        await tx.createUnpaidApplication(application);
        await tx.logAudit({
          admin_id: 'public', action: 'UNPAID_APPLICATION_SUBMITTED', entity_type: 'UNPAID_APPLICATION', entity_id: application.id,
          new_value: { application_ref: application.application_ref, project_id: application.project_id, units: application.units_count },
          ip_address: clientIp(req)
        });
      });
    } catch (err) {
      if (err instanceof DuplicateRecordError) {
        const again = await earlierBySubmission();
        if (again) return res.json({ success: true, duplicateRequest: true, application: publicConfirmation(again) });
      }
      return sendFailure(res, err, 'Your application could not be saved. Please try again.');
    }

    console.log(`[Unpaid Booking] Application ${application.application_ref} submitted`);
    // Optional alert to the team (best effort, never affects the saved application)
    const team = process.env.UNPAID_NOTIFY_EMAIL?.trim() || process.env.ADMIN_EMAIL?.trim();
    void sendEmail(team, `New site visit pass application ${application.application_ref}`,
      `A new site visit entry pass request is waiting for approval.\n\nReference: ${application.application_ref}\nProject: ${application.project_name}\n` +
      `Interested in: ${application.selected_plan} × ${application.units_count}\n\nReview it in the admin dashboard → Site Visit Pass Applications.\n`,
      application.application_ref).catch(() => {});

    res.status(201).json({ success: true, application: publicConfirmation(application) });
  });

  // Track an application: reference AND registered mobile number are both required (a reference alone reveals nothing)
  app.post('/api/unpaid-applications/track', trackLimit, async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const reference = line(req.body?.reference, 40).toUpperCase();
    const mobile = normalizeUnpaidMobile(req.body?.mobile);
    if (!UNPAID_REFERENCE_REGEX.test(reference)) {
      return res.status(400).json({ error: `Enter your full application reference, e.g. ${UNPAID_REFERENCE_EXAMPLE}.` });
    }
    if (!mobile) return res.status(400).json({ error: 'Enter the 10-digit mobile number used in the application.' });
    const a = await db.getUnpaidApplicationByRef(reference);
    if (!a || a.mobile !== mobile) {
      return res.status(404).json({ error: 'No application was found with this reference and mobile number. Please check both and try again.' });
    }
    const booking = a.status === 'APPROVED' ? await db.getUnpaidBookingByApplication(a.id) : null;
    res.json({ application: publicTrackView(a, booking) });
  });

  // Site Visit Entry Pass (Print -> Save as PDF on the tracking page). Issued only when the reference AND the registered
  // mobile number match, and only for an APPROVED application whose booking record exists. POST, so the mobile number
  // never appears in a URL or server log. Own rate limit; every issue is recorded in the audit trail.
  app.post('/api/unpaid-applications/pass', passLimit, async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const reference = line(req.body?.reference, 40).toUpperCase();
    const mobile = normalizeUnpaidMobile(req.body?.mobile);
    if (!UNPAID_REFERENCE_REGEX.test(reference)) {
      return res.status(400).json({ error: `Enter your full application reference, e.g. ${UNPAID_REFERENCE_EXAMPLE}.` });
    }
    if (!mobile) return res.status(400).json({ error: 'Enter the 10-digit mobile number used in the application.' });
    const a = await db.getUnpaidApplicationByRef(reference);
    // Same answer for "no such reference" and "wrong mobile": the response never confirms that a reference exists
    if (!a || a.mobile !== mobile) {
      return res.status(404).json({ error: 'No application was found with this reference and mobile number. Please check both and try again.' });
    }
    const booking = await approvedPassBooking(a);
    if (!booking) {
      return res.status(409).json({ error: 'The entry pass is available only after your request has been approved.', status: a.status });
    }
    await db.logAudit({
      admin_id: 'public', action: 'UNPAID_ENTRY_PASS_ISSUED', entity_type: 'UNPAID_APPLICATION', entity_id: a.id,
      new_value: { application_ref: a.application_ref, pass_number: booking.booking_number }, ip_address: clientIp(req)
    });
    res.json({ pass: buildEntryPass(a, booking, await db.getProject(a.project_id)) });
  });

  // ---------------- ADMIN ----------------
  const adminOf = (req: Request) => (req as any).adminUser as { id: string; email: string; role: string };
  const listFilter = (q: Record<string, string>) => ({
    search: q.search?.slice(0, 100),
    status: (UNPAID_APPLICATION_STATUSES as readonly string[]).includes(q.status) ? q.status : undefined,
    projectId: q.projectId && q.projectId !== 'all' ? q.projectId : undefined
  });

  app.get('/api/admin/unpaid-applications/summary', authenticateAdmin, async (_req: Request, res: Response) => {
    const counts = await db.countUnpaidApplicationsByStatus();
    res.json({
      enabled: isUnpaidBookingsEnabled(),
      emailConfigured: emailConfigured(),
      total: Object.values(counts).reduce((s, n) => s + n, 0),
      counts: Object.fromEntries(UNPAID_APPLICATION_STATUSES.map(s => [s, counts[s] || 0])),
      projects: (await db.listProjects(false)).map(p => ({ id: p.id, name: p.short_name || p.name }))
    });
  });

  // Declared before "/:id" so "export-csv" is never read as an application id
  app.get('/api/admin/unpaid-applications/export-csv', authenticateAdmin, async (req: Request, res: Response) => {
    const { items } = await db.listUnpaidApplications(listFilter(req.query as Record<string, string>));
    if (!items.length) return res.status(404).json({ error: 'No applications match the current filter.' });
    const ist = (iso?: string) => (iso ? new Date(iso).toLocaleString('sv-SE', { timeZone: 'Asia/Kolkata' }) : '');
    const headers = [
      'Application Reference', 'Status', 'Booking ID', 'Booking Type', 'Payment Status', 'Applicant Name', 'Mobile', 'Email',
      'City', 'State', 'PIN Code', 'Address', 'Project', 'Unit / Plot', 'Number of Units', 'Booking Amount (INR, not paid)',
      'Applied On', 'Decided On', 'Decided By', 'Decision Note'
    ];
    const rows = items.map(a => [
      a.application_ref, statusLabel(a.status), a.booking_number || '', a.booking_number ? UNPAID_BOOKING_TYPE : '',
      a.booking_number ? UNPAID_PAYMENT_STATUS : '', a.full_name, a.mobile, a.email, a.city, a.state, a.pincode, a.address,
      a.project_name, a.selected_plan, a.units_count, a.token_amount, ist(a.created_at), ist(a.reviewed_at), a.reviewed_by || '', a.decision_reason || ''
    ]);
    const admin = adminOf(req);
    await db.logAudit({ admin_id: admin.id, action: 'UNPAID_APPLICATIONS_EXPORTED', entity_type: 'UNPAID_APPLICATION', entity_id: 'export', new_value: { count: items.length, admin_email: admin.email } });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="garg-realty-unpaid-booking-applications-${new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Kolkata' })}.csv"`);
    res.setHeader('X-Export-Count', String(items.length));
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Export-Count');
    res.send(toCsv(headers, rows));
  });

  app.get('/api/admin/unpaid-applications', authenticateAdmin, async (req: Request, res: Response) => {
    const q = req.query as Record<string, string>;
    const page = Math.max(1, parseInt(q.page, 10) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(q.pageSize, 10) || 20));
    const { items, total } = await db.listUnpaidApplications({ ...listFilter(q), page, pageSize });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ applications: items.map(adminRow), pagination: { page, pageSize, total, totalPages: Math.ceil(total / pageSize) || 1 } });
  });

  const detail = async (id: string) => {
    const a = await db.getUnpaidApplication(id);
    if (!a) return null;
    const booking = await db.getUnpaidBookingByApplication(a.id);
    return { application: { ...a, status_label: statusLabel(a.status) }, booking, emailConfigured: emailConfigured() };
  };

  // Entry pass for a signed-in admin (application detail view). Same eligibility and the same buildEntryPass() as the
  // customer route; the admin sign-in replaces the customer's reference + mobile check. Every issue is audited.
  app.get('/api/admin/unpaid-applications/:id/pass', authenticateAdmin, async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const a = await db.getUnpaidApplication(req.params.id);
    if (!a) return res.status(404).json({ error: 'Application not found' });
    const booking = await approvedPassBooking(a);
    if (!booking) {
      return res.status(409).json({ error: 'An entry pass exists only for approved applications.', status: a.status });
    }
    const admin = adminOf(req);
    await db.logAudit({
      admin_id: admin.id, action: 'UNPAID_ENTRY_PASS_ISSUED_BY_ADMIN', entity_type: 'UNPAID_APPLICATION', entity_id: a.id,
      new_value: { application_ref: a.application_ref, pass_number: booking.booking_number, admin_email: admin.email }, ip_address: clientIp(req)
    });
    res.json({ pass: buildEntryPass(a, booking, await db.getProject(a.project_id)) });
  });

  app.get('/api/admin/unpaid-applications/:id', authenticateAdmin, async (req: Request, res: Response) => {
    const d = await detail(req.params.id);
    if (!d) return res.status(404).json({ error: 'Application not found' });
    const admin = adminOf(req);
    await db.logAudit({ admin_id: admin.id, action: 'UNPAID_APPLICATION_VIEWED', entity_type: 'UNPAID_APPLICATION', entity_id: d.application.id, new_value: { application_ref: d.application.application_ref, admin_email: admin.email } });
    res.setHeader('Cache-Control', 'no-store');
    res.json(d);
  });

  // Approve: creates exactly one UNPAID booking, atomically, with the application row locked.
  // A second Approve (double click, two admins, retry) finds the application no longer pending and is refused (409);
  // UNIQUE(application_id) on unpaid_bookings is the final guarantee.
  const decisionsInFlight = new Set<string>();
  app.post('/api/admin/unpaid-applications/:id/approve', authenticateAdmin, async (req: Request, res: Response) => {
    const admin = adminOf(req);
    const id = req.params.id;
    const note = block(req.body?.note, 1000);
    if (decisionsInFlight.has(id)) return res.status(409).json({ error: 'A decision for this application is already being saved. Refresh in a moment.' });
    decisionsInFlight.add(id);
    let approved!: UnpaidBookingApplication;
    let booking!: UnpaidBooking;
    try {
      await db.transaction(async tx => {
        const a = await tx.getUnpaidApplicationForUpdate(id);
        if (!a) throw httpError(404, 'Application not found');
        if (a.status !== 'PENDING_APPROVAL') {
          throw httpError(409, a.status === 'APPROVED'
            ? `This application is already approved (Booking ID ${a.booking_number}). No second booking was created.`
            : 'This application has been rejected and cannot be approved.');
        }
        if (await tx.getUnpaidBookingByApplication(a.id)) throw httpError(409, 'A booking already exists for this application. No second booking was created.');

        const project = await tx.getProject(a.project_id);
        if (!project) throw httpError(409, 'The project of this application no longer exists.');
        const available = await unitsAvailable(project, a.selected_plan, tx);
        if (available !== null && a.units_count > available) {
          throw httpError(409, available === 0
            ? `${a.selected_plan} has no units left, so this application cannot be approved.`
            : `Only ${available} unit(s) of ${a.selected_plan} are left; this application asks for ${a.units_count}.`);
        }

        const now = new Date().toISOString();
        const seq = await tx.nextUnpaidSequence('unpaid_booking_seq');
        booking = {
          id: newId('ubk'),
          booking_number: `GRG-${project.code || 'PNG'}-UNP-${istDate()}-${String(seq).padStart(4, '0')}`,
          application_id: a.id,
          application_ref: a.application_ref,
          project_id: a.project_id,
          project_name: a.project_name,
          selected_plan: a.selected_plan,
          units_count: a.units_count,
          token_amount: a.token_amount,
          total_price: a.total_price,
          full_name: a.full_name,
          mobile: a.mobile,
          email: a.email,
          payment_status: UNPAID_PAYMENT_STATUS,
          booking_type: UNPAID_BOOKING_TYPE,
          booking_status: 'CONFIRMED',
          approved_by: admin.email,
          approved_at: now,
          created_at: now,
          updated_at: now
        };
        await tx.createUnpaidBooking(booking);
        approved = {
          ...a, status: 'APPROVED', decision_reason: note || undefined, reviewed_by: admin.email, reviewed_at: now,
          booking_id: booking.id, booking_number: booking.booking_number, updated_at: now
        };
        await tx.updateUnpaidApplication(approved);
        await tx.logAudit({
          admin_id: admin.id, action: 'UNPAID_APPLICATION_APPROVED', entity_type: 'UNPAID_APPLICATION', entity_id: a.id,
          old_value: { status: a.status },
          new_value: {
            status: 'APPROVED', application_ref: a.application_ref, booking_number: booking.booking_number,
            payment_status: UNPAID_PAYMENT_STATUS, booking_type: UNPAID_BOOKING_TYPE, admin_email: admin.email
          },
          ip_address: clientIp(req)
        });
      });
    } catch (err: any) {
      if (err?.status) return res.status(err.status).json({ error: err.message });
      if (err instanceof DuplicateRecordError) return res.status(409).json({ error: 'A booking already exists for this application. No second booking was created.' });
      return sendFailure(res, err, 'The approval could not be saved. Nothing was changed.');
    } finally {
      decisionsInFlight.delete(id);
    }

    console.log(`[Unpaid Booking] ${approved.application_ref} approved -> ${booking.booking_number}`);
    // The booking is saved: the e-mail outcome is recorded separately and can never undo it
    const mail = approvalEmail(approved, booking);
    const emailStatus = await sendEmail(approved.email, mail.subject, mail.text, approved.application_ref);
    await db.updateUnpaidApplication({ ...approved, decision_email_status: emailStatus }).catch(e => console.error(`[Unpaid Booking] could not record e-mail outcome for ${approved.application_ref}: ${e?.message}`));
    res.json({ success: true, ...(await detail(id)) });
  });

  // Reject: no booking is created
  app.post('/api/admin/unpaid-applications/:id/reject', authenticateAdmin, async (req: Request, res: Response) => {
    const admin = adminOf(req);
    const id = req.params.id;
    const reason = block(req.body?.reason, 1000);
    if (reason.length < 5) return res.status(400).json({ error: 'Please give a reason for the rejection (at least 5 characters).' });
    if (decisionsInFlight.has(id)) return res.status(409).json({ error: 'A decision for this application is already being saved. Refresh in a moment.' });
    decisionsInFlight.add(id);
    let rejected!: UnpaidBookingApplication;
    try {
      await db.transaction(async tx => {
        const a = await tx.getUnpaidApplicationForUpdate(id);
        if (!a) throw httpError(404, 'Application not found');
        if (a.status !== 'PENDING_APPROVAL') {
          throw httpError(409, a.status === 'APPROVED' ? 'This application is already approved and cannot be rejected.' : 'This application is already rejected.');
        }
        const now = new Date().toISOString();
        rejected = { ...a, status: 'REJECTED', decision_reason: reason, reviewed_by: admin.email, reviewed_at: now, updated_at: now };
        await tx.updateUnpaidApplication(rejected);
        await tx.logAudit({
          admin_id: admin.id, action: 'UNPAID_APPLICATION_REJECTED', entity_type: 'UNPAID_APPLICATION', entity_id: a.id,
          old_value: { status: a.status }, new_value: { status: 'REJECTED', application_ref: a.application_ref, admin_email: admin.email },
          ip_address: clientIp(req)
        });
      });
    } catch (err: any) {
      if (err?.status) return res.status(err.status).json({ error: err.message });
      return sendFailure(res, err, 'The rejection could not be saved. Nothing was changed.');
    } finally {
      decisionsInFlight.delete(id);
    }

    console.log(`[Unpaid Booking] ${rejected.application_ref} rejected`);
    const mail = rejectionEmail(rejected, reason);
    const emailStatus = await sendEmail(rejected.email, mail.subject, mail.text, rejected.application_ref);
    await db.updateUnpaidApplication({ ...rejected, decision_email_status: emailStatus }).catch(e => console.error(`[Unpaid Booking] could not record e-mail outcome for ${rejected.application_ref}: ${e?.message}`));
    res.json({ success: true, ...(await detail(id)) });
  });
}
