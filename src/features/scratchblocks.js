import initScratchblocks from 'scratchblocks/index.js';
import scratch3Css from 'scratchblocks/scratch3/style.css.js';
import { copyToClipboard } from '../core/utils.js';

export const SCRATCHBLOCKS_LANGUAGES = new Set([
  'scratchblocks',
  'scratch',
  'scratch3',
  'sb',
  'sb3'
]);

export const DEFAULT_SCRATCHBLOCKS_OPTIONS = Object.freeze({
  style: 'scratch3',
  scale: 0.75,
  languages: ['en']
});

export const DEFAULT_SCRATCHBLOCKS_LIMITS = Object.freeze({
  maxChars: 8000,
  maxLines: 160,
  maxScripts: 12,
  maxBlocks: 200
});

const DANGEROUS_SVG_TAGS = new Set(['script', 'foreignobject', 'iframe', 'object', 'embed']);

export function isScratchblocksLanguage(lang = '') {
  const clean = String(lang || '')
    .trim()
    .toLowerCase();
  return Boolean(clean && SCRATCHBLOCKS_LANGUAGES.has(clean));
}

export function validateScratchblocksInput(code, limits = DEFAULT_SCRATCHBLOCKS_LIMITS) {
  const text = typeof code === 'string' ? code.replace(/\r\n?/g, '\n') : '';
  const trimmed = text.trim();
  if (!trimmed) {
    return { valid: false, normalized: '', reason: 'Empty Scratchblocks snippet.' };
  }

  const maxChars = Number.isFinite(limits?.maxChars)
    ? limits.maxChars
    : DEFAULT_SCRATCHBLOCKS_LIMITS.maxChars;
  if (trimmed.length > maxChars) {
    return {
      valid: false,
      normalized: trimmed,
      reason: `Script exceeds visual rendering limit (${trimmed.length} > ${maxChars} chars); showing text fallback.`
    };
  }

  const lineCount = trimmed.split('\n').length;
  const maxLines = Number.isFinite(limits?.maxLines)
    ? limits.maxLines
    : DEFAULT_SCRATCHBLOCKS_LIMITS.maxLines;
  if (lineCount > maxLines) {
    return {
      valid: false,
      normalized: trimmed,
      reason: `Script exceeds line limit (${lineCount} > ${maxLines} lines); showing text fallback.`
    };
  }

  return { valid: true, normalized: trimmed, reason: null };
}

function inspectParsedDocument(doc) {
  if (!doc || !Array.isArray(doc.scripts) || doc.scripts.length === 0) {
    return { scriptCount: 0, blockCount: 0, recognizedCount: 0, recognizedTopLevelCount: 0 };
  }

  let blockCount = 0;
  let recognizedCount = 0;
  let recognizedTopLevelCount = 0;
  const seen = new Set();

  const isRecognized = (block) => {
    const category = block.info?.category || '';
    const isDefault = block.info?.categoryIsDefault !== false;
    return Boolean(
      block.isDefineBlock ||
      (category && category !== 'obsolete') ||
      (category === 'obsolete' && !isDefault)
    );
  };

  const visitBlock = (block, isTopLevel = false) => {
    if (!block || seen.has(block)) return;
    seen.add(block);
    blockCount += 1;

    if (isRecognized(block)) {
      recognizedCount += 1;
      if (isTopLevel) recognizedTopLevelCount += 1;
    }

    for (const child of block.children || []) {
      if (!child) continue;
      if (child.isBlock) {
        visitBlock(child, false);
      } else if (child.isScript && Array.isArray(child.blocks)) {
        for (const nested of child.blocks) {
          visitBlock(nested, false);
        }
      } else if (child.isGlow && child.child) {
        if (child.child.isBlock) visitBlock(child.child, false);
        else if (child.child.isScript && Array.isArray(child.child.blocks)) {
          for (const nested of child.child.blocks) visitBlock(nested, false);
        }
      } else if (child.isInput) {
        if (child.value?.isBlock) {
          visitBlock(child.value, false);
        } else if (child.value?.isScript && Array.isArray(child.value.blocks)) {
          for (const nested of child.value.blocks) {
            visitBlock(nested, false);
          }
        }
      }
    }
  };

  for (const script of doc.scripts) {
    if (!script || script.isEmpty || !Array.isArray(script.blocks)) continue;
    for (const block of script.blocks) {
      visitBlock(block, true);
    }
  }

  return {
    scriptCount: doc.scripts.filter((s) => s && !s.isEmpty).length,
    blockCount,
    recognizedCount,
    recognizedTopLevelCount
  };
}

