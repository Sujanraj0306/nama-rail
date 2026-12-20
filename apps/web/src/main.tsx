import './theme.css'; // design tokens first
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App';
import { watchSignOut } from './Login';
import './styles.css';
import './loader.css';

// autoUpdate: a new version takes over and the page reloads onto it. Home-screen apps (iOS above all) seldom look for
// one by themselves, so ask on start, whenever the app comes back to the foreground, and every 30 minutes.
registerSW({
  immediate: true,
  onRegisteredSW(_url, reg) {
    if (!reg) return;
    const check = () => { if (navigator.onLine !== false) reg.update().catch(() => {}); };
    check();
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
    addEventListener('focus', check);
    setInterval(check, 30 * 60_000);
  },
});
watchSignOut(); // account trips leave the phone when the session ends
createRoot(document.getElementById('root')!).render(<App />);
// the splash (index.html): the full intro once per session (about 2.4 s), later opens just fade it out
(() => {
  const el = document.getElementById('nama-splash');
  if (!el) return;
  let seen = false;
  try { seen = !!sessionStorage.getItem('nama:splash'); sessionStorage.setItem('nama:splash', '1'); } catch {}
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 400); }, seen || reduce ? 250 : 2400);
})();
