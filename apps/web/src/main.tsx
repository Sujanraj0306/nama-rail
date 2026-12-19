import './theme.css'; // design tokens first
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App';
import { watchSignOut } from './Login';
import './styles.css';

registerSW({ immediate: true });
watchSignOut(); // account trips leave the phone when the session ends
createRoot(document.getElementById('root')!).render(<App />);
