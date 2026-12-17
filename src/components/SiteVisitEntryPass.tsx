import React, { useCallback, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { BrandLogo } from './BrandLogo.js';

// Site Visit Entry Pass (Track Entry Pass page). Shown on screen and printed / saved as PDF through the browser.
// Self-contained on purpose: it shares no code with the Channel Partner certificate, so either can change on its own.

/** Pass facts as issued by POST /api/unpaid-applications/pass (approved requests only) */
export interface EntryPass {
  pass_number: string;
  application_ref: string;
  full_name: string;
  mobile_masked: string;
  project_name: string;
  project_location: string | null;
  interested_in: string;
  units_count: number;
  preferred_visit_date: string | null;
  connected_employee_name: string | null;
  approved_at: string;
  issued_at: string;
  verification_code: string;
}

/** "2026-12-21" (a calendar date) or an ISO timestamp -> "21 December 2026" in India time */
export const passDate = (value?: string | null) => {
  if (!value) return null;
  const d = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00+05:30`) : new Date(value);
  return d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'long' });
};
const weekday = (value: string) => new Date(`${value}T12:00:00+05:30`).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'long' });

const Section: React.FC<{ title: string; rows: [string, React.ReactNode][] }> = ({ title, rows }) => (
  <div className="mb-4 print:mb-3">
    <div className="bg-[#0f5973] text-white font-bold text-xs uppercase px-3 py-1.5 tracking-wide">{title}</div>
    <div className="border border-slate-300 border-t-0 divide-y divide-slate-200">
      {rows.map(([label, value]) => (
        <div key={label} className="grid grid-cols-1 sm:grid-cols-3 px-3 py-1.5 print:py-1 items-center">
          <span className="font-semibold text-slate-600 sm:col-span-1">{label}</span>
          <span className="font-medium text-slate-900 sm:col-span-2">{value}</span>
        </div>
      ))}
    </div>
  </div>
);

/** The pass document. Only pass facts: never e-mail, address, full mobile number, amounts or admin notes. */
export const EntryPassDocument: React.FC<{ pass: EntryPass }> = ({ pass: p }) => {
  const issued = new Date(p.issued_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'long', timeStyle: 'short' });
  const visitDate = p.preferred_visit_date ? `${passDate(p.preferred_visit_date)} (${weekday(p.preferred_visit_date)})` : 'To be confirmed';
  return (
    <article className="entry-pass bg-white border border-slate-300 shadow-md p-6 sm:p-10 font-sans text-slate-800 text-xs sm:text-sm print:shadow-none print:p-7 print:text-[13px] print:flex print:flex-col"
      aria-label="Site Visit Entry Pass" data-testid="entry-pass">
      {/* Header */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 pb-3">
        <BrandLogo />
        <div className="text-left sm:text-right">
          <h1 className="text-lg sm:text-2xl font-extrabold uppercase tracking-wide text-[#0f5973] font-['Playfair_Display']">Site Visit Entry Pass</h1>
          <p className="text-xs sm:text-sm font-semibold text-[#b87e2b]">Garg Realty Group · Property Site Visit</p>
          <p className="text-[11px] text-slate-600">Issued on {issued} (IST)</p>
        </div>
      </div>
      <div className="h-[2px] w-full bg-[#b87e2b] mb-5"></div>

      {/* Pass number + approval stamp */}
      <div className="mb-5 print:mb-4 flex flex-col sm:flex-row items-stretch sm:items-center gap-4">
        <div className="flex-1 rounded-lg border-2 border-[#0f5973] bg-teal-50/40 px-4 py-3 text-center">
          <p className="text-[10px] sm:text-[11px] font-bold uppercase tracking-[0.2em] text-slate-500">Entry Pass Number</p>
          <p className="mt-1 font-mono font-black text-lg sm:text-2xl text-[#0f5973] tracking-wide break-all">{p.pass_number}</p>
        </div>
        <div className="shrink-0 self-center rotate-[-6deg] border-2 border-emerald-600 text-emerald-700 px-3 py-1.5 rounded text-xs font-black tracking-widest uppercase bg-emerald-50 pointer-events-none select-none text-center">
          ✓ Approved<br /><span className="text-[10px] font-bold tracking-wider">{passDate(p.approved_at)}</span>
        </div>
      </div>

      <Section title="1. Visitor Details" rows={[
        ['Visitor Name', <span className="font-bold text-sm sm:text-base">{p.full_name}</span>],
        ['Registered Mobile', <span className="font-mono">{p.mobile_masked}</span>]
      ]} />

      <Section title="2. Site Visit Details" rows={[
        ['Project / Property', <span className="font-semibold">{p.project_name}</span>],
        ...(p.project_location ? [['Location', p.project_location] as [string, React.ReactNode]] : []),
        ['Preferred Visit Date', <span><span className="font-bold text-[#0f5973]">{visitDate}</span><span className="block text-[11px] text-slate-500">Preferred by the visitor; our team will confirm the visit timing.</span></span>],
        ['Interested In', `${p.interested_in} × ${p.units_count}`],
        ...(p.connected_employee_name ? [['Garg Realty Contact', p.connected_employee_name] as [string, React.ReactNode]] : [])
      ]} />

      <Section title="3. Pass Verification" rows={[
        ['Request Reference', <span className="font-mono">{p.application_ref}</span>],
        ['Approved On', passDate(p.approved_at)],
        ['Verification Code', <span className="font-mono font-bold tracking-wider">{p.verification_code}</span>]
      ]} />

      <div className="mb-5 print:mb-3 border border-slate-300 p-3">
        <p className="text-xs font-bold text-[#0f5973] uppercase tracking-wide mb-1.5">Visitor Instructions</p>
        <ul className="text-xs text-slate-700 space-y-1 list-disc pl-4">
          <li>Please show this entry pass at the site, printed or on your phone.</li>
          <li>The preferred visit date is not a confirmed appointment. Our team will contact you to confirm the date and time of your visit.</li>
          <li>This pass is for a property site visit only. It is not a payment receipt.</li>
        </ul>
      </div>

      <div className="pt-4 print:mt-auto border-t border-slate-200 flex flex-col sm:flex-row items-center justify-between text-xs text-slate-600 gap-2">
        <div className="font-mono text-[11px] text-slate-400 break-all sm:whitespace-nowrap print:whitespace-nowrap">Pass: {p.pass_number}</div>
        <div className="font-semibold text-slate-700 text-center sm:whitespace-nowrap print:whitespace-nowrap">Thanks & Regards | Garg Residency Private Limited</div>
      </div>
    </article>
  );
};

// ---------- pass-only printing (Print → Save as PDF) ----------
const PRINT_CLASS = 'printing-entry-pass';
// A4 without page margins only while the pass prints (the pass brings its own margin); other pages keep browser settings
const PAGE_STYLE_ID = 'entry-pass-page-style';
const PAGE_STYLE = '@page { size: A4; margin: 0; }';

/** Copy of the pass rendered as a direct child of <body>: hidden on screen, the only thing printed while printing */
export const EntryPassPrintCopy: React.FC<{ pass: EntryPass }> = ({ pass }) =>
  createPortal(<div className="entry-pass-print-root"><EntryPassDocument pass={pass} /></div>, document.body);

/**
 * While <body> has PRINT_CLASS, index.css prints ONLY the pass print copy (one A4 page). The class is removed when the
 * browser fires 'afterprint' (not on a timer: some browsers return from window.print() before the preview is drawn).
 * Call endPrint when leaving the pass.
 */
export function useEntryPassPrint() {
  const cleanup = useRef<(() => void) | null>(null);
  const endPrint = useCallback(() => {
    cleanup.current?.();
    cleanup.current = null;
    document.body.classList.remove(PRINT_CLASS);
    document.getElementById(PAGE_STYLE_ID)?.remove();
  }, []);
  const startPrint = useCallback(async () => {
    // The logo must have loaded, or the PDF would be saved without it
    const images = [...document.querySelectorAll<HTMLImageElement>('.entry-pass-print-root img')];
    await Promise.all(images.map(img => img.decode().catch(() => undefined)));
    endPrint(); // a repeated click never stacks listeners
    window.addEventListener('afterprint', endPrint);
    cleanup.current = () => window.removeEventListener('afterprint', endPrint);
    const pageStyle = document.createElement('style');
    pageStyle.id = PAGE_STYLE_ID;
    pageStyle.textContent = PAGE_STYLE;
    document.head.appendChild(pageStyle);
    document.body.classList.add(PRINT_CLASS);
    window.print();
  }, [endPrint]);
  useEffect(() => endPrint, [endPrint]);
  return { startPrint, endPrint };
}
