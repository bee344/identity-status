import { test } from "node:test";
import assert from "node:assert/strict";
import { blake2b, hex, ss58, storagePrefix, unhex } from "../js/hash.js";
import { compact, u32 } from "../js/scale.js";

test("twox128 storage prefixes match the runtime's", () => {
    assert.equal(storagePrefix("Timestamp", "Now"), "0xf0c365c3cf59d671eb72da0e7a4113c49f1f0515f462cdcf84e0f1d6045dfcbb");
    assert.equal(storagePrefix("System", "Account"), "0x26aa394eea5630e07c48ae0c9558cef7b99d880ec681799c0cf30e8886371da9");
    assert.equal(storagePrefix("DotnsGateway", "DispatcherAddress"), "0x57ca9018d648b40a8286a471e82c3808f31ce5ec278db3dff6304333f0019302");
});

test("blake2b matches the reference vectors", () => {
    const seq = Uint8Array.from({ length: 200 }, (_, i) => i);
    assert.equal(hex(blake2b(new TextEncoder().encode("abc"), 16)), "0xcf4ab791c62b8d2b2109c90275287816");
    assert.equal(hex(blake2b(new Uint8Array(), 16)), "0xcae66941d9efbd404e4d88758ea67670");
    assert.equal(hex(blake2b(seq, 16)), "0x61479efa6267fea757b3f881e2979bbc");
    assert.equal(hex(blake2b(seq, 32)), "0x63c3d97a9f8894d5e043a707b0fee7f7ec4c049a23bbf1079df20b4165f9e22d");
});

test("ss58 renders the known attester addresses", () => {
    assert.equal(
        ss58(unhex("0x97eadfd45bd71975ae5e8fe3edc322de90cc23b0fbaff5e4e986c9a79d8e0591"), 0).length > 40,
        true,
    );
    // Alice, the canonical test vector.
    assert.equal(
        ss58(unhex("0xd43593c715fdd31c61141abd04a99fd6822c8558854ccde39a5684e7a56da27d"), 42),
        "5GrwvaEF5zXb26Fz9rcQpDWS57CtERHpNehXCPcNoHGKutQY",
    );
});

test("SCALE decoding of the items read", () => {
    assert.deepEqual(compact(unhex("0x08"), 0), [2, 1]);
    assert.deepEqual(compact(unhex("0x1501"), 0), [69, 2]);
    // PeopleLite::CounterForLitePeople on paseo-next-v2 read 0xe3800000.
    assert.equal(u32(unhex("0xe3800000")), 32995);
});