function extractSvgDimensions(svg) {
  if (!svg) return { width: 0, height: 0 };
  const viewBox = typeof svg.getAttribute === 'function' ? svg.getAttribute('viewBox') : '';
  if (typeof viewBox === 'string' && viewBox.trim()) {
    const parts = viewBox
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (parts.length === 4 && Number.isFinite(parts[2]) && Number.isFinite(parts[3])) {
      return { width: Math.max(0, parts[2]), height: Math.max(0, parts[3]) };
    }
  }

  const w = Number.parseFloat(svg.getAttribute?.('width'));
  const h = Number.parseFloat(svg.getAttribute?.('height'));
  return {
    width: Number.isFinite(w) && w > 0 ? w : 0,
    height: Number.isFinite(h) && h > 0 ? h : 0
  };
}

/**
 * Defensive sanitizer for rendered Scratchblocks SVG trees.
 * Strips forbidden elements, inline event handlers, and unsafe href values.
 */
export function sanitizeScratchblocksSvg(svg) {
  if (!svg || typeof svg !== 'object') return svg;

  const cleanAttributes = (el) => {
    if (!el?.attributes || typeof el.removeAttribute !== 'function') return;
    const attrNames = [];
    for (let i = 0; i < el.attributes.length; i += 1) {
      const attr = el.attributes[i];
      if (attr?.name) attrNames.push(attr.name);
    }
    for (const name of attrNames) {
      const lower = name.toLowerCase();
      if (lower.startsWith('on')) {
        el.removeAttribute(name);
        continue;
      }
      if (lower === 'href' || lower === 'xlink:href') {
        const val = String(el.getAttribute(name) || '').trim();
        const safe = val.startsWith('#') || val.startsWith('data:image/png;base64,');
        if (!safe) {
          el.removeAttribute(name);
        }
      }
    }
  };

  const visit = (node) => {
    if (!node) return;
    cleanAttributes(node);
    const children = node.children ? [...node.children] : [...(node.childNodes || [])];
    for (const child of children) {
      const tag = String(child.tagName || child.nodeName || '').toLowerCase();
      if (DANGEROUS_SVG_TAGS.has(tag)) {
        child.remove?.();
        continue;
      }
      visit(child);
    }
  };

  visit(svg);
  return svg;
}

/**
 * Compute readable responsive display dimensions for an SVG inside the chat bubble.
 * Scales moderately wide scripts down smoothly to minScale before enabling horizontal scrolling.
 */
export function computeResponsiveSvgSize({
  intrinsicWidth = 0,
  intrinsicHeight = 0,
  containerWidth = 340,
  minScale = 0.72
} = {}) {
  const w = Number(intrinsicWidth);
  const h = Number(intrinsicHeight);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
    return { displayWidth: 0, displayHeight: 0, scaleFactor: 1, needsScroll: false };
  }

  const available = Math.max(140, (Number(containerWidth) || 340) - 24);
  if (w <= available) {
    return {
      displayWidth: Math.round(w),
      displayHeight: Math.round(h),
      scaleFactor: 1,
      needsScroll: false
    };
  }

  const fitRatio = available / w;
  const scaleFactor = Math.max(minScale, fitRatio);
  const displayWidth = Math.round(w * scaleFactor);
  const displayHeight = Math.round(h * scaleFactor);
  return {
    displayWidth,
    displayHeight,
    scaleFactor: Math.round(scaleFactor * 1000) / 1000,
    needsScroll: displayWidth > available + 1
  };
}

function createDomEl(doc, tag, className, textContent) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (textContent !== undefined) node.textContent = textContent;
  return node;
}

/**
 * Lazy-loading, cache-backed Scratchblocks SVG renderer with Shadow DOM style support,
 * input validation, safe DOM sanitization, and fallback handling.
 */
export class ScratchblocksRenderer {
  constructor({
    engine = null,
    options = {},
    limits = {},
    maxCacheEntries = 48,
    cssText = scratch3Css
  } = {}) {
    this._engine = engine;
    this._options = this._normalizeOptions(options);
    this._limits = { ...DEFAULT_SCRATCHBLOCKS_LIMITS, ...limits };
    this._maxCacheEntries = Math.max(1, Number(maxCacheEntries) || 48);
    this._cssText = typeof cssText === 'string' ? cssText : '';

    this._cache = new Map();
    this._styledRoots = new WeakSet();
    this._stats = {
      hits: 0,
      misses: 0,
      evictions: 0,
      invalidations: 0,
      parseCount: 0,
      renderCount: 0,
      fallbackCount: 0
    };
  }

