import { Component, StrictMode, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';

interface ErrorBoundaryState {
  error: Error | null;
}

class VesperErrorBoundary extends Component<
  { children: ReactNode },
  ErrorBoundaryState
> {
  public state: ErrorBoundaryState = { error: null };

  public static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error };
  }

  public componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[vesper] Uncaught UI error:', error, info);
  }

  public render() {
    if (this.state.error) {
      return (
        <main className="flex min-h-[100dvh] items-center justify-center bg-[#07080d] px-4 text-[#f4f5fb] vesper-safe-area">
          <div className="vesper-glass-strong max-w-md rounded-3xl p-6 text-center shadow-2xl">
            <h1 className="font-display text-lg font-bold text-white">
              Vesper hit an unexpected snag
            </h1>
            <p className="mt-2 text-xs leading-relaxed text-[#a1a8c5]">
              {this.state.error.message ||
                'Something went wrong rendering the room.'}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-4 inline-flex items-center justify-center rounded-xl border border-cyan-400/40 bg-cyan-500/20 px-4 py-2 text-xs font-semibold text-cyan-100 transition hover:bg-cyan-500/30 cursor-pointer"
            >
              Reload Vesper
            </button>
          </div>
        </main>
      );
    }

    return this.props.children;
  }
}

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <VesperErrorBoundary>
        <App />
      </VesperErrorBoundary>
    </StrictMode>
  );
}
