import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import '@tandem/design/tokens.css';
import './styles/base.css';
import './styles/ui.css';
import './styles/app.css';
import './styles/touch.css';
import './fonts';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { Framed, isFramed } from './features/home/Framed';
import { isPhone } from './features/share/device';
// After the sheets that the pages bring along.
import './styles/contrast.css';

// The style sheets give a finger more room than a mouse.
document.documentElement.toggleAttribute('data-phone', isPhone());

// Editors with a browser in them show the development server in a frame, which harms nobody.
const framed = import.meta.env.PROD && isFramed();
createRoot(document.getElementById('root')!).render(<StrictMode>{framed ? <Framed /> : <App />}</StrictMode>);

// Offline support: cache the app shell so the editor opens without a network. Production only —
// a service worker in front of the dev server would fight hot reloading.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    const { serviceWorker } = navigator;
    serviceWorker
      .register(`${import.meta.env.BASE_URL}sw.js`, { scope: import.meta.env.BASE_URL })
      .then(() => serviceWorker.ready)
      .then(({ active }) => {
        // The worker takes the open pages into its care as it starts, and misses one that is just
        // being loaded: that page would be without it until the next visit.
        if (!serviceWorker.controller) active?.postMessage('claim');
      })
      .catch(() => {});
  });
}