  _normalizeOptions(opts = {}) {
    const style = typeof opts.style === 'string' && opts.style.trim() ? opts.style.trim() : DEFAULT_SCRATCHBLOCKS_OPTIONS.style;
    const rawScale = Number(opts.scale);
    const scale = Number.isFinite(rawScale) && rawScale > 0.25 && rawScale <= 2 ? rawScale : DEFAULT_SCRATCHBLOCKS_OPTIONS.scale;
    const languages =
      Array.isArray(opts.languages) && opts.languages.length > 0
        ? opts.languages.map((l) => String(l).trim()).filter(Boolean)
        : [...DEFAULT_SCRATCHBLOCKS_OPTIONS.languages];
    return { style, scale, languages };
  }

  getOptions() {
    return {
      style: this._options.style,
      scale: this._options.scale,
      languages: [...this._options.languages]
    };
  }

  setOptions(nextOptions = {}) {
    const merged = this._normalizeOptions({ ...this._options, ...nextOptions });
    const prevKey = `${this._options.style}|${this._options.scale}|${this._options.languages.join(',')}`;
    const nextKey = `${merged.style}|${merged.scale}|${merged.languages.join(',')}`;
    this._options = merged;
    if (prevKey !== nextKey) {
      this.clearCache();
      this._stats.invalidations += 1;
    }
  }

  clearCache() {
    this._cache.clear();
  }

  getStats() {
    return {
      ...this._stats,
      cacheSize: this._cache.size,
      maxCacheEntries: this._maxCacheEntries,
      initialized: Boolean(this._engine)
    };
  }

  _makeCacheKey(normalizedCode, opts) {
    return `${opts.style}|${opts.scale}|${opts.languages.join(',')}|${normalizedCode}`;
  }

  _getCached(key) {
    if (!this._cache.has(key)) return null;
    const entry = this._cache.get(key);
    // Refresh LRU position
    this._cache.delete(key);
    this._cache.set(key, entry);
    return entry;
  }

  _setCached(key, entry) {
    if (this._cache.has(key)) {
      this._cache.delete(key);
    } else if (this._cache.size >= this._maxCacheEntries) {
      const oldestKey = this._cache.keys().next().value;
      if (oldestKey !== undefined) {
        this._cache.delete(oldestKey);
        this._stats.evictions += 1;
      }
    }
    this._cache.set(key, entry);
  }

  _ensureEngine() {
    if (this._engine) return this._engine;
    const win = typeof globalThis.window !== 'undefined' ? globalThis.window : globalThis;
    if (!win?.document || typeof win.DOMParser !== 'function') {
      throw new Error('Browser DOM environment is required to initialize Scratchblocks renderer.');
    }
    this._engine = initScratchblocks(win);
    return this._engine;
  }

  ensureShadowStyles(shadowRoot) {
    if (!shadowRoot || !this._cssText) return false;
    if (this._styledRoots.has(shadowRoot)) return false;

    if (
      typeof shadowRoot.querySelector === 'function' &&
      shadowRoot.querySelector('style[data-turboai-sb="1"]')
    ) {
      this._styledRoots.add(shadowRoot);
      return false;
    }

    const doc = shadowRoot.ownerDocument || globalThis.document;
    if (!doc || typeof doc.createElement !== 'function') return false;

    const styleEl = doc.createElement('style');
    styleEl.setAttribute('data-turboai-sb', '1');
    styleEl.textContent = this._cssText;
    shadowRoot.appendChild(styleEl);
    this._styledRoots.add(shadowRoot);
    return true;
  }

