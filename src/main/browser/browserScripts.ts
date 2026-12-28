/** Run in an isolated world (`executeJavaScriptInIsolatedWorld`): the page's scripts cannot see or call these. */

export const BROWSER_WORLD_ID = 7125

const REF_STATE = `const st = (window.__climBrowser ||= { refs: new Map(), n: 0, pick: null });`

export function snapshotScript(maxElements: number, maxText: number): string {
    return `(() => {
  ${REF_STATE}
  st.refs = new Map(); st.n = 0;
  const selector = 'a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=tab],[role=checkbox],[role=radio],[role=menuitem],[role=option],[role=switch],[contenteditable=""],[contenteditable=true],[onclick]';
  const clean = (value, max) => String(value || '').replace(/\\s+/g, ' ').trim().slice(0, max);
  const nameOf = (el) => {
    const label = el.getAttribute('aria-label') || (el.labels && el.labels[0] && el.labels[0].innerText) || '';
    return clean(label || el.innerText || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt') || (el.type === 'submit' || el.type === 'button' ? el.value : ''), 80);
  };
  const elements = [];
  for (const el of document.querySelectorAll(selector)) {
    if (elements.length >= ${maxElements}) break;
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    if (rect.width < 1 || rect.height < 1 || style.visibility === 'hidden' || style.display === 'none') continue;
    const ref = 'e' + (++st.n);
    st.refs.set(ref, el);
    const entry = { ref: '@' + ref, tag: el.tagName.toLowerCase(), name: nameOf(el) };
    const role = el.getAttribute('role'); if (role) entry.role = role;
    if (el.type) entry.type = el.type;
    if (el.disabled) entry.disabled = true;
    if ((el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && el.type !== 'password') entry.value = clean(el.value, 80);
    if (el.tagName === 'A' && el.href) entry.href = el.href;
    elements.push(entry);
  }
  return { url: location.href, title: document.title, elements, text: clean(document.body ? document.body.innerText : '', ${maxText}) };
})()`
}

/** Scrolls the element into view and answers its centre in the tab's viewport, or why not. */
export function locateScript(ref: string): string {
    return `(() => {
  ${REF_STATE}
  const el = st.refs.get(${JSON.stringify(ref.replace(/^@/, ''))});
  if (!el || !el.isConnected) return { error: 'stale_ref' };
  el.scrollIntoView({ block: 'center', inline: 'center' });
  const rect = el.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return { error: 'not_visible' };
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
})()`
}

/** Focuses a text field and selects what is in it, so the next inserted text replaces it. */
export function focusForFillScript(ref: string): string {
    return `(() => {
  ${REF_STATE}
  const el = st.refs.get(${JSON.stringify(ref.replace(/^@/, ''))});
  if (!el || !el.isConnected) return { error: 'stale_ref' };
  el.scrollIntoView({ block: 'center' });
  el.focus();
  if (typeof el.select === 'function') { el.select(); return { ok: true }; }
  if (el.isContentEditable) {
    const range = document.createRange(); range.selectNodeContents(el);
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
    return { ok: true };
  }
  return { error: 'not_editable' };
})()`
}

/**
 * The person points at an element (decision 0026): an outline follows the pointer, a click picks it (the page does not
 * get the click), Esc gives up. The outline lives in a closed shadow root and is removed when the pick ends.
 */
export const PICK_SCRIPT = `(() => {
  ${REF_STATE}
  if (st.pick) st.pick.finish(null);
  return new Promise((resolve) => {
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647';
    const root = host.attachShadow({ mode: 'closed' });
    const box = document.createElement('div');
    box.style.cssText = 'position:fixed;border:2px solid #fbbf24;background:rgba(251,191,36,.12);border-radius:3px;pointer-events:none;display:none';
    root.appendChild(box);
    document.documentElement.appendChild(host);
    let current = null;
    const cssPath = (el) => {
      const parts = [];
      for (let node = el; node && node.nodeType === 1 && parts.length < 6; node = node.parentElement) {
        if (node.id) { parts.unshift('#' + CSS.escape(node.id)); break; }
        let part = node.tagName.toLowerCase();
        const cls = [...node.classList].slice(0, 2).map((c) => '.' + CSS.escape(c)).join('');
        part += cls;
        const parent = node.parentElement;
        if (parent) {
          const same = [...parent.children].filter((c) => c.tagName === node.tagName);
          if (same.length > 1) part += ':nth-of-type(' + (same.indexOf(node) + 1) + ')';
        }
        parts.unshift(part);
      }
      return parts.join(' > ');
    };
    const move = (event) => {
      const el = document.elementFromPoint(event.clientX, event.clientY);
      if (!el || el === host) return;
      current = el;
      const r = el.getBoundingClientRect();
      box.style.display = 'block';
      box.style.left = r.left + 'px'; box.style.top = r.top + 'px';
      box.style.width = r.width + 'px'; box.style.height = r.height + 'px';
    };
    const swallow = (event) => { event.preventDefault(); event.stopPropagation(); event.stopImmediatePropagation(); };
    const click = (event) => {
      swallow(event);
      const el = current || document.elementFromPoint(event.clientX, event.clientY);
      if (!el) return finish(null);
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      finish({
        url: location.href, title: document.title,
        selector: cssPath(el), tag: el.tagName.toLowerCase(),
        text: String(el.innerText || el.getAttribute('aria-label') || el.value || '').replace(/\\s+/g, ' ').trim().slice(0, 80),
        rect: { x: r.left, y: r.top, width: r.width, height: r.height },
        style: { color: s.color, background: s.backgroundColor, font: s.fontSize + '/' + s.fontWeight }
      });
    };
    const key = (event) => { if (event.key === 'Escape') { swallow(event); finish(null); } };
    function finish(result) {
      window.removeEventListener('mousemove', move, true);
      window.removeEventListener('click', click, true);
      window.removeEventListener('mousedown', swallow, true);
      window.removeEventListener('mouseup', swallow, true);
      window.removeEventListener('keydown', key, true);
      host.remove();
      st.pick = null;
      resolve(result);
    }
    st.pick = { finish };
    window.addEventListener('mousemove', move, true);
    window.addEventListener('mousedown', swallow, true);
    window.addEventListener('mouseup', swallow, true);
    window.addEventListener('click', click, true);
    window.addEventListener('keydown', key, true);
  });
})()`

