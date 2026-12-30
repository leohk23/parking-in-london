// The handle between the map and the results: drag it (or use the arrow keys)
// to give the map more or less room. On phones, where the list is under the
// map, it sets the map's height; on wide screens, where they're side by side,
// the list's width. The size is kept for next time on this device.

const KEY = 'park-nearby:map-size';
const STEP = 40;
// Room always left for each side, in pixels.
const MIN_MAP = 160;
const MIN_LIST = 300;
// On phones the search bar floats over the bottom of the screen.
const SEARCH_BAR = 150;

/** Stacked: the map's height, as a share of the window; side by side: the list's width in pixels. */
export function clampSize(size, { stacked, viewport, layoutWidth }) {
  if (stacked) {
    const max = Math.max(MIN_MAP, viewport - SEARCH_BAR);
    return Math.min(Math.max(size, MIN_MAP), max);
  }
  const max = Math.max(MIN_LIST, layoutWidth - MIN_LIST);
  return Math.min(Math.max(size, MIN_LIST), max);
}

export function attachResizer(handle, { layout, mapEl, onResize, storage = globalThis.localStorage }) {
  const wide = matchMedia('(min-width: 900px)');
  const stacked = () => !wide.matches;
  const limits = () => ({ stacked: stacked(), viewport: innerHeight, layoutWidth: layout.clientWidth });
  let saved = load();

  function load() {
    try {
      return JSON.parse(storage?.getItem(KEY) ?? 'null') ?? {};
    } catch {
      return {};
    }
  }

  function apply(size, { save = false } = {}) {
    const s = clampSize(size, limits());
    if (stacked()) layout.style.setProperty('--map-h', `${Math.round(s)}px`);
    else layout.style.setProperty('--list-w', `${Math.round(s)}px`);
    handle.setAttribute('aria-valuenow', String(Math.round(stacked() ? s : layout.clientWidth - s)));
    if (save) {
      saved = { ...saved, [stacked() ? 'height' : 'width']: stacked() ? s / innerHeight : s };
      try {
        storage?.setItem(KEY, JSON.stringify(saved));
      } catch {
        // Private browsing or storage off: the size just isn't kept.
      }
    }
    onResize?.();
  }

  function current() {
    return stacked() ? mapEl.getBoundingClientRect().height : layout.getBoundingClientRect().right - handle.getBoundingClientRect().right;
  }

  function restore() {
    layout.style.removeProperty('--map-h');
    layout.style.removeProperty('--list-w');
    handle.setAttribute('aria-orientation', stacked() ? 'horizontal' : 'vertical');
    const kept = stacked() ? saved.height && saved.height * innerHeight : saved.width;
    if (kept) apply(kept);
    else onResize?.();
  }

  // Dragging: the size follows the pointer, a frame at a time.
  let frame = 0;
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    handle.classList.add('dragging');
    document.body.classList.add('resizing');
  });
  handle.addEventListener('pointermove', (e) => {
    if (!handle.hasPointerCapture(e.pointerId)) return;
    const size = stacked() ? e.clientY - mapEl.getBoundingClientRect().top : layout.getBoundingClientRect().right - e.clientX;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => apply(size));
  });
  const end = (e) => {
    if (!handle.hasPointerCapture(e.pointerId)) return;
    handle.releasePointerCapture(e.pointerId);
    handle.classList.remove('dragging');
    document.body.classList.remove('resizing');
    cancelAnimationFrame(frame);
    apply(current(), { save: true });
  };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);

  // Arrow keys move it a step; a double click or Home puts it back.
  handle.addEventListener('keydown', (e) => {
    const grow = stacked() ? { ArrowDown: STEP, ArrowUp: -STEP } : { ArrowLeft: STEP, ArrowRight: -STEP };
    if (e.key in grow) {
      e.preventDefault();
      apply(current() + grow[e.key], { save: true });
    } else if (e.key === 'Home') {
      e.preventDefault();
      reset();
    }
  });
  handle.addEventListener('dblclick', reset);

  function reset() {
    saved = { ...saved, [stacked() ? 'height' : 'width']: undefined };
    try {
      storage?.setItem(KEY, JSON.stringify(saved));
    } catch {
      // As above.
    }
    restore();
  }

  wide.addEventListener('change', restore);
  addEventListener('resize', () => {
    const kept = stacked() ? saved.height && saved.height * innerHeight : saved.width;
    if (kept) apply(kept);
  });
  restore();
}
