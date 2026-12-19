import './theme.css'; // design tokens first
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App';
import { watchSignOut } from './Login';
import './styles.css';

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
