// Storage-key hashing and address encoding, dependency-free.
//
// twox128 / twox64Concat (xxHash64) and blake2_128Concat (BLAKE2b) are the
// hashers the storage items read here are keyed with; ss58 renders accounts.
// BigInt keeps the 64-bit arithmetic readable: only a handful of keys are
// hashed per load, so speed does not matter.

const M64 = (1n << 64n) - 1n;

export const hex = (bytes) => "0x" + [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");

export function unhex(s) {
    const h = s.startsWith("0x") ? s.slice(2) : s;
    const out = new Uint8Array(h.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(h.substr(2 * i, 2), 16);
    return out;
}

const utf8 = (s) => new TextEncoder().encode(s);

// ---------------------------------------------------------------- xxHash64

const P1 = 11400714785074694791n;
const P2 = 14029467366897019727n;
const P3 = 1609587929392839161n;
const P4 = 9650029242287828579n;
const P5 = 2870177450012600261n;

const rotl = (x, r) => ((x << BigInt(r)) | (x >> BigInt(64 - r))) & M64;
const round = (acc, lane) => (rotl((acc + lane * P2) & M64, 31) * P1) & M64;

function u64le(d, i) {
    let v = 0n;
    for (let j = 7; j >= 0; j--) v = (v << 8n) | BigInt(d[i + j]);
    return v;
}

function u32le(d, i) {
    return BigInt(d[i] | (d[i + 1] << 8) | (d[i + 2] << 16)) + (BigInt(d[i + 3]) << 24n);
}

export function xxh64(data, seed) {
    seed = BigInt(seed);
    const n = data.length;
    let i = 0;
    let h;
    if (n >= 32) {
        const v = [(seed + P1 + P2) & M64, (seed + P2) & M64, seed, (seed - P1) & M64];
        while (i + 32 <= n) {
            for (let j = 0; j < 4; j++) v[j] = round(v[j], u64le(data, i + 8 * j));
            i += 32;
        }
        h = (rotl(v[0], 1) + rotl(v[1], 7) + rotl(v[2], 12) + rotl(v[3], 18)) & M64;
        for (const lane of v) h = ((h ^ round(0n, lane)) * P1 + P4) & M64;
    } else {
        h = (seed + P5) & M64;
    }
    h = (h + BigInt(n)) & M64;
    while (i + 8 <= n) {
        h = (rotl(h ^ round(0n, u64le(data, i)), 27) * P1 + P4) & M64;
        i += 8;
    }
    if (i + 4 <= n) {
        h = (rotl(h ^ ((u32le(data, i) * P1) & M64), 23) * P2 + P3) & M64;
        i += 4;
    }
    while (i < n) {
        h = (rotl(h ^ ((BigInt(data[i]) * P5) & M64), 11) * P1) & M64;
        i++;
    }
    h = ((h ^ (h >> 33n)) * P2) & M64;
    h = ((h ^ (h >> 29n)) * P3) & M64;
    return h ^ (h >> 32n);
}

function le64(v) {
    const out = new Uint8Array(8);
    for (let j = 0; j < 8; j++) out[j] = Number((v >> BigInt(8 * j)) & 0xffn);
    return out;
}

export const twox128 = (bytes) => new Uint8Array([...le64(xxh64(bytes, 0)), ...le64(xxh64(bytes, 1))]);
export const twox64Concat = (bytes) => new Uint8Array([...le64(xxh64(bytes, 0)), ...bytes]);

// ---------------------------------------------------------------- BLAKE2b

const IV = [
    0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n,
    0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n,
];
const SIGMA = [
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
    [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
    [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4],
    [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
    [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13],
    [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
    [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11],
    [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
    [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5],
    [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
];
const rotr = (x, r) => ((x >> BigInt(r)) | (x << BigInt(64 - r))) & M64;

export function blake2b(data, outLen = 32) {
    const h = IV.slice();
    h[0] ^= 0x01010000n ^ BigInt(outLen);
    const blocks = Math.max(1, Math.ceil(data.length / 128));
    for (let b = 0; b < blocks; b++) {
        const block = new Uint8Array(128);
        block.set(data.subarray(b * 128, b * 128 + 128));
        const m = Array.from({ length: 16 }, (_, i) => u64le(block, 8 * i));
        const last = b === blocks - 1;
        const t = BigInt(last ? data.length : (b + 1) * 128);
        const v = [...h, ...IV];
        v[12] ^= t & M64;
        if (last) v[14] ^= M64;
        const g = (a, bb, c, d, x, y) => {
            v[a] = (v[a] + v[bb] + x) & M64;
            v[d] = rotr(v[d] ^ v[a], 32);
            v[c] = (v[c] + v[d]) & M64;
            v[bb] = rotr(v[bb] ^ v[c], 24);
            v[a] = (v[a] + v[bb] + y) & M64;
            v[d] = rotr(v[d] ^ v[a], 16);
            v[c] = (v[c] + v[d]) & M64;
            v[bb] = rotr(v[bb] ^ v[c], 63);
        };
        for (let r = 0; r < 12; r++) {
            const s = SIGMA[r % 10];
            g(0, 4, 8, 12, m[s[0]], m[s[1]]);
            g(1, 5, 9, 13, m[s[2]], m[s[3]]);
            g(2, 6, 10, 14, m[s[4]], m[s[5]]);
            g(3, 7, 11, 15, m[s[6]], m[s[7]]);
            g(0, 5, 10, 15, m[s[8]], m[s[9]]);
            g(1, 6, 11, 12, m[s[10]], m[s[11]]);
            g(2, 7, 8, 13, m[s[12]], m[s[13]]);
            g(3, 4, 9, 14, m[s[14]], m[s[15]]);
        }
        for (let i = 0; i < 8; i++) h[i] ^= v[i] ^ v[i + 8];
    }
    return h.flatMap((w) => [...le64(w)]).slice(0, outLen).reduce((out, byte, i) => ((out[i] = byte), out), new Uint8Array(outLen));
}

export const blake2_128Concat = (bytes) => new Uint8Array([...blake2b(bytes, 16), ...bytes]);

// ---------------------------------------------------------------- storage keys

/** `twox128(pallet) ++ twox128(item)`, as hex. */
export const storagePrefix = (pallet, item) => hex(new Uint8Array([...twox128(utf8(pallet)), ...twox128(utf8(item))]));

/** A map entry's key: the prefix plus the hashed key. */
export const mapKey = (pallet, item, hasher, key) => storagePrefix(pallet, item) + hex(hasher(key)).slice(2);

// ---------------------------------------------------------------- SS58

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export function ss58(account, format) {
    const head = format < 64 ? [format] : [((format & 0xfc) >> 2) | 0x40, (format >> 8) | ((format & 0x03) << 6)];
    const payload = new Uint8Array([...head, ...account]);
    const check = blake2b(new Uint8Array([...utf8("SS58PRE"), ...payload]), 64).slice(0, 2);
    const full = new Uint8Array([...payload, ...check]);
    let n = BigInt(hex(full));
    let out = "";
    while (n > 0n) {
        out = B58[Number(n % 58n)] + out;
        n /= 58n;
    }
    for (const byte of full) {
        if (byte !== 0) break;
        out = "1" + out;
    }
    return out;
}
