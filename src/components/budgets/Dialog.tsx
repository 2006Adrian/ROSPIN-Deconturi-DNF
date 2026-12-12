'use client';

import { useEffect, useId, useRef, type ReactNode } from 'react';
import styles from './Budgets.module.css';

const FOCUSABLE =
  'button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), a[href]';

/** Modal dialog: mount it to open. Focus enters, stays inside, and returns to the trigger on close. */
export function Dialog({
  title,
  busy,
  onClose,
  children,
}: {
  readonly title: string;
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const latest = useRef({ busy, onClose });
  useEffect(() => {
    latest.current = { busy, onClose };
  });

  useEffect(() => {
    const dialog = dialogRef.current;
    const trigger = document.activeElement;
    if (!dialog) return;
    (dialog.querySelector<HTMLElement>('input, select, textarea') ?? dialog).focus();

    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !latest.current.busy) latest.current.onClose();
      if (event.key !== 'Tab' || !dialog) return;
      const items = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)];
      const edge = event.shiftKey ? items[0] : items.at(-1);
      const next = event.shiftKey ? items.at(-1) : items[0];
      const active = document.activeElement;
      if (active === edge || active === dialog || !dialog.contains(active)) {
        event.preventDefault();
        (next ?? dialog).focus();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (trigger instanceof HTMLElement) trigger.focus();
    };
  }, []);

  return (
    <div className={styles.backdrop}>
      <div
        ref={dialogRef}
        className={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <h2 id={titleId} className="rospin-h2">
          {title}
        </h2>
        {children}
      </div>
    </div>
  );
}
