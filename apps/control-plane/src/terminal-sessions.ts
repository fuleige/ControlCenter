import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { WebSocket } from 'ws';
import { isRecord, TERMINAL_FRAME_BYTES, TERMINAL_WINDOW_BYTES, type TerminalSessionCommand, type TerminalSessionEvent,
  type TerminalSessionInfo, type TerminalSessionView } from '@controller-center/protocol';

interface Options {
  authorize(request: FastifyRequest): { id: string } | null;
  requireSocket(request: FastifyRequest): void;
  requireNode(nodeId: string): void;
  supported(nodeId: string): boolean;
  send(nodeId: string, command: TerminalSessionCommand): boolean;
  conversation(id: string): { nodeId: string; workspaceId: string; title: string } | null;
  legacyCount(nodeId: string): number;
  failure(message: string, status?: number): Error;
  limit: number;
}
interface Opening {
  nodeId: string; conversationId: string | null; workspaceId: string | null;
  result: Promise<TerminalSessionInfo>; resolve(info: TerminalSessionInfo): void; reject(error: Error): void; timer: NodeJS.Timeout;
}
interface Peer {
  nodeId: string; id: string; key: string; socket: WebSocket; request: FastifyRequest; loginId: string;
  attachmentId: string | null; ready: boolean; pending: number; inputWindow: number; inputBytes: number; lastPong: number;
}
type Route = { Params: { nodeId: string } };
type SessionRoute = { Params: { nodeId: string; id: string } };
const path = '/api/node-tools/nodes/:nodeId/terminal-sessions';
const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id);
const sessionKey = (nodeId: string, id: string) => `${nodeId}/${id}`;
function dimensions(cols: unknown, rows: unknown): { cols: number; rows: number } | null {
  return typeof cols === 'number' && typeof rows === 'number' && [cols, rows].every((n) => Number.isInteger(n) && n >= 2 && n <= 500) ? { cols, rows } : null;
}
function send(peer: Peer, event: unknown): boolean {
  if (peer.socket.readyState !== peer.socket.OPEN || peer.socket.bufferedAmount > TERMINAL_WINDOW_BYTES * 2) return false;
  peer.socket.send(JSON.stringify(event));
  return true;
}

/** The Agent owns shell lifetime. This directory and its browser connections can be rebuilt. */
export class TerminalSessions {
  private readonly nodes = new Map<string, Map<string, TerminalSessionInfo>>();
  private readonly ready = new Set<string>();
  private readonly peers = new Set<Peer>();
  private readonly owners = new Map<string, Peer>();
  private readonly opening = new Map<string, Opening>();

  constructor(app: FastifyInstance, private readonly options: Options) {
    app.get<Route>(path, async (request, reply) => {
      this.authorize(request);
      reply.header('Cache-Control', 'private, no-store');
      const { nodeId } = request.params;
      return { sessions: Array.from(this.nodes.get(nodeId)?.values() ?? [], (info) => this.view(nodeId, info)).sort((a, b) => b.createdAt - a.createdAt) };
    });
    app.post<Route>(path, async (request, reply) => {
      this.authorize(request);
      reply.header('Cache-Control', 'private, no-store');
      return { session: this.view(request.params.nodeId, await this.open(request.params.nodeId, request.body)) };
    });
    app.get<SessionRoute>(`${path}/:id/connect`, {
      websocket: true, preValidation: async (request) => this.options.requireSocket(request),
    }, (socket, request) => this.connect(socket, request));
  }

  connected(nodeId: string): void {
    if (this.options.supported(nodeId)) {
      if (!this.nodes.has(nodeId)) this.nodes.set(nodeId, new Map());
      this.options.send(nodeId, { action: 'terminal.session.list' });
    }
    else this.nodes.delete(nodeId);
  }

  disconnected(nodeId: string): void {
    this.ready.delete(nodeId);
    for (const peer of this.peers) if (peer.nodeId === nodeId) this.closePeer(peer, 1012, '节点连接已断开');
    for (const [key, opening] of this.opening) if (opening.nodeId === nodeId) this.reject(key, this.options.failure('节点当前离线', 409));
  }

