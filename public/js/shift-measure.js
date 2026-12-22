// Own only the temporary pointer gesture; the drawing layer owns measurement coordinates and rendering.
export class ShiftDragMeasure {
  constructor(host, layer, { pointAt, canStart }) {
    this.host = host;
    this.layer = layer;
    this.pointAt = pointAt;
    this.canStart = canStart;
    this.session = null;
    this.rightCandidate = null;
    this.suppressClick = false;
    this.suppressContextMenu = false;
    this.listeners = [];
    const doc = host.ownerDocument, win = doc.defaultView;
    const stop = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
    const listen = (target, type, fn) => {
      const options = { capture: true, passive: false };
      target.addEventListener(type, fn, options);
      this.listeners.push(() => target.removeEventListener(type, fn, options));
    };
    listen(win, 'pointerdown', (e) => {
      if (this.session) {
        const button = this.session.mode === 'right' ? 2 : 0;
        if (e.pointerId !== this.session.pointerId || e.button !== button || !host.contains(e.target)) this.cancel();
        return;
      }
      this.rightCandidate = null;
      this.suppressClick = false;
      this.suppressContextMenu = false;
      layer.clearMeasurement();
    });
    listen(host, 'pointerdown', (e) => {
      if (this.session) {
        if (this.session.mode !== 'shift' || e.pointerId !== this.session.pointerId || e.button !== 0) return;
        const point = pointAt(e, false);
        if (!point || !this.move(e)) { this.cancel(); return; }
        stop(e);
        this.finish();
        return;
      }
      const mouse = !e.pointerType || e.pointerType === 'mouse';
      const noMods = !e.ctrlKey && !e.metaKey && !e.altKey;
      if (e.button === 2 && !e.shiftKey && noMods && mouse && (e.buttons == null || e.buttons === 2) && canStart()) {
        const point = pointAt(e, false);
        if (point && canStart(point)) {
          this.rightCandidate = { pointerId: e.pointerId, key: layer.key, series: layer.series,
            point, startX: e.clientX, startY: e.clientY, dragged: false };
        }
        return;
      }
      if (e.button !== 0 || !e.shiftKey || !noMods || !mouse
        || (e.buttons != null && e.buttons !== 1) || !canStart()) return;
      const point = pointAt(e, false);
      if (!point || !canStart(point) || !layer.beginMeasurement(point.x, point.y)) return;
      stop(e);
      this.suppressClick = true;
      this.session = { mode: 'shift', pointerId: e.pointerId, key: layer.key, series: layer.series,
        startX: e.clientX, startY: e.clientY, moved: false, captured: true };
      host.classList.add('shift-measuring');
      try { host.setPointerCapture(e.pointerId); } catch { this.cancel(); }
    });
    for (const type of ['mousedown', 'mouseup', 'click', 'dblclick']) {
      listen(host, type, (e) => { if (this.suppressClick && e.button === 0) stop(e); });
    }
    listen(host, 'contextmenu', (e) => {
      if (!this.suppressContextMenu && this.session?.mode !== 'right') return;
      this.suppressContextMenu = false;
      stop(e);
    });
    listen(win, 'pointermove', (e) => {
      const candidate = this.rightCandidate;
      if (candidate && e.pointerId === candidate.pointerId) {
        const outside = e.clientX < 0 || e.clientY < 0 || e.clientX >= win.innerWidth || e.clientY >= win.innerHeight;
        if (outside || (e.buttons & 2) === 0 || (e.buttons & ~2)) { this.rightCandidate = null; return; }
        if (!candidate.dragged && Math.hypot(e.clientX - candidate.startX, e.clientY - candidate.startY) >= 3) {
          candidate.dragged = true;
          this.suppressContextMenu = true;
          if (layer.key === candidate.key && layer.series === candidate.series && canStart()
            && layer.beginMeasurement(candidate.point.x, candidate.point.y)) {
            this.rightCandidate = null;
            this.session = { mode: 'right', pointerId: candidate.pointerId, key: candidate.key, series: candidate.series,
              startX: candidate.startX, startY: candidate.startY, moved: true, captured: false };
            host.classList.add('shift-measuring');
            this.move(e);
          }
          stop(e);
          return;
        }
        if (candidate.dragged) stop(e);
        return;
      }
      if (!this.session || e.pointerId !== this.session.pointerId) return;
      const wrongButtons = this.session.mode === 'right'
        ? ((e.buttons & 2) === 0 || (e.buttons & ~2))
        : (e.buttons & ~1);
      if (wrongButtons || e.clientX < 0 || e.clientY < 0 || e.clientX >= win.innerWidth || e.clientY >= win.innerHeight) { this.cancel(); return; }
      this.move(e);
    });
    const release = (e) => {
      const s = this.session;
      if (!s) {
        const candidate = this.rightCandidate;
        if (!candidate || e.button !== 2 || (e.pointerId != null && e.pointerId !== candidate.pointerId)) return;
        this.rightCandidate = null;
        if (candidate.dragged) stop(e);
        return;
      }
      const button = s.mode === 'right' ? 2 : 0;
      if (e.button !== button || (e.pointerId != null && e.pointerId !== s.pointerId)) return;
      this.move(e);
      stop(e);
      if (!this.session) return;
      if (s.mode === 'right') this.finish();
      else this.releaseCapture(s);
    };
    listen(win, 'pointerup', release);
    listen(win, 'mouseup', release);
    listen(win, 'pointercancel', (e) => { if (e.pointerId === this.session?.pointerId) this.cancel(); });
    listen(host, 'lostpointercapture', (e) => {
      if (e.pointerId === this.session?.pointerId && this.session.captured) this.cancel();
    });
    for (const type of ['mouseout', 'pointerout']) listen(win, type, (e) => {
      if (!e.relatedTarget && this.session) this.cancel();
      if (!e.relatedTarget) this.rightCandidate = null;
    });
    // Leaving the window cancels an unfinished gesture, not a completed readout.
    for (const type of ['blur', 'pagehide']) listen(win, type, (e) => {
      // Capturing blur also sees toolbar buttons losing focus on the first chart click.
      if (e.type === 'blur' && e.target !== win) return;
      this.rightCandidate = null;
      if (this.session) this.cancel();
    });
    listen(doc, 'visibilitychange', () => {
      if (!doc.hidden) return;
      this.rightCandidate = null;
      if (this.session) this.cancel();
    });
    listen(win, 'keydown', (e) => {
      // Completed measurements use the app's normal Escape chain (dialogs first).
      if (e.key === 'Escape' && this.session) { stop(e); this.cancel(); }
      else if (!['Shift', 'Control', 'Alt', 'Meta'].includes(e.key) && this.session) this.cancel();
    });
  }

