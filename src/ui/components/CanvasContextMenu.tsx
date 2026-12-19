import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { engineBridge } from '../../engine/engineBridge';
import './CanvasContextMenu.css';

export interface CanvasContextMenuHandle {
  open: (clientX: number, clientY: number, ndcX: number, ndcY: number) => void;
  close: () => void;
}

interface MenuState {
  clientX: number;
  clientY: number;
  ndcX: number;
  ndcY: number;
}

const MENU_FALLBACK_WIDTH = 256;
const MENU_FALLBACK_HEIGHT = 96;
const VIEWPORT_MARGIN = 8;

function clampMenuPosition(
  clientX: number,
  clientY: number,
  menuWidth: number,
  menuHeight: number,
  viewportWidth: number,
  viewportHeight: number,
): { left: number; top: number } {
  const w = menuWidth > 0 ? menuWidth : MENU_FALLBACK_WIDTH;
  const h = menuHeight > 0 ? menuHeight : MENU_FALLBACK_HEIGHT;
  const maxLeft = Math.max(VIEWPORT_MARGIN, viewportWidth - w - VIEWPORT_MARGIN);
  const maxTop = Math.max(VIEWPORT_MARGIN, viewportHeight - h - VIEWPORT_MARGIN);
  return {
    left: Math.min(Math.max(VIEWPORT_MARGIN, clientX), maxLeft),
    top: Math.min(Math.max(VIEWPORT_MARGIN, clientY), maxTop),
  };
}

export const CanvasContextMenu = forwardRef<CanvasContextMenuHandle>(
  function CanvasContextMenu(_props, ref) {
    const [menuState, setMenuState] = useState<MenuState | null>(null);
    const menuRef = useRef<HTMLDivElement>(null);

    const close = useCallback(() => {
      setMenuState((prev) => (prev === null ? prev : null));
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        open: (clientX: number, clientY: number, ndcX: number, ndcY: number) => {
          setMenuState({ clientX, clientY, ndcX, ndcY });
        },
        close,
      }),
      [close],
    );

    useLayoutEffect(() => {
      if (!menuState || !menuRef.current) return;
      const rect = menuRef.current.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const clamped = clampMenuPosition(
          menuState.clientX,
          menuState.clientY,
          rect.width,
          rect.height,
          window.innerWidth,
          window.innerHeight,
        );
        menuRef.current.style.left = `${clamped.left}px`;
        menuRef.current.style.top = `${clamped.top}px`;
      }
    }, [menuState]);

    useEffect(() => {
      if (!menuState) return;

      const handlePointerDown = (e: PointerEvent) => {
        if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
          close();
        }
      };

      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          close();
        }
      };

      const handleDismiss = () => {
        close();
      };

      window.addEventListener('pointerdown', handlePointerDown, true);
      window.addEventListener('keydown', handleKeyDown, true);
      window.addEventListener('blur', handleDismiss);
      window.addEventListener('resize', handleDismiss);
      return () => {
        window.removeEventListener('pointerdown', handlePointerDown, true);
        window.removeEventListener('keydown', handleKeyDown, true);
        window.removeEventListener('blur', handleDismiss);
        window.removeEventListener('resize', handleDismiss);
      };
    }, [menuState, close]);

    if (!menuState) {
      return null;
    }

    const initialPos = clampMenuPosition(
      menuState.clientX,
      menuState.clientY,
      MENU_FALLBACK_WIDTH,
      MENU_FALLBACK_HEIGHT,
      window.innerWidth,
      window.innerHeight,
    );

    return (
      <div
        ref={menuRef}
        className="canvas-context-menu"
        role="menu"
        aria-label="Landmark actions"
        data-testid="canvas-context-menu"
        style={{ left: `${initialPos.left}px`, top: `${initialPos.top}px` }}
        onContextMenu={(e) => e.preventDefault()}
      >
        <button
          type="button"
          role="menuitem"
          className="canvas-context-menu-item"
          data-testid="ctx-snap-nucleus"
          onClick={() => {
            const { ndcX, ndcY } = menuState;
            close();
            void engineBridge.findNucleus({ x: ndcX, y: ndcY });
          }}
        >
          Snap to Minibrot Nucleus
        </button>
        <button
          type="button"
          role="menuitem"
          className="canvas-context-menu-item"
          data-testid="ctx-snap-misiurewicz"
          onClick={() => {
            const { ndcX, ndcY } = menuState;
            close();
            void engineBridge.findMisiurewicz({ x: ndcX, y: ndcY });
          }}
        >
          Snap to Spiral Center (Misiurewicz)
        </button>
      </div>
    );
  },
);