  count(nodeId: string): number { return this.ready.has(nodeId) ? this.nodes.get(nodeId)?.size ?? 0 : 0; }

  tick(): void {
    const now = Date.now();
    for (const nodeId of this.nodes.keys()) if (this.options.supported(nodeId)) this.options.send(nodeId, { action: 'terminal.session.list' });
    for (const peer of this.peers) {
      if (this.options.authorize(peer.request)?.id !== peer.loginId) this.closePeer(peer, 1008, '登录状态已失效');
      else if (now - peer.lastPong >= 60_000) this.closePeer(peer, 1012, '终端页面连接中断');
      else if (peer.socket.readyState === peer.socket.OPEN) peer.socket.ping();
    }
  }

  revoke(loginId: string): void {
    for (const peer of this.peers) if (peer.loginId === loginId) this.closePeer(peer, 1008, '登录已退出');
  }

  shutdown(): void {
    for (const peer of this.peers) this.closePeer(peer, 1012, '控制中心正在关闭');
    for (const key of this.opening.keys()) this.reject(key, this.options.failure('控制中心正在关闭', 503));
  }

  handle(nodeId: string, event: TerminalSessionEvent): void {
    if (event.action === 'terminal.session.list') {
      if (!Array.isArray(event.sessions)) return;
      const entries = new Map(event.sessions.filter((info) => info && validId(info.id)).map((info) => [info.id, info]));
      for (const id of this.nodes.get(nodeId)?.keys() ?? []) if (!entries.has(id)) this.end(nodeId, id, 'Shell 已退出');
      this.nodes.set(nodeId, entries);
      this.ready.add(nodeId);
      for (const info of entries.values()) this.resolve(nodeId, info);
      return;
    }
    if (event.action === 'terminal.session.opened') {
      if (!event.session || !validId(event.session.id)) return;
      this.nodes.get(nodeId)?.set(event.session.id, event.session);
      this.resolve(nodeId, event.session);
      return;
    }
    if (!validId(event.id)) return;
    const key = sessionKey(nodeId, event.id);
    if (event.action === 'terminal.session.exit') { this.end(nodeId, event.id, event.reason); return; }
    if (event.action === 'terminal.session.error' && !event.attachmentId) {
      this.reject(key, this.options.failure(event.error, 409));
      return;
    }
    const peer = this.owners.get(key);
    if (!peer?.attachmentId || event.attachmentId !== peer.attachmentId) return;
    if (event.action === 'terminal.session.error') {
      send(peer, { action: 'terminal.session.unavailable', message: event.error });
      this.closePeer(peer, 1012, '节点未能接入终端');
      return;
    }
    if (event.action === 'terminal.session.screen') peer.ready = false;
    if (event.action === 'terminal.session.attached') peer.ready = true;
    if (event.action === 'terminal.session.output') {
      if (typeof event.data !== 'string' || Buffer.byteLength(event.data) !== event.bytes || event.bytes > TERMINAL_FRAME_BYTES || event.bytes <= 0
        || peer.pending + event.bytes > TERMINAL_WINDOW_BYTES) { this.closePeer(peer, 1012, '终端输出格式无效'); return; }
      peer.pending += event.bytes;
    }
    if (!send(peer, event)) this.closePeer(peer, 1012, '终端页面暂时无法接收输出');
  }

  private authorize(request: FastifyRequest): { id: string } {
    const login = this.options.authorize(request);
    if (!login) throw this.options.failure('登录状态已失效', 401);
    return login;
  }

  private view(nodeId: string, info: TerminalSessionInfo): TerminalSessionView {
    const conversation = info.conversationId ? this.options.conversation(info.conversationId) : null;
    return { ...info, conversationTitle: conversation?.nodeId === nodeId ? conversation.title : null,
      status: !this.ready.has(nodeId) ? 'offline' : this.owners.has(sessionKey(nodeId, info.id)) ? 'attached' : 'detached' };
  }

