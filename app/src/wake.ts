/**
 * Empêche l'écran de s'éteindre pendant le signalement du véhicule : écran
 * éteint, le système suspend l'appli et les signalements s'arrêtent.
 *
 * Appli iOS/Android : module natif keep-awake. Navigateur : API Screen Wake
 * Lock (Safari iOS 16.4+, Chrome Android), dont le verrou est relâché à chaque
 * passage en arrière-plan : on le reprend au retour au premier plan.
 */
import { Capacitor } from '@capacitor/core';
import { KeepAwake } from '@capacitor-community/keep-awake';

const native = Capacitor.isNativePlatform();
let wanted = false;
let sentinel: WakeLockSentinel | null = null;

export const keepAwakeSupported = native || 'wakeLock' in navigator;

export async function setKeepAwake(on: boolean): Promise<void> {
  wanted = on;
  try {
    if (native) {
      await (on ? KeepAwake.keepAwake() : KeepAwake.allowSleep());
    } else if (on) {
      await acquire();
    } else {
      await sentinel?.release();
      sentinel = null;
    }
  } catch {
    /* non supporté ou refusé : le réglage de mise en veille du téléphone s'applique */
  }
}

async function acquire(): Promise<void> {
  if (!('wakeLock' in navigator) || sentinel || document.visibilityState !== 'visible') return;
  sentinel = await navigator.wakeLock.request('screen');
  sentinel.addEventListener('release', () => (sentinel = null));
}

if (!native) {
  const retry = () => {
    if (wanted) acquire().catch(() => {});
  };
  document.addEventListener('visibilitychange', retry);
  // Certains navigateurs refusent le verrou tant que l'utilisateur n'a pas touché la page
  document.addEventListener('pointerdown', retry, { passive: true });
}
