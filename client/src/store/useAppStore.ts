import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import type { HandzLevel } from '@handz/shared';
import {
  DEFAULT_UI_PREFERENCES,
  type TableUiPreferences,
  type UiTheme,
} from '../components/table/tableUtils';

export interface SoloStats {
  handsPlayed: number;
  contractsMade: number;
  currentStreak: number;
  bestStreak: number;
  totalPoints: number;
}

export const INITIAL_SOLO_STATS: SoloStats = {
  handsPlayed: 0,
  contractsMade: 0,
  currentStreak: 0,
  bestStreak: 0,
  totalPoints: 0,
};

const SESSION_TOKENS_KEY = 'handz-session-tokens-v1';

function normalizeRoomCode(code: string): string {
  return code.trim().toUpperCase();
}

function loadSessionTokens(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.sessionStorage.getItem(SESSION_TOKENS_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const result: Record<string, string> = {};
      for (const [key, value] of Object.entries(parsed)) {
        if (typeof value === 'string' && value.length > 0) {
          result[normalizeRoomCode(key)] = value;
        }
      }
      return result;
    }
  } catch {
    // Ignore storage quota / privacy mode errors
  }
  return {};
}

function saveSessionTokens(tokens: Record<string, string>): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.setItem(SESSION_TOKENS_KEY, JSON.stringify(tokens));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

function normalizeHandzLevel(
  value: unknown,
  fallback: HandzLevel = 1,
): HandzLevel {
  if (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 10
  ) {
    return value as HandzLevel;
  }
  return fallback;
}

export function detectCoarsePointer(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  try {
    return Boolean(window.matchMedia('(pointer: coarse)')?.matches);
  } catch {
    return false;
  }
}

export function getInitialUiPreferences(): TableUiPreferences {
  return {
    ...DEFAULT_UI_PREFERENCES,
    tapToConfirm: detectCoarsePointer(),
  };
}

export function applyThemeToDocument(theme: UiTheme): void {
  if (typeof document === 'undefined') return;
  if (document.documentElement) {
    document.documentElement.dataset.theme = theme;
  }
  const themeColor = theme === 'dark' ? '#121212' : '#F7F5F0';
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', themeColor);
  }
}

export interface AppStoreState {
  nickname: string;
  nicknameCustomized: boolean;
  lastLevel: HandzLevel;
  prefs: TableUiPreferences;
  soloStats: SoloStats;
  sessionTokens: Record<string, string>;

  setNickname: (nickname: string) => void;
  markNicknameCustomized: () => void;
  setLastLevel: (level: HandzLevel) => void;
  updatePrefs: (patch: Partial<TableUiPreferences>) => void;
  recordSoloHandResult: (result: { made: boolean; pointsDelta: number }) => void;
  resetSoloStats: () => void;
  setSessionToken: (roomCode: string, token: string) => void;
  getSessionToken: (roomCode: string) => string | null;
  clearSessionToken: (roomCode: string) => void;
}

export const useAppStore = create<AppStoreState>()(
  persist(
    (set, get) => ({
      nickname: 'Player',
      nicknameCustomized: false,
      lastLevel: 1,
      prefs: getInitialUiPreferences(),
      soloStats: { ...INITIAL_SOLO_STATS },
      sessionTokens: loadSessionTokens(),

      setNickname: (raw) => {
        const cleaned = raw.replace(/\s+/g, ' ').slice(0, 24);
        const trimmed = cleaned.trim();
        set((state) => ({
          nickname: cleaned,
          nicknameCustomized:
            state.nicknameCustomized ||
            (trimmed.length > 0 && trimmed !== 'Player'),
        }));
      },

      markNicknameCustomized: () => {
        set({ nicknameCustomized: true });
      },

      setLastLevel: (level) => {
        set({ lastLevel: normalizeHandzLevel(level, 1) });
      },

      updatePrefs: (patch) => {
        set((state) => {
          const nextPrefs: TableUiPreferences = {
            ...getInitialUiPreferences(),
            ...state.prefs,
            ...patch,
          };
          applyThemeToDocument(nextPrefs.theme);
          return { prefs: nextPrefs };
        });
      },

      recordSoloHandResult: ({ made, pointsDelta }) => {
        set((state) => {
          const nextStreak = made ? state.soloStats.currentStreak + 1 : 0;
          return {
            soloStats: {
              handsPlayed: state.soloStats.handsPlayed + 1,
              contractsMade: state.soloStats.contractsMade + (made ? 1 : 0),
              currentStreak: nextStreak,
              bestStreak: Math.max(state.soloStats.bestStreak, nextStreak),
              totalPoints: state.soloStats.totalPoints + pointsDelta,
            },
          };
        });
      },

      resetSoloStats: () => {
        set({ soloStats: { ...INITIAL_SOLO_STATS } });
      },

      setSessionToken: (roomCode, token) => {
        const normalized = normalizeRoomCode(roomCode);
        if (!normalized || !token) return;
        set((state) => {
          const next = { ...state.sessionTokens, [normalized]: token };
          saveSessionTokens(next);
          return { sessionTokens: next };
        });
      },

      getSessionToken: (roomCode) => {
        const normalized = normalizeRoomCode(roomCode);
        if (!normalized) return null;
        const fromMemory = get().sessionTokens[normalized];
        if (fromMemory) return fromMemory;
        const fresh = loadSessionTokens();
        return fresh[normalized] ?? null;
      },

      clearSessionToken: (roomCode) => {
        const normalized = normalizeRoomCode(roomCode);
        if (!normalized) return;
        set((state) => {
          if (!(normalized in state.sessionTokens)) return state;
          const next = { ...state.sessionTokens };
          delete next[normalized];
          saveSessionTokens(next);
          return { sessionTokens: next };
        });
      },
    }),
    {
      name: 'handz-app-storage-v2',
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({
        nickname: state.nickname,
        nicknameCustomized: state.nicknameCustomized,
        lastLevel: state.lastLevel,
        prefs: state.prefs,
        soloStats: state.soloStats,
      }),
      merge: (persistedState, currentState) => {
        const persisted = (persistedState ?? {}) as Partial<AppStoreState>;
        const mergedPrefs: TableUiPreferences = {
          ...getInitialUiPreferences(),
          ...(persisted.prefs ?? {}),
        };
        const mergedStats: SoloStats = {
          ...INITIAL_SOLO_STATS,
          ...(persisted.soloStats ?? {}),
        };
        const mergedNickname =
          typeof persisted.nickname === 'string'
            ? persisted.nickname
            : currentState.nickname;
        const mergedCustomized =
          typeof persisted.nicknameCustomized === 'boolean'
            ? persisted.nicknameCustomized
            : mergedNickname.trim().length > 0 &&
              mergedNickname.trim() !== 'Player';
        const mergedLastLevel = normalizeHandzLevel(
          persisted.lastLevel,
          currentState.lastLevel,
        );
        return {
          ...currentState,
          ...persisted,
          nickname: mergedNickname,
          nicknameCustomized: mergedCustomized,
          lastLevel: mergedLastLevel,
          prefs: mergedPrefs,
          soloStats: mergedStats,
        };
      },
      onRehydrateStorage: () => (state) => {
        applyThemeToDocument(state?.prefs.theme ?? DEFAULT_UI_PREFERENCES.theme);
      },
    },
  ),
);

// Sync theme immediately on module load (before first React paint)
applyThemeToDocument(useAppStore.getState().prefs.theme);

export function getSanitizedNickname(nickname: string): string {
  const trimmed = nickname.trim().slice(0, 24);
  return trimmed.length > 0 ? trimmed : 'Player';
}