  move(e) {
    const s = this.session;
    if (!s) return false;
    if (this.layer.key !== s.key || this.layer.series !== s.series || !this.layer.measuring || !this.canStart()) { this.cancel(); return false; }
    const p = this.pointAt(e, true);
    if (!p) { this.cancel(); return false; }
    if (Math.hypot(e.clientX - s.startX, e.clientY - s.startY) >= 3) s.moved = true;
    this.layer.moveMeasurement(p.x, p.y);
    return true;
  }

  releaseCapture(s) {
    if (!s.captured) return;
    // The first click releases native capture; free mouse movement still updates the pending endpoint.
    s.captured = false;
    try { this.host.releasePointerCapture(s.pointerId); } catch { /* capture may already be gone */ }
  }

  finish() {
    const s = this.session;
    if (!s) return;
    this.session = null;
    this.host.classList.remove('shift-measuring');
    if (s.moved && this.layer.key === s.key && this.layer.series === s.series) this.layer.endMeasurement();
    else this.layer.clearMeasurement();
    this.releaseCapture(s);
  }

  cancel() {
    this.layer.clearMeasurement();
    this.finish();
  }

  destroy() {
    this.rightCandidate = null;
    this.suppressContextMenu = false;
    this.cancel();
    this.listeners.forEach((remove) => remove());
  }
}