export const CANCEL_PICK_SCRIPT = `(() => { ${REF_STATE} if (st.pick) st.pick.finish(null); return true; })()`

/**
 * ⌘ or pinch wheel → a zoom step: a pinch reaches the page as a wheel with ctrlKey. Only the wheels the page did not take
 * (a map's own pinch stays the map's); it logs `tag` + deltaY in pixels (lines ×40, pages × the view's height) for main to read.
 */
export function zoomWheelScript(tag: string): string {
    return `(() => {
  if (window.__climZoomWheel) return;
  window.__climZoomWheel = true;
  window.addEventListener('wheel', (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.defaultPrevented) return;
    event.preventDefault();
    console.debug(${JSON.stringify(tag)} + event.deltaY * (event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? window.innerHeight : 1));
  }, { passive: false });
})()`
}

export function escapeReturnScript(tag: string): string {
    return `(() => {
  if (window.__climReturnOnEscape) return;
  window.__climReturnOnEscape = true;
  const candidates = new WeakMap();
  const overlaySelector = '[aria-modal="true"], [role="dialog"], [popover]:popover-open, [role="menu"], [role="listbox"]';
  const visible = (element) => {
    if (element.closest('[hidden], [aria-hidden="true"], [inert]') ||
        !element.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) return false;
    const box = element.getBoundingClientRect();
    return box.right > Math.max(0, box.left) && box.bottom > Math.max(0, box.top) &&
      box.left < window.innerWidth && box.top < window.innerHeight;
  };
  const visibleOverlays = () => Array.from(document.querySelectorAll(overlaySelector)).filter(visible);
  const sameOverlays = (before, after) =>
    before.length === after.length && before.every((layer, index) => layer === after[index]);
  let remainingOverlays = [];
  window.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !event.isTrusted ||
        event.repeat || event.isComposing || event.keyCode === 229 ||
        document.fullscreenElement || Array.from(document.querySelectorAll('dialog[open]')).some(visible)) return;
    const overlays = visibleOverlays();
    if (!overlays.length) remainingOverlays = [];
    else if (!sameOverlays(overlays, remainingOverlays)) {
      remainingOverlays = [];
      setTimeout(() => {
        if (sameOverlays(overlays, visibleOverlays())) remainingOverlays = overlays;
      }, 0);
      return;
    }
    if (event.defaultPrevented) return;
    const target = event.composedPath()[0];
    const select = target?.closest?.('select');
    if (select?.matches(':open')) return;
    if (document.designMode === 'on') return;
    const editable = target?.isContentEditable ||
      target?.closest?.('textarea, input:not([type="button"], [type="submit"], [type="reset"], [type="checkbox"], [type="radio"], [type="image"], [type="range"])');
    candidates.set(event, { field: editable ? document.activeElement : null });
  }, true);
  window.addEventListener('keydown', (event) => {
    const candidate = candidates.get(event);
    if (!candidate) return;
    setTimeout(() => {
      if (event.defaultPrevented) return;
      if (candidate.field) {
        if (document.activeElement === candidate.field) candidate.field.blur();
        return;
      }
      remainingOverlays = [];
      console.debug(${JSON.stringify(tag)});
    }, 0);
  });
})()`
}

export function popupSizeScript(tag: string): string {
    return `(() => {
  const { body, documentElement: root } = document;
  if (!body) return;
  let pending = false;
  let lastSize = '';
  function measure() {
    pending = false;
    const style = getComputedStyle(body);
    const bounds = body.getBoundingClientRect();
    let right = bounds.left;
    let bottom = bounds.top;
    for (const child of body.children) {
      const box = child.getBoundingClientRect();
      if (box.width || box.height) {
        right = Math.max(right, box.right);
        bottom = Math.max(bottom, box.bottom);
      }
    }
    const layout = body.computedStyleMap();
    const naturalRight = layout.get('width')?.toString() === 'auto' ? right + parseFloat(style.paddingRight) : bounds.right;
    const naturalBottom = layout.get('height')?.toString() === 'auto'
      ? Math.max(bounds.bottom, bottom + parseFloat(style.paddingBottom))
      : bounds.bottom;
    const width = scrollX + naturalRight + parseFloat(style.marginRight);
    const height = scrollY + naturalBottom + parseFloat(style.marginBottom);
    const size = Math.ceil(width) + ':' + Math.ceil(height);
    if (size !== lastSize) {
      lastSize = size;
      console.debug(${JSON.stringify(tag)} + size);
    }
  }
  function schedule() {
    if (pending) return;
    pending = true;
    requestAnimationFrame(measure);
  }
  const observer = new ResizeObserver(schedule);
  observer.observe(body);
  function watchChildren() {
    for (const child of body.children) observer.observe(child);
    schedule();
  }
  new MutationObserver(watchChildren).observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
  addEventListener('resize', schedule);
  addEventListener('load', schedule, true);
  watchChildren();
  measure();
})()`
}
