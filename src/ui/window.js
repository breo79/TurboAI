import { clamp } from '../core/utils.js';
import { WINDOW_GEOMETRY_KEY } from '../core/storage.js';

export const PANEL_MIN_WIDTH = 320;
export const PANEL_MIN_HEIGHT = 360;
export const PANEL_MAX_WIDTH = 920;
export const PANEL_MARGIN = 10;
export const PANEL_DEFAULT_WIDTH = 420;
export const PANEL_DEFAULT_HEIGHT = 600;

const INTERACTIVE_SELECTOR = 'button, input, select, textarea, a, label, [data-no-drag]';

function getViewportSize(viewport = null) {
  if (viewport && Number.isFinite(viewport.width) && Number.isFinite(viewport.height)) {
    return {
      width: Math.max(100, viewport.width),
      height: Math.max(100, viewport.height)
    };
  }
  const width =
    typeof globalThis.window !== 'undefined' && Number.isFinite(globalThis.window.innerWidth)
      ? globalThis.window.innerWidth
      : 1280;
  const height =
    typeof globalThis.window !== 'undefined' && Number.isFinite(globalThis.window.innerHeight)
      ? globalThis.window.innerHeight
      : 800;
  return { width, height };
}

/**
 * Clamp panel dimensions and coordinates so the window stays accessible
 * inside the visible viewport even if the window shrinks.
 */
export function clampPanelRect(rect, viewport = null) {
  const vp = getViewportSize(viewport);
  const availW = Math.max(160, vp.width - PANEL_MARGIN * 2);
  const availH = Math.max(180, vp.height - PANEL_MARGIN * 2);

  const minW = Math.min(PANEL_MIN_WIDTH, availW);
  const maxW = Math.min(PANEL_MAX_WIDTH, availW);
  const minH = Math.min(PANEL_MIN_HEIGHT, availH);
  const maxH = availH;

  const width = Math.round(clamp(rect?.width, minW, maxW, Math.min(PANEL_DEFAULT_WIDTH, maxW)));
  const height = Math.round(clamp(rect?.height, minH, maxH, Math.min(PANEL_DEFAULT_HEIGHT, maxH)));

  const maxX = Math.max(PANEL_MARGIN, vp.width - width - PANEL_MARGIN);
  const maxY = Math.max(PANEL_MARGIN, vp.height - height - PANEL_MARGIN);

  const x = Math.round(clamp(rect?.x, PANEL_MARGIN, maxX, maxX));
  const y = Math.round(clamp(rect?.y, PANEL_MARGIN, maxY, PANEL_MARGIN));

  return { x, y, width, height };
}

/**
 * Default docked rect below TurboWarp's 48px top menu bar on the right side.
 */
export function getDefaultPanelRect(viewport = null) {
  const vp = getViewportSize(viewport);
  const availW = Math.max(160, vp.width - PANEL_MARGIN * 2);
  const availH = Math.max(180, vp.height - PANEL_MARGIN * 2);

  const width = Math.min(PANEL_DEFAULT_WIDTH, availW);
  const topOffset = vp.height >= 480 ? 54 : PANEL_MARGIN;
  const height = Math.min(PANEL_DEFAULT_HEIGHT, Math.max(180, vp.height - topOffset - PANEL_MARGIN));
  const x = Math.max(PANEL_MARGIN, vp.width - width - 14);

  return clampPanelRect({ x, y: topOffset, width, height }, vp);
}

/**
 * Validate persisted window geometry and restore defaults if invalid.
 */
export function sanitizePanelGeometry(raw, viewport = null) {
  if (
    !raw ||
    typeof raw !== 'object' ||
    !Number.isFinite(Number(raw.x)) ||
    !Number.isFinite(Number(raw.y)) ||
    !Number.isFinite(Number(raw.width)) ||
    !Number.isFinite(Number(raw.height))
  ) {
    return getDefaultPanelRect(viewport);
  }

  return clampPanelRect(
    {
      x: Number(raw.x),
      y: Number(raw.y),
      width: Number(raw.width),
      height: Number(raw.height)
    },
    viewport
  );
}

export function applyDragDelta(startRect, dx, dy, viewport = null) {
  return clampPanelRect(
    {
      x: startRect.x + dx,
      y: startRect.y + dy,
      width: startRect.width,
      height: startRect.height
    },
    viewport
  );
}

/**
 * Compute clamped rect after resizing from an edge or corner handle.
 * Preserves the anchored opposite edge when resizing from the left.
 */
export function applyResizeDelta(startRect, direction, dx, dy, viewport = null) {
  const vp = getViewportSize(viewport);
  const availW = Math.max(160, vp.width - PANEL_MARGIN * 2);
  const availH = Math.max(180, vp.height - PANEL_MARGIN * 2);
  const minW = Math.min(PANEL_MIN_WIDTH, availW);
  const maxW = Math.min(PANEL_MAX_WIDTH, availW);
  const minH = Math.min(PANEL_MIN_HEIGHT, availH);

  let { x, y, width, height } = startRect;

  if (direction === 'left' || direction === 'bottom-left') {
    const rightEdge = startRect.x + startRect.width;
    const maxWidthFromRight = Math.min(maxW, rightEdge - PANEL_MARGIN);
    const nextWidth = clamp(startRect.width - dx, minW, Math.max(minW, maxWidthFromRight), startRect.width);
    width = Math.round(nextWidth);
    x = Math.round(rightEdge - width);
  } else if (direction === 'right' || direction === 'bottom-right') {
    const maxWidthFromLeft = Math.min(maxW, vp.width - startRect.x - PANEL_MARGIN);
    width = Math.round(clamp(startRect.width + dx, minW, Math.max(minW, maxWidthFromLeft), startRect.width));
  }

  if (direction === 'bottom' || direction === 'bottom-left' || direction === 'bottom-right') {
    const maxHeightFromTop = vp.height - startRect.y - PANEL_MARGIN;
    height = Math.round(clamp(startRect.height + dy, minH, Math.max(minH, maxHeightFromTop), startRect.height));
  }

  return clampPanelRect({ x, y, width, height }, vp);
}

