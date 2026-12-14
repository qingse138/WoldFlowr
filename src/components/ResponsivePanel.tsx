import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';

const narrow = '(max-width: 959px)';

// Isolate siblings at every level, including the page header and the global navigation.
// The drawer scrim stays clickable. Never undo an inert state owned by another layer.
function isolate(panel: HTMLElement) {
  const blocked: HTMLElement[] = [];
  for (let node = panel; node.parentElement && node !== document.body; node = node.parentElement) {
    for (const sibling of node.parentElement.children) {
      if (sibling === node || !(sibling instanceof HTMLElement) || sibling.inert ||
          sibling.hasAttribute('data-panel-scrim')) continue;
      sibling.inert = true;
      blocked.push(sibling);
    }
  }
  return () => { for (const element of blocked) element.inert = false; };
}

export function ResponsivePanel({ label, className, trigger, onClose, children }: {
  label: string;
  className: string;
  trigger: RefObject<HTMLElement | null>;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [modal, setModal] = useState(() => window.matchMedia?.(narrow).matches ?? false);

  useLayoutEffect(() => {
    const panel = ref.current!;
    const media = window.matchMedia?.(narrow);
    const resize = () => setModal(media.matches);
    media?.addEventListener('change', resize);
    if (!panel.contains(document.activeElement)) panel.focus({ preventScroll: true });
    return () => {
      media?.removeEventListener('change', resize);
      const button = trigger.current;
      queueMicrotask(() => {
        if (!panel.isConnected && button?.isConnected && document.activeElement === document.body) {
          button.focus({ preventScroll: true });
        }
      });
    };
  }, [trigger]);

  useLayoutEffect(() => {
    const panel = ref.current!;
    const release = modal ? isolate(panel) : undefined;
    if (modal && !panel.contains(document.activeElement)) panel.focus({ preventScroll: true });
    const handleKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const nested = panel.querySelector<HTMLElement>('[aria-modal="true"]');
      if (event.key === 'Escape' && !nested) {
        event.preventDefault();
        close.current();
      }
      if (!modal || event.key !== 'Tab') return;
      const scope = nested ?? panel;
      const controls = [...scope.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [tabindex]')]
        .filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && !el.closest('[inert]') && el.getClientRects().length);
      const index = controls.findIndex(el => el === document.activeElement);
      if (index < 0 || (event.shiftKey ? index === 0 : index === controls.length - 1)) {
        event.preventDefault();
        (controls[event.shiftKey ? controls.length - 1 : 0] ?? panel).focus();
      }
    };
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('keydown', handleKey);
      release?.();
    };
  }, [modal]);

  return <aside ref={ref} tabIndex={-1} className={className} aria-label={label}
    role={modal ? 'dialog' : 'complementary'} aria-modal={modal || undefined}>{children}</aside>;
}
