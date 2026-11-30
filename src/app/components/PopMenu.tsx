import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** Пункт всплывающего меню; sep — линия перед пунктом. */
export interface PopItem {
  label: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  sep?: boolean;
  check?: boolean;
}

/**
 * Всплывающее меню в точке (x, y) — оформление как у выпадающих списков (Select): портал, position: fixed.
 * Закрывается щелчком вне меню, Esc, прокруткой.
 */
export function PopMenu({ x, y, items, onClose }: { x: number; y: number; items: PopItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    setPos({
      left: Math.max(4, Math.min(x, window.innerWidth - r.width - 8)),
      top: y + r.height + 8 > window.innerHeight ? Math.max(4, y - r.height) : y,
    });
  }, [x, y]);
  useEffect(() => {
    const close = (e: Event) => {
      if (ref.current?.contains(e.target as Node)) return;
      onClose();
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('mousedown', close, true);
    window.addEventListener('scroll', close, true);
    window.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', close, true);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('keydown', key);
    };
  }, [onClose]);
  return createPortal(
    <div ref={ref} role="menu" className="sel-drop popmenu" style={{ left: pos.left, top: pos.top }}>
      {items.map((it, i) => (
        <div key={i} className="popmenu-item">
          {it.sep && <div className="popmenu-sep" />}
          <button
            type="button"
            role="menuitem"
            className="mitem"
            disabled={it.disabled}
            onClick={() => {
              onClose();
              it.onClick();
            }}
          >
            {it.check != null && <span className="mcheck">{it.check ? '✓' : ''}</span>}
            <span className="mlabel">{it.label}</span>
          </button>
        </div>
      ))}
    </div>,
    document.body,
  );
}