function isInteractiveTarget(event) {
  const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target];
  for (const node of path) {
    if (!node || typeof node.matches !== 'function') continue;
    if (node.matches(INTERACTIVE_SELECTOR)) {
      return true;
    }
  }
  return false;
}

/**
 * Pointer-events controller for dragging, resizing, viewport clamping,
 * and persisting the floating TurboAI panel inside Shadow DOM.
 */
export class PanelWindowController {
  constructor({ panelEl, storage = null } = {}) {
    this._panelEl = panelEl;
    this._storage = storage;
    this._rect = this._loadInitialRect();
    this._cleanups = [];

    this._applyRect();
    this._bindViewportResize();
  }

  _loadInitialRect() {
    const saved = this._storage ? this._storage.getJson(WINDOW_GEOMETRY_KEY, null) : null;
    return sanitizePanelGeometry(saved);
  }

  _persistRect() {
    if (this._storage) {
      this._storage.setJson(WINDOW_GEOMETRY_KEY, this._rect);
    }
  }

  _applyRect() {
    if (!this._panelEl) return;
    this._panelEl.style.left = `${this._rect.x}px`;
    this._panelEl.style.top = `${this._rect.y}px`;
    this._panelEl.style.width = `${this._rect.width}px`;
    this._panelEl.style.height = `${this._rect.height}px`;
    this._panelEl.style.right = 'auto';
    this._panelEl.style.bottom = 'auto';
  }

  getRect() {
    return { ...this._rect };
  }

  clampToViewport() {
    this._rect = clampPanelRect(this._rect);
    this._applyRect();
  }

  _bindViewportResize() {
    if (typeof globalThis.window === 'undefined') return;
    const onResize = () => {
      this.clampToViewport();
    };
    globalThis.window.addEventListener('resize', onResize);
    this._cleanups.push(() => globalThis.window.removeEventListener('resize', onResize));
  }

  attachDragHandle(handleEl) {
    if (!handleEl || !this._panelEl) return;

    let activePointerId = null;
    let startX = 0;
    let startY = 0;
    let startRect = null;

    const endDrag = (e) => {
      if (activePointerId === null || (e && e.pointerId !== activePointerId)) return;
      activePointerId = null;
      this._panelEl.classList.remove('ta-dragging');
      try {
        handleEl.releasePointerCapture?.(e.pointerId);
      } catch {
        // Ignore if capture already released
      }
      this._persistRect();
    };

    const onPointerDown = (e) => {
      if (e.button !== 0 || isInteractiveTarget(e)) return;
      e.preventDefault();
      activePointerId = e.pointerId;
      startX = e.clientX;
      startY = e.clientY;
      startRect = this.getRect();
      this._panelEl.classList.add('ta-dragging');
      try {
        handleEl.setPointerCapture?.(e.pointerId);
      } catch {
        // Ignore in synthetic environments
      }
    };

    const onPointerMove = (e) => {
      if (activePointerId === null || e.pointerId !== activePointerId) return;
      this._rect = applyDragDelta(startRect, e.clientX - startX, e.clientY - startY);
      this._applyRect();
    };

    handleEl.addEventListener('pointerdown', onPointerDown);
    handleEl.addEventListener('pointermove', onPointerMove);
    handleEl.addEventListener('pointerup', endDrag);
    handleEl.addEventListener('pointercancel', endDrag);

    this._cleanups.push(() => {
      handleEl.removeEventListener('pointerdown', onPointerDown);
      handleEl.removeEventListener('pointermove', onPointerMove);
      handleEl.removeEventListener('pointerup', endDrag);
      handleEl.removeEventListener('pointercancel', endDrag);
    });
  }

  attachResizeHandle(handleEl, direction) {
    if (!handleEl || !this._panelEl) return;

    let activePointerId = null;
    let startX = 0;
    let startY = 0;
    let startRect = null;

    const endResize = (e) => {
      if (activePointerId === null || (e && e.pointerId !== activePointerId)) return;
      activePointerId = null;
      this._panelEl.classList.remove('ta-resizing');
      try {
        handleEl.releasePointerCapture?.(e.pointerId);
      } catch {
        // Ignore if capture already released
      }
      this._persistRect();
    };

    const onPointerDown = (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      activePointerId = e.pointerId;
      startX = e.clientX;
      startY = e.clientY;
      startRect = this.getRect();
      this._panelEl.classList.add('ta-resizing');
      try {
        handleEl.setPointerCapture?.(e.pointerId);
      } catch {
        // Ignore in synthetic environments
      }
    };

    const onPointerMove = (e) => {
      if (activePointerId === null || e.pointerId !== activePointerId) return;
      this._rect = applyResizeDelta(startRect, direction, e.clientX - startX, e.clientY - startY);
      this._applyRect();
    };

    handleEl.addEventListener('pointerdown', onPointerDown);
    handleEl.addEventListener('pointermove', onPointerMove);
    handleEl.addEventListener('pointerup', endResize);
    handleEl.addEventListener('pointercancel', endResize);

    this._cleanups.push(() => {
      handleEl.removeEventListener('pointerdown', onPointerDown);
      handleEl.removeEventListener('pointermove', onPointerMove);
      handleEl.removeEventListener('pointerup', endResize);
      handleEl.removeEventListener('pointercancel', endResize);
    });
  }

  destroy() {
    for (const cleanup of this._cleanups) {
      cleanup();
    }
    this._cleanups = [];
  }
}
