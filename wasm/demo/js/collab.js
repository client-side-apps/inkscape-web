// Track 4: Real-Time Multiplayer Collaboration (Pure JS)
// - Zero-server BroadcastChannel room sync (instant multi-tab & multi-window live sync + remote cursors)
// - Peer-to-Peer WebRTC DataChannel (serverless Offer/Answer SDP exchange for cross-device collaboration)

const PEER_COLORS = ['#f43f5e', '#38bdf8', '#22c55e', '#facc15', '#a855f7', '#fb923c'];

export class CollabManager {
  constructor({ onRemoteSvg, onPeersChanged, onStatus }) {
    this.peerId = 'u-' + Math.random().toString(36).slice(2, 8);
    this.peerName = 'Designer ' + this.peerId.slice(-3).toUpperCase();
    this.peerColor = PEER_COLORS[Math.floor(Math.random() * PEER_COLORS.length)];
    this.roomId = null;
    this.bc = null;
    this.pc = null;
    this.dc = null;
    this.peers = new Map(); // peerId -> { name, color, x, y, ts }
    this.onRemoteSvg = onRemoteSvg;
    this.onPeersChanged = onPeersChanged;
    this.onStatus = onStatus;
    this._lastCursorSent = 0;
    this._applyingRemote = false;

    setInterval(() => {
      const now = Date.now();
      let changed = false;
      for (const [pid, info] of this.peers.entries()) {
        if (now - info.ts > 15000) { this.peers.delete(pid); changed = true; }
      }
      if (changed) this.onPeersChanged?.(this.getPeers());
    }, 4000);
  }

  get isConnected() {
    return Boolean(this.bc || (this.dc && this.dc.readyState === 'open'));
  }

  getPeers() {
    return Array.from(this.peers.entries()).map(([id, info]) => ({ id, ...info }));
  }

  joinRoom(roomId, displayName) {
    this.leaveRoom();
    this.roomId = (roomId || 'studio-1').trim();
    if (displayName && displayName.trim()) this.peerName = displayName.trim();

    if ('BroadcastChannel' in window) {
      this.bc = new BroadcastChannel(`inkscape-web-collab-${this.roomId}`);
      this.bc.onmessage = (ev) => this._handleMessage(ev.data);
      this._broadcast({ type: 'hello', peerId: this.peerId, name: this.peerName, color: this.peerColor });
      this.onStatus?.(`Joined live room "${this.roomId}" as ${this.peerName} (open a second tab to see instant sync!).`);
    } else {
      this.onStatus?.('BroadcastChannel unavailable; use WebRTC P2P below.');
    }
    this.onPeersChanged?.(this.getPeers());
  }

  leaveRoom() {
    if (this.bc) {
      this._broadcast({ type: 'bye', peerId: this.peerId });
      this.bc.close();
      this.bc = null;
    }
    if (this.dc) { try { this.dc.close(); } catch {} this.dc = null; }
    if (this.pc) { try { this.pc.close(); } catch {} this.pc = null; }
    this.roomId = null;
    this.peers.clear();
    this.onPeersChanged?.([]);
    this.onStatus?.('Disconnected from collaboration room.');
  }

  _broadcast(msg) {
    if (this.bc) {
      try { this.bc.postMessage(msg); } catch {}
    }
    if (this.dc && this.dc.readyState === 'open') {
      try { this.dc.send(JSON.stringify(msg)); } catch {}
    }
  }

  broadcastSvg(svgText, label = 'Edit') {
    if (!this.isConnected || this._applyingRemote) return;
    this._broadcast({
      type: 'svg-sync',
      peerId: this.peerId,
      name: this.peerName,
      color: this.peerColor,
      svg: svgText,
      label,
      ts: Date.now(),
    });
  }

  broadcastCursor(docX, docY) {
    if (!this.isConnected) return;
    const now = performance.now();
    if (now - this._lastCursorSent < 40) return;
    this._lastCursorSent = now;
    this._broadcast({
      type: 'cursor',
      peerId: this.peerId,
      name: this.peerName,
      color: this.peerColor,
      x: docX,
      y: docY,
    });
  }

  async _handleMessage(msg) {
    if (!msg || msg.peerId === this.peerId) return;
    if (msg.type === 'hello') {
      this.peers.set(msg.peerId, { name: msg.name, color: msg.color, x: null, y: null, ts: Date.now() });
      this._broadcast({ type: 'welcome', peerId: this.peerId, name: this.peerName, color: this.peerColor });
      this.onPeersChanged?.(this.getPeers());
      this.onStatus?.(`${msg.name} joined room "${this.roomId}".`);
    } else if (msg.type === 'welcome') {
      this.peers.set(msg.peerId, { name: msg.name, color: msg.color, x: null, y: null, ts: Date.now() });
      this.onPeersChanged?.(this.getPeers());
    } else if (msg.type === 'bye') {
      this.peers.delete(msg.peerId);
      this.onPeersChanged?.(this.getPeers());
    } else if (msg.type === 'cursor') {
      this.peers.set(msg.peerId, { name: msg.name, color: msg.color, x: msg.x, y: msg.y, ts: Date.now() });
      this.onPeersChanged?.(this.getPeers());
    } else if (msg.type === 'svg-sync' && msg.svg) {
      this.peers.set(msg.peerId, {
        ...(this.peers.get(msg.peerId) || {}),
        name: msg.name,
        color: msg.color,
        ts: Date.now(),
      });
      this._applyingRemote = true;
      try {
        await this.onRemoteSvg?.(msg.svg, msg.name, msg.label);
      } finally {
        this._applyingRemote = false;
      }
      this.onPeersChanged?.(this.getPeers());
    }
  }

  // Serverless WebRTC P2P DataChannel Offer / Answer Handshake
  async createWebRtcOffer() {
    this.pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
    this.dc = this.pc.createDataChannel('inkscape-sync');
    this._wireDataChannel(this.dc);
    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    await this._waitIceComplete(this.pc);
    return btoa(JSON.stringify(this.pc.localDescription));
  }

  async acceptWebRtcOffer(offerCode) {
    const offer = JSON.parse(atob(offerCode.trim()));
    this.pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
    this.pc.ondatachannel = (ev) => {
      this.dc = ev.channel;
      this._wireDataChannel(this.dc);
    };
    await this.pc.setRemoteDescription(offer);
    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);
    await this._waitIceComplete(this.pc);
    return btoa(JSON.stringify(this.pc.localDescription));
  }

  async acceptWebRtcAnswer(answerCode) {
    if (!this.pc) throw new Error('Create an Offer first');
    const answer = JSON.parse(atob(answerCode.trim()));
    await this.pc.setRemoteDescription(answer);
  }

  _wireDataChannel(dc) {
    dc.onopen = () => {
      this.onStatus?.('WebRTC P2P collaboration channel connected!');
      this._broadcast({ type: 'hello', peerId: this.peerId, name: this.peerName, color: this.peerColor });
    };
    dc.onmessage = (ev) => {
      try { this._handleMessage(JSON.parse(ev.data)); } catch {}
    };
    dc.onclose = () => this.onStatus?.('WebRTC peer disconnected.');
  }

  _waitIceComplete(pc) {
    return new Promise((resolve) => {
      if (pc.iceGatheringState === 'complete') return resolve();
      const timer = setTimeout(resolve, 2500);
      pc.onicegatheringstatechange = () => {
        if (pc.iceGatheringState === 'complete') { clearTimeout(timer); resolve(); }
      };
    });
  }
}
