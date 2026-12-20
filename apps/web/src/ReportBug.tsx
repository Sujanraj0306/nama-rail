import { Component, ReactNode, useEffect, useState } from 'react';
import { api } from './api';
import { errText, type Lang } from './i18n';
import { reportText } from './i18n-report';
import { Icon } from './Icon';
import { navigate } from './nav';
import { forgetError, lastError, technicalDetails } from './report';
import { shrinkImage } from './Tickets';

/** /report: what happened, what you were doing, an optional email and screenshot; the technical details are shown first. */
export function ReportBug({ lang }: { lang: Lang }) {
  const t = reportText(lang);
  const q = new URLSearchParams(location.search);
  const crash = q.get('from') === 'crash' || q.get('from') === 'error';
  const err = lastError();
  const tech = technicalDetails(err, q.get('page') ?? '/');
  const [what, setWhat] = useState(crash ? t.crashFill + ' ' : '');
  const [steps, setSteps] = useState('');
  const [contact, setContact] = useState('');
  const [image, setImage] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [sent, setSent] = useState('');
  useEffect(() => { setMsg(''); }, [what]);

  async function pick(f?: File | null) {
    if (!f) return;
    try {
      let d = await shrinkImage(f, 1000);
      if (d.length > 280_000) d = await shrinkImage(f, 640); // keep it under the server's 300 KB
      setImage(d.length > 290_000 ? '' : d);
    } catch { setImage(''); }
  }
  async function send() {
    if (what.trim().length < 5) { setMsg(t.needWhat); return; }
    setBusy(true); setMsg('');
    try {
      const r = await api.reportBug({ what: what.trim(), steps: steps.trim() || undefined, contact: contact.trim() || undefined, image: image || undefined, lang, ...tech });
      forgetError(); setSent(r.id);
    } catch (e: any) { setMsg(errText(e, lang)); } finally { setBusy(false); }
  }
  if (sent) return (
    <main className="report-page">
      <section className="card report-done" role="status"><Icon name="checkCircle" size={28} /><p className="strong">{t.thanks(sent)}</p>
        <button className="primary wide" onClick={() => navigate('/')}>{t.back}</button>
        <button className="secondary wide" onClick={() => { setSent(''); setWhat(''); setSteps(''); setImage(''); }}>{t.again}</button></section>
    </main>
  );
  return (
    <main className="report-page">
      <h1 className="page-h">{t.title}</h1><p className="muted">{t.sub}</p>
      <section className="card report-form">
        <label className="field"><span className="field-label">{t.what}</span>
          <textarea name="what" rows={4} maxLength={2000} value={what} placeholder={t.whatPh} onChange={(e) => setWhat(e.target.value)} /></label>
        <label className="field"><span className="field-label">{t.steps}</span>
          <textarea name="steps" rows={3} maxLength={2000} value={steps} placeholder={t.stepsPh} onChange={(e) => setSteps(e.target.value)} /></label>
        <label className="field"><span className="field-label">{t.contact}</span>
          <input name="contact" type="email" inputMode="email" autoComplete="email" maxLength={120} value={contact} onChange={(e) => setContact(e.target.value)} /></label>
        {image ? <div className="report-shot"><img src={image} alt="" /><span>{t.shotDone}</span><button className="link" onClick={() => setImage('')}>{t.removeShot}</button></div>
          : <label className="secondary wide report-pick"><Icon name="image" size={17} />{t.shot}<input type="file" accept="image/*" hidden onChange={(e) => pick(e.target.files?.[0])} /></label>}
        <details className="report-tech"><summary>{t.details}</summary><p className="small muted">{t.detailsNote}</p>
          <pre>{[`page: ${tech.page}`, `version: ${tech.version}`, `browser: ${tech.ua}`, tech.error ? `error: ${tech.error}` : ''].filter(Boolean).join('\n')}</pre></details>
        {msg && <p className="error" role="alert">{msg}</p>}
        <button className="primary wide" disabled={busy} onClick={send}><Icon name="bug" size={17} />{busy ? t.sending : t.send}</button>
      </section>
    </main>
  );
}

/** A crash anywhere below: the error is kept for the report and the user gets Report this bug / Reload. */
export class CrashGuard extends Component<{ lang: Lang; children: ReactNode }, { crashed: boolean }> {
  state = { crashed: false };
  static getDerivedStateFromError() { return { crashed: true }; }
  componentDidCatch(e: Error) {
    try { sessionStorage.setItem('nama:lastError', JSON.stringify({ message: String(e?.message ?? e).slice(0, 400), stack: e?.stack?.slice(0, 1500), at: Date.now(), page: location.pathname + location.search })); } catch {}
  }
  render() {
    if (!this.state.crashed) return this.props.children;
    const t = reportText(this.props.lang);
    return (
      <main className="crash-page" role="alert">
        <section className="card crash-card"><Icon name="warn" size={30} /><h1>{t.crashTitle}</h1><p className="muted">{t.crashSub}</p>
          {/* a full page load: the crashed tree is left behind */}
          <button className="primary wide" onClick={() => location.assign('/report?from=crash')}><Icon name="bug" size={17} />{t.reportThis}</button>
          <button className="secondary wide" onClick={() => location.reload()}>{t.reload}</button></section>
      </main>
    );
  }
}

/** A smaller uncaught error (the page still works): a toast with Report bug. */
export function ErrorToast({ lang, show, onClose }: { lang: Lang; show: boolean; onClose: () => void }) {
  const t = reportText(lang);
  useEffect(() => { if (!show) return; const h = setTimeout(onClose, 10_000); return () => clearTimeout(h); }, [show]);
  if (!show) return null;
  return (
    <div className="err-toast" role="alert"><Icon name="warn" size={18} /><span>{t.toast}</span>
      <button className="secondary btn-sm" onClick={() => { onClose(); navigate('/report?from=error'); }}>{t.toastBtn}</button>
      <button className="x" aria-label="Close" onClick={onClose}><Icon name="x" size={16} /></button></div>
  );
}
