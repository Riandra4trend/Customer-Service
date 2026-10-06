/**
 * Stack of open modal layers (native <dialog> opened with showModal()). A modal makes the rest of the page
 * inert, so anything that must stay usable on top of it (the toast region) renders inside the topmost layer's
 * host element instead of document.body.
 */
type Listener = () => void;

let hosts: readonly HTMLElement[] = [];
const listeners = new Set<Listener>();

function emit() {
  for (const l of listeners) l();
}

export const modalLayers = {
  /** Registers an open modal's host element; returns the release function (call it on close). */
  push(host: HTMLElement): () => void {
    hosts = [...hosts.filter((h) => h !== host), host];
    emit();
    return () => {
      const next = hosts.filter((h) => h !== host);
      if (next.length !== hosts.length) {
        hosts = next;
        emit();
      }
    };
  },
  subscribe(listener: Listener): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  /** Host element of the topmost open modal, or null. */
  top(): HTMLElement | null {
    return hosts[hosts.length - 1] ?? null;
  },
};
