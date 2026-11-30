/**
 * Écran de démarrage : logo DFCI Carto et message d'accueil.
 *
 * Le message est paramétré sur le serveur (WELCOME_MESSAGE, voir server/), pour
 * pouvoir le changer sans republier les applis. Le dernier message reçu est
 * gardé en local et affiché immédiatement, y compris hors ligne.
 */
import { API_URL } from './api';

const DEFAULT_MESSAGE = 'Service offert par Safe Pic Technologies';
const STORAGE_KEY = 'dfci.welcome';
const MIN_DISPLAY_MS = 1800;
const MAX_MESSAGE_LENGTH = 300;

export function showSplash(): void {
  const splash = document.getElementById('splash');
  const message = document.getElementById('splash-message');
  if (!splash || !message) return;
  const shownAt = Date.now();

  const setMessage = (text: string) => {
    message.textContent = text;
    message.hidden = text === '';
  };
  setMessage(localStorage.getItem(STORAGE_KEY) ?? DEFAULT_MESSAGE);

  fetch(`${API_URL}/api/v1/welcome`, { signal: AbortSignal.timeout(3000) })
    .then((res) => (res.ok ? res.json() : null))
    .then((data: { message?: unknown } | null) => {
      if (typeof data?.message !== 'string') return;
      const text = data.message.trim().slice(0, MAX_MESSAGE_LENGTH);
      localStorage.setItem(STORAGE_KEY, text);
      setMessage(text);
    })
    .catch(() => {
      /* hors ligne : on garde le dernier message connu */
    });

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    splash.classList.add('splash--closing');
    setTimeout(() => splash.remove(), 400);
  };
  splash.addEventListener('click', close);
  setTimeout(close, Math.max(0, MIN_DISPLAY_MS - (Date.now() - shownAt)));
}
