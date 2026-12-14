// What this page reads from one chain: blocks by time, and storage at a block.
//
// Finalized history never changes, so everything read at a past block is
// cached in localStorage under the chain's genesis hash: a reload only reads
// what is new since the last visit.

import { Rpc } from "./rpc.js";
import { blake2_128Concat, mapKey, storagePrefix, unhex } from "./hash.js";
import { u32, u64 } from "./scale.js";

const TIMESTAMP_NOW = storagePrefix("Timestamp", "Now");
const KEY_PAGE = 1000;
const CACHE_VERSION = "v1";

class Cache {
    constructor(scope) {
        this.scope = `identity-status:${CACHE_VERSION}:${scope}:`;
    }

    get(key) {
        if (typeof localStorage === "undefined") return undefined;
        try {
            const raw = localStorage.getItem(this.scope + key);
            return raw === null ? undefined : JSON.parse(raw);
        } catch {
            return undefined;
        }
    }

    set(key, value) {
        if (typeof localStorage === "undefined") return;
        try {
            localStorage.setItem(this.scope + key, JSON.stringify(value));
        } catch {
            // Full: drop this page's entries and carry on uncached.
            Object.keys(localStorage)
                .filter((k) => k.startsWith("identity-status:"))
                .forEach((k) => localStorage.removeItem(k));
        }
    }
}

export class Chain {
    constructor(label, endpoints) {
        this.label = label;
        this.rpc = new Rpc(label, endpoints);
        this.hashes = new Map();
        this.times = new Map();
    }

    async init() {
        const [genesis, props, version] = await Promise.all([
            this.rpc.request("chain_getBlockHash", 0),
            this.rpc.request("system_properties"),
            this.rpc.request("state_getRuntimeVersion"),
        ]);
        this.genesis = genesis;
        this.cache = new Cache(genesis.slice(0, 18));
        this.decimals = [].concat(props.tokenDecimals ?? 10)[0];
        this.symbol = [].concat(props.tokenSymbol ?? "UNIT")[0];
        this.ss58 = props.ss58Format ?? 42;
        this.runtime = `${version.specName} v${version.specVersion}`;
        return this;
    }

    async finalized() {
        const hash = await this.rpc.request("chain_getFinalizedHead");
        const header = await this.rpc.request("chain_getHeader", hash);
        const number = parseInt(header.number, 16);
        this.hashes.set(number, hash);
        return { number, hash, time: await this.timestamp(number) };
    }

    async blockHash(n) {
        if (!this.hashes.has(n)) {
            const cached = this.cache.get(`h${n}`);
            this.hashes.set(n, cached ?? this.rpc.request("chain_getBlockHash", n).then((h) => {
                this.cache.set(`h${n}`, h);
                return h;
            }));
        }
        return this.hashes.get(n);
    }

    async timestamp(n) {
        if (!this.times.has(n)) {
            const cached = this.cache.get(`t${n}`);
            this.times.set(n, cached ?? (async () => {
                const raw = await this.rpc.request("state_getStorage", TIMESTAMP_NOW, await this.blockHash(n));
                const t = raw ? u64(unhex(raw)) : 0;
                this.cache.set(`t${n}`, t);
                return t;
            })());
        }
        return this.times.get(n);
    }

    /** The average block time (ms) over the 1000 blocks below `head`. */
    async blockMs(head) {
        this.blockTime ??= (async () => {
            const back = Math.min(1000, head);
            const [a, b] = await Promise.all([this.timestamp(head - back), this.timestamp(head)]);
            return Math.max(500, (b - a) / back || 6000);
        })();
        return this.blockTime;
    }

    /** The first block at or after `t` (ms), searching below `hi`. */
    async blockAt(t, hi) {
        const key = `b${t}`;
        const cached = this.cache.get(key);
        if (cached !== undefined) return cached;
        if ((await this.timestamp(hi)) < t) return hi;
        // Step back past t: the estimate from the measured block time, widened until it lands.
        const blockMs = await this.blockMs(hi);
        let lo = hi;
        let slack = 16;
        while (lo > 0 && (await this.timestamp(lo)) >= t) {
            const behind = Math.ceil(((await this.timestamp(lo)) - t) / blockMs);
            lo = Math.max(0, lo - behind - slack);
            slack *= 4;
        }
        let round = 0;
        while (hi - lo > 1) {
            const [tLo, tHi] = await Promise.all([this.timestamp(lo), this.timestamp(hi)]);
            let mid;
            if (round++ % 3 === 2 || tHi === tLo) mid = Math.floor((lo + hi) / 2);
            else mid = Math.min(Math.max(lo + Math.floor(((t - tLo) * (hi - lo)) / (tHi - tLo)), lo + 1), hi - 1);
            if ((await this.timestamp(mid)) >= t) hi = mid;
            else lo = mid;
        }
        this.cache.set(key, hi);
        return hi;
    }

    /** Several storage values at block `n` in one call: `{ key: Uint8Array | null }`. */
    async read(keys, n, { cache = true } = {}) {
        const out = {};
        const missing = [];
        for (const k of keys) {
            const c = cache ? this.cache.get(`s${n}:${k}`) : undefined;
            if (c === undefined) missing.push(k);
            else out[k] = c === null ? null : unhex(c);
        }
        if (missing.length) {
            const at = await this.blockHash(n);
            const [set] = await this.rpc.request("state_queryStorageAt", missing, at);
            const got = new Map(set?.changes ?? []);
            for (const k of missing) {
                const v = got.get(k) ?? null;
                if (cache) this.cache.set(`s${n}:${k}`, v);
                out[k] = v === null ? null : unhex(v);
            }
        }
        return out;
    }

    /** Every key under `prefix` at block hash `at`. */
    async keys(prefix, at) {
        const out = [];
        let start = null;
        for (;;) {
            const page = await this.rpc.request("state_getKeysPaged", prefix, KEY_PAGE, start, at);
            out.push(...page);
            if (page.length < KEY_PAGE) return out;
            start = page[page.length - 1];
        }
    }

    /** `{ hexAccount: u32 }` for a map keyed by a concat hasher over `AccountId32`, holding a u32. */
    async accountU32Map(pallet, item, at) {
        const keys = await this.keys(storagePrefix(pallet, item), at);
        if (!keys.length) return {};
        const [set] = await this.rpc.request("state_queryStorageAt", keys, at);
        return Object.fromEntries((set?.changes ?? []).filter(([, v]) => v).map(([k, v]) => ["0x" + k.slice(-64), u32(unhex(v))]));
    }

    /** How many keys sit under `prefix` at block `n` (cached for past blocks). */
    async countKeys(prefix, n, { cache = true } = {}) {
        const key = `c${n}:${prefix}`;
        const cached = cache ? this.cache.get(key) : undefined;
        if (cached !== undefined) return cached;
        const count = (await this.keys(prefix, await this.blockHash(n))).length;
        if (cache) this.cache.set(key, count);
        return count;
    }

    close() {
        this.rpc.close();
    }
}

export const allowanceKey = (pallet, account) => mapKey(pallet, "AttestationAllowance", blake2_128Concat, unhex(account));
