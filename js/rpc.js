// JSON-RPC over one WebSocket per chain, with endpoint failover.
//
// Requests are pipelined (at most MAX_IN_FLIGHT outstanding) because a load
// issues a few thousand small reads. A dropped socket fails what is in flight;
// each request retries on the next endpoint.

const MAX_IN_FLIGHT = 24;
const REQUEST_TIMEOUT_MS = 30_000;
const CONNECT_TIMEOUT_MS = 8_000;
const RETRIES = 3;

export class Rpc {
    constructor(label, endpoints) {
        this.label = label;
        this.endpoints = endpoints;
        this.index = 0;
        this.nextId = 1;
        this.pending = new Map();
        this.queue = [];
        this.subscriptions = new Map();
        this.socket = null;
        this.connecting = null;
        this.listeners = new Set();
    }

    get endpoint() {
        return this.endpoints[this.index % this.endpoints.length];
    }

    connect() {
        if (this.socket?.readyState === WebSocket.OPEN) return Promise.resolve();
        this.connecting ??= new Promise((resolve, reject) => {
            const url = this.endpoint;
            const ws = new WebSocket(url);
            const timer = setTimeout(() => {
                ws.close();
                reject(new Error(`${this.label}: ${url} did not connect`));
            }, CONNECT_TIMEOUT_MS);
            ws.onopen = () => {
                clearTimeout(timer);
                this.socket = ws;
                resolve();
                this.pump();
                this.resubscribe();
            };
            ws.onmessage = (event) => this.onMessage(JSON.parse(event.data));
            ws.onclose = ws.onerror = () => {
                clearTimeout(timer);
                if (this.socket === ws) this.drop(new Error(`${this.label}: ${url} closed`));
                reject(new Error(`${this.label}: ${url} unreachable`));
            };
        }).finally(() => {
            this.connecting = null;
        });
        return this.connecting;
    }

    /** The socket died: fail what is in flight and move to the next endpoint. */
    drop(error) {
        this.socket = null;
        this.index++;
        for (const { reject, timer } of this.pending.values()) {
            clearTimeout(timer);
            reject(error);
        }
        this.pending.clear();
        this.listeners.forEach((fn) => fn({ type: "endpoint", endpoint: this.endpoint }));
    }

    onMessage(msg) {
        if (msg.method && msg.params?.subscription) {
            this.subscriptions.get(msg.params.subscription)?.callback(msg.params.result);
            return;
        }
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        msg.error ? p.reject(new Error(`${this.label} ${p.method}: ${msg.error.message}`)) : p.resolve(msg.result);
        this.pump();
    }

    pump() {
        while (this.socket?.readyState === WebSocket.OPEN && this.pending.size < MAX_IN_FLIGHT && this.queue.length) {
            const job = this.queue.shift();
            const id = this.nextId++;
            const timer = setTimeout(() => {
                this.pending.delete(id);
                job.reject(new Error(`${this.label} ${job.method}: timed out`));
                this.pump();
            }, REQUEST_TIMEOUT_MS);
            this.pending.set(id, { ...job, timer });
            this.socket.send(JSON.stringify({ jsonrpc: "2.0", id, method: job.method, params: job.params }));
        }
    }

    send(method, params) {
        return new Promise((resolve, reject) => {
            this.queue.push({ method, params, resolve, reject });
            this.connect().then(() => this.pump(), (error) => {
                this.index++;
                const i = this.queue.findIndex((j) => j.resolve === resolve);
                if (i >= 0) this.queue.splice(i, 1);
                reject(error);
            });
        });
    }

    async request(method, ...params) {
        let last;
        for (let attempt = 0; attempt <= RETRIES; attempt++) {
            try {
                return await this.send(method, params);
            } catch (error) {
                last = error;
                // Only transport failures are worth retrying; an RPC error would repeat.
                if (!/closed|unreachable|timed out|did not connect/.test(error.message)) break;
                await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
            }
        }
        throw last;
    }

    /** Subscribes, and re-subscribes after a reconnect. */
    async subscribe(method, unsubscribe, callback) {
        const entry = { method, unsubscribe, callback, id: null };
        entry.id = await this.request(method);
        this.subscriptions.set(entry.id, entry);
    }

    resubscribe() {
        const entries = [...this.subscriptions.values()];
        this.subscriptions.clear();
        for (const entry of entries) {
            this.send(entry.method, []).then((id) => {
                entry.id = id;
                this.subscriptions.set(id, entry);
            }, () => {});
        }
    }

    close() {
        this.subscriptions.clear();
        this.queue.length = 0;
        const ws = this.socket;
        this.socket = null;
        ws?.close();
    }
}
