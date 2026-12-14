// The few SCALE shapes this page decodes, by hand: every item read has a
// fixed, well-known layout, so no metadata decoder is needed.

const le = (bytes, start, len) => {
    let v = 0n;
    for (let i = start + len - 1; i >= start; i--) v = (v << 8n) | BigInt(bytes[i] ?? 0);
    return v;
};

export const u32 = (bytes, at = 0) => Number(le(bytes, at, 4));
export const u64 = (bytes, at = 0) => Number(le(bytes, at, 8));
export const u128 = (bytes, at = 0) => le(bytes, at, 16);

/** A compact integer at `at`: `[value, bytes consumed]`. */
export function compact(bytes, at) {
    const mode = bytes[at] & 3;
    if (mode === 0) return [bytes[at] >> 2, 1];
    if (mode === 1) return [(bytes[at] | (bytes[at + 1] << 8)) >> 2, 2];
    if (mode === 2) return [u32(bytes, at) >>> 2, 4];
    const len = (bytes[at] >> 2) + 4;
    return [Number(le(bytes, at + 1, len)), len + 1];
}
