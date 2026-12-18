export interface EngineBridgeHandlers {
  findNucleus: () => Promise<void>;
}

let activeHandlers: EngineBridgeHandlers | null = null;

/**
 * Lightweight non-reactive bridge connecting sibling `ApeironViewport` and `ApeironHUD`
 * for imperative engine/worker actions without prop-drilling or React state in hot paths.
 */
export const engineBridge = {
  register(handlers: EngineBridgeHandlers): void {
    activeHandlers = handlers;
  },

  unregister(handlers?: EngineBridgeHandlers): void {
    if (!handlers || activeHandlers === handlers) {
      activeHandlers = null;
    }
  },

  findNucleus(): Promise<void> {
    if (!activeHandlers) {
      return Promise.resolve();
    }
    return activeHandlers.findNucleus();
  },
};
