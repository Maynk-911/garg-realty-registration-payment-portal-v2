/**
 * "Book Without Payment" (temporary feature) — end-to-end API tests against a running server on a TEST database.
 *   npm run test:unpaid
 *
 * NEVER run against the live database. Start the server on a test database or on the local JSON store (DB_HOST empty,
 * DATA_DIR pointing to a throwaway folder) with UNPAID_APPLICATIONS_PER_HOUR=1000 so the scenarios fit in the limit.
 * Records created here use "Unpaid Test" names and @example.com e-mails (removable with npm run db:cleanup-test for bookings;
 * unpaid applications live in their own tables).
 *
 * Second mode, for a server started with UNPAID_BOOKINGS_ENABLED=false and UNPAID_APPLICATIONS_PER_HOUR=2:
 *   UNPAID_TEST_MODE=disabled npm run test:unpaid
 * checks that the switch closes new applications (and the rate limit) while admin review and tracking keep working.
 *
 * Changes Dholera's configuration (test plots) and leaves Dholera CLOSED at the end, like tests/dholera_flow_test.ts.
 */
import '../src/server/loadEnv.js';

const BASE_URL = process.env.TEST_BASE_URL || 'http://localhost:3000';
const PANGOT = 'proj_pangot';
const DHOLERA = 'proj_dholera';
const TEST_QR = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const REF_RE = /^UBA-GRG-\d{8}-\d{4,6}-[2-9A-HJKMNP-Z]{4}$/;

