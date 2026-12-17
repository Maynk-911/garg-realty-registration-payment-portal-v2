import React, { useEffect, useState } from 'react';
import { AlertTriangle, ArrowLeft, BadgeCheck, CheckCircle2, ClipboardCheck, Download, Info, Printer, RefreshCw, Search, X } from 'lucide-react';
// The same branded pass and pass-only printing as the customer's Track Entry Pass page (no separate admin format)
import { EntryPass, EntryPassDocument, EntryPassPrintCopy, useEntryPassPrint } from './SiteVisitEntryPass.js';
import { UNPAID_APPLICATION_STATUSES, UNPAID_STATUS_LABELS, UNPAID_BOOKING_TYPE_LABEL, UnpaidApplicationStatus } from '../unpaidBookingOptions.js';

// Admin → "Site Visit Pass Applications" (customer-facing name of the temporary "Book Without Payment" feature).
// Approval still creates the same unpaid booking record and Booking ID; only the wording changed.
// Separate from Registrations & Leads and from CP management: it only calls /api/admin/unpaid-applications/*.

interface Props {
  token: string;
  onUnauthorized: () => void;
}

interface Row {
  id: string; application_ref: string; status: UnpaidApplicationStatus; status_label: string; full_name: string; mobile: string; email: string;
  city: string; state: string; project_id: string; project_name: string; selected_plan: string; units_count: number; token_amount: number;
  booking_number: string | null; created_at: string; reviewed_at: string | null;
}

const STATUS_STYLE: Record<UnpaidApplicationStatus, string> = {
  PENDING_APPROVAL: 'bg-amber-50 text-amber-800 border-amber-200',
  APPROVED: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  REJECTED: 'bg-rose-50 text-rose-800 border-rose-200'
};
const EMAIL_LABEL: Record<string, string> = {
  SENT: 'Sent (accepted by mail server)', FAILED: 'Failed – contact the visitor manually',
  NOT_CONFIGURED: 'Not sent – e-mail not configured (contact the visitor manually)', NO_RECIPIENT: 'Not sent – no e-mail address'
};

const ist = (iso?: string | null) => (iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) : '—');
const rupees = (n?: number) => `₹${(n || 0).toLocaleString('en-IN')}`;
/** YYYY-MM-DD -> "15 Dec 2026" (a calendar date, shown as entered) */
const visitDate = (d?: string) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', dateStyle: 'medium' }) : d);
const inputCls = 'px-3 py-2 text-xs rounded-lg border border-slate-300 bg-white focus:outline-none focus:ring-1 focus:ring-[#0f5973]';

const StatusBadge = ({ status }: { status: UnpaidApplicationStatus }) => (
  <span className={`inline-block px-2 py-0.5 rounded-full text-[10px] font-bold border whitespace-nowrap ${STATUS_STYLE[status]}`}>{UNPAID_STATUS_LABELS[status]}</span>
);
const Field = ({ label, value }: { label: string; value?: React.ReactNode }) => (
  <div>
    <dt className="text-[10px] uppercase tracking-wide text-slate-400 font-semibold">{label}</dt>
    <dd className="text-xs text-slate-800 mt-0.5 break-words whitespace-pre-line">{value === undefined || value === null || value === '' ? '—' : value}</dd>
  </div>
);
const Card = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="bg-white rounded-xl border border-slate-200 p-5">
    <h4 className="text-xs font-bold text-[#0f5973] uppercase tracking-wide mb-3">{title}</h4>
    {children}
  </section>
);

