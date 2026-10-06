/**
 * Framework-free toast queue, so non-React code (the global mutation error handler, the session expiry timer)
 * can notify too. Render it with <Toaster /> (mounted once by the app). In components prefer `useToast()`.
 */

export type ToastTone = 'success' | 'error' | 'info' | 'warning';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastOptions {
  /** Reuse an id to replace an existing toast instead of stacking duplicates. */
  id?: string;
  tone?: ToastTone;
  /** Optional second line. */
  description?: string;
  /** ms before auto-dismiss; 0 keeps it until dismissed. Defaults: 5 s, errors 8 s. */
  durationMs?: number;
  action?: ToastAction;
}

export interface ToastItem {
  id: string;
  tone: ToastTone;
  message: string;
  description?: string;
  durationMs: number;
  action?: ToastAction;
}

type Listener = () => void;

const MAX_VISIBLE = 4;
let items: readonly ToastItem[] = [];
const listeners = new Set<Listener>();
let counter = 0;

function emit() {
  for (const l of listeners) l();
}

function show(message: string, options: ToastOptions = {}): string {
  const tone = options.tone ?? 'info';
  const id = options.id ?? `toast-${(counter += 1)}`;
  const item: ToastItem = {
    id,
    tone,
    message,
    description: options.description,
    durationMs: options.durationMs ?? (tone === 'error' ? 8000 : 5000),
    action: options.action,
  };
  const without = items.filter((t) => t.id !== id);
  items = [...without, item].slice(-MAX_VISIBLE);
  emit();
  return id;
}

function dismiss(id: string): void {
  const next = items.filter((t) => t.id !== id);
  if (next.length !== items.length) {
    items = next;
    emit();
  }
}

export const toast = {
  show,
  success: (message: string, options?: Omit<ToastOptions, 'tone'>) => show(message, { ...options, tone: 'success' }),
  error: (message: string, options?: Omit<ToastOptions, 'tone'>) => show(message, { ...options, tone: 'error' }),
  info: (message: string, options?: Omit<ToastOptions, 'tone'>) => show(message, { ...options, tone: 'info' }),
  warning: (message: string, options?: Omit<ToastOptions, 'tone'>) => show(message, { ...options, tone: 'warning' }),
  dismiss,
  clear: () => {
    items = [];
    emit();
  },
  subscribe: (listener: Listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  getSnapshot: (): readonly ToastItem[] => items,
};

export type ToastApi = typeof toast;
