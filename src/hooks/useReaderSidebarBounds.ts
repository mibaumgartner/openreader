'use client';

import { useEffect, useState } from 'react';

interface ReaderSidebarBounds {
  top: number;
  bottom: number;
}

export function useReaderSidebarBounds(isOpen: boolean): ReaderSidebarBounds {
  const [bounds, setBounds] = useState<ReaderSidebarBounds>({ top: 0, bottom: 0 });

  useEffect(() => {
    if (!isOpen) return;

    const computeBounds = () => {
      const header = document.querySelector('[data-app-header]') as HTMLElement | null;
      const ttsbar = document.querySelector('[data-app-ttsbar]') as HTMLElement | null;
      const contentTop = Math.ceil(header?.getBoundingClientRect().bottom ?? 0);
      const ttsH = ttsbar ? Math.ceil(ttsbar.getBoundingClientRect().height) : 0;
      const keyboardBottom = window.visualViewport
        ? Math.max(0, Math.ceil(window.innerHeight - (window.visualViewport.height + window.visualViewport.offsetTop)))
        : 0;
      const bottom = Math.max(ttsH, keyboardBottom);
      setBounds((prev) => (prev.top === contentTop && prev.bottom === bottom ? prev : { top: contentTop, bottom }));
    };

    computeBounds();
    window.addEventListener('resize', computeBounds);
    const viewport = window.visualViewport;
    viewport?.addEventListener('resize', computeBounds);
    viewport?.addEventListener('scroll', computeBounds);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(computeBounds);
      const header = document.querySelector('[data-app-header]');
      const ttsbar = document.querySelector('[data-app-ttsbar]');
      if (header) observer.observe(header);
      if (ttsbar) observer.observe(ttsbar);
    }

    return () => {
      window.removeEventListener('resize', computeBounds);
      viewport?.removeEventListener('resize', computeBounds);
      viewport?.removeEventListener('scroll', computeBounds);
      observer?.disconnect();
    };
  }, [isOpen]);

  return bounds;
}
