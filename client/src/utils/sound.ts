/**
 * Lightweight zero-asset Web Audio API synthesizer for subtle tabletop feedback.
 * Fails silently when AudioContext is unavailable (SSR, jsdom, restricted browsers).
 */

let sharedContext: AudioContext | null = null;
let gestureReceived = false;
let gestureListenersBound = false;

type NavigatorWithUserActivation = Navigator & {
  userActivation?: {
    hasBeenActive: boolean;
    isActive: boolean;
  };
};

const GESTURE_EVENTS = ['pointerdown', 'keydown', 'touchstart'] as const;
const NON_ACTIVATION_KEYS = new Set(['Escape', 'Shift', 'Control', 'Alt', 'Meta']);

function onFirstUserGesture(event: Event): void {
  if (
    typeof KeyboardEvent !== 'undefined' &&
    event instanceof KeyboardEvent &&
    NON_ACTIVATION_KEYS.has(event.key)
  ) {
    return;
  }
  gestureReceived = true;
  if (typeof window !== 'undefined' && gestureListenersBound) {
    for (const evt of GESTURE_EVENTS) {
      window.removeEventListener(evt, onFirstUserGesture, true);
    }
    gestureListenersBound = false;
  }
}

function ensureGestureListeners(): void {
  if (gestureReceived || gestureListenersBound || typeof window === 'undefined') {
    return;
  }
  gestureListenersBound = true;
  for (const evt of GESTURE_EVENTS) {
    window.addEventListener(evt, onFirstUserGesture, {
      capture: true,
      passive: true,
    });
  }
}

ensureGestureListeners();

function canUseAudioContext(): boolean {
  if (typeof window === 'undefined') return false;

  const nav =
    typeof navigator !== 'undefined'
      ? (navigator as NavigatorWithUserActivation)
      : undefined;
  const isJsdom = Boolean(nav && /jsdom/i.test(nav.userAgent));

  // In real browsers with UserActivation API (Chrome/Safari/Firefox), trust the
  // browser's own user-activation bit so AudioContext is never created prematurely.
  if (nav?.userActivation && !isJsdom) {
    return Boolean(nav.userActivation.hasBeenActive || nav.userActivation.isActive);
  }

  if (gestureReceived) return true;

  if (nav?.userActivation) {
    return Boolean(nav.userActivation.hasBeenActive || nav.userActivation.isActive);
  }

  // In jsdom unit tests (which lack UserActivation), allow mocked AudioContext tests
  // while still gating older real browsers until the first user gesture occurs.
  return isJsdom;
}

function getAudioContext(): AudioContext | null {
  if (!canUseAudioContext()) return null;
  try {
    if (sharedContext) {
      return sharedContext;
    }
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return null;
    sharedContext = new AudioCtx();
    return sharedContext;
  } catch {
    return null;
  }
}

function withAudioContext(play: (ctx: AudioContext) => void): void {
  const ctx = getAudioContext();
  if (!ctx || ctx.state === 'closed') return;

  const run = () => {
    try {
      play(ctx);
    } catch {
      // Ignore audio playback errors
    }
  };

  if (ctx.state === 'suspended') {
    try {
      const resumed = ctx.resume();
      if (resumed && typeof resumed.then === 'function') {
        void resumed.then(run).catch(() => {});
      } else {
        run();
      }
    } catch {
      // Ignore audio resume errors
    }
    return;
  }

  run();
}

/** Soft paper-card snap when a card is played to the trick arena. */
export function playCardSound(): void {
  withAudioContext((ctx) => {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(210, now);
    osc.frequency.exponentialRampToValueAtTime(88, now + 0.045);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.06, now + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.06);
  });
}

/** Warm, quiet two-note chime when a trick finishes. */
export function playTrickWinSound(): void {
  withAudioContext((ctx) => {
    const now = ctx.currentTime;
    const notes = [523.25, 659.25]; // C5 -> E5
    notes.forEach((freq, idx) => {
      const start = now + idx * 0.055;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);

      gain.gain.setValueAtTime(0.001, start);
      gain.gain.linearRampToValueAtTime(0.045, start + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.14);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.15);
    });
  });
}

/** Crisp subtle tap when a bid is made. */
export function playBidSound(): void {
  withAudioContext((ctx) => {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(420, now);
    osc.frequency.exponentialRampToValueAtTime(510, now + 0.045);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.04, now + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.055);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.06);
  });
}

/** Gentle muted tone for alerts (illegal play notice or memory flip). */
export function playAlertSound(): void {
  withAudioContext((ctx) => {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(280, now);
    osc.frequency.linearRampToValueAtTime(215, now + 0.09);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.045, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.11);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.12);
  });
}

/** Very gentle single warm chime notifying a multiplayer player it is their turn. */
export function playTurnPingSound(): void {
  withAudioContext((ctx) => {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(587.33, now); // Warm D5 chime

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.038, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.26);
  });
}
