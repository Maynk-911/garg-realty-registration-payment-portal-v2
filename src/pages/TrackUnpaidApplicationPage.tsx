import React, { useState } from 'react';
import { AlertCircle, ArrowLeft, BadgeCheck, Clock, Info, Search, XCircle } from 'lucide-react';
import { UNPAID_REFERENCE_EXAMPLE } from '../unpaidBookingOptions.js';

// Site Visit Entry Pass tracking (customer-facing name of the temporary "Book Without Payment" feature): the customer checks
// their request with the reference AND the registered mobile number. The pass number (the unpaid booking's Booking ID) is shown
// only after admin approval.

interface Props {
  onNavigateHome: () => void;
}

interface TrackedApplication {
  reference: string;
  status: 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED';
  status_label: string;
  full_name: string;
  project_name: string;
  selected_plan: string;
  units_count: number;
  token_amount: number;
  submitted_at: string;
  decided_at?: string;
  booking: null | {
    booking_number: string;
    booking_status: string;
    payment_status: string;
    booking_type_label: string;
    approved_at: string;
  };
}

const ist = (iso?: string) => (iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) : '—');
const inputCls = 'w-full px-3.5 py-2.5 text-xs sm:text-sm rounded-lg border border-slate-300 focus:outline-none focus:ring-1 focus:ring-[#0f5973]';

