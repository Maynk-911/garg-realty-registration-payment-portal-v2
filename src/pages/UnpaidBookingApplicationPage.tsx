import React, { useEffect, useState } from 'react';
import { AlertCircle, ArrowLeft, Building2, CheckCircle2, ClipboardCheck, Copy, Home, Info, MapPin, Send, User } from 'lucide-react';
import { UNPAID_MAX_UNITS, UNPAID_TERMS_VERSION, UnpaidPublicConfig, isValidUnpaidEmail, normalizeUnpaidMobile, UNPAID_PINCODE_REGEX, UNPAID_OWNERSHIP_OPTIONS, todayInIndia } from '../unpaidBookingOptions.js';

// Site Visit Entry Pass request form (customer-facing name of the temporary "Book Without Payment" feature).
// Submitting creates an application only: nothing is confirmed until an administrator approves it.
// Behind the scenes approval still creates the same unpaid booking record and Booking ID (shown to customers as the pass number).

interface Props {
  onNavigateHome: () => void;
}

interface Confirmation {
  reference: string;
  status_label: string;
  project_name: string;
  selected_plan: string;
  units_count: number;
  submitted_at: string;
}

const inputBase = 'w-full px-3.5 py-2.5 text-xs sm:text-sm rounded-lg border focus:outline-none focus:ring-1 focus:ring-[#0f5973]';
const inputCls = (error?: string) => `${inputBase} ${error ? 'border-rose-400 bg-rose-50/20' : 'border-slate-300'}`;
const newSubmissionId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`);

const Label = ({ children, optional }: { children: React.ReactNode; optional?: boolean }) => (
  <label className="block text-xs font-semibold text-slate-700 mb-1">
    {children} {optional ? <span className="text-slate-400 font-normal">(Optional)</span> : <span className="text-rose-500">*</span>}
  </label>
);
const FieldError = ({ text }: { text?: string }) => (text ? <p className="text-rose-600 text-[11px] mt-1">{text}</p> : null);
const SectionTitle = ({ icon, children }: { icon: React.ReactNode; children: React.ReactNode }) => (
  <div className="border-b border-slate-100 pb-3">
    <h3 className="text-sm sm:text-base font-bold text-[#0f5973] flex items-center gap-2">{icon}<span>{children}</span></h3>
  </div>
);

export const UnpaidBookingApplicationPage: React.FC<Props> = ({ onNavigateHome }) => {
  const [config, setConfig] = useState<UnpaidPublicConfig | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [submissionId] = useState(newSubmissionId);
  const [form, setForm] = useState({
    fullName: '', mobile: '', whatsapp: '', email: '', dateOfBirth: '',
    state: '', city: '', pincode: '', address: '',
    projectId: '', selectedPlan: UNPAID_OWNERSHIP_OPTIONS[0] as string, numberOfUnits: 1, requirement: '', notes: '',
    connectedEmployeeName: '', preferredVisitDate: '',
    consent: false
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [apiError, setApiError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    fetch('/api/unpaid-applications/config')
      .then(res => res.json())
      .then((cfg: UnpaidPublicConfig) => {
        setConfig(cfg);
        // Preselect a project when only one is open, or when the link names one (?project=proj_dholera)
        const wanted = new URLSearchParams(window.location.search).get('project');
        const initial = cfg.projects.find(p => p.id === wanted) || (cfg.projects.length === 1 ? cfg.projects[0] : null);
        if (initial) setForm(f => ({ ...f, projectId: initial.id }));
      })
      .catch(() => setConfigError('The entry pass form could not be loaded. Please check your connection and refresh the page.'));
  }, []);

  const project = config?.projects.find(p => p.id === form.projectId);
  const maxUnits = config?.maxUnits || UNPAID_MAX_UNITS;

  const set = (patch: Partial<typeof form>) => {
    setForm(f => ({ ...f, ...patch }));
    setErrors(e => {
      const next = { ...e };
      for (const k of Object.keys(patch)) delete next[k];
      return next;
    });
  };

  const chooseProject = (id: string) => {
    set({ projectId: id, numberOfUnits: 1 });
  };

  // Same rules as the server (the server checks everything again)
  const validate = () => {
    const e: Record<string, string> = {};
    if (form.fullName.trim().length < 2) e.fullName = 'Please enter your full name';
    if (!normalizeUnpaidMobile(form.mobile)) e.mobile = 'Enter a valid 10-digit Indian mobile number';
    if (form.whatsapp.trim() && !normalizeUnpaidMobile(form.whatsapp)) e.whatsapp = 'Enter a valid 10-digit WhatsApp number, or leave it empty';
    if (!isValidUnpaidEmail(form.email.trim())) e.email = 'Please enter a valid email address';
    if (form.state.trim().length < 2) e.state = 'Please enter your state';
    if (form.city.trim().length < 2) e.city = 'Please enter your city';
    if (!UNPAID_PINCODE_REGEX.test(form.pincode.trim())) e.pincode = 'Please enter a valid 6-digit PIN code';
    if (form.address.trim().length < 5) e.address = 'Please enter your complete address';
    if (!form.projectId) e.projectId = 'Please choose a project';
    if (!(UNPAID_OWNERSHIP_OPTIONS as readonly string[]).includes(form.selectedPlan)) e.selectedPlan = 'Please choose Co-Own or Full Own';
    if (form.numberOfUnits < 1 || form.numberOfUnits > maxUnits) e.numberOfUnits = `Choose between 1 and ${maxUnits} units`;
    if (form.connectedEmployeeName.trim().length < 2) e.connectedEmployeeName = 'Please enter the name of the Garg Realty employee you spoke with';
    if (!form.preferredVisitDate) e.preferredVisitDate = 'Please choose your preferred date of visit';
    else if (form.preferredVisitDate < todayInIndia()) e.preferredVisitDate = 'The date of visit cannot be in the past';
    if (!form.consent) e.consent = 'Please accept the declaration to continue';
    setErrors(e);
    return Object.keys(e).length === 0;
  };

  const handleSubmit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setApiError(null);
    if (!validate()) {
      setApiError('Please correct the highlighted fields.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch('/api/unpaid-applications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...form, termsVersion: UNPAID_TERMS_VERSION, clientSubmissionId: submissionId })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data.fields) setErrors(data.fields);
        throw new Error(data.error || 'Your entry pass request could not be submitted. Please try again.');
      }
      setConfirmation(data.application);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err: any) {
      setApiError(err instanceof TypeError ? 'Your entry pass request could not be submitted. Please check your connection and try again.' : err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const copyReference = async () => {
    if (!confirmation) return;
    try {
      await navigator.clipboard.writeText(confirmation.reference);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* clipboard not available: the reference is shown on screen */ }
  };

  // ---------- submitted ----------
  if (confirmation) {
    return (
      <div className="min-h-[calc(100vh-80px)] bg-slate-50 py-10 px-4">
        <div className="max-w-lg mx-auto bg-white rounded-2xl border border-slate-200 shadow-sm p-6 sm:p-8 text-center">
          <div className="w-14 h-14 rounded-full bg-emerald-50 border border-emerald-200 flex items-center justify-center mx-auto">
            <CheckCircle2 className="w-7 h-7 text-emerald-600" />
          </div>
          <h1 className="mt-4 text-xl sm:text-2xl font-extrabold text-[#0f5973] font-['Playfair_Display']">Entry Pass Request Submitted</h1>
          <p className="mt-2 text-sm text-slate-600">Thank you. Our team will review your request and confirm your visit.</p>

          <div className="mt-6 rounded-xl bg-slate-50 border border-slate-200 p-4">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Request Reference</p>
            <div className="mt-1 flex items-center justify-center gap-2">
              <span className="font-mono font-bold text-base sm:text-lg text-slate-900 break-all">{confirmation.reference}</span>
              <button type="button" onClick={copyReference} className="p-1.5 rounded-md hover:bg-slate-200 text-slate-500 cursor-pointer" aria-label="Copy reference">
                <Copy className="w-4 h-4" />
              </button>
            </div>
            {copied && <p className="text-[11px] text-emerald-700 mt-1">Copied</p>}
            <p className="text-[11px] text-slate-500 mt-2">Please save this reference. You will need it, with your mobile number, to track your entry pass request.</p>
          </div>

          <dl className="mt-4 text-left text-xs divide-y divide-slate-100 border border-slate-200 rounded-xl">
            <div className="flex justify-between gap-4 px-3.5 py-2"><dt className="text-slate-500">Status</dt><dd className="font-bold text-amber-700">{confirmation.status_label}</dd></div>
            <div className="flex justify-between gap-4 px-3.5 py-2"><dt className="text-slate-500">Project</dt><dd className="font-semibold text-slate-900 text-right">{confirmation.project_name}</dd></div>
            <div className="flex justify-between gap-4 px-3.5 py-2"><dt className="text-slate-500">Interested in</dt><dd className="font-semibold text-slate-900 text-right">{confirmation.selected_plan} × {confirmation.units_count}</dd></div>
          </dl>

          <div className="mt-4 p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-xs text-left flex gap-2">
            <Info className="w-4 h-4 shrink-0 mt-0.5" />
            <span>Your entry pass is <strong>not</strong> confirmed yet. Your visit is confirmed only after our team approves this request. No payment is required.</span>
          </div>

          <div className="mt-6 flex flex-col sm:flex-row gap-3">
            <a href="/track-unpaid-application" className="flex-1 px-5 py-3 bg-[#0f5973] hover:bg-[#0c4c62] text-white text-xs font-bold uppercase tracking-wider rounded-xl text-center">Track Entry Pass</a>
            <button type="button" onClick={onNavigateHome} className="flex-1 px-5 py-3 border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-bold uppercase tracking-wider rounded-xl cursor-pointer">Back to Home</button>
          </div>
        </div>
      </div>
    );
  }

  // ---------- form ----------
  return (
    <div className="min-h-[calc(100vh-80px)] bg-slate-50 py-8 sm:py-10 px-4">
      <div className="max-w-3xl mx-auto">
        <button type="button" onClick={onNavigateHome} className="mb-4 inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-800 cursor-pointer">
          <ArrowLeft className="w-3.5 h-3.5" /><span>Back to projects</span>
        </button>

        <div className="text-center mb-8">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 bg-teal-50 border border-teal-200 text-[#0f5973] rounded-full text-xs font-semibold mb-2">
            <ClipboardCheck className="w-3.5 h-3.5" /><span>Site Visit · Entry Pass Request</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-[#0f5973] font-['Playfair_Display']">Get Your Site Visit Entry Pass</h1>
          <p className="text-xs sm:text-sm text-slate-600 mt-1 max-w-xl mx-auto">
            Planning to visit our property? Submit your details in advance. Our team will review your request and confirm your visit. No payment is required.
          </p>
        </div>

        {configError && (
          <div className="mb-6 p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs">{configError}</div>
        )}
        {config && !config.enabled && (
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-8 text-center">
            <p className="text-sm font-semibold text-slate-800">Site visit entry passes are not available at the moment.</p>
            <p className="text-xs text-slate-500 mt-1">Please contact us to arrange a visit, or explore our projects online.</p>
            <button type="button" onClick={onNavigateHome} className="mt-5 px-5 py-2.5 bg-[#0f5973] text-white text-xs font-bold uppercase tracking-wider rounded-xl cursor-pointer">View Projects</button>
          </div>
        )}
        {config && config.enabled && config.projects.length === 0 && (
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-8 text-center text-sm text-slate-700">
            No project is open for site visits right now. Please check back soon.
          </div>
        )}

        {config?.enabled && config.projects.length > 0 && (
          <form onSubmit={handleSubmit} noValidate className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 sm:p-8 space-y-8">
            {apiError && (
              <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-start gap-2.5" role="alert">
                <AlertCircle className="w-4 h-4 text-rose-600 flex-shrink-0 mt-0.5" />
                <div><p className="font-semibold">Could not submit your request</p><p className="mt-0.5">{apiError}</p></div>
              </div>
            )}

            {/* 1. Applicant */}
            <section className="space-y-4">
              <SectionTitle icon={<User className="w-4 h-4" />}>1 — VISITOR DETAILS</SectionTitle>
              <div>
                <Label>Full Name</Label>
                <input type="text" value={form.fullName} onChange={e => set({ fullName: e.target.value })} placeholder="e.g. Rahul Sharma" autoComplete="name" className={inputCls(errors.fullName)} />
                <FieldError text={errors.fullName} />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <Label>Mobile Number</Label>
                  <div className="relative">
                    <span className="absolute left-3 top-2.5 text-xs text-slate-400 font-mono">+91</span>
                    <input type="tel" inputMode="numeric" value={form.mobile} onChange={e => set({ mobile: e.target.value })} placeholder="9876543210" maxLength={14} autoComplete="tel-national" className={`${inputCls(errors.mobile)} pl-11 font-mono`} />
                  </div>
                  <FieldError text={errors.mobile} />
                </div>
                <div>
                  <Label optional>WhatsApp Number</Label>
                  <div className="relative">
                    <span className="absolute left-3 top-2.5 text-xs text-slate-400 font-mono">+91</span>
                    <input type="tel" inputMode="numeric" value={form.whatsapp} onChange={e => set({ whatsapp: e.target.value })} placeholder="Same as mobile" maxLength={14} className={`${inputCls(errors.whatsapp)} pl-11 font-mono`} />
                  </div>
                  <FieldError text={errors.whatsapp} />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <Label>Email Address</Label>
                  <input type="email" value={form.email} onChange={e => set({ email: e.target.value })} placeholder="name@example.com" autoComplete="email" className={inputCls(errors.email)} />
                  <FieldError text={errors.email} />
                </div>
                <div>
                  <Label optional>Date of Birth</Label>
                  <input type="date" value={form.dateOfBirth} onChange={e => set({ dateOfBirth: e.target.value })} max={new Date().toISOString().slice(0, 10)} className={inputCls(errors.dateOfBirth)} />
                  <FieldError text={errors.dateOfBirth} />
                </div>
              </div>
            </section>

            {/* 2. Address */}
            <section className="space-y-4">
              <SectionTitle icon={<MapPin className="w-4 h-4" />}>2 — ADDRESS</SectionTitle>
              <div>
                <Label>Full Address</Label>
                <textarea value={form.address} onChange={e => set({ address: e.target.value })} rows={2} maxLength={500} placeholder="House / flat, street, area" className={inputCls(errors.address)} />
                <FieldError text={errors.address} />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <Label>City</Label>
                  <input type="text" value={form.city} onChange={e => set({ city: e.target.value })} autoComplete="address-level2" className={inputCls(errors.city)} />
                  <FieldError text={errors.city} />
                </div>
                <div>
                  <Label>State</Label>
                  <input type="text" value={form.state} onChange={e => set({ state: e.target.value })} autoComplete="address-level1" className={inputCls(errors.state)} />
                  <FieldError text={errors.state} />
                </div>
                <div>
                  <Label>PIN Code</Label>
                  <input type="text" inputMode="numeric" value={form.pincode} onChange={e => set({ pincode: e.target.value.replace(/\D/g, '').slice(0, 6) })} placeholder="263001" autoComplete="postal-code" className={`${inputCls(errors.pincode)} font-mono`} />
                  <FieldError text={errors.pincode} />
                </div>
              </div>
            </section>

            {/* 3. Booking preference */}
            <section className="space-y-4">
              <SectionTitle icon={<Building2 className="w-4 h-4" />}>3 — PROPERTY TO VISIT</SectionTitle>
              <div>
                <Label>Project you'd like to visit</Label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {config.projects.map(p => (
                    <label key={p.id} className={`flex items-start gap-3 p-3.5 rounded-xl border cursor-pointer transition-colors ${
                      form.projectId === p.id ? 'border-[#0f5973] bg-teal-50/60 ring-1 ring-[#0f5973]' : 'border-slate-300 hover:border-slate-400'
                    }`}>
                      <input type="radio" name="project" value={p.id} checked={form.projectId === p.id} onChange={() => chooseProject(p.id)} className="mt-0.5 accent-[#0f5973]" />
                      <span>
                        <span className="block text-sm font-bold text-slate-900">{p.name}</span>
                        {p.location && <span className="block text-[11px] text-slate-500 mt-0.5">{p.location}</span>}
                      </span>
                    </label>
                  ))}
                </div>
                <FieldError text={errors.projectId} />
              </div>

              {project && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="sm:col-span-2">
                    <Label>Unit / Plot of Interest</Label>
                    <select value={form.selectedPlan} onChange={e => set({ selectedPlan: e.target.value, numberOfUnits: 1 })} className={`${inputCls(errors.selectedPlan)} bg-white`}>
                      {UNPAID_OWNERSHIP_OPTIONS.map(o => <option key={o} value={o}>{o}</option>)}
                    </select>
                    <FieldError text={errors.selectedPlan} />
                  </div>
                  <div>
                    <Label>Units of Interest</Label>
                    <select value={form.numberOfUnits} onChange={e => set({ numberOfUnits: Number(e.target.value) })} className={`${inputCls(errors.numberOfUnits)} bg-white`}>
                      {Array.from({ length: maxUnits }, (_, i) => i + 1).map(n => <option key={n} value={n}>{n}</option>)}
                    </select>
                    <FieldError text={errors.numberOfUnits} />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <Label>Connected Employee Name</Label>
                  <input type="text" value={form.connectedEmployeeName} onChange={e => set({ connectedEmployeeName: e.target.value })} maxLength={120} placeholder="Enter the name of the Garg Realty employee you spoke with." className={inputCls(errors.connectedEmployeeName)} />
                  <FieldError text={errors.connectedEmployeeName} />
                </div>
                <div>
                  <Label>Preferred Date of Visit</Label>
                  <input type="date" value={form.preferredVisitDate} onChange={e => set({ preferredVisitDate: e.target.value })} min={todayInIndia()} className={inputCls(errors.preferredVisitDate)} />
                  <FieldError text={errors.preferredVisitDate} />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <Label optional>Specific Requirement</Label>
                  <input type="text" value={form.requirement} onChange={e => set({ requirement: e.target.value })} maxLength={255} placeholder="e.g. corner plot, valley view" className={inputCls()} />
                </div>
                <div>
                  <Label optional>Additional Notes</Label>
                  <input type="text" value={form.notes} onChange={e => set({ notes: e.target.value })} maxLength={1000} placeholder="e.g. preferred days or time to visit" className={inputCls()} />
                </div>
              </div>
            </section>

            {/* 4. Declaration */}
            <section className="space-y-3">
              <label className={`flex items-start gap-3 p-3.5 rounded-xl border cursor-pointer ${errors.consent ? 'border-rose-400 bg-rose-50/30' : 'border-slate-200 bg-slate-50'}`}>
                <input type="checkbox" checked={form.consent} onChange={e => set({ consent: e.target.checked })} className="mt-0.5 accent-[#0f5973]" />
                <span className="text-xs text-slate-700 leading-relaxed">
                  I confirm that the details above are correct. I understand that this is a request for a site visit entry pass: my visit is
                  confirmed only if Garg Realty Group approves it. I agree to the{' '}
                  <a href="/terms-and-conditions" target="_blank" rel="noopener noreferrer" className="font-semibold text-[#0f5973] underline">Terms &amp; Conditions</a> and{' '}
                  <a href="/privacy-policy" target="_blank" rel="noopener noreferrer" className="font-semibold text-[#0f5973] underline">Privacy Policy</a>, and to being contacted about this request.
                </span>
              </label>
              <FieldError text={errors.consent} />
            </section>

            <div className="flex flex-col-reverse sm:flex-row gap-3 sm:justify-between sm:items-center pt-2 border-t border-slate-100">
              <a href="/track-unpaid-application" className="text-xs font-semibold text-[#0f5973] underline text-center sm:text-left">Already applied? Track your entry pass</a>
              <button
                type="submit"
                disabled={submitting}
                className="w-full sm:w-auto px-8 py-3.5 bg-[#b87e2b] hover:bg-[#a66f24] disabled:opacity-60 text-white text-xs sm:text-sm font-bold uppercase tracking-wider rounded-xl shadow-md transition-all flex items-center justify-center gap-2 cursor-pointer"
              >
                {submitting ? <span>Submitting…</span> : <><Send className="w-4 h-4" /><span>Request Entry Pass</span></>}
              </button>
            </div>
          </form>
        )}

        <p className="mt-6 text-center text-[11px] text-slate-400 flex items-center justify-center gap-1.5">
          <Home className="w-3 h-3" /> Ready to book a unit? Choose a project on the home page and use the regular booking form.
        </p>
      </div>
    </div>
  );
};
