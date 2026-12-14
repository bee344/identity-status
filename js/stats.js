// The Identity Project on one network, read from People and Asset Hub storage.
//
// Three kinds of reads:
//   - counters (a single value): read at every hour and day boundary, cheap;
//   - maps: counted key by key, at the head and, for the metrics with a daily
//     chart, at each day boundary (cached, since finalized history never changes);
//   - day-keyed maps (`StatementStoreAllowances`, `ClaimedGasAliases`): the day
//     number leads the key unhashed, so the keys under one day's prefix, read
//     where that day ends, are the accounts active that day.
//
// Device-name throughput per hour comes from `AttestationAllowance` on Asset
// Hub: each device name spends one unit of its attester's allowance, so the
// drop between two blocks counts the names registered between them.

import { Chain, allowanceKey } from "./chain.js";
import { ss58, storagePrefix } from "./hash.js";
import { u32 } from "./scale.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const GROUPS = [
    { id: "personhood", title: "Personhood", note: "People recognised by the network, fully or as lite people, and those taking part in the game." },
    { id: "names", title: "Names", note: "Usernames on People, and device names and dotNS names registered through Asset Hub's dotNS gateway." },
    { id: "apps", title: "Apps", note: "Accounts that apps registered as consumers, notification registrations, and contextual aliases bound to an account." },
];

/** `series`: draw new entries per day. Maps without it are counted at the head only. */
export const METRICS = [
    { id: "fullPeople", group: "personhood", label: "Full people", side: "people", kind: "counter", pallet: "People", item: "CounterForKeys", series: true },
    { id: "litePeople", group: "personhood", label: "Lite people", side: "people", kind: "counter", pallet: "PeopleLite", item: "CounterForLitePeople", series: true },
    { id: "inkCandidates", group: "personhood", label: "Proof-of-ink candidates", side: "people", kind: "map", pallet: "ProofOfInk", item: "Candidates" },
    { id: "gamePlayers", group: "personhood", label: "Game players", side: "people", kind: "map", pallet: "Game", item: "Players", series: true },
    { id: "scoreParticipants", group: "personhood", label: "Score participants", side: "people", kind: "map", pallet: "Score", item: "Participants", series: true },
    { id: "usernames", group: "names", label: "Usernames", side: "people", kind: "map", pallet: "Resources", item: "UsernameOwnerOf", series: true },
    { id: "reservations", group: "names", label: "Reserved usernames", side: "people", kind: "map", pallet: "Resources", item: "ReservationOf" },
    { id: "deviceNames", group: "names", label: "Device names", side: "assetHub", kind: "map", pallet: "DotnsGateway", item: "LiteLabelOwner", series: true },
    { id: "dotnsNames", group: "names", label: "dotNS names (full people)", side: "assetHub", kind: "map", pallet: "DotnsGateway", item: "AliasRegistration", series: true },
    { id: "namedAccounts", group: "names", label: "Named accounts", side: "assetHub", kind: "map", pallet: "DotnsGateway", item: "AccountNames" },
    { id: "consumers", group: "apps", label: "Consumers", side: "people", kind: "map", pallet: "Resources", item: "Consumers" },
    { id: "notifications", group: "apps", label: "Notification registrations", side: "people", kind: "map", pallet: "Resources", item: "NotificationRegistrationByAlias", series: true },
    { id: "liteAliases", group: "apps", label: "Lite aliases bound (People)", side: "people", kind: "map", pallet: "PeopleLite", item: "AliasToAccount" },
    { id: "fullAliases", group: "apps", label: "Full-person aliases bound (People)", side: "people", kind: "map", pallet: "People", item: "AliasToAccount" },
    { id: "ahAliases", group: "apps", label: "Aliases bound (Asset Hub)", side: "assetHub", kind: "map", pallet: "AliasAccounts", item: "AliasToAccount", series: true },
];

