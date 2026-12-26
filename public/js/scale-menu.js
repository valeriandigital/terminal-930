// The price scale menu: modes, axis options, guide lines and labels. ChartView owns the state
// and applies it (applyScaleMode, updateScaleLines); this draws the choices and reports what was
// picked. It opens from the footer's Scale button or a right click on the price axis.

import { t } from './i18n.js';

const CHECK = '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

// [section label key, items]; an item is [id, label key, kind, checked(state), hint key].
// 'radio' items are one group, 'check' items toggle, 'action' items just run.
const SECTIONS = [
  ['app.scale.priceScale', [
    ['auto', 'app.scale.auto', 'radio', (s) => (s.scaleMode || 'normal') === 'normal'],
    ['log', 'app.scale.log', 'radio', (s) => s.scaleMode === 'log'],
    ['percent', 'app.scale.percent', 'radio', (s) => s.scaleMode === 'percent'],
    ['indexed', 'app.scale.indexed', 'radio', (s) => s.scaleMode === 'indexed'],
  ]],
  ['app.scale.axis', [
    ['invert', 'app.scale.invert', 'check', (s) => !!s.invertScale],
    ['lock', 'app.scale.lock', 'check', (s) => !!s.lockScale, 'app.scale.lockHint'],
    ['fit', 'app.scale.fit', 'action', null, 'app.scale.fitHint'],
  ]],
  ['app.scale.lines', [
    ['prevClose', 'app.scale.prevClose', 'check', (s) => !!s.lines?.prevClose],
    ['dayHL', 'app.scale.dayHL', 'check', (s) => !!s.lines?.dayHL],
  ]],
  ['app.scale.labels', [
    ['countdown', 'app.scale.countdown', 'check', (s) => s.countdown !== false],
    ['visibleHL', 'app.scale.visibleHL', 'check', (s) => !!s.lines?.visibleHL],
  ]],
];

export class ScaleMenu {
  /** getState() → the active chart's state. onPick(id) applies one of the ids above. button: the trigger, if any. */
  constructor({ getState, onPick, button = null }) {
    this.getState = getState;
    this.onPick = onPick;
    this.button = button;
    this.menu = document.createElement('div');
    this.menu.className = 'menu scale-menu';
    this.menu.setAttribute('role', 'menu');
    this.menu.setAttribute('aria-label', t('app.scale.priceScale'));
    this.menu.hidden = true;
    this.menu.tabIndex = -1; // focusable itself: a mouse-opened menu takes focus without jumping to an item
    document.body.append(this.menu);
    if (button) {
      button.setAttribute('aria-haspopup', 'menu');
      button.setAttribute('aria-expanded', 'false');
    }

    this.menu.addEventListener('click', (e) => {
      const b = e.target.closest('[data-scale]');
      if (!b) return;
      this.onPick(b.dataset.scale);
      this.render(); // stay open: several options are often combined (log + invert)
    });
    this.menu.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); this.close(true); return; }
      if (e.key === 'Tab') { this.close(); return; }
      const items = [...this.menu.querySelectorAll('button')];
      const at = items.indexOf(document.activeElement);
      // From the menu itself: Down goes to the first item, Up to the last.
      const i = at < 0 ? (e.key === 'ArrowUp' ? items.length : -1) : at;
      let next;
      if (e.key === 'ArrowDown') next = (i + 1) % items.length;
      else if (e.key === 'ArrowUp') next = (i - 1 + items.length) % items.length;
      else if (e.key === 'Home') next = 0;
      else if (e.key === 'End') next = items.length - 1;
      else return;
      e.preventDefault();
      items[next].focus();
    });
    document.addEventListener('pointerdown', (e) => {
      if (this.menu.hidden || this.menu.contains(e.target) || this.button?.contains(e.target)) return;
      this.close();
    }, true);
    window.addEventListener('resize', () => this.close());
    window.addEventListener('blur', () => this.close());
  }

  get isOpen() { return !this.menu.hidden; }

  render() {
    const s = this.getState() || {};
    this.menu.innerHTML = SECTIONS.map(([section, items]) => (
      `<div class="sm-section" role="presentation">${t(section)}</div>`
      + items.map(([id, key, kind, checked, hint]) => {
        const on = checked ? checked(s) : null;
        const role = kind === 'radio' ? 'menuitemradio' : kind === 'check' ? 'menuitemcheckbox' : 'menuitem';
        return `<button type="button" role="${role}" data-scale="${id}"${on == null ? '' : ` aria-checked="${on}"`}>
          <span class="scale-check">${on ? CHECK : ''}</span>
          <span class="scale-text"><span>${t(key)}</span>${hint ? `<small>${t(hint)}</small>` : ''}</span>
        </button>`;
      }).join('')
    )).join('');
  }

  /** Opens at viewport (x, y), above the point when there is no room below (the footer button). */
  openAt(x, y) {
    this.render();
    this.menu.hidden = false;
    this.button?.setAttribute('aria-expanded', 'true');
    const w = this.menu.offsetWidth, h = this.menu.offsetHeight;
    const left = Math.max(8, Math.min(x, window.innerWidth - w - 8));
    const top = y + h > window.innerHeight - 8 ? Math.max(8, y - h - 4) : y + 4;
    this.menu.style.left = `${left}px`;
    this.menu.style.top = `${top}px`;
    this.menu.focus();
  }

  close(restoreFocus = false) {
    if (this.menu.hidden) return;
    const hadFocus = this.menu.contains(document.activeElement);
    this.menu.hidden = true;
    this.button?.setAttribute('aria-expanded', 'false');
    if ((restoreFocus || hadFocus) && this.button) this.button.focus();
  }
}
