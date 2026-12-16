import { useLayoutEffect, useRef, type RefObject } from 'react';

interface Options {
  open: boolean;
  modal?: boolean;
  onClose: () => void;
  busy?: boolean;
  trigger?: RefObject<HTMLElement | null>;
  initialFocus?: RefObject<HTMLElement | null>;
}

type Layer = { panel: HTMLElement; options: RefObject<Options> };
const layers: Layer[] = [];
const owned = new Set<HTMLElement>();
let observer: MutationObserver | undefined;

export function hasOpenModalLayer(): boolean {
  return layers.some((layer) => layer.options.current.modal !== false);
}

// Only the top layer determines the blocked background. Keep common ancestors'
// siblings inert across transitions, and never release another owner's inert.
function syncBackground() {
  observer?.disconnect();
  const top = layers.at(-1);
  const blocked = new Set<HTMLElement>();
  if (top && top.options.current.modal !== false) {
    observer ??= new MutationObserver(syncBackground);
    for (let node = top.panel; node.parentElement && node !== document.body; node = node.parentElement) {
      observer.observe(node.parentElement, { childList: true });
      for (const sibling of node.parentElement.children) {
        if (sibling === node || !(sibling instanceof HTMLElement)) continue;
        if (node === top.panel && sibling.hasAttribute('data-panel-scrim')) continue;
        blocked.add(sibling);
      }
    }
  }
  for (const el of owned) {
    if (!blocked.has(el)) {
      el.inert = false;
      owned.delete(el);
    }
  }
  for (const el of blocked) {
    if (!el.inert) {
      el.inert = true;
      owned.add(el);
    }
  }
}

// A focusable ancestor (e.g. the outer aside) cannot itself be made inert.
function containFocus(event: FocusEvent) {
  const top = layers.at(-1);
  if (top && top.options.current.modal !== false && event.target instanceof Node && !top.panel.contains(event.target)) {
    top.panel.focus({ preventScroll: true });
  }
}

function handleKey(event: KeyboardEvent) {
  const top = layers.at(-1);
  if (!top || event.defaultPrevented || event.isComposing) return;
  const { modal, busy, onClose } = top.options.current;
  if (event.key === 'Escape') {
    event.preventDefault();
    if (!busy && !event.repeat) onClose();
    return;
  }
  if (modal === false || event.key !== 'Tab') return;
  const controls = [...top.panel.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [tabindex]')]
    .filter(el => el.tabIndex >= 0 && !el.matches(':disabled') && !el.closest('[inert]') && el.getClientRects().length);
  const index = controls.findIndex(el => el === document.activeElement);
  const next = event.shiftKey ? (index <= 0 ? controls.length - 1 : index - 1) :
    (index + 1 === controls.length ? 0 : index + 1);
  event.preventDefault();
  (controls[next] ?? top.panel).focus();
}

export function useModalLayer(ref: RefObject<HTMLElement | null>, options: Options) {
  const current = useRef(options);
  useLayoutEffect(() => {
    const resized = current.current.modal !== options.modal;
    current.current = options;
    if (resized && ref.current && layers.at(-1)?.panel === ref.current) {
      syncBackground();
      if (options.modal && !ref.current.contains(document.activeElement)) ref.current.focus({ preventScroll: true });
    }
  });

  useLayoutEffect(() => {
    if (!options.open) return;
    const panel = ref.current!;
    const layer = { panel, options: current };
    const trigger = current.current.trigger?.current ?? document.activeElement;
    // React may mount a descendant before its parent. Resizing never reorders them.
    const child = layers.findIndex(item => panel.contains(item.panel));
    layers.splice(child < 0 ? layers.length : child, 0, layer);
    if (layers.length === 1) {
      document.addEventListener('keydown', handleKey);
      document.addEventListener('focusin', containFocus);
    }
    syncBackground();
    if (layers.at(-1) === layer && !panel.contains(document.activeElement)) {
      const initial = current.current.initialFocus?.current;
      (initial && !initial.matches(':disabled') ? initial : panel).focus({ preventScroll: true });
    }
    return () => {
      const wasTop = layers.at(-1) === layer;
      layers.splice(layers.indexOf(layer), 1);
      if (!layers.length) {
        document.removeEventListener('keydown', handleKey);
        document.removeEventListener('focusin', containFocus);
      }
      syncBackground();
      queueMicrotask(() => {
        if (!wasTop || panel.isConnected) return;
        // A successful deletion can remove its own opener. Keep keyboard focus
        // in the surviving dialog without stealing it from a newly opened one.
        const target = trigger instanceof HTMLElement && trigger !== document.body &&
          trigger.isConnected && !trigger.matches(':disabled') ? trigger : layers.at(-1)?.panel;
        if (target && !target.closest('[inert]') && document.activeElement?.contains(target)) {
          target.focus({ preventScroll: true });
        }
      });
    };
  }, [options.open, ref]);
}
