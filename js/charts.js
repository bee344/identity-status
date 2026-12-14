// Grouped bar chart in plain SVG: one group per time bucket, one bar per series,
// a per-bucket hover tooltip, a legend above and a table view below.

const NS = "http://www.w3.org/2000/svg";
const el = (tag, attrs = {}, parent) => {
    const node = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    parent?.appendChild(node);
    return node;
};

/** A top of axis whose four steps are round numbers. */
function niceMax(v) {
    const raw = Math.max(1, v / 4);
    const p = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 5, 10].map((m) => m * p).find((m) => m >= raw);
    return 4 * step;
}

const fmt = (n) => n.toLocaleString("en-US");
const short = (n) => (n >= 1000 ? `${n / 1000}k` : String(n));

/**
 * @param host     container element
 * @param buckets  [{ label, tooltipTitle, partial, flag }]
 * @param series   [{ name, color, values: number[] }]
 */
export function groupedBars(host, { buckets, series, flagNote = "", height = 220, compact = false }) {
    host.replaceChildren();
    host.classList.add("chart");
    if (compact) host.classList.add("compact");

    // One series needs no legend: the card's title names it.
    if (series.length > 1) {
        const legend = document.createElement("div");
        legend.className = "legend";
        legend.innerHTML = series.map((s) => `<span><i style="background:${s.color}"></i>${s.name}</span>`).join("");
        host.appendChild(legend);
    }

    const plot = document.createElement("div");
    plot.className = "plot";
    host.appendChild(plot);
    const tip = document.createElement("div");
    tip.className = "tooltip";
    tip.hidden = true;
    plot.appendChild(tip);

    const draw = () => {
        plot.querySelector("svg")?.remove();
        const W = Math.max(compact ? 160 : 320, plot.clientWidth);
        const H = height;
        const m = { top: 8, right: 4, bottom: compact ? 18 : 26, left: compact ? 30 : 44 };
        const steps = compact ? 2 : 4;
        const iw = W - m.left - m.right;
        const ih = H - m.top - m.bottom;
        const max = niceMax(Math.max(1, ...series.flatMap((s) => s.values)));
        const svg = el("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: "img" });
        plot.prepend(svg);
        const g = el("g", { transform: `translate(${m.left},${m.top})` }, svg);

        for (let i = 0; i <= steps; i++) {
            const v = (max / steps) * i;
            const y = ih - (v / max) * ih;
            el("line", { x1: 0, x2: iw, y1: y, y2: y, class: i ? "grid" : "baseline" }, g);
            el("text", { x: compact ? -4 : -8, y: y + 4, class: "tick", "text-anchor": "end" }, g).textContent = compact ? short(v) : fmt(v);
        }

        const band = iw / buckets.length;
        const gap = Math.min(6, band * 0.2);
        const barW = Math.max(1, (band - gap) / series.length - 2);
        const every = Math.ceil(buckets.length / Math.max(1, Math.floor(iw / (compact ? 64 : 56))));

        buckets.forEach((b, i) => {
            const x0 = i * band + gap / 2;
            series.forEach((s, j) => {
                const v = s.values[i];
                const h = (v / max) * ih;
                const x = x0 + j * (barW + 2);
                if (h > 0) {
                    const r = Math.min(4, barW / 2, h);
                    // Rounded data end, square at the baseline.
                    el("path", {
                        d: `M${x},${ih} V${ih - h + r} Q${x},${ih - h} ${x + r},${ih - h} H${x + barW - r} Q${x + barW},${ih - h} ${x + barW},${ih - h + r} V${ih} Z`,
                        fill: s.color,
                        opacity: b.partial ? 0.55 : 1,
                    }, g);
                }
            });
            if (b.flag) el("text", { x: x0 + (band - gap) / 2, y: ih + 2 - 0, class: "flag", "text-anchor": "middle" }, g).textContent = "▲";
            if (i % every === 0) {
                el("text", { x: x0 + (band - gap) / 2, y: ih + (compact ? 14 : 18), class: "tick", "text-anchor": "middle" }, g).textContent = b.label;
            }
            const hit = el("rect", { x: i * band, y: 0, width: band, height: ih, class: "hit" }, g);
            hit.addEventListener("mouseenter", () => {
                tip.hidden = false;
                tip.innerHTML =
                    `<div class="tip-title">${b.tooltipTitle}${b.partial ? " (so far)" : ""}</div>` +
                    series.map((s) => `<div><i style="background:${s.color}"></i>${s.name}<b>${fmt(s.values[i])}</b></div>`).join("") +
                    (b.flag ? `<div class="tip-note">${flagNote}</div>` : "");
                const left = m.left + x0 + band / 2;
                tip.style.left = `${Math.min(Math.max(left, 90), W - 90)}px`;
                hit.classList.add("on");
            });
            hit.addEventListener("mouseleave", () => {
                tip.hidden = true;
                hit.classList.remove("on");
            });
        });
    };
    draw();
    new ResizeObserver(() => draw()).observe(plot);

    if (compact) return;
    const details = document.createElement("details");
    details.className = "table-view";
    details.innerHTML =
        `<summary>Table view</summary><table><thead><tr><th>Window</th>${series.map((s) => `<th>${s.name}</th>`).join("")}</tr></thead><tbody>` +
        buckets
            .map((b, i) => `<tr><td>${b.tooltipTitle}${b.partial ? " (so far)" : ""}${b.flag ? " ▲" : ""}</td>${series.map((s) => `<td>${fmt(s.values[i])}</td>`).join("")}</tr>`)
            .reverse()
            .join("") +
        `</tbody></table>`;
    host.appendChild(details);
}
