import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import './index.css';

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  let hadController = Boolean(navigator.serviceWorker.controller);
  let reloading = false;
  let lastUpdateCheck = 0;
  let swRegistration: ServiceWorkerRegistration | undefined;

  const checkForSwUpdate = () => {
    if (!swRegistration) return;
    if (document.visibilityState === 'hidden') return;
    const now = Date.now();
    if (now - lastUpdateCheck < 25_000) return;
    lastUpdateCheck = now;
    void swRegistration.update().catch(() => {
      // ignore transient network check failures
    });
  };

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) {
      hadController = true;
      return;
    }
    if (reloading) return;
    reloading = true;
    window.location.reload();
  });

  registerSW({
    immediate: true,
    onRegisteredSW(_swUrl, registration) {
      swRegistration = registration;
      checkForSwUpdate();
    },
  });

  window.addEventListener('online', checkForSwUpdate);
  window.addEventListener('focus', checkForSwUpdate);
  window.addEventListener('pageshow', checkForSwUpdate);
  document.addEventListener('visibilitychange', checkForSwUpdate);
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>
);