export const TrackUnpaidApplicationPage: React.FC<Props> = ({ onNavigateHome }) => {
  const [reference, setReference] = useState('');
  const [mobile, setMobile] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<TrackedApplication | null>(null);

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setResult(null);
    if (!reference.trim() || !mobile.trim()) {
      setError('Enter both your application reference and your mobile number.');
      return;
    }
    setLoading(true);
    try {
      const res = await fetch('/api/unpaid-applications/track', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reference: reference.trim(), mobile: mobile.trim() })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'No entry pass request was found.');
      setResult(data.application);
    } catch (err: any) {
      setError(err instanceof TypeError ? 'Could not reach the server. Please check your connection and try again.' : err.message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-[calc(100vh-80px)] bg-slate-50 py-8 sm:py-10 px-4">
      <div className="max-w-xl mx-auto">
        <button type="button" onClick={onNavigateHome} className="mb-4 inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-800 cursor-pointer">
          <ArrowLeft className="w-3.5 h-3.5" /><span>Back to projects</span>
        </button>

        <div className="text-center mb-6">
          <h1 className="text-2xl sm:text-3xl font-extrabold text-[#0f5973] font-['Playfair_Display']">Track Your Entry Pass</h1>
          <p className="text-xs sm:text-sm text-slate-600 mt-1">Site visit entry pass · request status and confirmation</p>
        </div>

        <form onSubmit={handleSearch} className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 sm:p-6 space-y-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Request Reference <span className="text-rose-500">*</span></label>
            <input type="text" value={reference} onChange={e => setReference(e.target.value.toUpperCase())} placeholder={UNPAID_REFERENCE_EXAMPLE} className={`${inputCls} font-mono`} autoCapitalize="characters" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Registered Mobile Number <span className="text-rose-500">*</span></label>
            <div className="relative">
              <span className="absolute left-3 top-2.5 text-xs text-slate-400 font-mono">+91</span>
              <input type="tel" inputMode="numeric" value={mobile} onChange={e => setMobile(e.target.value)} placeholder="9876543210" maxLength={14} className={`${inputCls} pl-11 font-mono`} />
            </div>
          </div>
          {error && (
            <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-start gap-2" role="alert">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" /><span>{error}</span>
            </div>
          )}
          <button type="submit" disabled={loading} className="w-full px-6 py-3 bg-[#0f5973] hover:bg-[#0c4c62] disabled:opacity-60 text-white text-xs font-bold uppercase tracking-wider rounded-xl flex items-center justify-center gap-2 cursor-pointer">
            <Search className="w-4 h-4" /><span>{loading ? 'Checking…' : 'Check Status'}</span>
          </button>
        </form>

        {result && (
          <div className="mt-6 bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
            {result.status === 'APPROVED' && result.booking ? (
              <div className="p-5 sm:p-6 bg-emerald-50 border-b border-emerald-200">
                <div className="flex items-center gap-2 text-emerald-800">
                  <BadgeCheck className="w-6 h-6" />
                  <h2 className="text-lg font-extrabold font-['Playfair_Display']">Entry Pass Confirmed</h2>
                </div>
                <p className="text-xs text-emerald-900 mt-1">Your site visit request was approved by our team on {ist(result.booking.approved_at)}. Our team will contact you to arrange your visit.</p>
                <div className="mt-4 rounded-xl bg-white border border-emerald-200 p-4 text-center">
                  <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Entry Pass Number</p>
                  <p className="font-mono font-bold text-lg text-slate-900 mt-0.5 break-all">{result.booking.booking_number}</p>
                </div>
              </div>
            ) : result.status === 'REJECTED' ? (
              <div className="p-5 sm:p-6 bg-rose-50 border-b border-rose-200">
                <div className="flex items-center gap-2 text-rose-800">
                  <XCircle className="w-6 h-6" />
                  <h2 className="text-lg font-extrabold font-['Playfair_Display']">Entry Pass Not Approved</h2>
                </div>
                <p className="text-xs text-rose-900 mt-1">This entry pass request was not approved, so no visit has been confirmed. Please contact us if you would still like to visit.</p>
              </div>
            ) : (
              <div className="p-5 sm:p-6 bg-amber-50 border-b border-amber-200">
                <div className="flex items-center gap-2 text-amber-800">
                  <Clock className="w-6 h-6" />
                  <h2 className="text-lg font-extrabold font-['Playfair_Display']">Pending Approval</h2>
                </div>
                <p className="text-xs text-amber-900 mt-1">Our team is reviewing your request. Your visit is not confirmed yet.</p>
              </div>
            )}

            <dl className="text-xs divide-y divide-slate-100">
              <div className="flex justify-between gap-4 px-5 py-2.5"><dt className="text-slate-500">Request reference</dt><dd className="font-mono font-semibold text-slate-900 text-right break-all">{result.reference}</dd></div>
              <div className="flex justify-between gap-4 px-5 py-2.5"><dt className="text-slate-500">Status</dt><dd className="font-bold text-slate-900">{result.status_label}</dd></div>
              <div className="flex justify-between gap-4 px-5 py-2.5"><dt className="text-slate-500">Visitor</dt><dd className="font-semibold text-slate-900 text-right">{result.full_name}</dd></div>
              <div className="flex justify-between gap-4 px-5 py-2.5"><dt className="text-slate-500">Project</dt><dd className="font-semibold text-slate-900 text-right">{result.project_name}</dd></div>
              <div className="flex justify-between gap-4 px-5 py-2.5"><dt className="text-slate-500">Interested in</dt><dd className="font-semibold text-slate-900 text-right">{result.selected_plan} × {result.units_count}</dd></div>
              <div className="flex justify-between gap-4 px-5 py-2.5"><dt className="text-slate-500">Requested on</dt><dd className="text-slate-900 text-right">{ist(result.submitted_at)}</dd></div>
              {result.booking && (
                <div className="flex justify-between gap-4 px-5 py-2.5"><dt className="text-slate-500">Pass type</dt><dd className="text-slate-900 text-right">Site visit entry pass</dd></div>
              )}
            </dl>

            {result.booking && (
              <div className="m-5 mt-0 p-3 rounded-lg bg-slate-50 border border-slate-200 text-slate-600 text-[11px] flex gap-2">
                <Info className="w-4 h-4 shrink-0" />
                <span>Please keep your entry pass number handy for your visit. This pass is for a site visit only; it is not a payment receipt.</span>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