  private open(nodeId: string, body: unknown): Promise<TerminalSessionInfo> {
    this.options.requireNode(nodeId);
    const entries = this.nodes.get(nodeId);
    if (!entries || !this.ready.has(nodeId)) throw this.options.failure('正在读取节点终端，请稍后重试', 409);
    if (!isRecord(body) || !validId(body.id)) throw this.options.failure('终端 ID 无效');
    const size = dimensions(body.cols, body.rows);
    if (!size) throw this.options.failure('终端尺寸无效');
    const conversationId = typeof body.conversationId === 'string' && body.conversationId ? body.conversationId : null;
    let workspaceId = typeof body.workspaceId === 'string' && body.workspaceId ? body.workspaceId : null;
    if (conversationId) {
      const conversation = this.options.conversation(conversationId);
      if (!conversation || conversation.nodeId !== nodeId) throw this.options.failure('对话不属于当前节点或已被删除', 404);
      workspaceId = conversation.workspaceId;
      const active = Array.from(entries.values()).find((info) => info.conversationId === conversationId);
      if (active) return Promise.resolve(active);
      for (const opening of this.opening.values()) if (opening.nodeId === nodeId && opening.conversationId === conversationId) return opening.result;
    }
    if (workspaceId && (workspaceId.length > 256 || /[\u0000-\u001f]/u.test(workspaceId))) throw this.options.failure('工作空间 ID 无效');
    const { id } = body;
    const existing = entries.get(id);
    const key = sessionKey(nodeId, id);
    const pending = this.opening.get(key);
    if (existing || pending) {
      const info = (existing ?? pending)!;
      if (info.conversationId !== conversationId || info.workspaceId !== workspaceId) throw this.options.failure('终端 ID 已被使用', 409);
      return existing ? Promise.resolve(existing) : pending!.result;
    }
    const openingCount = Array.from(this.opening.values()).filter((item) => item.nodeId === nodeId).length;
    if (entries.size + openingCount + this.options.legacyCount(nodeId) >= this.options.limit) throw this.options.failure(`节点最多同时打开 ${this.options.limit} 个终端，请先结束不再使用的终端`, 409);
    let settle!: Pick<Opening, 'resolve' | 'reject'>;
    const result = new Promise<TerminalSessionInfo>((resolve, reject) => { settle = { resolve, reject }; });
    const timer = setTimeout(() => this.reject(key, this.options.failure('节点终端启动超时', 504)), 10_000);
    this.opening.set(key, { nodeId, result, ...settle, timer, conversationId, workspaceId });
    if (!this.options.send(nodeId, { action: 'terminal.session.open', id, ...size, conversationId, workspaceId })) this.reject(key, this.options.failure('节点当前离线', 409));
    return result;
  }

  private resolve(nodeId: string, info: TerminalSessionInfo): void {
    const key = sessionKey(nodeId, info.id);
    const opening = this.opening.get(key);
    if (opening) { clearTimeout(opening.timer); this.opening.delete(key); opening.resolve(info); }
  }

  private reject(key: string, error: Error): void {
    const opening = this.opening.get(key);
    if (opening) { clearTimeout(opening.timer); this.opening.delete(key); opening.reject(error); }
  }

  private connect(socket: WebSocket, request: FastifyRequest<SessionRoute>): void {
    const { nodeId, id } = request.params;
    const info = this.nodes.get(nodeId)?.get(id);
    if (!this.ready.has(nodeId) || this.peers.size >= 128) { socket.close(1013, '终端暂时无法接入'); return; }
    if (!info) { socket.send(JSON.stringify({ action: 'terminal.session.exit', id, reason: 'Shell 已退出或不存在' })); socket.close(1000); return; }
    const peer: Peer = { nodeId, id, key: sessionKey(nodeId, id), socket, request, loginId: this.authorize(request).id,
      attachmentId: null, ready: false, pending: 0, inputWindow: Date.now(), inputBytes: 0, lastPong: Date.now() };
    this.peers.add(peer);
    socket.on('pong', () => { peer.lastPong = Date.now(); });
    socket.on('message', (raw) => {
      try {
        if (this.options.authorize(request)?.id !== peer.loginId) { this.closePeer(peer, 1008, '登录状态已失效'); return; }
        const message = raw.toString();
        if (Buffer.byteLength(message) > 128 * 1024) throw new Error('终端消息过长');
        const value: unknown = JSON.parse(message);
        if (!isRecord(value)) throw new Error('终端消息无效');
        this.receive(peer, value);
      } catch { this.closePeer(peer, 1008, '终端消息无效'); }
    });
    socket.on('close', () => this.drop(peer));
    socket.on('error', () => this.closePeer(peer, 1012, '终端连接错误'));
    send(peer, { action: 'terminal.session.connected', session: info });
  }

