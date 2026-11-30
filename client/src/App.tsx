import {
  Component,
  Suspense,
  lazy,
  useEffect,
  type ErrorInfo,
  type ReactNode,
} from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { HomePage } from './pages/HomePage';
import { applyThemeToDocument, useAppStore } from './store/useAppStore';

const SoloTablePage = lazy(() =>
  import('./pages/TablePage').then((m) => ({ default: m.SoloTablePage })),
);
const RoomTablePage = lazy(() =>
  import('./pages/TablePage').then((m) => ({ default: m.RoomTablePage })),
);
const OpenLobbyPage = lazy(() =>
  import('./pages/OpenLobbyPage').then((m) => ({ default: m.OpenLobbyPage })),
);
const TutorialPage = lazy(() =>
  import('./pages/TutorialPage').then((m) => ({ default: m.TutorialPage })),
);

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string | null;
}

class AppErrorBoundary extends Component<
  { children: ReactNode },
  ErrorBoundaryState
> {
  override state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: null,
  };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return {
      hasError: true,
      errorMessage: error?.message || 'An unexpected error occurred.',
    };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('AppErrorBoundary caught error:', error, info);
  }

  handleReturnHome = (): void => {
    this.setState({ hasError: false, errorMessage: null });
    window.location.assign('/');
  };

  handleReload = (): void => {
    window.location.reload();
  };

  override render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="hz-table-canvas flex min-h-dvh w-full items-center justify-center p-6">
        <div
          role="alert"
          data-testid="app-error-boundary"
          className="w-full max-w-md rounded-xl border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface)] p-6 text-center shadow-[var(--hz-sheet-shadow)]"
        >
          <p className="text-[11px] font-semibold uppercase tracking-widest text-[var(--hz-danger)]">
            Something went wrong
          </p>
          <h1 className="mt-2 font-editorial text-2xl font-bold text-[var(--hz-text)]">
            The table hit an unexpected snag
          </h1>
          <p className="mt-2 text-xs leading-relaxed text-[var(--hz-text-secondary)]">
            {this.state.errorMessage ??
              'Please reload the page or return to the home screen.'}
          </p>
          <div className="mt-5 flex items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={this.handleReturnHome}
              className="rounded-full border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-accent)] px-4 py-2 text-xs font-semibold text-[var(--hz-accent-text)] transition-opacity hover:opacity-88 hz-focus-ring"
            >
              Return Home
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              className="rounded-full border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface)] px-4 py-2 text-xs font-semibold text-[var(--hz-text)] transition-colors hover:bg-[var(--hz-surface-subtle)] hz-focus-ring"
            >
              Reload
            </button>
          </div>
        </div>
      </div>
    );
  }
}

function RouteLoadingFallback() {
  return (
    <div className="hz-table-canvas flex min-h-dvh w-full items-center justify-center p-6">
      <div className="rounded-xl border-[1.5px] border-[var(--hz-border-strong)] bg-[var(--hz-surface)] px-6 py-4 text-center shadow-[var(--hz-sheet-shadow)]">
        <p className="font-editorial text-base font-semibold text-[var(--hz-text)]">
          Loading…
        </p>
      </div>
    </div>
  );
}

export function App() {
  const theme = useAppStore((s) => s.prefs.theme);

  useEffect(() => {
    applyThemeToDocument(theme);
  }, [theme]);

  return (
    <AppErrorBoundary>
      <BrowserRouter>
        <Suspense fallback={<RouteLoadingFallback />}>
          <Routes>
            <Route path="/" element={<HomePage />} />
            <Route path="/play" element={<SoloTablePage />} />
            <Route path="/lobby" element={<OpenLobbyPage />} />
            <Route path="/room/:code" element={<RoomTablePage />} />
            <Route path="/tutorial" element={<TutorialPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </BrowserRouter>
    </AppErrorBoundary>
  );
}
