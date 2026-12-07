import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_UI_PREFERENCES } from '../../components/table/tableUtils';

const STORAGE_KEY = 'handz-app-storage-v2';

const originalMatchMediaDescriptor = Object.getOwnPropertyDescriptor(
  window,
  'matchMedia',
);

function setMatchMedia(
  impl: ((query: string) => Partial<MediaQueryList>) | undefined,
): void {
  if (impl === undefined) {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: undefined,
    });
    return;
  }
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
      ...impl(query),
    })),
  });
}

function restoreMatchMedia(): void {
  if (originalMatchMediaDescriptor) {
    Object.defineProperty(window, 'matchMedia', originalMatchMediaDescriptor);
  } else {
    delete (window as { matchMedia?: unknown }).matchMedia;
  }
}

async function importFreshStore() {
  vi.resetModules();
  return import('../useAppStore');
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  restoreMatchMedia();
});

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  restoreMatchMedia();
  vi.restoreAllMocks();
});

describe('detectCoarsePointer and getInitialUiPreferences', () => {
  it('returns false when window.matchMedia is absent (desktop / jsdom default)', async () => {
    setMatchMedia(undefined);
    const { detectCoarsePointer, getInitialUiPreferences } =
      await importFreshStore();

    expect(detectCoarsePointer()).toBe(false);
    expect(getInitialUiPreferences()).toEqual({
      ...DEFAULT_UI_PREFERENCES,
      tapToConfirm: false,
    });
  });

  it('returns false when (pointer: coarse) does not match (fine pointer)', async () => {
    setMatchMedia((query) => ({
      matches: query === '(pointer: fine)',
    }));
    const { detectCoarsePointer, getInitialUiPreferences } =
      await importFreshStore();

    expect(detectCoarsePointer()).toBe(false);
    expect(window.matchMedia).toHaveBeenCalledWith('(pointer: coarse)');
    expect(getInitialUiPreferences()).toEqual({
      ...DEFAULT_UI_PREFERENCES,
      tapToConfirm: false,
    });
  });

  it('returns true when (pointer: coarse) matches (touch device)', async () => {
    setMatchMedia((query) => ({
      matches: query === '(pointer: coarse)',
    }));
    const { detectCoarsePointer, getInitialUiPreferences } =
      await importFreshStore();

    expect(detectCoarsePointer()).toBe(true);
    expect(window.matchMedia).toHaveBeenCalledWith('(pointer: coarse)');
    expect(getInitialUiPreferences()).toEqual({
      ...DEFAULT_UI_PREFERENCES,
      tapToConfirm: true,
    });
  });

  it('returns false safely if window.matchMedia throws', async () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn(() => {
        throw new Error('matchMedia unavailable');
      }),
    });
    const { detectCoarsePointer, getInitialUiPreferences } =
      await importFreshStore();

    expect(detectCoarsePointer()).toBe(false);
    expect(getInitialUiPreferences().tapToConfirm).toBe(false);
  });
});

describe('useAppStore tapToConfirm device defaults and persistence', () => {
  it('defaults tapToConfirm to true on a fresh coarse-pointer device', async () => {
    setMatchMedia((query) => ({
      matches: query === '(pointer: coarse)',
    }));

    const { useAppStore } = await importFreshStore();
    expect(useAppStore.getState().prefs.tapToConfirm).toBe(true);
  });

  it('defaults tapToConfirm to false on fine-pointer devices and when matchMedia is missing', async () => {
    setMatchMedia(undefined);
    const missingStore = await importFreshStore();
    expect(missingStore.useAppStore.getState().prefs.tapToConfirm).toBe(false);

    setMatchMedia(() => ({ matches: false }));
    const fineStore = await importFreshStore();
    expect(fineStore.useAppStore.getState().prefs.tapToConfirm).toBe(false);
  });

  it('preserves persisted tapToConfirm: false across reload and rehydration on coarse-pointer devices', async () => {
    setMatchMedia((query) => ({
      matches: query === '(pointer: coarse)',
    }));

    // Touch user starts with tapToConfirm: true, then explicitly disables it
    const firstSession = await importFreshStore();
    expect(firstSession.useAppStore.getState().prefs.tapToConfirm).toBe(true);

    firstSession.useAppStore.getState().updatePrefs({ tapToConfirm: false });
    expect(firstSession.useAppStore.getState().prefs.tapToConfirm).toBe(false);

    const storedRaw = localStorage.getItem(STORAGE_KEY);
    expect(storedRaw).toBeTruthy();
    expect(JSON.parse(storedRaw!).state.prefs.tapToConfirm).toBe(false);

    // Cold reload on the same coarse-pointer device must honor persisted false
    const reloadedSession = await importFreshStore();
    expect(reloadedSession.useAppStore.getState().prefs.tapToConfirm).toBe(false);

    // Explicit rehydrate() must also preserve false
    await reloadedSession.useAppStore.persist.rehydrate();
    expect(reloadedSession.useAppStore.getState().prefs.tapToConfirm).toBe(false);
  });

  it('preserves persisted tapToConfirm: true on fine-pointer devices', async () => {
    setMatchMedia(() => ({ matches: false }));

    const firstSession = await importFreshStore();
    expect(firstSession.useAppStore.getState().prefs.tapToConfirm).toBe(false);

    firstSession.useAppStore.getState().updatePrefs({ tapToConfirm: true });

    const reloadedSession = await importFreshStore();
    expect(reloadedSession.useAppStore.getState().prefs.tapToConfirm).toBe(true);
  });

  it('applies coarse-pointer default when persisted prefs omit tapToConfirm', async () => {
    setMatchMedia((query) => ({
      matches: query === '(pointer: coarse)',
    }));

    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        state: {
          nickname: 'TouchPlayer',
          prefs: {
            fourColorDeck: true,
          },
        },
        version: 0,
      }),
    );

    const { useAppStore } = await importFreshStore();
    expect(useAppStore.getState().prefs.fourColorDeck).toBe(true);
    expect(useAppStore.getState().prefs.tapToConfirm).toBe(true);
  });
});
