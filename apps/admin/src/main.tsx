import '@/pwa';
import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import '@fontsource-variable/unbounded';
import '@fontsource-variable/jetbrains-mono';
import '@fontsource-variable/doto';
import { PrivateDesk } from '@/PrivateDesk';
import '@/index.css';

// Lite mode for a weak counter PC: no blur behind the glass panels (index.css `html[data-lite]`). Set once per console
// with localStorage `clubshell.admin.lite` = `1`; read once at start.
try {
  const lite = localStorage.getItem('clubshell.admin.lite');
  if (lite && lite !== '0') document.documentElement.setAttribute('data-lite', '');
} catch {
  // storage blocked: the full look
}

const container = document.getElementById('root');
if (!container) {
  throw new Error('#root missing');
}
const CommercialDesk = import.meta.env.VITE_COMMERCIAL_CLUB === '1'
  ? lazy(() => import('@/App').then(module => ({ default: module.CommercialApp })))
  : null;

createRoot(container).render(
  <StrictMode>
    {CommercialDesk ? <Suspense fallback={null}><CommercialDesk/></Suspense> : <PrivateDesk/>}
  </StrictMode>,
);
