'use client';

import { useEffect, useState } from 'react';
import type { SupportedLocale } from '@/lib/client';

const INTERACTIVE_SELECTOR =
  '.rospin-btn, .staff-btn, .rospin-unified-btn, .rospin-pill, .staff-tab, .rospin-unified-nav-link, .rospin-unified-brand';
const TILT_CARD_SELECTOR = '.rospin-kpi-card, .staff-kpi-card';
const MAX_TILT_DEG = 9;

export interface ScrollProgressBarProps {
  readonly locale: SupportedLocale;
}

function computeScrollRatio(): number {
  if (typeof window === 'undefined' || typeof document === 'undefined') return 0;
  const doc = document.documentElement;
  const maxScroll = Math.max(doc.scrollHeight - window.innerHeight, 0);
  if (maxScroll <= 1) return 0;
  return Math.min(Math.max(window.scrollY / maxScroll, 0), 1);
}

export function ScrollProgressBar({ locale }: ScrollProgressBarProps) {
  const [progress, setProgress] = useState(0);

  useEffect(() => {
    let rafId: number | null = null;

    const scheduleUpdate = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        setProgress(computeScrollRatio());
      });
    };

    scheduleUpdate();
    window.addEventListener('scroll', scheduleUpdate, { passive: true });
    window.addEventListener('resize', scheduleUpdate, { passive: true });

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(scheduleUpdate);
      observer.observe(document.documentElement);
      if (document.body) {
        observer.observe(document.body);
      }
    }

    const prefersReducedMotion = () =>
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const updatePointerOrigin = (target: HTMLElement, clientX: number, clientY: number) => {
      const rect = target.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      target.style.setProperty('--btn-x', `${Math.round(clientX - rect.left)}px`);
      target.style.setProperty('--btn-y', `${Math.round(clientY - rect.top)}px`);
    };

    let activeTiltCard: HTMLElement | null = null;

    const resetTiltCard = (card: HTMLElement | null) => {
      if (!card) return;
      delete card.dataset.tiltActive;
      card.style.setProperty('--tilt-x', '0deg');
      card.style.setProperty('--tilt-y', '0deg');
    };

    const updateTiltCard = (card: HTMLElement, clientX: number, clientY: number) => {
      const rect = card.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const localX = clientX - rect.left;
      const localY = clientY - rect.top;
      card.style.setProperty('--card-x', `${Math.round(localX)}px`);
      card.style.setProperty('--card-y', `${Math.round(localY)}px`);
      card.dataset.tiltActive = 'true';

      if (prefersReducedMotion()) {
        card.style.setProperty('--tilt-x', '0deg');
        card.style.setProperty('--tilt-y', '0deg');
        return;
      }

      const nx = Math.max(-1, Math.min(1, (localX / rect.width - 0.5) * 2));
      const ny = Math.max(-1, Math.min(1, (localY / rect.height - 0.5) * 2));
      const rotateX = (-ny * MAX_TILT_DEG).toFixed(2);
      const rotateY = (nx * MAX_TILT_DEG).toFixed(2);
      card.style.setProperty('--tilt-x', `${rotateX}deg`);
      card.style.setProperty('--tilt-y', `${rotateY}deg`);
    };

    const handlePointerMove = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      const target = event.target instanceof Element ? event.target : null;

      const card = target?.closest<HTMLElement>(TILT_CARD_SELECTOR) ?? null;
      if (activeTiltCard && activeTiltCard !== card) {
        resetTiltCard(activeTiltCard);
        activeTiltCard = null;
      }
      if (card) {
        updateTiltCard(card, event.clientX, event.clientY);
        activeTiltCard = card;
      }

      const control = target?.closest<HTMLElement>(INTERACTIVE_SELECTOR) ?? null;
      if (!control || control.matches(':disabled')) return;
      updatePointerOrigin(control, event.clientX, event.clientY);
    };

    const clearActiveTilt = () => {
      if (!activeTiltCard) return;
      if (activeTiltCard.isConnected) {
        resetTiltCard(activeTiltCard);
      }
      activeTiltCard = null;
    };

    const handleWindowPointerOut = (event: PointerEvent) => {
      if (!event.relatedTarget) {
        clearActiveTilt();
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        clearActiveTilt();
      }
    };

    const handlePointerDown = (event: PointerEvent) => {
      if (event.button !== 0 && event.pointerType === 'mouse') return;
      if (!(event.target instanceof Element)) return;
      const control = event.target.closest<HTMLElement>(INTERACTIVE_SELECTOR);
      if (
        !control ||
        control.matches(':disabled') ||
        control.getAttribute('aria-disabled') === 'true'
      ) {
        return;
      }
      updatePointerOrigin(control, event.clientX, event.clientY);

      if (prefersReducedMotion()) return;

      const rect = control.getBoundingClientRect();
      const size = Math.max(rect.width, rect.height) * 1.9;
      const ripple = document.createElement('span');
      ripple.className = 'rospin-btn-ripple';
      ripple.setAttribute('aria-hidden', 'true');
      ripple.style.width = `${size}px`;
      ripple.style.height = `${size}px`;
      ripple.style.left = `${event.clientX - rect.left - size / 2}px`;
      ripple.style.top = `${event.clientY - rect.top - size / 2}px`;

      control.appendChild(ripple);
      const cleanup = () => ripple.remove();
      ripple.addEventListener('animationend', cleanup, { once: true });
      window.setTimeout(cleanup, 650);
    };

    document.addEventListener('pointermove', handlePointerMove, { passive: true });
    document.addEventListener('pointerdown', handlePointerDown, { passive: true });
    document.addEventListener('pointercancel', clearActiveTilt, { passive: true });
    document.documentElement.addEventListener('pointerleave', clearActiveTilt, { passive: true });
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pointerout', handleWindowPointerOut, { passive: true });
    window.addEventListener('scroll', clearActiveTilt, { passive: true });
    window.addEventListener('blur', clearActiveTilt);

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', scheduleUpdate);
      window.removeEventListener('scroll', clearActiveTilt);
      window.removeEventListener('resize', scheduleUpdate);
      window.removeEventListener('pointerout', handleWindowPointerOut);
      window.removeEventListener('blur', clearActiveTilt);
      observer?.disconnect();
      document.removeEventListener('pointermove', handlePointerMove);
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('pointercancel', clearActiveTilt);
      document.documentElement.removeEventListener('pointerleave', clearActiveTilt);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      clearActiveTilt();
    };
  }, []);

  const percent = Math.round(progress * 100);
  const ariaLabel = locale === 'ro' ? 'Progres derulare pagină' : 'Page scroll progress';

  return (
    <div
      className="rospin-scroll-progress-track"
      role="progressbar"
      aria-label={ariaLabel}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      data-testid="rospin-scroll-progress"
    >
      <div
        className="rospin-scroll-progress-bar"
        style={{ transform: `scaleX(${progress})` }}
        aria-hidden="true"
      />
    </div>
  );
}