  render(code, overrides = null) {
    const opts = overrides ? this._normalizeOptions({ ...this._options, ...overrides }) : this._options;
    const validation = validateScratchblocksInput(code, this._limits);
    if (!validation.valid) {
      this._stats.fallbackCount += 1;
      return {
        ok: false,
        svg: null,
        width: 0,
        height: 0,
        scriptCount: 0,
        blockCount: 0,
        cached: false,
        fallbackReason: validation.reason
      };
    }

    const key = this._makeCacheKey(validation.normalized, opts);
    const cached = this._getCached(key);
    if (cached) {
      this._stats.hits += 1;
      if (!cached.ok) {
        this._stats.fallbackCount += 1;
      }
      return {
        ok: cached.ok,
        svg: cached.svgTemplate ? cached.svgTemplate.cloneNode(true) : null,
        width: cached.width,
        height: cached.height,
        scriptCount: cached.scriptCount,
        blockCount: cached.blockCount,
        cached: true,
        fallbackReason: cached.fallbackReason || null
      };
    }

    this._stats.misses += 1;

    try {
      const engine = this._ensureEngine();
      this._stats.parseCount += 1;
      const docAst = engine.parse(validation.normalized, { languages: opts.languages });
      const metrics = inspectParsedDocument(docAst);

      if (metrics.scriptCount === 0 || metrics.blockCount === 0) {
        const failEntry = {
          ok: false,
          svgTemplate: null,
          width: 0,
          height: 0,
          scriptCount: metrics.scriptCount,
          blockCount: metrics.blockCount,
          fallbackReason: 'No valid Scratch blocks were parsed.'
        };
        this._setCached(key, failEntry);
        this._stats.fallbackCount += 1;
        return { ...failEntry, svg: null, cached: false };
      }

      if (metrics.recognizedTopLevelCount === 0) {
        const failEntry = {
          ok: false,
          svgTemplate: null,
          width: 0,
          height: 0,
          scriptCount: metrics.scriptCount,
          blockCount: metrics.blockCount,
          fallbackReason: 'Unrecognized Scratchblocks syntax; showing readable text.'
        };
        this._setCached(key, failEntry);
        this._stats.fallbackCount += 1;
        return { ...failEntry, svg: null, cached: false };
      }

      if (metrics.scriptCount > this._limits.maxScripts || metrics.blockCount > this._limits.maxBlocks) {
        const failEntry = {
          ok: false,
          svgTemplate: null,
          width: 0,
          height: 0,
          scriptCount: metrics.scriptCount,
          blockCount: metrics.blockCount,
          fallbackReason: `Script exceeds block limit (${metrics.blockCount}/${this._limits.maxBlocks} blocks); showing text fallback.`
        };
        this._setCached(key, failEntry);
        this._stats.fallbackCount += 1;
        return { ...failEntry, svg: null, cached: false };
      }

      this._stats.renderCount += 1;
      const view = engine.newView(docAst, { style: opts.style, scale: opts.scale });
      const rawSvg = view.render();
      if (!rawSvg) {
        throw new Error('Scratchblocks view.render() returned empty output.');
      }

      rawSvg.classList?.add?.(`scratchblocks-style-${opts.style}`);
      sanitizeScratchblocksSvg(rawSvg);

      const dims = extractSvgDimensions(rawSvg);
      const entry = {
        ok: true,
        svgTemplate: rawSvg,
        width: dims.width,
        height: dims.height,
        scriptCount: metrics.scriptCount,
        blockCount: metrics.blockCount,
        fallbackReason: null
      };
      this._setCached(key, entry);

      return {
        ok: true,
        svg: rawSvg.cloneNode(true),
        width: entry.width,
        height: entry.height,
        scriptCount: entry.scriptCount,
        blockCount: entry.blockCount,
        cached: false,
        fallbackReason: null
      };
    } catch (err) {
      this._stats.fallbackCount += 1;
      return {
        ok: false,
        svg: null,
        width: 0,
        height: 0,
        scriptCount: 0,
        blockCount: 0,
        cached: false,
        fallbackReason: err?.message || 'Unable to render Scratchblocks diagram; showing text fallback.'
      };
    }
  }

