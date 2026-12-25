// Minimal DOM shim for zero-dependency engine tests.
// It implements only what core/translator.js touches: element/text nodes,
// attributes, TreeWalker, querySelectorAll, MutationObserver and timers.

export class FakeNode {
  constructor(type) {
    this.nodeType = type;
    this.parentNode = null;
    this.childNodes = [];
  }
  get parentElement() {
    return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
  }
  get isConnected() {
    let cur = this;
    while (cur) {
      if (cur.nodeType === 9) return true;
      cur = cur.parentNode;
    }
    return false;
  }
  appendChild(child) {
    if (child.parentNode) {
      const i = child.parentNode.childNodes.indexOf(child);
      if (i >= 0) child.parentNode.childNodes.splice(i, 1);
    }
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  removeChild(child) {
    const i = this.childNodes.indexOf(child);
    if (i >= 0) this.childNodes.splice(i, 1);
    child.parentNode = null;
    return child;
  }
}

export class FakeText extends FakeNode {
  constructor(value) {
    super(3);
    this.nodeValue = String(value);
  }
}

export class FakeElement extends FakeNode {
  constructor(tag, attrs = {}) {
    super(1);
    this.tagName = String(tag).toUpperCase();
    this.attrs = { ...attrs };
    this.value = attrs.value !== undefined ? String(attrs.value) : "";
    this.isContentEditable = false;
    if (attrs.contenteditable !== undefined && String(attrs.contenteditable).toLowerCase() !== "false") {
      this.isContentEditable = true;
    }
  }
  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
  }
  setAttribute(name, value) {
    this.attrs[name] = String(value);
  }
  removeAttribute(name) {
    delete this.attrs[name];
  }
  hasAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attrs, name);
  }
  matches(selector) {
    return selector.split(",").some((s) => matchesSimple(this, s.trim()));
  }
  querySelectorAll(selector) {
    const out = [];
    walk(this, (n) => {
      if (n.nodeType === 1 && n !== this && n.matches(selector)) out.push(n);
    });
    return out;
  }
}

function matchesSimple(el, sel) {
  if (!sel) return false;
  if (sel.startsWith(".")) {
    const cls = String(el.getAttribute("class") || "").split(/\s+/);
    return cls.includes(sel.slice(1));
  }
  if (sel.startsWith("#")) return el.getAttribute("id") === sel.slice(1);
  if (sel.startsWith("[")) {
    const inner = sel.slice(1, -1);
    const eq = inner.indexOf("=");
    if (eq < 0) return el.hasAttribute(inner);
    const attr = inner.slice(0, eq);
    const val = inner.slice(eq + 1).replace(/^["']|["']$/g, "");
    return el.getAttribute(attr) === val;
  }
  const m = /^([a-zA-Z0-9-]+)(?:\[([^\]]+)\])?$/.exec(sel);
  if (m) {
    if (el.tagName !== m[1].toUpperCase()) return false;
    if (m[2]) {
      const inner = m[2];
      const eq = inner.indexOf("=");
      if (eq < 0) return el.hasAttribute(inner);
      const attr = inner.slice(0, eq);
      const val = inner.slice(eq + 1).replace(/^["']|["']$/g, "");
      return el.getAttribute(attr) === val;
    }
    return true;
  }
  return false;
}

export function walk(root, visit) {
  const stack = [...root.childNodes].reverse();
  while (stack.length) {
    const n = stack.pop();
    visit(n);
    if (n.nodeType === 1) {
      for (let i = n.childNodes.length - 1; i >= 0; i--) stack.push(n.childNodes[i]);
    }
  }
}

export function el(tag, attrs = {}, ...children) {
  const e = new FakeElement(tag, attrs);
  for (const c of children) {
    e.appendChild(typeof c === "string" || typeof c === "number" ? new FakeText(c) : c);
  }
  return e;
}

export function text(value) {
  return new FakeText(value);
}

export class FakeDocument extends FakeNode {
  constructor() {
    super(9);
    this.documentElement = new FakeElement("html");
    this.head = new FakeElement("head");
    this.body = new FakeElement("body");
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
    this.title = "";
    this.readyState = "complete";
    this.visibilityState = "visible";
    this._listeners = new Map();
  }
  createTreeWalker(root, whatToShow = 5) {
    const nodes = [];
    walk(root, (n) => {
      if (n.nodeType === 3 && (whatToShow & 4)) nodes.push(n);
      else if (n.nodeType === 1 && (whatToShow & 1)) nodes.push(n);
    });
    let i = 0;
    return { nextNode: () => (i < nodes.length ? nodes[i++] : null) };
  }
  querySelectorAll(selector) {
    const out = [];
    walk(this, (n) => {
      if (n.nodeType === 1 && n.matches(selector)) out.push(n);
    });
    return out;
  }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(fn);
  }
  removeEventListener(type, fn) {
    const list = this._listeners.get(type) || [];
    const i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  }
  dispatch(type, event = {}) {
    for (const fn of [...(this._listeners.get(type) || [])]) fn(event);
  }
}

export function createDocument() {
  return new FakeDocument();
}

export function createStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
    clear() { map.clear(); },
    key(i) { return [...map.keys()][i] ?? null; },
    get length() { return map.size; },
    _map: map
  };
}

export function createWindow(doc, opts = {}) {
  const listeners = new Map();
  const observers = [];
  const timers = [];
  const intervals = [];
  const win = {
    document: doc,
    localStorage: opts.localStorage || createStorage(),
    __CAPY_ZH_FULL: opts.full,
    __CAPY_ZH_PAYLOAD: opts.payload,
    __APP_ZH_DICT: opts.dict,
    __CAPY_ZH_DICT: opts.dict,
    __APP_ZH_RULES: opts.rules,
    __CAPY_ZH_VER: opts.ver,
    __CAPY_ZH_CONFIG: opts.config,
    MutationObserver: class {
      constructor(cb) { this.cb = cb; this.target = null; this.options = null; observers.push(this); }
      observe(target, options) { this.target = target; this.options = options; }
      disconnect() { this.target = null; }
      trigger(records) { if (this.target) this.cb(records); }
    },
    setTimeout(fn, ms) {
      if (opts.immediateTimers !== false) { fn(); return 0; }
      const id = timers.length + 1;
      timers.push({ id, fn, ms });
      return id;
    },
    clearTimeout() {},
    setInterval(fn, ms) {
      const id = intervals.length + 1;
      intervals.push({ id, fn, ms });
      return id;
    },
    clearInterval(id) {
      const i = intervals.findIndex((x) => x.id === id);
      if (i >= 0) intervals.splice(i, 1);
    },
    requestAnimationFrame(fn) {
      if (opts.immediateTimers !== false) { fn(); return 0; }
      const id = timers.length + 1;
      timers.push({ id, fn, ms: 16 });
      return id;
    },
    cancelAnimationFrame() {},
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type) || [];
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
    dispatch(type, event = {}) {
      for (const fn of [...(listeners.get(type) || [])]) fn(event);
    },
    _listeners: listeners,
    _observers: observers,
    _timers: timers,
    _intervals: intervals,
    flushTimers() {
      while (timers.length) {
        const t = timers.shift();
        t.fn();
      }
    },
    runIntervals() {
      for (const it of [...intervals]) it.fn();
    }
  };
  win.window = win;
  return win;
}