const run = Date.now().toString().slice(-7);
let passed = 0;
let failed = 0;
function check(name: string, condition: boolean, detail?: unknown) {
  if (condition) { passed++; console.log(`[PASS] ${name}`); }
  else { failed++; console.error(`[FAIL] ${name}${detail !== undefined ? ' -- ' + JSON.stringify(detail).slice(0, 400) : ''}`); }
}
const call = async (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await fetch(`${BASE_URL}${url}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch {}
  return { status: res.status, data, headers: res.headers };
};
// Preferred visit date one week ahead (India date), as the entry pass form requires a date that is not in the past
const VISIT_DATE = new Date(Date.now() + 7 * 864e5).toLocaleDateString('sv-SE', { timeZone: 'Asia/Kolkata' });
const YESTERDAY = new Date(Date.now() - 864e5).toLocaleDateString('sv-SE', { timeZone: 'Asia/Kolkata' });
// The paid booking form still uses the four Pangot unit options
const PAID_CONTROL = { selectedPlan: '7 L – Co-Own' };
const mobileOf = (n: number) => `7${run}${String(n).padStart(2, '0')}`;
const applicant = (n: number, extra: Record<string, unknown> = {}) => ({
  fullName: `Unpaid Test ${n}`, mobile: mobileOf(n), email: `unpaid.test.${run}.${n}@example.com`,
  state: 'Uttarakhand', city: 'Nainital', pincode: '263001', address: 'Test Address, Mall Road',
  projectId: PANGOT, selectedPlan: 'Co-Own', numberOfUnits: 1, consent: true, termsVersion: 'unpaid-v2026.1',
  connectedEmployeeName: 'Test Employee', preferredVisitDate: VISIT_DATE,
  clientSubmissionId: `test-${run}-${n}-${Math.random().toString(36).slice(2, 10)}`, ...extra
});

async function login() {
  const r = await call('POST', '/api/admin/login', { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD });
  if (!r.data?.token) throw new Error(`admin login failed: ${r.status}`);
  return { Authorization: `Bearer ${r.data.token}` };
}

async function disabledMode() {
  console.log('--- Book Without Payment: feature switched OFF ---');
  const auth = await login();
  const cfg = await call('GET', '/api/unpaid-applications/config');
  check('D1. Config reports the feature as disabled and lists no projects', cfg.status === 200 && cfg.data.enabled === false && cfg.data.projects.length === 0, cfg.data);
  const a = await call('POST', '/api/unpaid-applications', applicant(1));
  const b = await call('POST', '/api/unpaid-applications', applicant(2));
  check('D2. New applications are refused (404) while switched off', a.status === 404 && b.status === 404, [a.status, b.status]);
  const c = await call('POST', '/api/unpaid-applications', applicant(3));
  check('D3. Per-visitor rate limit applies to the application route (429 after the limit)', c.status === 429, c.status);
  const t = await call('POST', '/api/unpaid-applications/track', { reference: 'UBA-GRG-20260101-0001-ABCD', mobile: mobileOf(1) });
  check('D4. Tracking still answers (404 for an unknown application) so existing applicants can check results', t.status === 404, t.status);
  const s = await call('GET', '/api/admin/unpaid-applications/summary', undefined, auth);
  const l = await call('GET', '/api/admin/unpaid-applications?status=', undefined, auth);
  check('D5. Admin can still open the section (summary says disabled, list works)', s.status === 200 && s.data.enabled === false && l.status === 200, [s.status, s.data?.enabled, l.status]);
  const paid = await call('POST', '/api/registration/submit', { ...applicant(4), ...PAID_CONTROL, fullName: 'Unpaid Test Paid Control', declarationSigned: true });
  check('D6. Regular paid booking still works while the feature is off', paid.status === 200 && Boolean(paid.data.order?.orderId), paid.status);
  await call('POST', '/api/admin/logout', {}, auth);
}

async function main() {
  if (process.env.UNPAID_TEST_MODE === 'disabled') return disabledMode();
  console.log('--- Book Without Payment: application, approval, separation ---');
  const auth = await login();
  check('0. Admin login', true);

  const cfg = await call('GET', '/api/unpaid-applications/config');
  const pangotCfg = cfg.data.projects?.find((p: any) => p.id === PANGOT);
  check('1. Public config: enabled, Pangot offered with its 4 unit options and ₹51,000 per unit',
    cfg.status === 200 && cfg.data.enabled === true && pangotCfg?.plans.length === 4 && pangotCfg.plans.every((p: any) => p.token_amount === 51000), cfg.data);
  check('1a. Closed Dholera is not offered', !cfg.data.projects.some((p: any) => p.id === DHOLERA));

  // Snapshot of the paid booking system, to prove applications/approvals do not touch it
  const overviewBefore = (await call('GET', '/api/admin/overview', undefined, auth)).data.metrics;
  const regsBefore = (await call('GET', '/api/admin/registrations?limit=1', undefined, auth)).data.pagination.total;

  // ---------- validation ----------
  const empty = await call('POST', '/api/unpaid-applications', {});
  check('2. Empty form is rejected with field errors (400); address fields are not required', empty.status === 400 && ['fullName', 'mobile', 'email', 'consent'].every(k => empty.data.fields?.[k]) &&
    !['address', 'city', 'state', 'pincode'].some(k => empty.data.fields?.[k]), empty.data);
  const badMobile = await call('POST', '/api/unpaid-applications', applicant(1, { mobile: '12345' }));
  const badEmail = await call('POST', '/api/unpaid-applications', applicant(1, { email: 'not-an-email' }));
  const noConsent = await call('POST', '/api/unpaid-applications', applicant(1, { consent: false }));
  const tooMany = await call('POST', '/api/unpaid-applications', applicant(1, { numberOfUnits: 5 }));
  const badPlan = await call('POST', '/api/unpaid-applications', applicant(1, { selectedPlan: 'Penthouse' }));
  const badProject = await call('POST', '/api/unpaid-applications', applicant(1, { projectId: 'proj_unknown' }));
  const closed = await call('POST', '/api/unpaid-applications', applicant(1, { projectId: DHOLERA, selectedPlan: 'anything' }));
  check('2a. Invalid mobile number rejected', badMobile.status === 400 && Boolean(badMobile.data.fields?.mobile));
  check('2b. Invalid e-mail rejected', badEmail.status === 400 && Boolean(badEmail.data.fields?.email));
  check('2c. Declaration must be accepted', noConsent.status === 400 && Boolean(noConsent.data.fields?.consent));
  check('2d. More than 4 units rejected', tooMany.status === 400 && Boolean(tooMany.data.fields?.numberOfUnits));
  check('2e. Unknown unit option rejected', badPlan.status === 400 && Boolean(badPlan.data.fields?.selectedPlan), badPlan.data);
  const oldLabel = await call('POST', '/api/unpaid-applications', applicant(1, { selectedPlan: '7 L – Co-Own' }));
  check('2h. Unit / Plot of Interest accepts only Co-Own or Full Own (individual unit labels rejected)', oldLabel.status === 400 && Boolean(oldLabel.data.fields?.selectedPlan), oldLabel.data);
  const noEmployee = await call('POST', '/api/unpaid-applications', applicant(1, { connectedEmployeeName: ' ' }));
  check('2i. Connected Employee Name is mandatory', noEmployee.status === 400 && Boolean(noEmployee.data.fields?.connectedEmployeeName), noEmployee.data);
  const noDate = await call('POST', '/api/unpaid-applications', applicant(1, { preferredVisitDate: '' }));
  const pastDate = await call('POST', '/api/unpaid-applications', applicant(1, { preferredVisitDate: YESTERDAY }));
  const badDate = await call('POST', '/api/unpaid-applications', applicant(1, { preferredVisitDate: '2026-02-30' }));
  check('2j. Preferred Date of Visit is mandatory, cannot be in the past, and must be a real date',
    [noDate, pastDate, badDate].every(r => r.status === 400 && Boolean(r.data.fields?.preferredVisitDate)), [noDate.data, pastDate.data, badDate.data]);
  const today = await call('POST', '/api/unpaid-applications', applicant(8, { preferredVisitDate: new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Kolkata' }) }));
  check('2k. Today (India date) is accepted as the visit date', today.status === 201, today.data);

  // Address section is optional: blank, partial or complete are all accepted; nothing is invented for blank fields
  const detailOf = async (reference: string) => {
    const row = (await call('GET', `/api/admin/unpaid-applications?search=${encodeURIComponent(reference)}`, undefined, auth)).data.applications[0];
    return (await call('GET', `/api/admin/unpaid-applications/${row.id}`, undefined, auth)).data.application;
  };
  const noAddr = await call('POST', '/api/unpaid-applications', applicant(10, { address: '', city: '', state: '', pincode: '' }));
  const noAddrDetail = noAddr.status === 201 ? await detailOf(noAddr.data.application.reference) : null;
  check('A1. All four address fields left blank: the application is accepted and saved with no address values (no placeholders)',
    noAddr.status === 201 && noAddrDetail && ['address', 'city', 'state', 'pincode'].every(k => noAddrDetail[k] === undefined || noAddrDetail[k] === null), [noAddr.data, noAddrDetail]);
  const { address: _a, city: _c, state: _s, pincode: _p, ...withoutAddressKeys } = applicant(11);
  const omitted = await call('POST', '/api/unpaid-applications', withoutAddressKeys);
  check('A2. Address fields omitted entirely are also accepted', omitted.status === 201, omitted.data);
  const partial = await call('POST', '/api/unpaid-applications', applicant(12, { address: '', city: 'Nainital', state: '', pincode: '' }));
  const partialDetail = partial.status === 201 ? await detailOf(partial.data.application.reference) : null;
  check('A3. Only some address fields filled: accepted, and only those are stored',
    partial.status === 201 && partialDetail?.city === 'Nainital' && !partialDetail.address && !partialDetail.state && !partialDetail.pincode, [partial.data, partialDetail]);
  const badPin = await call('POST', '/api/unpaid-applications', applicant(13, { pincode: '2630' }));
  check('A4. A PIN code that is entered must still be 6 digits (400)', badPin.status === 400 && Boolean(badPin.data.fields?.pincode), badPin.data);
  const fullAddr = await call('POST', '/api/unpaid-applications', applicant(13));
  const fullDetail = fullAddr.status === 201 ? await detailOf(fullAddr.data.application.reference) : null;
  check('A5. A complete address is still stored as entered',
    fullDetail?.address === 'Test Address, Mall Road' && fullDetail.city === 'Nainital' && fullDetail.state === 'Uttarakhand' && fullDetail.pincode === '263001', fullDetail);
  const csvBlank = await fetch(`${BASE_URL}/api/admin/unpaid-applications/export-csv?search=${encodeURIComponent(noAddr.data.application.reference)}`, { headers: auth });
  check('A6. CSV export works for an application without an address', csvBlank.status === 200 && (await csvBlank.text()).includes(noAddr.data.application.reference));
  check('2f. Unknown project rejected', badProject.status === 400 && Boolean(badProject.data.fields?.projectId));
  check('2g. Project closed for bookings is refused (409)', closed.status === 409, closed.status);

  // ---------- 1. submit ----------
  const form1 = applicant(1, { numberOfUnits: 2, whatsapp: mobileOf(1), requirement: 'Valley view', notes: 'Call after 5 pm' });
  const sub1 = await call('POST', '/api/unpaid-applications', form1);
  const ref1 = sub1.data.application?.reference;
  check('3. Customer submits an application (201) and gets a unique reference', sub1.status === 201 && REF_RE.test(ref1 || ''), sub1.data);
  check('3a. Status is Pending Approval and no payment order is created', sub1.data.application?.status === 'PENDING_APPROVAL' && sub1.data.order === undefined && !('orderId' in (sub1.data.application || {})));
  const again = await call('POST', '/api/unpaid-applications', form1);
  check('3b. The same form sent twice returns the same application (no duplicate)', again.status === 200 && again.data.duplicateRequest === true && again.data.application?.reference === ref1, again.data);
  const dup = await call('POST', '/api/unpaid-applications', applicant(1, { clientSubmissionId: `other-${run}-x1` }));
  check('3c. A second pending application with the same mobile/e-mail for the same project is refused (409)', dup.status === 409 && dup.data.code === 'DUPLICATE_PENDING', dup.data);

  // ---------- 2. admin sees it ----------
  const list = await call('GET', '/api/admin/unpaid-applications?status=PENDING_APPROVAL&pageSize=100', undefined, auth);
  const row1 = list.data.applications?.find((r: any) => r.application_ref === ref1);
  check('4. Application appears in the admin list under Pending Approval', list.status === 200 && Boolean(row1), list.data);
  const id1 = row1?.id;
  const det1 = await call('GET', `/api/admin/unpaid-applications/${id1}`, undefined, auth);
  const a1 = det1.data.application;
  check('4a. Admin sees complete customer, project and unit details, date and reference',
    a1?.full_name === 'Unpaid Test 1' && a1.mobile === `+91${mobileOf(1)}` && a1.email === form1.email && a1.address === form1.address && a1.city === 'Nainital' &&
    a1.pincode === '263001' && a1.project_name === 'Pangot' && a1.selected_plan === 'Co-Own' && a1.units_count === 2 && a1.token_amount === 102000 &&
    a1.connected_employee_name === 'Test Employee' && a1.preferred_visit_date === VISIT_DATE &&
    a1.requirement === 'Valley view' && Boolean(a1.created_at) && a1.application_ref === ref1, a1);
  check('4b. Admin endpoints require sign-in (401)',
    (await call('GET', '/api/admin/unpaid-applications')).status === 401 && (await call('POST', `/api/admin/unpaid-applications/${id1}/approve`, {})).status === 401);
  const summary = await call('GET', '/api/admin/unpaid-applications/summary', undefined, auth);
  check('4c. Summary counts pending applications', summary.status === 200 && summary.data.counts.PENDING_APPROVAL >= 1, summary.data);

  // ---------- 3. pending creates no booking ----------
  check('5. Pending application has no booking', det1.data.booking === null);
  const trackPending = await call('POST', '/api/unpaid-applications/track', { reference: ref1.toLowerCase(), mobile: mobileOf(1) });
  check('5a. Customer tracking shows Pending Approval and no booking confirmation', trackPending.status === 200 && trackPending.data.application.status === 'PENDING_APPROVAL' && trackPending.data.application.booking === null, trackPending.data);
  check('5b. Tracking requires the registered mobile number (wrong mobile -> 404)', (await call('POST', '/api/unpaid-applications/track', { reference: ref1, mobile: mobileOf(99) })).status === 404);
  check('5c. Malformed reference is rejected (400)', (await call('POST', '/api/unpaid-applications/track', { reference: 'GRG-PNG-1', mobile: mobileOf(1) })).status === 400);
  check('5d. Tracking never reveals internal fields', !('ip_address' in trackPending.data.application) && !('reviewed_by' in trackPending.data.application) && !('email' in trackPending.data.application));

  // ---------- 4/5. approve -> UNPAID booking ----------
  const appr = await call('POST', `/api/admin/unpaid-applications/${id1}/approve`, { note: 'Approved in test' }, auth);
  const booking1 = appr.data.booking;
  check('6. Admin approves the application (200)', appr.status === 200 && appr.data.application?.status === 'APPROVED', appr.data);
  check('6a. A booking is created with a unique Booking ID marked UNP', /^GRG-PNG-UNP-\d{8}-\d{4,6}$/.test(booking1?.booking_number || ''), booking1);
  check('6b. Booking payment status is UNPAID, type UNPAID_ADMIN_APPROVED, status CONFIRMED',
    booking1?.payment_status === 'UNPAID' && booking1.booking_type === 'UNPAID_ADMIN_APPROVED' && booking1.booking_status === 'CONFIRMED', booking1);
  check('6c. Booking carries the application\'s customer, project and unit', booking1?.full_name === 'Unpaid Test 1' && booking1.selected_plan === 'Co-Own' && booking1.units_count === 2 && booking1.application_ref === ref1);
  check('6d. Application links to the booking', appr.data.application?.booking_number === booking1?.booking_number);
  check('6e. Decision e-mail outcome recorded (SMTP not configured in tests)', appr.data.application?.decision_email_status === 'NOT_CONFIGURED', appr.data.application?.decision_email_status);

  // ---------- 8. cannot approve twice ----------
  const appr2 = await call('POST', `/api/admin/unpaid-applications/${id1}/approve`, {}, auth);
  const det1b = await call('GET', `/api/admin/unpaid-applications/${id1}`, undefined, auth);
  check('7. Approving the same application again is refused (409) and no second booking is created',
    appr2.status === 409 && det1b.data.booking?.booking_number === booking1?.booking_number, appr2.data);
  check('7a. An approved application cannot be rejected afterwards (409)', (await call('POST', `/api/admin/unpaid-applications/${id1}/reject`, { reason: 'Changed my mind' }, auth)).status === 409);

  // Two simultaneous Approve clicks on a fresh application: exactly one booking
  const sub2 = await call('POST', '/api/unpaid-applications', applicant(2, { selectedPlan: 'Full Own' }));
  const id2 = (await call('GET', `/api/admin/unpaid-applications?search=${encodeURIComponent(sub2.data.application.reference)}`, undefined, auth)).data.applications[0].id;
  const race = await Promise.all([1, 2, 3].map(() => call('POST', `/api/admin/unpaid-applications/${id2}/approve`, {}, auth)));
  const okCount = race.filter(r => r.status === 200).length;
  const csv = await fetch(`${BASE_URL}/api/admin/unpaid-applications/export-csv?search=${encodeURIComponent(sub2.data.application.reference)}`, { headers: auth }).then(r => r.text());
  const bookingIdsInCsv = csv.match(/GRG-PNG-UNP-\d{8}-\d+/g) || [];
  check('7b. Three simultaneous Approve requests: exactly one succeeds, the others get 409, one Booking ID exists',
    okCount === 1 && race.filter(r => r.status === 409).length === 2 && new Set(bookingIdsInCsv).size === 1, race.map(r => r.status));

  // ---------- customer sees confirmation only after approval ----------
  const trackApproved = await call('POST', '/api/unpaid-applications/track', { reference: ref1, mobile: `+91 ${mobileOf(1)}` });
  const tb = trackApproved.data.application?.booking;
  check('8. After approval the customer sees the booking confirmation with Booking ID and UNPAID status',
    trackApproved.status === 200 && trackApproved.data.application.status === 'APPROVED' && tb?.booking_number === booking1?.booking_number && tb.payment_status === 'UNPAID', trackApproved.data);

  // ---------- 6/7. reject -> no booking ----------
  const sub3 = await call('POST', '/api/unpaid-applications', applicant(3, { selectedPlan: 'Full Own' }));
  const ref3 = sub3.data.application.reference;
  const id3 = (await call('GET', `/api/admin/unpaid-applications?search=${encodeURIComponent(ref3)}`, undefined, auth)).data.applications[0].id;
  check('9. Rejecting without a reason is refused (400)', (await call('POST', `/api/admin/unpaid-applications/${id3}/reject`, { reason: '' }, auth)).status === 400);
  const rej = await call('POST', `/api/admin/unpaid-applications/${id3}/reject`, { reason: 'Documents could not be verified' }, auth);
  check('9a. Admin rejects the application (200, status Rejected)', rej.status === 200 && rej.data.application?.status === 'REJECTED' && rej.data.application.decision_reason === 'Documents could not be verified', rej.data);
  check('9b. Rejected application has no booking', rej.data.booking === null && !rej.data.application.booking_number);
  check('9c. A rejected application cannot be approved later (409)', (await call('POST', `/api/admin/unpaid-applications/${id3}/approve`, {}, auth)).status === 409);
  check('9d. Rejected application cannot be rejected twice (409)', (await call('POST', `/api/admin/unpaid-applications/${id3}/reject`, { reason: 'Again please' }, auth)).status === 409);
  const trackRejected = await call('POST', '/api/unpaid-applications/track', { reference: ref3, mobile: mobileOf(3) });
  check('9e. Customer tracking shows Rejected with no booking', trackRejected.data.application?.status === 'REJECTED' && trackRejected.data.application.booking === null);
  const reapply = await call('POST', '/api/unpaid-applications', applicant(3, { selectedPlan: 'Full Own', clientSubmissionId: `re-${run}-3abcdef` }));
  check('9f. After a rejection the customer may apply again', reapply.status === 201, reapply.status);

  // ---------- Site Visit Entry Pass: tracking details and the downloadable pass ----------
  const passCall = (reference: string, mobile: string) => call('POST', '/api/unpaid-applications/pass', { reference, mobile });
  const trackRej = await call('POST', '/api/unpaid-applications/track', { reference: ref3, mobile: mobileOf(3) });
  check('P1. Rejected request: tracking shows the rejection reason and the preferred visit date',
    trackRej.data.application?.rejection_reason === 'Documents could not be verified' && trackRej.data.application.preferred_visit_date === VISIT_DATE, trackRej.data);
  const trackOk = await call('POST', '/api/unpaid-applications/track', { reference: ref1, mobile: mobileOf(1) });
  check('P2. Approved request: tracking shows the visit date; the internal approval note is never shown',
    trackOk.data.application?.preferred_visit_date === VISIT_DATE && trackOk.data.application.rejection_reason === undefined && !JSON.stringify(trackOk.data).includes('Approved in test'), trackOk.data);
  const trackPendingPass = await call('POST', '/api/unpaid-applications/track', { reference: reapply.data.application.reference, mobile: mobileOf(3) });
  check('P3. Pending request: tracking shows the preferred visit date, no reason', trackPendingPass.data.application?.preferred_visit_date === VISIT_DATE && trackPendingPass.data.application.rejection_reason === undefined, trackPendingPass.data);

  const passPending = await passCall(reapply.data.application.reference, mobileOf(3));
  check('P4. No entry pass while the request is pending (409)', passPending.status === 409 && !passPending.data.pass, passPending.data);
  const passRejected = await passCall(ref3, mobileOf(3));
  check('P5. No entry pass for a rejected request (409)', passRejected.status === 409 && !passRejected.data.pass, passRejected.data);
  const passWrongMobile = await passCall(ref1, mobileOf(98));
  const passUnknownRef = await passCall('UBA-GRG-20260101-9999-ABCD', mobileOf(1));
  check('P6. Wrong mobile and unknown reference both get the same 404 (no pass, existence not revealed)',
    passWrongMobile.status === 404 && passUnknownRef.status === 404 && passWrongMobile.data.error === passUnknownRef.data.error && !passWrongMobile.data.pass, [passWrongMobile.data, passUnknownRef.data]);
  const passBad = await passCall('GRG-PNG-1', mobileOf(1));
  const passNoMobile = await passCall(ref1, '');
  check('P7. Malformed reference or missing mobile is rejected (400)', passBad.status === 400 && passNoMobile.status === 400);
  const passGet = await fetch(`${BASE_URL}/api/unpaid-applications/pass?reference=${ref1}&mobile=${mobileOf(1)}`);
  check('P8. The pass cannot be fetched with a GET / URL parameters (POST only)', !(passGet.headers.get('content-type') || '').includes('application/json'));

  const passOk = await passCall(ref1, `+91 ${mobileOf(1)}`);
  const p = passOk.data.pass;
  check('P9. Approved request: the pass is issued after verifying reference + mobile (200)', passOk.status === 200 && Boolean(p), passOk.data);
  check('P10. The pass carries name, pass number (= Booking ID), project, location, interest, visit date, employee and approval date',
    p?.full_name === 'Unpaid Test 1' && p.pass_number === booking1.booking_number && p.application_ref === ref1 && /Pangot/.test(p.project_name) &&
    Boolean(p.project_location) && p.interested_in === 'Co-Own' && p.units_count === 2 && p.preferred_visit_date === VISIT_DATE &&
    p.connected_employee_name === 'Test Employee' && p.approved_at === booking1.approved_at, p);
  check('P11. The pass masks the mobile number and contains no e-mail, address, amounts or admin notes',
    p?.mobile_masked?.endsWith(mobileOf(1).slice(-4)) && !JSON.stringify(p).includes(mobileOf(1)) &&
    !['email', 'address', 'token_amount', 'total_price', 'decision_reason', 'reviewed_by', 'ip_address'].some(k => k in p) &&
    !JSON.stringify(p).includes('example.com') && !JSON.stringify(p).includes('Approved in test'), p);
  const passAgain = (await passCall(ref1, mobileOf(1))).data.pass;
  const passOther = (await passCall(sub2.data.application.reference, mobileOf(2))).data.pass;
  check('P12. Verification code: 16 characters, stable for the same pass, different for another pass',
    /^[0-9A-F]{16}$/.test(p?.verification_code || '') && passAgain?.verification_code === p.verification_code && passOther?.verification_code && passOther.verification_code !== p.verification_code,
    [p?.verification_code, passAgain?.verification_code, passOther?.verification_code]);

  // ---------- Admin: View / Download Pass (application detail view) ----------
  const adminPass = (id: string, headers: Record<string, string> = auth) => call('GET', `/api/admin/unpaid-applications/${id}/pass`, undefined, headers);
  const noAuth = await adminPass(id1, {});
  const badToken = await adminPass(id1, { Authorization: 'Bearer forged.0000000000000000000000000000000000000000000000000000000000000000' });
  check('AP1. Admin pass requires an admin sign-in (no token / forged token -> 401, no pass)',
    noAuth.status === 401 && badToken.status === 401 && !noAuth.data?.pass && !badToken.data?.pass, [noAuth.status, badToken.status]);
  check('AP2. Unknown application -> 404', (await adminPass('uba_doesnotexist000000000000')).status === 404);
  const pendingId = (await call('GET', `/api/admin/unpaid-applications?search=${encodeURIComponent(reapply.data.application.reference)}`, undefined, auth)).data.applications[0].id;
  const apPending = await adminPass(pendingId);
  const apRejected = await adminPass(id3);
  check('AP3. No pass for pending or rejected applications, even for an admin (409)',
    apPending.status === 409 && apRejected.status === 409 && !apPending.data.pass && !apRejected.data.pass, [apPending.data, apRejected.data]);
  const apOk = await adminPass(id1);
  const ap = apOk.data?.pass;
  const { issued_at: _i1, ...customerFacts } = p || {};
  const { issued_at: _i2, ...adminFacts } = ap || {};
  check('AP4. Approved application: the admin gets the same pass as the customer (same facts, pass number and verification code)',
    apOk.status === 200 && JSON.stringify(adminFacts) === JSON.stringify(customerFacts) && ap.verification_code === p.verification_code && ap.pass_number === booking1.booking_number,
    [adminFacts, customerFacts]);
  check('AP5. The admin pass response is not cached', (await fetch(`${BASE_URL}/api/admin/unpaid-applications/${id1}/pass`, { headers: auth })).headers.get('cache-control') === 'no-store');

  // ---------- separation from the paid booking system ----------
  const overviewAfter = (await call('GET', '/api/admin/overview', undefined, auth)).data.metrics;
  const regsAfter = (await call('GET', '/api/admin/registrations?limit=1', undefined, auth)).data.pagination.total;
  check('10. No registration (paid-flow booking) was created by applications or approvals', regsAfter === regsBefore, [regsBefore, regsAfter]);
  check('10a. Paid-booking KPIs (count, paid, pending, revenue) are unchanged',
    ['totalRegistrations', 'paidRegistrations', 'pendingPayments', 'failedPayments', 'totalRevenue'].every(k => overviewAfter[k] === overviewBefore[k]), { overviewBefore, overviewAfter });
  check('10b. Unpaid Booking ID is not a paid booking: public booking lookup and receipt return 404',
    (await call('GET', `/api/registration/${booking1.booking_number}`)).status === 404 && (await call('GET', `/api/registration/${booking1.booking_number}/receipt`)).status === 404);
  const utrOnApp = await call('POST', '/api/payment/submit-qr-utr', { registrationId: id1, utrNumber: `UTR${run}99` });
  const utrOnBooking = await call('POST', '/api/payment/submit-qr-utr', { registrationId: booking1.id, utrNumber: `UTR${run}98` });
  check('10c. A UTR cannot be submitted against an application or unpaid booking (404: no payment flow)', utrOnApp.status === 404 && utrOnBooking.status === 404, [utrOnApp.status, utrOnBooking.status]);
  check('10d. Payment verification does not see unpaid bookings (404)', (await call('POST', '/api/admin/verify-payment', { registrationId: booking1.id, verified: true }, auth)).status === 404);
  check('10e. Payment retry does not see applications (404)', (await call('POST', '/api/payment/retry', { registrationId: id1 })).status === 404);

  // ---------- Dholera inventory: approved unpaid bookings hold units; paid inventory rule unchanged ----------
  const plot = `Unpaid Test Plot ${run}`;
  // Plots that already have bookings (e.g. from tests/dholera_flow_test.ts) cannot be removed: keep them, hidden
  const existingPlans = ((await call('GET', '/api/admin/projects', undefined, auth)).data.projects.find((p: any) => p.id === DHOLERA)?.ownership_plans || [])
    .map((pl: any) => ({ id: pl.id, label: pl.label, size: pl.size, total_price: pl.total_price, token_amount: pl.token_amount, inventory: pl.inventory, active: false }));
  const savedPlan = await call('PUT', `/api/admin/projects/${DHOLERA}`, {
    display_name: 'Dholera – Smart City Plots, Gujarat', location: 'Dholera, Gujarat', tagline: 'Test', description: 'Test', features: [],
    payee_name: 'Test Payee Pvt Ltd', refund_policy: 'TEST refund policy: token refundable within 7 days of booking.',
    ownership_plans: [...existingPlans, { label: plot, size: '200 Sq. Yd', total_price: 1000000, token_amount: 21000, inventory: 1 }]
  }, auth);
  await call('POST', `/api/admin/projects/${DHOLERA}/payment-qr`, { imageDataUrl: TEST_QR }, auth);
  const opened = await call('POST', `/api/admin/projects/${DHOLERA}/booking-status`, { enabled: true, confirmVerified: true }, auth);
  check('11. (setup) Dholera opened with one test plot, inventory 1', savedPlan.status === 200 && opened.status === 200, [savedPlan.status, opened.status, opened.data]);
  const dCfg = (await call('GET', '/api/unpaid-applications/config')).data.projects.find((p: any) => p.id === DHOLERA);
  check('11a. Open Dholera is offered with its plot, token and availability', dCfg?.plans.length === 1 && dCfg.plans[0].label === plot && dCfg.plans[0].token_amount === 21000 && dCfg.plans[0].available === 1, dCfg);
  const dA = await call('POST', '/api/unpaid-applications', applicant(5, { projectId: DHOLERA, selectedPlan: 'Full Own', numberOfUnits: 2 }));
  check('11b. Dholera entry pass request with an ownership type is accepted', dA.status === 201 && dA.data.application?.selected_plan === 'Full Own', dA.data);
  const idOf = async (ref: string) => (await call('GET', `/api/admin/unpaid-applications?search=${encodeURIComponent(ref)}`, undefined, auth)).data.applications[0].id;
  const dId = await idOf(dA.data.application.reference);
  const dDetail = (await call('GET', `/api/admin/unpaid-applications/${dId}`, undefined, auth)).data.application;
  check('11c. Admin review shows the ownership type, employee name and visit date (no plot price is recorded for Dholera)',
    dDetail?.selected_plan === 'Full Own' && dDetail.connected_employee_name === 'Test Employee' && dDetail.preferred_visit_date === VISIT_DATE && dDetail.token_amount === 0, dDetail);
  const apA = await call('POST', `/api/admin/unpaid-applications/${dId}/approve`, {}, auth);
  check('11d. Approval creates the unpaid booking as before (Booking ID GRG-DHL-UNP-…, UNPAID)',
    apA.status === 200 && /^GRG-DHL-UNP-/.test(apA.data.booking?.booking_number || '') && apA.data.booking?.payment_status === 'UNPAID', [apA.status, apA.data]);
  const adminProjects = (await call('GET', '/api/admin/projects', undefined, auth)).data.projects;
  const dPlan = adminProjects.find((p: any) => p.id === DHOLERA).ownership_plans.find((p: any) => p.label === plot);
  check('11e. Paid-flow inventory figures are unchanged by the unpaid booking (held 0, available 1)', dPlan.held === 0 && dPlan.available === 1, dPlan);
  await call('POST', `/api/admin/projects/${DHOLERA}/booking-status`, { enabled: false }, auth);

  // ---------- paid booking still works end to end ----------
  const paid = await call('POST', '/api/registration/submit', { ...applicant(7), ...PAID_CONTROL, fullName: 'Unpaid Test Paid Control', declarationSigned: true });
  const utr = `TESTUTR${run}7`;
  const paidUtr = await call('POST', '/api/payment/submit-qr-utr', { registrationId: paid.data.registrationId, utrNumber: utr });
  const verify = await call('POST', '/api/admin/verify-payment', { registrationId: paid.data.registrationId, verified: true }, auth);
  const receipt = await call('GET', `/api/registration/${paid.data.registrationId}/receipt`);
  check('12. Regular paid booking still works: order created, UTR submitted, payment verified, receipt issued',
    paid.status === 200 && Boolean(paid.data.order?.orderId) && paidUtr.status === 200 && verify.status === 200 && verify.data.registration?.payment_status === 'PAID' && receipt.status === 200,
    [paid.status, paidUtr.status, verify.status, receipt.status]);
  check('12a. Paid booking ID keeps the existing format (no UNP marker)', /^GRG-PNG-\d{8}-\d{4,}$/.test(paid.data.registrationNumber || ''), paid.data.registrationNumber);

  // ---------- audit + export ----------
  const audit = (await call('GET', '/api/admin/audit-logs', undefined, auth)).data.auditLogs.map((a: any) => a.action);
  check('13p. Every issued entry pass is recorded in the audit trail', audit.includes('UNPAID_ENTRY_PASS_ISSUED'), audit.slice(0, 20));
  const adminPassAudit = (await call('GET', '/api/admin/audit-logs', undefined, auth)).data.auditLogs.find((l: any) => l.action === 'UNPAID_ENTRY_PASS_ISSUED_BY_ADMIN');
  check('13q. Admin pass downloads are audited with the admin and the pass number',
    adminPassAudit?.new_value?.pass_number === booking1.booking_number && Boolean(adminPassAudit.new_value.admin_email) && Boolean(adminPassAudit.admin_id), adminPassAudit);
  check('13. Submissions, approvals and rejections are in the audit trail',
    ['UNPAID_APPLICATION_SUBMITTED', 'UNPAID_APPLICATION_APPROVED', 'UNPAID_APPLICATION_REJECTED'].every(x => audit.includes(x)), audit.slice(0, 20));
  const csvAll = await fetch(`${BASE_URL}/api/admin/unpaid-applications/export-csv?status=APPROVED`, { headers: auth });
  const csvText = await csvAll.text();
  check('13a. CSV export of approved applications includes the Booking ID and UNPAID payment status',
    csvAll.status === 200 && csvText.includes(booking1.booking_number) && csvText.includes('"UNPAID"') && csvText.includes('UNPAID_ADMIN_APPROVED'));
  check('13b. Export requires sign-in (401)', (await fetch(`${BASE_URL}/api/admin/unpaid-applications/export-csv`)).status === 401);

  await call('POST', '/api/admin/logout', {}, auth);
}

main()
  .then(() => {
    console.log(`\nUnpaid booking test run complete: ${passed} Passed, ${failed} Failed.`);
    if (failed > 0) process.exitCode = 1;
  })
  .catch(err => { console.error('Test run aborted:', err); process.exitCode = 1; });