  private receive(peer: Peer, value: Record<string, unknown>): void {
    if (!this.peers.has(peer)) return;
    const { nodeId, id } = peer;
    if (value.action === 'attach') {
      const owner = this.owners.get(peer.key);
      if (owner === peer) return;
      if (owner && value.takeover !== true) { send(peer, { action: 'terminal.session.busy' }); return; }
      if (owner) { this.release(owner); send(owner, { action: 'terminal.session.busy' }); }
      const attachmentId = randomUUID();
      peer.attachmentId = attachmentId;
      this.owners.set(peer.key, peer);
      if (!this.options.send(nodeId, { action: 'terminal.session.attach', id, attachmentId })) this.closePeer(peer, 1012, '节点连接已断开');
      return;
    }
    const attachmentId = peer.attachmentId;
    if (!attachmentId || this.owners.get(peer.key) !== peer || value.attachmentId !== attachmentId) return;
    if (value.action === 'ack' && typeof value.bytes === 'number' && Number.isSafeInteger(value.bytes) && value.bytes > 0 && value.bytes <= peer.pending) {
      peer.pending -= value.bytes;
      this.forward(peer, { action: 'terminal.session.ack', id, attachmentId, bytes: value.bytes });
    } else if (peer.ready && value.action === 'input' && typeof value.data === 'string' && Buffer.byteLength(value.data) <= TERMINAL_FRAME_BYTES) {
      const now = Date.now();
      if (now - peer.inputWindow >= 1_000) { peer.inputBytes = 0; peer.inputWindow = now; }
      peer.inputBytes += Buffer.byteLength(value.data);
      if (peer.inputBytes > TERMINAL_WINDOW_BYTES) this.closePeer(peer, 1008, '终端输入过于频繁，请分段粘贴');
      else this.forward(peer, { action: 'terminal.session.input', id, attachmentId, data: value.data });
    } else if (peer.ready && value.action === 'resize') {
      const size = dimensions(value.cols, value.rows);
      if (size) this.forward(peer, { action: 'terminal.session.resize', id, attachmentId, ...size });
    } else if (peer.ready && value.action === 'close') {
      this.forward(peer, { action: 'terminal.session.close', id });
    }
  }

  private forward(peer: Peer, command: TerminalSessionCommand): void {
    if (!this.options.send(peer.nodeId, command)) this.closePeer(peer, 1012, '节点连接已断开');
  }

  private end(nodeId: string, id: string, reason: string): void {
    this.nodes.get(nodeId)?.delete(id);
    this.reject(sessionKey(nodeId, id), this.options.failure(reason, 410));
    for (const peer of this.peers) if (peer.nodeId === nodeId && peer.id === id) {
      send(peer, { action: 'terminal.session.exit', id, reason });
      this.closePeer(peer, 1000, '终端已结束');
    }
  }

  private release(peer: Peer): void {
    if (peer.attachmentId && this.owners.get(peer.key) === peer) {
      this.owners.delete(peer.key);
      this.options.send(peer.nodeId, { action: 'terminal.session.detach', id: peer.id, attachmentId: peer.attachmentId });
    }
    peer.attachmentId = null; peer.pending = 0; peer.ready = false;
  }

  private drop(peer: Peer): void { if (this.peers.delete(peer)) this.release(peer); }

  private closePeer(peer: Peer, code: number, reason: string): void {
    this.drop(peer);
    peer.socket.close(code, reason);
    const timer = setTimeout(() => { if (peer.socket.readyState !== peer.socket.CLOSED) peer.socket.terminate(); }, 2_000);
    timer.unref();
  }
}
