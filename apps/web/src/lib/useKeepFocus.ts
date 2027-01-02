import { useEffect } from 'react';

const gone = (element: Element) => !element.isConnected || element.matches(':disabled');

/**
 * Pages often remove or disable the button that was just used. The browser then drops the focus,
 * and keyboard users start again at the top of the page. This moves the focus to the closest
 * part around that button that has tabIndex={-1}, which is the main content if nothing is closer.
 */
export function useKeepFocus(mainId: string): void {
  useEffect(() => {
    let path: HTMLElement[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    const remember = (event: FocusEvent) => {
      path = [];
      for (let element = event.target as HTMLElement | null; element; element = element.parentElement) path.push(element);
    };
    const check = () => {
      const last = path[0];
      const active = document.activeElement;
      if (!last || !gone(last) || (active && active !== document.body && !gone(active))) return;
      const place = path.find((element) => element.isConnected && element.getAttribute('tabindex') === '-1') ?? document.getElementById(mainId);
      place?.focus({ preventScroll: true });
    };
    // Waits for the browser and for dialogs, which give the focus back themselves.
    const observer = new MutationObserver(() => {
      if (!path[0] || !gone(path[0])) return;
      clearTimeout(timer);
      timer = setTimeout(check, 50);
    });
    document.addEventListener('focusin', remember);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
    return () => {
      document.removeEventListener('focusin', remember);
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [mainId]);
}
