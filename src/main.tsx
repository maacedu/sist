import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// Clear stale dev service workers so cached Firebase builds never block PIN login
if (import.meta.env.DEV && 'serviceWorker' in navigator) {
  navigator.serviceWorker
    .getRegistrations()
    .then((registrations) => {
      registrations.forEach((reg) => {
        void reg.unregister();
      });
    })
    .catch(() => {
      // ignore SW cleanup errors
    });
}

createRoot(document.getElementById('root')!).render(<App />);
