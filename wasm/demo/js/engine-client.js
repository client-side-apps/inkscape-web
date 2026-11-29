// Async RPC client + coalesced 60fps render scheduler for the Inkscape WASM Web Worker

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

  // Coalescing render queue: at most 1 render in flight; intermediate drag frames are collapsed
  scheduleRender(w, h, panX, panY, zoom, checkerboard, onFrame) {
    this.queuedRender = { w, h, panX, panY, zoom, checkerboard, onFrame };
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
        args: [job.w, job.h, job.panX, job.panY, job.zoom, job.checkerboard],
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
