import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useModalLayer } from '../hooks/useModalLayer';

const narrow = '(max-width: 959px)';

export function ResponsivePanel({ label, className, trigger, onClose, children }: {
  label: string;
  className: string;
  trigger: RefObject<HTMLElement | null>;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  const [modal, setModal] = useState(() => window.matchMedia?.(narrow).matches ?? false);

  useLayoutEffect(() => {
    const media = window.matchMedia?.(narrow);
    const resize = () => setModal(media.matches);
    media?.addEventListener('change', resize);
    return () => media?.removeEventListener('change', resize);
  }, []);

  useModalLayer(ref, { open: true, modal, trigger, onClose });

  return <aside ref={ref} tabIndex={-1} className={className} aria-label={label}
    role={modal ? 'dialog' : 'complementary'} aria-modal={modal || undefined}>{children}</aside>;
}
