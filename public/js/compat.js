// Fill-ins for older browsers (Safari on iPadOS 15.0–15.3 and similar), so
// the control panel and stat keeper work on an older iPad. Each one only
// kicks in when the browser doesn't have the real thing.

if (typeof structuredClone !== 'function') {
  // Studio documents are plain JSON, so a JSON round trip is a faithful copy.
  globalThis.structuredClone = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
}

for (const type of [Array, String]) {
  if (!type.prototype.at) {
    Object.defineProperty(type.prototype, 'at', {
      configurable: true, writable: true,
      value(index) {
        const n = Math.trunc(index) || 0;
        const i = n < 0 ? this.length + n : n;
        return i < 0 || i >= this.length ? undefined : this[i];
      },
    });
  }
}

if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout !== 'function') {
  AbortSignal.timeout = ms => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
  };
}

// <dialog>: hide closed ones, centre open ones over a dimmed page, and give
// them showModal/close/returnValue, form method="dialog" and Escape.
const dialogs = typeof window !== 'undefined' && typeof HTMLDialogElement === 'undefined';
if (dialogs) {
  const style = document.createElement('style');
  style.textContent = `dialog{display:none}
dialog[open]{display:block;position:fixed;inset:0;margin:auto;height:fit-content;max-height:calc(100vh - 32px);overflow:auto;z-index:10000;box-shadow:0 0 0 100vmax #000a}`;
  document.head.append(style);

  const isDialog = element => element && element.tagName === 'DIALOG';
  const nativeOnClose = 'onclose' in HTMLElement.prototype;
  const fire = (element, type) => {
    const event = new Event(type, {cancelable: type === 'cancel'});
    element.dispatchEvent(event);
    const handler = element['on' + type];
    if (!nativeOnClose && typeof handler === 'function') handler.call(element, event);
    return !event.defaultPrevented;
  };
  const define = (name, descriptor) => {
    if (!(name in HTMLElement.prototype)) Object.defineProperty(HTMLElement.prototype, name, {configurable: true, ...descriptor});
  };
  define('open', {
    get() { return isDialog(this) ? this.hasAttribute('open') : undefined; },
    set(value) { if (isDialog(this)) this.toggleAttribute('open', Boolean(value)); },
  });
  define('returnValue', {
    get() { return isDialog(this) ? this._returnValue ?? '' : undefined; },
    set(value) { this._returnValue = String(value); },
  });
  const show = function () { if (isDialog(this)) this.setAttribute('open', ''); };
  define('show', {value: show, writable: true});
  define('showModal', {value: show, writable: true});
  define('close', {
    writable: true,
    value(value) {
      if (!isDialog(this) || !this.hasAttribute('open')) return;
      if (value !== undefined) this.returnValue = value;
      this.removeAttribute('open');
      fire(this, 'close');
    },
  });

  // Remember which button submitted a form (no event.submitter on old Safari).
  let lastButton = null;
  document.addEventListener('click', event => {
    lastButton = event.target.closest && event.target.closest('button, input[type=submit]');
  }, true);
  document.addEventListener('submit', event => {
    const form = event.target;
    if ((form.getAttribute('method') || '').toLowerCase() !== 'dialog') return;
    event.preventDefault();
    const dialog = form.closest('dialog');
    const value = lastButton && form.contains(lastButton) ? lastButton.value : undefined;
    if (dialog) dialog.close(value);
  }, true);
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    const open = [...document.querySelectorAll('dialog[open]')].at(-1);
    if (open && fire(open, 'cancel')) open.close();
  });
}