  createBlockElement(
    code,
    { closed = true, isStreaming = false, containerWidth = 340, shadowRoot = null, doc: docArg = null } = {}
  ) {
    const doc = docArg || shadowRoot?.ownerDocument || globalThis.document;
    const rawCode = typeof code === 'string' ? code : String(code || '');

    const card = createDomEl(doc, 'div', 'ta-sb-card');
    const header = createDomEl(doc, 'div', 'ta-sb-header');
    const titleWrap = createDomEl(doc, 'div', 'ta-sb-title-wrap');
    titleWrap.appendChild(createDomEl(doc, 'span', 'ta-sb-title', 'Scratch Blocks'));
    titleWrap.appendChild(createDomEl(doc, 'span', 'ta-sb-example-badge', 'Visual Example'));

    const actions = createDomEl(doc, 'div', 'ta-sb-actions');
    const cleanups = [];

    const copyBtn = createDomEl(doc, 'button', 'ta-code-copy', 'Copy');
    copyBtn.type = 'button';
    copyBtn.title = 'Copy Scratchblocks syntax';
    const onCopy = async () => {
      const ok = await copyToClipboard(rawCode);
      copyBtn.textContent = ok ? 'Copied!' : 'Failed';
      setTimeout(() => {
        copyBtn.textContent = 'Copy';
      }, 1500);
    };
    copyBtn.addEventListener('click', onCopy);
    cleanups.push(() => copyBtn.removeEventListener('click', onCopy));

    // Defer expensive parse/render while fenced block is still streaming in chunks
    if (!closed && isStreaming) {
      actions.appendChild(copyBtn);
      header.appendChild(titleWrap);
      header.appendChild(actions);

      const note = createDomEl(doc, 'div', 'ta-sb-streaming-note', 'Receiving Scratchblocks syntax...');
      const pre = createDomEl(doc, 'pre', 'ta-code-pre');
      pre.appendChild(createDomEl(doc, 'code', '', rawCode));

      card.appendChild(header);
      card.appendChild(note);
      card.appendChild(pre);

      return {
        element: card,
        ok: false,
        fallback: false,
        streaming: true,
        cached: false,
        fallbackReason: null,
        scriptCount: 0,
        blockCount: 0,
        updateWidth() {},
        destroy() {
          for (const fn of cleanups) fn();
          cleanups.length = 0;
        }
      };
    }

    if (shadowRoot) {
      this.ensureShadowStyles(shadowRoot);
    }

    const res = this.render(rawCode);
    let svgEl = res.ok ? res.svg : null;
    let viewport = null;
    let sourcePre = null;
    let showingSource = !res.ok;

    const applySizing = (nextContainerWidth) => {
      if (!svgEl || !res.width || !res.height) return;
      const sized = computeResponsiveSvgSize({
        intrinsicWidth: res.width,
        intrinsicHeight: res.height,
        containerWidth: nextContainerWidth
      });
      if (sized.displayWidth > 0 && sized.displayHeight > 0) {
        svgEl.style.width = `${sized.displayWidth}px`;
        svgEl.style.height = `${sized.displayHeight}px`;
      }
      if (viewport) {
        viewport.classList.toggle('ta-sb-scrollable', sized.needsScroll);
      }
    };

    if (res.ok && svgEl) {
      const toggleBtn = createDomEl(doc, 'button', 'ta-code-copy ta-sb-toggle', 'Source');
      toggleBtn.type = 'button';
      toggleBtn.title = 'Toggle raw Scratchblocks text';
      const onToggle = () => {
        showingSource = !showingSource;
        toggleBtn.textContent = showingSource ? 'Blocks' : 'Source';
        if (viewport) viewport.classList.toggle('ta-hidden', showingSource);
        if (sourcePre) sourcePre.classList.toggle('ta-hidden', !showingSource);
      };
      toggleBtn.addEventListener('click', onToggle);
      cleanups.push(() => toggleBtn.removeEventListener('click', onToggle));
      actions.appendChild(toggleBtn);
    }

    actions.appendChild(copyBtn);
    header.appendChild(titleWrap);
    header.appendChild(actions);
    card.appendChild(header);

    if (res.ok && svgEl) {
      viewport = createDomEl(doc, 'div', 'ta-sb-viewport');
      viewport.appendChild(svgEl);
      applySizing(containerWidth);

      sourcePre = createDomEl(doc, 'pre', 'ta-code-pre ta-hidden');
      sourcePre.appendChild(createDomEl(doc, 'code', '', rawCode));

      card.appendChild(viewport);
      card.appendChild(sourcePre);
    } else {
      card.classList.add('ta-sb-fallback');
      if (res.fallbackReason) {
        card.appendChild(createDomEl(doc, 'div', 'ta-sb-fallback-note', res.fallbackReason));
      }
      sourcePre = createDomEl(doc, 'pre', 'ta-code-pre');
      sourcePre.appendChild(createDomEl(doc, 'code', '', rawCode));
      card.appendChild(sourcePre);
    }

    return {
      element: card,
      ok: res.ok,
      fallback: !res.ok,
      streaming: false,
      cached: Boolean(res.cached),
      fallbackReason: res.fallbackReason || null,
      scriptCount: res.scriptCount || 0,
      blockCount: res.blockCount || 0,
      updateWidth(nextWidth) {
        applySizing(nextWidth);
      },
      destroy() {
        for (const fn of cleanups) fn();
        cleanups.length = 0;
        if (viewport) {
          viewport.replaceChildren?.();
          viewport = null;
        }
        svgEl = null;
        sourcePre = null;
      }
    };
  }
}
