/**
 * Regression test: when Razorpay webhooks are NOT configured, /api/payment/webhook cannot mark a booking paid.
 *   npm run test:webhook-disabled
 *
 * Start a server on a TEST database with RAZORPAY_WEBHOOK_SECRET empty or set to the public placeholder from .env.example
 * ("your_razorpay_webhook_secret"), and ALLOW_SIMULATED_PAYMENTS not "true". Never run against the live database.
 * The attack checked here: a "payment.captured" event signed with the publicly known placeholder secret, for a real order.
 * Also confirms the QR + UTR flow and admin verification are unaffected. Records use @example.com e-mails.
 */
import '../src/server/loadEnv.js';
import crypto from 'crypto';

const BASE_URL = process.env.TEST_BASE_URL || 'http://localhost:3000';
const run = Date.now().toString().slice(-7);
let passed = 0;
let failed = 0;
const check = (name: string, ok: boolean, detail?: unknown) => {
  if (ok) { passed++; console.log(`[PASS] ${name}`); }
  else { failed++; console.error(`[FAIL] ${name}${detail !== undefined ? ' -- ' + JSON.stringify(detail).slice(0, 300) : ''}`); }
};
const call = async (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await fetch(`${BASE_URL}${url}`, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch {}
  return { status: res.status, data };
};
const signedWebhook = (secret: string, orderId: string, eventId: string) => {
  const raw = JSON.stringify({
    id: eventId, entity: 'event', event: 'payment.captured',
    payload: { payment: { entity: { id: `pay_fake_${run}`, order_id: orderId, amount: 5100000, currency: 'INR', status: 'captured', method: 'upi' } } }
  });
  return { raw, signature: crypto.createHmac('sha256', secret).update(raw).digest('hex') };
};

async function main() {
  console.log('--- Razorpay webhook disabled when not configured ---');
  const reg = await call('POST', '/api/registration/submit', {
    fullName: 'Webhook Test Customer', mobile: `7${run}55`, email: `webhook.test.${run}@example.com`, city: 'Nainital', state: 'Uttarakhand',
    pincode: '263001', address: 'Test Address', projectId: 'proj_pangot', selectedPlan: '7 L – Co-Own', numberOfUnits: 1, consent: true, declarationSigned: true
  });
  const orderId = reg.data?.order?.orderId;
  check('0. (setup) A normal booking is created with its order', reg.status === 200 && Boolean(orderId), reg.data);

  for (const secret of ['your_razorpay_webhook_secret', 'rzp_webhook_secret_default', '']) {
    const { raw, signature } = signedWebhook(secret, orderId, `evt_fake_${run}_${secret.length}`);
    const res = await fetch(`${BASE_URL}/api/payment/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-razorpay-signature': signature }, body: raw });
    check(`1. Fake "payment captured" webhook signed with ${secret ? `the public value "${secret}"` : 'an empty secret'} is refused (401)`, res.status === 401, res.status);
  }
  const unsigned = await fetch(`${BASE_URL}/api/payment/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"event":"payment.captured"}' });
  check('1a. Unsigned webhook is refused (401)', unsigned.status === 401, unsigned.status);

  const after = await call('GET', `/api/registration/${reg.data.registrationId}`);
  check('2. The booking was NOT marked paid (still PENDING, nothing received)',
    after.data?.registration?.payment_status === 'PENDING' && after.data.registration.total_payment_received === 0, after.data?.registration?.payment_status);

  // QR + UTR flow and admin verification are unaffected
  const utr = await call('POST', '/api/payment/submit-qr-utr', { registrationId: reg.data.registrationId, utrNumber: `WHTEST${run}` });
  check('3. Customer can still submit the UTR (QR payment flow unchanged)', utr.status === 200 && utr.data.status === 'PENDING', utr.data);
  const login = await call('POST', '/api/admin/login', { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD });
  const auth = { Authorization: `Bearer ${login.data?.token}` };
  const verify = await call('POST', '/api/admin/verify-payment', { registrationId: reg.data.registrationId, verified: true }, auth);
  const receipt = await call('GET', `/api/registration/${reg.data.registrationId}/receipt`);
  check('4. Admin verification still marks it PAID and issues the receipt', verify.status === 200 && verify.data.registration?.payment_status === 'PAID' && receipt.status === 200, [verify.status, receipt.status]);

  const audit = await call('GET', '/api/admin/audit-logs', undefined, auth);
  check('5. Refused webhooks were not stored as processed events', !(audit.data?.webhookEvents || []).some((e: any) => String(e.id).startsWith(`evt_fake_${run}`) && e.processed), audit.data?.webhookEvents?.slice(0, 3));
  await call('POST', '/api/admin/logout', {}, auth);
}

main()
  .then(() => { console.log(`\nWebhook-disabled test run complete: ${passed} Passed, ${failed} Failed.`); if (failed > 0) process.exitCode = 1; })
  .catch(err => { console.error('Test run aborted:', err); process.exitCode = 1; });
