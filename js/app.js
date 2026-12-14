import { ACTIVITY, GROUPS, METRICS, connect, load } from "./stats.js";
import { groupedBars } from "./charts.js";

const REFRESH_MS = 5 * 60_000;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const fmt = (n) => (n === null || n === undefined ? "—" : Math.round(n).toLocaleString("en-US"));
const signed = (n) => (n > 0 ? `+${fmt(n)}` : fmt(n));

let environments = [];
let current = null;
let session = 0;
let chains = null;
let timer = null;
let address = (a) => a;

const dayLabel = (t) => new Date(t).toISOString().slice(5, 10);
const hourLabel = (t) => new Date(t).toISOString().slice(11, 13) + "h";
const dayTitle = (b) => `${new Date(b.start).toISOString().slice(0, 10)} UTC`;
const hourTitle = (b) => `${new Date(b.start).toISOString().slice(0, 16).replace("T", " ")} → ${new Date(b.end).toISOString().slice(11, 16)} UTC`;

// ---------------------------------------------------------------- layout

function skeleton() {
    $("groups").innerHTML = GROUPS.map(
        (g) => `<section id="group-${g.id}">
            <h2>${g.title}</h2>
            <p class="section-note">${g.note}</p>
            <div class="cards">${METRICS.filter((m) => m.group === g.id)
                .map(
                    (m) => `<div class="card" id="card-${m.id}" title="${m.pallet}::${m.item}">
                        <div class="card-label">${m.label}</div>
                        <div class="card-value"><span class="dim">…</span></div>
                        <div class="card-sub"></div>
                        <div class="card-chart"></div>
                    </div>`,
                )
                .join("")}</div>
        </section>`,
    ).join("");
    for (const id of ["activity", "hourly", "attesters", "chains", "absent"]) $(id).replaceChildren();
    $("activity-title").textContent = "Daily active";
}

function hideEmptyGroups() {
    for (const g of GROUPS) {
        const cards = [...document.querySelectorAll(`#group-${g.id} .card`)];
        $(`group-${g.id}`).hidden = cards.length > 0 && cards.every((c) => c.hidden);
    }
}

// ---------------------------------------------------------------- parts

const absent = [];

function renderMetric(m, r) {
    const card = $(`card-${m.id}`);
    if (!card) return;
    const value = card.querySelector(".card-value");
    const sub = card.querySelector(".card-sub");
    if (r.error) {
        value.innerHTML = `<span class="dim" title="${esc(r.error.message)}">unavailable</span>`;
        return;
    }
    // Not live on this network: no counter, an empty map and no history.
    if (!r.total && !(r.perDay ?? []).some((v) => v)) {
        card.hidden = true;
        if (!absent.includes(m.label)) absent.push(m.label);
        $("absent").textContent = `Not live on this network: ${absent.join(", ")}.`;
        hideEmptyGroups();
        return;
    }
    value.textContent = fmt(r.total);
    if (!m.series) {
        sub.textContent = `${m.pallet}::${m.item}`;
        return;
    }
    if (!r.perDay) {
        sub.innerHTML = '<span class="dim">reading history…</span>';
        return;
    }
    const week = r.perDay.slice(-7).reduce((s, v) => s + v, 0);
    const window = r.perDay.reduce((s, v) => s + v, 0);
    sub.textContent = `${signed(week)} in 7 d · ${signed(window)} in ${r.perDay.length} d`;
    groupedBars(card.querySelector(".card-chart"), {
        buckets: r.days.map((b) => ({ label: dayLabel(b.start), tooltipTitle: dayTitle(b), partial: b.partial })),
        series: [{ name: "New", color: "var(--series-1)", values: r.perDay }],
        height: 96,
        compact: true,
    });
}

const activity = {};

function renderActivity(a, r) {
    activity[a.id] = r;
    const ready = ACTIVITY.filter((x) => activity[x.id] && !activity[x.id].error && activity[x.id].counts.some((c) => c));
    if (!ready.length) {
        if (ACTIVITY.every((x) => activity[x.id])) $("activity").innerHTML = '<p class="dim">Neither claim is live on this network.</p>';
        return;
    }
    const days = activity[ready[0].id].days;
    groupedBars($("activity"), {
        buckets: days.map((b) => ({ label: dayLabel(b.start), tooltipTitle: dayTitle(b), partial: b.partial })),
        series: ready.map((x) => ({
            name: x.label,
            color: `var(--series-${ACTIVITY.indexOf(x) + 1})`,
            values: activity[x.id].counts,
        })),
    });
    $("activity-title").textContent = `Daily active, last ${days.length} days`;
}