export const AdminUnpaidApplicationsPanel: React.FC<Props> = ({ token, onUnauthorized }) => {
  const [summary, setSummary] = useState<{ enabled: boolean; emailConfigured: boolean; total: number; counts: Record<string, number>; projects: { id: string; name: string }[] } | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [pagination, setPagination] = useState({ page: 1, totalPages: 1, total: 0 });
  const [filters, setFilters] = useState({ status: 'PENDING_APPROVAL', projectId: '', search: '' });
  const [searchInput, setSearchInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [detail, setDetail] = useState<any>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [dialog, setDialog] = useState<'approve' | 'reject' | null>(null);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  // Entry pass of the open (approved) application
  const [pass, setPass] = useState<EntryPass | null>(null);
  const [passLoading, setPassLoading] = useState(false);
  const { startPrint: startPassPrint, endPrint: endPassPrint } = useEntryPassPrint();
  const closePass = () => { endPassPrint(); setPass(null); };

  const api = async (url: string, init?: RequestInit) => {
    const res = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(init?.headers || {}) } });
    if (res.status === 401) { onUnauthorized(); throw new Error('Session expired'); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (HTTP ${res.status})`);
    return data;
  };
  const query = (extra: Record<string, string | number> = {}) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...filters, ...extra })) if (v !== '' && v !== undefined) p.set(k, String(v));
    return p.toString();
  };

  const loadSummary = () => api('/api/admin/unpaid-applications/summary').then(setSummary).catch(e => setError(e.message));
  const loadList = async (page = 1) => {
    setLoading(true);
    setError('');
    try {
      const data = await api(`/api/admin/unpaid-applications?${query({ page, pageSize: 20 })}`);
      setRows(data.applications);
      setPagination(data.pagination);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };
  const refresh = () => { loadSummary(); loadList(pagination.page); };

  // Approved applications only (the server checks again): same pass as the customer gets, issue recorded in the audit trail
  const openPass = async () => {
    if (!detail || passLoading) return;
    setPassLoading(true);
    setMessage(null);
    try {
      const data = await api(`/api/admin/unpaid-applications/${detail.application.id}/pass`);
      setPass(data.pass);
      setTimeout(() => document.getElementById('admin-entry-pass-view')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    } catch (e: any) {
      setMessage({ ok: false, text: e.message });
    } finally {
      setPassLoading(false);
    }
  };

  useEffect(() => { loadSummary(); }, []);
  useEffect(() => { loadList(1); }, [filters]);

  const openDetail = async (id: string) => {
    setMessage(null);
    closePass();
    try {
      setDetail(await api(`/api/admin/unpaid-applications/${id}`));
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e: any) {
      setError(e.message);
    }
  };

  const runDecision = async () => {
    if (!dialog || !detail || busy) return;
    setBusy(true);
    setMessage(null);
    closePass();
    try {
      const body = dialog === 'approve' ? { note: text } : { reason: text };
      const data = await api(`/api/admin/unpaid-applications/${detail.application.id}/${dialog}`, { method: 'POST', body: JSON.stringify(body) });
      setDetail(data);
      setMessage({
        ok: true,
        text: dialog === 'approve'
          ? `Approved. Entry pass issued: ${data.booking?.booking_number} (recorded as a booking with payment status UNPAID).`
          : 'Request rejected. No entry pass or booking was created.'
      });
      setDialog(null);
      refresh();
    } catch (e: any) {
      setMessage({ ok: false, text: e.message });
      setDialog(null);
      // Show the latest state (e.g. another admin decided first)
      api(`/api/admin/unpaid-applications/${detail.application.id}`).then(setDetail).catch(() => {});
      refresh();
    } finally {
      setBusy(false);
    }
  };

  const exportCsv = async () => {
    try {
      const res = await fetch(`/api/admin/unpaid-applications/export-csv?${query()}`, { headers: { Authorization: `Bearer ${token}` } });
      if (res.status === 401) return onUnauthorized();
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Export failed');
      const blob = await res.blob();
      const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1] || 'unpaid-booking-applications.csv';
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e: any) {
      setError(e.message);
    }
  };

  // ---------- detail view ----------
  if (detail) {
    const a = detail.application;
    const b = detail.booking;
    const pending = a.status === 'PENDING_APPROVAL';
    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button type="button" onClick={() => { closePass(); setDetail(null); setMessage(null); }} className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-900 cursor-pointer">
            <ArrowLeft className="w-3.5 h-3.5" /> Back to site visit pass applications
          </button>
          {pending && (
            <div className="flex gap-2">
              <button type="button" disabled={busy} onClick={() => { setText(''); setDialog('reject'); }} className="px-4 py-2 rounded-lg border border-rose-300 text-rose-700 bg-white hover:bg-rose-50 text-xs font-bold cursor-pointer disabled:opacity-50">
                Reject
              </button>
              <button type="button" disabled={busy} onClick={() => { setText(''); setDialog('approve'); }} className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50">
                Approve &amp; Issue Entry Pass
              </button>
            </div>
          )}
        </div>

        {message && (
          <div className={`p-3 rounded-lg text-xs border flex items-start gap-2 ${message.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-rose-50 border-rose-200 text-rose-800'}`}>
            {message.ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertTriangle className="w-4 h-4 shrink-0" />}<span>{message.text}</span>
          </div>
        )}

        <div className="bg-white rounded-xl border border-slate-200 p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <p className="text-[10px] uppercase tracking-wide text-slate-400 font-semibold">Application reference</p>
            <p className="font-mono font-bold text-slate-900">{a.application_ref}</p>
            <p className="text-[11px] text-slate-500 mt-0.5">Applied {ist(a.created_at)}</p>
          </div>
          <StatusBadge status={a.status} />
        </div>

        {b && (
          <section className="rounded-xl border border-emerald-200 bg-emerald-50 p-5">
            <div className="flex items-center gap-2 text-emerald-800"><BadgeCheck className="w-5 h-5" /><h4 className="text-sm font-bold">Entry pass issued</h4></div>
            <dl className="mt-3 grid grid-cols-2 sm:grid-cols-4 gap-4">
              <Field label="Entry pass no. / Booking ID" value={<span className="font-mono font-bold">{b.booking_number}</span>} />
              <Field label="Payment status" value={<span className="font-bold text-amber-700">UNPAID</span>} />
              <Field label="Booking type" value={UNPAID_BOOKING_TYPE_LABEL} />
              <Field label="Approved" value={`${ist(b.approved_at)} by ${b.approved_by}`} />
            </dl>
            <p className="mt-3 text-[11px] text-emerald-900">Recorded as a booking with payment status UNPAID. No payment has been received and no payment receipt exists. It is not part of payment verification.</p>
            <button type="button" onClick={pass ? closePass : openPass} disabled={passLoading}
              className="mt-4 px-4 py-2 rounded-lg bg-[#b87e2b] hover:bg-[#a66f24] disabled:opacity-60 text-white text-xs font-bold inline-flex items-center gap-2 cursor-pointer">
              <Download className="w-4 h-4" /><span>{passLoading ? 'Loading pass…' : pass ? 'Hide Pass' : 'View / Download Pass'}</span>
            </button>
          </section>
        )}

        {b && pass && (
          <section id="admin-entry-pass-view" className="scroll-mt-24">
            <div className="mb-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-3 rounded-xl border border-slate-200">
              <div>
                <p className="text-sm font-bold text-[#0f5973]">Site Visit Entry Pass — {pass.pass_number}</p>
                <p className="text-[11px] text-slate-500">The same pass the visitor downloads. Opens the browser's print window (A4); choose "Save as PDF" to download.</p>
              </div>
              <button type="button" onClick={startPassPrint}
                className="px-4 py-2 rounded-lg bg-[#0f5973] hover:bg-[#0c4c62] text-white text-xs font-bold inline-flex items-center justify-center gap-2 cursor-pointer">
                <Printer className="w-4 h-4" /><span>Print / Save as PDF</span>
              </button>
            </div>
            <div className="max-w-3xl mx-auto"><EntryPassDocument pass={pass} /></div>
            <EntryPassPrintCopy pass={pass} />
          </section>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <Card title="Visitor details">
            <dl className="grid grid-cols-2 gap-4">
              <Field label="Full name" value={a.full_name} />
              <Field label="Mobile" value={a.mobile} />
              <Field label="WhatsApp" value={a.whatsapp} />
              <Field label="Email" value={a.email} />
              <Field label="Date of birth" value={a.date_of_birth} />
              <Field label="Country" value={a.country} />
              <div className="col-span-2"><Field label="Address" value={a.address} /></div>
              <Field label="City" value={a.city} />
              <Field label="State" value={a.state} />
              <Field label="PIN code" value={a.pincode} />
            </dl>
          </Card>
          <Card title="Property of interest">
            <dl className="grid grid-cols-2 gap-4">
              <Field label="Project" value={a.project_name} />
              <Field label="Unit / plot of interest" value={a.selected_plan} />
              <Field label="Units of interest" value={a.units_count} />
              <Field label="Booking amount (not paid)" value={rupees(a.token_amount)} />
              <Field label="Preferred date of visit" value={visitDate(a.preferred_visit_date)} />
              <Field label="Connected employee name" value={a.connected_employee_name} />
              <div className="col-span-2"><Field label="Specific requirement" value={a.requirement} /></div>
              <div className="col-span-2"><Field label="Visitor notes" value={a.notes} /></div>
            </dl>
          </Card>
          <Card title="Decision">
            <dl className="grid grid-cols-2 gap-4">
              <Field label="Status" value={a.status_label} />
              <Field label="Decided" value={a.reviewed_at ? `${ist(a.reviewed_at)} by ${a.reviewed_by}` : 'Not yet'} />
              <div className="col-span-2"><Field label={a.status === 'REJECTED' ? 'Rejection reason' : 'Note'} value={a.decision_reason} /></div>
              {a.decision_email_status && <div className="col-span-2"><Field label="Decision e-mail to visitor" value={EMAIL_LABEL[a.decision_email_status] || a.decision_email_status} /></div>}
            </dl>
          </Card>
          <Card title="Record">
            <dl className="grid grid-cols-2 gap-4">
              <Field label="Declaration accepted" value={`${ist(a.consent_at)} (${a.terms_version})`} />
              <Field label="Submitted from IP" value={a.ip_address} />
            </dl>
          </Card>
        </div>

        {dialog && (
          <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" role="dialog" aria-modal="true">
            <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6">
              <div className="flex items-start justify-between gap-3">
                <h3 className="text-base font-bold text-slate-900">{dialog === 'approve' ? 'Approve and issue entry pass?' : 'Reject entry pass request?'}</h3>
                <button type="button" onClick={() => setDialog(null)} className="text-slate-400 hover:text-slate-700 cursor-pointer" aria-label="Close"><X className="w-4 h-4" /></button>
              </div>
              <p className="text-xs text-slate-600 mt-2">
                {dialog === 'approve'
                  ? `A site visit entry pass will be issued to ${a.full_name} (${a.project_name}, interested in ${a.selected_plan} × ${a.units_count}). As before, this creates a confirmed booking record with payment status UNPAID; no payment is recorded and no receipt is issued.`
                  : 'No entry pass or booking will be created. The visitor is informed by e-mail if e-mail is configured.'}
              </p>
              <label className="block text-xs font-semibold text-slate-700 mt-4 mb-1">
                {dialog === 'approve' ? <>Internal note <span className="text-slate-400 font-normal">(optional)</span></> : <>Reason <span className="text-rose-500">*</span> <span className="text-slate-400 font-normal">(sent to the visitor)</span></>}
              </label>
              <textarea value={text} onChange={e => setText(e.target.value)} rows={3} maxLength={1000} className={`${inputCls} w-full`} />
              <div className="mt-5 flex justify-end gap-2">
                <button type="button" onClick={() => setDialog(null)} className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-semibold cursor-pointer">Cancel</button>
                <button
                  type="button"
                  disabled={busy || (dialog === 'reject' && text.trim().length < 5)}
                  onClick={runDecision}
                  className={`px-4 py-2 rounded-lg text-white text-xs font-bold cursor-pointer disabled:opacity-50 ${dialog === 'approve' ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-rose-600 hover:bg-rose-700'}`}
                >
                  {busy ? 'Saving…' : dialog === 'approve' ? 'Approve & Issue Pass' : 'Reject'}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // ---------- list view ----------
  const statusTabs: { key: string; label: string; count?: number }[] = [
    ...UNPAID_APPLICATION_STATUSES.map(s => ({ key: s, label: UNPAID_STATUS_LABELS[s], count: summary?.counts[s] })),
    { key: '', label: 'All', count: summary?.total }
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2"><ClipboardCheck className="w-5 h-5 text-[#0f5973]" /> Site Visit Pass Applications</h2>
          <p className="text-xs text-slate-500 mt-0.5">Site visit entry pass requests from the homepage. Approving one issues the entry pass (recorded as a confirmed booking with payment status UNPAID, Booking ID GRG-…-UNP-…); rejecting creates nothing.</p>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={refresh} className="px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer hover:bg-slate-50"><RefreshCw className="w-3.5 h-3.5" /> Refresh</button>
          <button type="button" onClick={exportCsv} className="px-3 py-2 rounded-lg bg-[#0f5973] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer hover:bg-[#0c4c62]"><Download className="w-3.5 h-3.5" /> Export CSV</button>
        </div>
      </div>

      {summary && !summary.enabled && (
        <div className="p-3 rounded-lg bg-slate-100 border border-slate-300 text-slate-700 text-xs">
          New entry pass requests are switched off (UNPAID_BOOKINGS_ENABLED="false"). Existing requests can still be reviewed here.
        </div>
      )}
      {summary && !summary.emailConfigured && (
        <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-xs">
          E-mail is not configured (SMTP_*), so visitors are not e-mailed about decisions. They can see the result on the Track Entry Pass page, or contact them directly.
        </div>
      )}
      {error && <div className="p-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-xs">{error}</div>}

      <div className="flex flex-wrap gap-2">
        {statusTabs.map(t => (
          <button
            key={t.key || 'all'}
            type="button"
            onClick={() => setFilters(f => ({ ...f, status: t.key }))}
            className={`px-3 py-1.5 rounded-full text-xs font-semibold border cursor-pointer ${
              filters.status === t.key ? 'bg-[#0f5973] text-white border-[#0f5973]' : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'
            }`}
          >
            {t.label}{typeof t.count === 'number' ? ` (${t.count})` : ''}
          </button>
        ))}
      </div>

      <div className="flex flex-col sm:flex-row gap-2">
        <form onSubmit={e => { e.preventDefault(); setFilters(f => ({ ...f, search: searchInput.trim() })); }} className="flex-1 flex gap-2">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-2.5" />
            <input value={searchInput} onChange={e => setSearchInput(e.target.value)} placeholder="Name, reference, pass no. / Booking ID, mobile or e-mail" className={`${inputCls} w-full pl-8`} />
          </div>
          <button type="submit" className="px-4 py-2 rounded-lg bg-slate-800 text-white text-xs font-semibold cursor-pointer">Search</button>
        </form>
        <select value={filters.projectId} onChange={e => setFilters(f => ({ ...f, projectId: e.target.value }))} className={inputCls}>
          <option value="">All projects</option>
          {summary?.projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </div>

      <div className="bg-white rounded-xl border border-slate-200 overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-slate-500 text-[10px] uppercase tracking-wide">
            <tr>
              <th className="text-left px-4 py-2.5">Reference</th>
              <th className="text-left px-4 py-2.5">Visitor</th>
              <th className="text-left px-4 py-2.5">Project / interest</th>
              <th className="text-left px-4 py-2.5">Requested</th>
              <th className="text-left px-4 py-2.5">Status</th>
              <th className="text-left px-4 py-2.5">Pass no. / Booking ID</th>
              <th className="px-4 py-2.5"></th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading && <tr><td colSpan={7} className="px-4 py-8 text-center text-slate-400">Loading…</td></tr>}
            {!loading && rows.length === 0 && <tr><td colSpan={7} className="px-4 py-8 text-center text-slate-400">No site visit pass applications match this filter.</td></tr>}
            {!loading && rows.map(r => (
              <tr key={r.id} className="hover:bg-slate-50">
                <td className="px-4 py-3 font-mono text-[11px] whitespace-nowrap">{r.application_ref}</td>
                <td className="px-4 py-3">
                  <p className="font-semibold text-slate-900">{r.full_name}</p>
                  <p className="text-[11px] text-slate-500">{r.mobile} · {r.email}</p>
                </td>
                <td className="px-4 py-3">
                  <p className="text-slate-900">{r.project_name}</p>
                  <p className="text-[11px] text-slate-500">{r.selected_plan} × {r.units_count}</p>
                </td>
                <td className="px-4 py-3 whitespace-nowrap text-slate-600">{ist(r.created_at)}</td>
                <td className="px-4 py-3"><StatusBadge status={r.status} /></td>
                <td className="px-4 py-3 font-mono text-[11px] whitespace-nowrap">{r.booking_number || '—'}</td>
                <td className="px-4 py-3 text-right">
                  <button type="button" onClick={() => openDetail(r.id)} className="px-3 py-1.5 rounded-lg border border-slate-300 text-[11px] font-semibold hover:bg-white cursor-pointer whitespace-nowrap">
                    {r.status === 'PENDING_APPROVAL' ? 'Review' : 'View'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {pagination.totalPages > 1 && (
        <div className="flex items-center justify-between text-xs text-slate-600">
          <span>{pagination.total} application(s)</span>
          <div className="flex gap-2">
            <button type="button" disabled={pagination.page <= 1} onClick={() => loadList(pagination.page - 1)} className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white disabled:opacity-40 cursor-pointer">Previous</button>
            <span className="px-2 py-1.5">Page {pagination.page} of {pagination.totalPages}</span>
            <button type="button" disabled={pagination.page >= pagination.totalPages} onClick={() => loadList(pagination.page + 1)} className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white disabled:opacity-40 cursor-pointer">Next</button>
          </div>
        </div>
      )}
      {summary && summary.total > 0 && (
        <p className="text-[11px] text-slate-400 flex items-center gap-1.5"><Info className="w-3 h-3" /> Rejected requests never create an entry pass or booking. Entry pass bookings (UNPAID) are not listed under Registrations &amp; Leads and do not affect payment verification.</p>
      )}
    </div>
  );
};
