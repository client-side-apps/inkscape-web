// Async RPC client + coalesced dirty-rect 60fps render scheduler for the Inkscape WASM Web Worker

export class InkscapeEngineClient {
  constructor() {
    this.worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    this.nextId = 1;
    this.pending = new Map();
    this.renderInFlight = false;
    this.queuedRender = null;
    this.ready = false;

    this.worker.onmessage = (ev) => {
      const { id, ok, result, error } = ev.data;
      const entry = this.pending.get(id);
      if (!entry) return;
      this.pending.delete(id);
      if (ok) entry.resolve(result);
      else entry.reject(new Error(error || 'WASM worker error'));
    };

    this.worker.onerror = (err) => {
      console.error('Inkscape WASM Worker fatal error:', err);
    };
  }

  _send(msg, transfer = []) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, ...msg }, transfer);
    });
  }

  async init() {
    const res = await this._send({ type: 'init' });
    this.ready = true;
    return res;
  }

  call(method, ...args) {
    return this._send({ type: 'call', method, args });
  }

  callTransfer(method, args, transfer) {
    return this._send({ type: 'call', method, args }, transfer);
  }

  snapshot(opts = {}) {
    return this._send({ type: 'snapshot', args: opts });
  }

  exportBinary(method, ...args) {
    return this._send({ type: 'binary', method, args });
  }

  // Coalescing render queue supporting full & dirty-rect partial viewport blits
  scheduleRender(w, h, panX, panY, zoom, checkerboard, onFrame, dirtyRect = null) {
    if (this.queuedRender && this.queuedRender.dirtyRect && dirtyRect) {
      // Union queued dirty rects so nothing is lost when collapsing drag frames
      const a = this.queuedRender.dirtyRect;
      const x0 = Math.min(a.x, dirtyRect.x);
      const y0 = Math.min(a.y, dirtyRect.y);
      const x1 = Math.max(a.x + a.w, dirtyRect.x + dirtyRect.w);
      const y1 = Math.max(a.y + a.h, dirtyRect.y + dirtyRect.h);
      dirtyRect = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    } else if (this.queuedRender && !this.queuedRender.dirtyRect) {
      dirtyRect = null; // Full render already queued
    }
    this.queuedRender = { w, h, panX, panY, zoom, checkerboard, onFrame, dirtyRect };
    if (!this.renderInFlight) this._pumpRender();
  }

  async _pumpRender() {
    if (!this.queuedRender) return;
    const job = this.queuedRender;
    this.queuedRender = null;
    this.renderInFlight = true;
    try {
      const frame = await this._send({
        type: 'render',
        args: [job.w, job.h, job.panX, job.panY, job.zoom, job.checkerboard, job.dirtyRect],
      });
      job.onFrame(frame);
    } catch (err) {
      console.error('Render error:', err);
    } finally {
      this.renderInFlight = false;
      if (this.queuedRender) this._pumpRender();
    }
  }
}