function renderHourly(h) {
    // Palette slots in their fixed order: lite people, device names, then full people where live.
    const series = [
        { name: "New lite people", color: "var(--series-1)", values: h.litePeople },
        { name: "New device names", color: "var(--series-2)", values: h.deviceNames },
    ];
    if (h.fullPeople.some((v) => v)) series.push({ name: "New full people", color: "var(--series-3)", values: h.fullPeople });
    groupedBars($("hourly"), {
        buckets: h.buckets.map((b, i) => ({ label: hourLabel(b.start), tooltipTitle: hourTitle(b), partial: b.partial, flag: h.topUp[i] })),
        series,
        flagNote: "An allowance was topped up in this hour, so its device names are undercounted.",
    });
    $("hourly-title").textContent = `New registrations per hour, last ${h.buckets.length} h`;
}

function renderAttesters(rows) {
    const name = (a) => current.labels?.[address(a)];
    const side = { people: "People", assetHub: "Asset Hub" };
    $("attesters").innerHTML = rows.length
        ? `<table><thead><tr><th>Chain</th><th>Attester</th><th>24 h</th><th>${current.days} d</th><th>Allowance left</th></tr></thead><tbody>${rows
              .map((r) => {
                  const a = address(r.attester);
                  return `<tr><td>${side[r.side]}</td><td><span class="addr" title="${a}">${a.slice(0, 6)}…${a.slice(-6)}</span>${name(r.attester) ? ` <span class="dim">${esc(name(r.attester))}</span>` : ""}</td><td>${fmt(r.day)}</td><td>${fmt(r.window)}</td><td>${fmt(r.left)}</td></tr>`;
              })
              .join("")}</tbody></table>`
        : `<p class="dim">No attester registered a device name in ${current.days} days.</p>`;
}

function renderMeta(meta) {
    address = meta.address;
    $("chains").innerHTML = Object.values(meta.chains)
        .map((c) => `<div><b>${c.title}</b> ${esc(c.runtime)} · <span class="addr">${esc(c.endpoint)}</span></div>`)
        .join("");
    $("updated").textContent = `Updated ${new Date().toISOString().slice(11, 19)} UTC · finalized People #${fmt(meta.heads.people.number)}, Asset Hub #${fmt(meta.heads.assetHub.number)}`;
}

// ---------------------------------------------------------------- loading

async function refresh() {
    const mine = ++session;
    clearTimeout(timer);
    const env = current;
    const live = (fn) => (...args) => mine === session && fn(...args);
    document.body.classList.add("loading");
    $("error").hidden = true;
    $("progress").textContent = "Connecting…";
    absent.length = 0;
    for (const k of Object.keys(activity)) delete activity[k];
    skeleton();
    chains?.people.close();
    chains?.assetHub.close();
    chains = connect(env);
    try {
        await load(chains, env, {
            log: live((msg) => ($("progress").textContent = msg)),
            meta: live((m) => {
                renderMeta(m);
                document.body.classList.remove("loading");
            }),
            hourly: live(renderHourly),
            attesters: live(renderAttesters),
            metric: live(renderMetric),
            activity: live(renderActivity),
        });
    } catch (error) {
        if (mine !== session) return;
        console.error(error);
        $("error").hidden = false;
        $("error").textContent = `Could not read ${env.name}: ${error.message}`;
        $("progress").textContent = "";
    } finally {
        if (mine === session) timer = setTimeout(refresh, REFRESH_MS);
    }
}

function select(id) {
    current = environments.find((e) => e.id === id) ?? environments[0];
    document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.id === current.id));
    const url = new URL(location.href);
    url.searchParams.set("network", current.id);
    history.replaceState(null, "", url);
    refresh();
}

async function init() {
    const config = await (await fetch("environments.json")).json();
    environments = config.environments.map((e) => ({ days: 30, hours: 48, ...e }));
    $("tabs").innerHTML = environments
        .map((e) => `<button class="tab" data-id="${esc(e.id)}">${esc(e.name)}<span class="badge">${esc(e.network)}</span></button>`)
        .join("");
    $("tabs").addEventListener("click", (event) => {
        const tab = event.target.closest(".tab");
        if (tab) select(tab.dataset.id);
    });
    $("refresh").addEventListener("click", refresh);
    select(new URLSearchParams(location.search).get("network"));
}

init().catch((error) => {
    $("error").hidden = false;
    $("error").textContent = `Could not load environments.json: ${error.message}`;
});
