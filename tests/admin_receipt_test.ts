/**
 * Admin "View / Download Receipt" for paid registrations — API tests against a running server on a TEST database.
 *   npm run test:admin-receipt
 *
 * Never run against the live database. Records use @example.com e-mails (removable with npm run db:cleanup-test).
 * Checks: admin sign-in required; receipt only for admin-verified payments (pending, rejected, cancelled -> none);
 * the admin receipt is exactly the receipt the customer gets; every admin download is audited.
 */
import '../src/server/loadEnv.js';

const BASE_URL = process.env.TEST_BASE_URL || 'http://localhost:3000';
const run = Date.now().toString().slice(-7);
let passed = 0;
let failed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (ok) { passed++; console.log(`[PASS] ${name}`); }
  else { failed++; console.error(`[FAIL] ${name}${detail !== undefined ? ' -- ' + JSON.stringify(detail).slice(0, 400) : ''}`); }
};
const call = async (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await fetch(`${BASE_URL}${url}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch {}
  return { status: res.status, data, headers: res.headers };
};
const booking = async (n: number) => {
  const r = await call('POST', '/api/registration/submit', {
    fullName: `Receipt Test ${n}`, mobile: `7${run}${String(n).padStart(2, '0')}`, email: `receipt.test.${run}.${n}@example.com`,
    city: 'Nainital', state: 'Uttarakhand', pincode: '263001', address: 'Test Address', projectId: 'proj_pangot',
    selectedPlan: '7 L – Co-Own', numberOfUnits: 1, consent: true, declarationSigned: true
  });
  if (r.status !== 200) throw new Error(`booking ${n} not created: ${r.status} ${JSON.stringify(r.data)}`);
  const utr = await call('POST', '/api/payment/submit-qr-utr', { registrationId: r.data.registrationId, utrNumber: `RCPT${run}${n}` });
  if (utr.status !== 200) throw new Error(`UTR for booking ${n} not saved: ${utr.status}`);
  return { id: r.data.registrationId as string, number: r.data.registrationNumber as string };
};

async function main() {
  console.log('--- Admin receipt download (paid registrations) ---');
  const login = await call('POST', '/api/admin/login', { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD });
  const auth = { Authorization: `Bearer ${login.data?.token}` };
  check('0. Admin login', Boolean(login.data?.token));

  const paid = await booking(1);
  const adminReceipt = (id: string, headers: Record<string, string> = auth) => call('GET', `/api/admin/registration/${encodeURIComponent(id)}/receipt`, undefined, headers);

  // Pending (UTR submitted, not verified): no receipt for anyone
  const pendingAdmin = await adminReceipt(paid.id);
  const pendingPublic = await call('GET', `/api/registration/${paid.id}/receipt`);
  check('1. Pending payment: no verified receipt for the admin (409) or the customer (403)',
    pendingAdmin.status === 409 && !pendingAdmin.data.receipt && pendingPublic.status === 403, [pendingAdmin.data, pendingPublic.status]);

  // Authorization
  const noAuth = await adminReceipt(paid.id, {});
  const forged = await adminReceipt(paid.id, { Authorization: 'Bearer forged.0000000000000000000000000000000000000000000000000000000000000000' });
  check('2. Admin receipt requires an admin sign-in (no token / forged token -> 401)', noAuth.status === 401 && forged.status === 401 && !noAuth.data?.receipt);
  check('3. Unknown booking -> 404', (await adminReceipt('reg_doesnotexist')).status === 404);

  // Verify, then compare with the customer's receipt
  const verify = await call('POST', '/api/admin/verify-payment', { registrationId: paid.id, verified: true }, auth);
  check('4. (setup) Payment verified by the admin', verify.status === 200 && verify.data.registration?.payment_status === 'PAID', verify.data);
  const pub = await call('GET', `/api/registration/${paid.id}/receipt`);
  const adm = await adminReceipt(paid.id);
  check('5. Verified payment: the admin gets the receipt (200)', adm.status === 200 && Boolean(adm.data.receipt), adm.data);
  check('6. The admin receipt is exactly the customer receipt (receipt no., amount, UTR, verification date and code)',
    pub.status === 200 && JSON.stringify(adm.data.receipt) === JSON.stringify(pub.data.receipt) &&
    adm.data.receipt.receipt_number === `RCPT-${paid.number}` && adm.data.receipt.utr_number === `RCPT${run}1` && /^[0-9A-F]{16}$/.test(adm.data.receipt.verification_code),
    [adm.data.receipt, pub.data.receipt]);
  const byNumber = await adminReceipt(paid.number.toLowerCase());
  check('7. The admin can also open it by Booking ID', byNumber.status === 200 && byNumber.data.receipt?.verification_code === adm.data.receipt.verification_code);
  check('8. The admin receipt response is not cached', adm.headers.get('cache-control') === 'no-store');

  // Rejected payment: no receipt
  const rejected = await booking(2);
  await call('POST', '/api/admin/verify-payment', { registrationId: rejected.id, verified: false }, auth);
  const rej = await adminReceipt(rejected.id);
  check('9. Rejected payment: no verified receipt (409)', rej.status === 409 && !rej.data.receipt, rej.data);

  // Verified then cancelled (payment status CANCELLED): no receipt, same rule as for the customer
  const cancelled = await booking(3);
  await call('POST', '/api/admin/verify-payment', { registrationId: cancelled.id, verified: true }, auth);
  await call('PATCH', `/api/admin/registration/${cancelled.id}/status`, { registrationStatus: 'CANCELLED', paymentStatus: 'CANCELLED' }, auth);
  const can = await adminReceipt(cancelled.id);
  const canPublic = await call('GET', `/api/registration/${cancelled.id}/receipt`);
  check('10. Cancelled booking: no verified receipt for the admin (409) or the customer (403)', can.status === 409 && canPublic.status === 403, [can.status, canPublic.status]);

  // Audit trail
  const audit = (await call('GET', '/api/admin/audit-logs', undefined, auth)).data.auditLogs || [];
  const entry = audit.find((l: any) => l.action === 'PAID_RECEIPT_ISSUED_BY_ADMIN' && l.entity_id === paid.id);
  check('11. Admin receipt downloads are audited with the admin, booking and receipt number',
    entry?.new_value?.receipt_number === `RCPT-${paid.number}` && entry.new_value.registration_number === paid.number && Boolean(entry.new_value.admin_email), entry);

  await call('POST', '/api/admin/logout', {}, auth);
}

main()
  .then(() => { console.log(`\nAdmin receipt test run complete: ${passed} Passed, ${failed} Failed.`); if (failed > 0) process.exitCode = 1; })
  .catch(err => { console.error('Test run aborted:', err); process.exitCode = 1; });