/** Accounts active per UTC day: maps keyed `(day: u32 big-endian, Identity, …)`. */
export const ACTIVITY = [
    { id: "statementStore", label: "Statement-store users (People)", side: "people", pallet: "Resources", item: "StatementStoreAllowances" },
    { id: "gasClaims", label: "Gas claimants (Asset Hub)", side: "assetHub", pallet: "Pgas", item: "ClaimedGasAliases" },
];

export function connect(env) {
    return { people: new Chain("People", env.people), assetHub: new Chain("Asset Hub", env.assetHub) };
}

/** Boundary times: `count` buckets of `size` ms, UTC-aligned, the last one open to the head. */
function boundaries(now, size, count) {
    const top = Math.floor(now / size) * size;
    return Array.from({ length: count }, (_, i) => top - (count - 1 - i) * size);
}

const dayHex = (day) => day.toString(16).padStart(8, "0");

/**
 * Loads one network, reporting each part as soon as it is read:
 * `meta`, `hourly`, `attesters`, then one `metric` per metric and one `activity` per activity.
 */
export async function load(chains, env, on) {
    const log = on.log ?? (() => {});
    await Promise.all([chains.people.init(), chains.assetHub.init()]);
    const heads = {};
    await Promise.all(
        Object.entries(chains).map(async ([side, chain]) => {
            heads[side] = await chain.finalized();
            log(`${chain.label}: #${heads[side].number}`);
        }),
    );
    const address = (account) => ss58(Uint8Array.from(account.slice(2).match(/../g), (h) => parseInt(h, 16)), chains.people.ss58);
    on.meta({
        heads,
        address,
        chains: Object.fromEntries(Object.entries(chains).map(([side, c]) => [side, { title: c.label, runtime: c.runtime, endpoint: c.rpc.endpoint }])),
    });

    // Boundary blocks on each chain.
    const daily = boundaries(heads.people.time, DAY, env.days);
    const hourly = boundaries(heads.people.time, HOUR, env.hours);
    const blocks = {};
    await Promise.all(
        Object.entries(chains).map(async ([side, chain]) => {
            log(`${chain.label}: locating ${env.days} days and ${env.hours} hours`);
            const head = heads[side].number;
            const find = (times) => Promise.all(times.map((t) => chain.blockAt(t, head))).then((b) => [...b, head]);
            blocks[side] = { daily: await find(daily), hourly: await find(hourly) };
        }),
    );
    const buckets = (times, side, kind) =>
        times.map((start, i) => ({
            start,
            end: i + 1 < times.length ? times[i + 1] : heads[side].time,
            partial: i + 1 === times.length,
            from: blocks[side][kind][i],
            to: blocks[side][kind][i + 1],
        }));

    // Counters and allowances: one batched read per boundary.
    const counters = METRICS.filter((m) => m.kind === "counter");
    const allowances = {};
    await Promise.all(
        Object.entries(chains).map(async ([side, chain]) => {
            allowances[side] = Object.keys(await chain.accountU32Map(side === "people" ? "PeopleLite" : "DotnsGateway", "AttestationAllowance", heads[side].hash));
        }),
    );
    const snapshots = {};
    await Promise.all(
        Object.entries(chains).map(async ([side, chain]) => {
            const pallet = side === "people" ? "PeopleLite" : "DotnsGateway";
            const keys = [
                ...counters.filter((m) => m.side === side).map((m) => storagePrefix(m.pallet, m.item)),
                ...allowances[side].map((a) => allowanceKey(pallet, a)),
            ];
            const read = async (n) => {
                const v = await chain.read(keys, n, { cache: n !== heads[side].number });
                return {
                    counters: Object.fromEntries(counters.filter((m) => m.side === side).map((m) => {
                        const raw = v[storagePrefix(m.pallet, m.item)];
                        return [m.id, raw ? u32(raw) : null];
                    })),
                    allowance: Object.fromEntries(allowances[side].map((a) => [a, v[allowanceKey(pallet, a)] ? u32(v[allowanceKey(pallet, a)]) : 0])),
                };
            };
            log(`${chain.label}: reading counters`);
            snapshots[side] = {
                daily: await Promise.all(blocks[side].daily.map(read)),
                hourly: await Promise.all(blocks[side].hourly.map(read)),
            };
        }),
    );

    // Spend per bucket: the allowance drop summed over attesters; a rise is a top-up.
    const spend = (side, kind) =>
        snapshots[side][kind].slice(0, -1).map((a, i) => {
            const b = snapshots[side][kind][i + 1];
            let total = 0;
            let topUp = false;
            const by = {};
            for (const who of allowances[side]) {
                const d = a.allowance[who] - b.allowance[who];
                if (d < 0) topUp = true;
                by[who] = Math.max(0, d);
                total += by[who];
            }
            return { total, topUp, by };
        });

    const counterDeltas = (id, side, kind) =>
        snapshots[side][kind].slice(0, -1).map((a, i) => {
            const x = a.counters[id];
            const y = snapshots[side][kind][i + 1].counters[id];
            return x === null || y === null ? 0 : y - x;
        });

    const hourlyBuckets = buckets(hourly, "people", "hourly");
    const ahSpendHourly = spend("assetHub", "hourly");
    on.hourly({
        buckets: hourlyBuckets,
        litePeople: counterDeltas("litePeople", "people", "hourly"),
        fullPeople: counterDeltas("fullPeople", "people", "hourly"),
        deviceNames: ahSpendHourly.map((s) => s.total),
        topUp: ahSpendHourly.map((s) => s.topUp),
    });

    const ahSpendDaily = spend("assetHub", "daily");
    const peopleSpendDaily = spend("people", "daily");
    const attesterRows = [];
    for (const [side, list, dailySpend, hourlySpend] of [
        ["people", allowances.people, peopleSpendDaily, spend("people", "hourly")],
        ["assetHub", allowances.assetHub, ahSpendDaily, ahSpendHourly],
    ]) {
        for (const who of list) {
            attesterRows.push({
                side,
                attester: who,
                left: snapshots[side].daily.at(-1).allowance[who],
                day: hourlySpend.slice(-24).reduce((s, b) => s + b.by[who], 0),
                window: dailySpend.reduce((s, b) => s + b.by[who], 0),
            });
        }
    }
    on.attesters(attesterRows.filter((r) => r.window > 0 || r.day > 0).sort((a, b) => b.window - a.window));

    // Metrics: counters straight from the snapshots, maps by counting keys.
    const tasks = METRICS.map(async (m) => {
        const chain = chains[m.side];
        const days = buckets(daily, m.side, "daily");
        try {
            if (m.kind === "counter") {
                const values = snapshots[m.side].daily.map((s) => s.counters[m.id]);
                on.metric(m, { total: values.at(-1), days, perDay: counterDeltas(m.id, m.side, "daily") });
                return;
            }
            const prefix = storagePrefix(m.pallet, m.item);
            const head = heads[m.side];
            const total = await chain.countKeys(prefix, head.number, { cache: false });
            if (!m.series || !total) {
                on.metric(m, { total });
                return;
            }
            on.metric(m, { total, days, perDay: null });
            const counts = await Promise.all(blocks[m.side].daily.map((n) => (n === head.number ? total : chain.countKeys(prefix, n))));
            on.metric(m, { total, days, perDay: counts.slice(0, -1).map((c, i) => counts[i + 1] - c) });
        } catch (error) {
            on.metric(m, { error });
        }
    });

    // Activity: keys under each day's prefix, read at the block where that day ends.
    const activityTasks = ACTIVITY.map(async (a) => {
        const chain = chains[a.side];
        const days = buckets(daily, a.side, "daily");
        try {
            const prefix = storagePrefix(a.pallet, a.item);
            const counts = await Promise.all(
                days.map((b) => chain.countKeys(prefix + dayHex(Math.floor(b.start / DAY)), b.to, { cache: !b.partial })),
            );
            on.activity(a, { days, counts });
        } catch (error) {
            on.activity(a, { error });
        }
    });

    await Promise.all([...tasks, ...activityTasks]);
    log("");
}
