import React, { useEffect, useState } from 'react';
import { ArrowRight, ClipboardCheck } from 'lucide-react';

// "Book Without Payment" (temporary feature) entry point on the homepage, styled like the Channel Partner section above it.
// Renders nothing unless the server reports the feature as enabled (UNPAID_BOOKINGS_ENABLED), so switching the feature
// off hides it without a frontend change.
export const UnpaidBookingHomeSection: React.FC = () => {
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/unpaid-applications/config')
      .then(res => (res.ok ? res.json() : null))
      .then(cfg => { if (!cancelled) setEnabled(Boolean(cfg?.enabled)); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  if (!enabled) return null;

  return (
    <div className="max-w-5xl mx-auto mt-6 bg-white rounded-2xl border border-slate-200 shadow-sm p-5 sm:p-6 flex flex-col sm:flex-row items-start sm:items-center gap-4 sm:gap-6">
      <div className="w-11 h-11 rounded-xl bg-teal-50 border border-teal-200 flex items-center justify-center shrink-0">
        <ClipboardCheck className="w-5 h-5 text-[#0f5973]" aria-hidden="true" />
      </div>
      <div className="flex-1">
        <h2 className="text-lg font-extrabold text-[#0f5973] font-['Playfair_Display']">Get Your Entry Pass Before You Visit</h2>
        <p className="mt-1 text-sm text-slate-600 leading-relaxed">
          Planning to visit our property? Apply for your entry pass in advance. Our team will review your request and confirm your visit.
        </p>
        <p className="mt-1.5 text-xs text-slate-500">
          Already applied? <a href="/track-unpaid-application" className="font-semibold text-[#0f5973] underline">Track your application</a>
        </p>
      </div>
      <a
        href="/book-without-payment"
        className="w-full sm:w-auto px-6 py-3 bg-[#b87e2b] hover:bg-[#a66f24] text-white text-xs font-bold uppercase tracking-wider rounded-xl shadow-sm transition-colors flex items-center justify-center gap-2 shrink-0"
      >
        <span>Get Your Entry Pass</span>
        <ArrowRight className="w-4 h-4" aria-hidden="true" />
      </a>
    </div>
  );
};
