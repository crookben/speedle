// The night-line scene: dusk sky, hills, a viaduct over still water, and a little
// train that runs from stop to stop as journeys are completed.
import { seededRandom } from "./ladder.js";

const SVGNS = "http://www.w3.org/2000/svg";

function ridge(rnd, W, base, amp, step, rough) {
  let y = base - amp * 0.5;
  let d = `M0 ${base + 200} L0 ${y.toFixed(1)}`;
  for (let x = 0; x <= W + step; x += step) {
    y += (rnd() - 0.5) * rough;
    y = Math.max(base - amp, Math.min(base - amp * 0.1, y));
    d += ` L${x} ${y.toFixed(1)}`;
  }
  return d + ` L${W + step} ${base + 200} Z`;
}

const TRAIN_SVG = `
<svg viewBox="0 0 168 34" width="168" height="34" aria-hidden="true">
  <defs>
    <linearGradient id="tb" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#f1ece1"/><stop offset="1" stop-color="#bdb6a8"/>
    </linearGradient>
  </defs>
  <g class="tr-cars">
    <rect x="2" y="8" width="50" height="20" rx="4" fill="url(#tb)"/>
    <rect x="56" y="8" width="50" height="20" rx="4" fill="url(#tb)"/>
    <path d="M110 8 h34 q14 0 20 14 l2 4 q0 2 -2 2 h-54 z" fill="url(#tb)"/>
    <rect x="2" y="22" width="50" height="2.5" fill="#dfa75e"/>
    <rect x="56" y="22" width="50" height="2.5" fill="#dfa75e"/>
    <path d="M110 22 h56 l.6 2.5 h-56.6 z" fill="#dfa75e"/>
    <g fill="#e3bd80" class="tr-win">
      <rect x="7" y="12" width="7" height="6" rx="1.2"/><rect x="17" y="12" width="7" height="6" rx="1.2"/>
      <rect x="27" y="12" width="7" height="6" rx="1.2"/><rect x="37" y="12" width="7" height="6" rx="1.2"/>
      <rect x="61" y="12" width="7" height="6" rx="1.2"/><rect x="71" y="12" width="7" height="6" rx="1.2"/>
      <rect x="81" y="12" width="7" height="6" rx="1.2"/><rect x="91" y="12" width="7" height="6" rx="1.2"/>
      <rect x="115" y="12" width="7" height="6" rx="1.2"/><rect x="125" y="12" width="7" height="6" rx="1.2"/>
      <path d="M146 12 h5 q5 1 8 7 h-13 z" fill="#2b3046"/>
    </g>
    <rect x="52" y="12" width="4" height="12" fill="#5d5a66"/>
    <rect x="106" y="12" width="4" height="12" fill="#5d5a66"/>
    <path d="M120 8 l6 -6 h8 M126 2 l6 6" stroke="#8d8897" stroke-width="1.2" fill="none"/>
    <circle cx="163.5" cy="24" r="1.6" fill="#efe4c8"/>
    <g fill="#181b26"><circle cx="12" cy="29" r="2.6"/><circle cx="42" cy="29" r="2.6"/><circle cx="66" cy="29" r="2.6"/><circle cx="96" cy="29" r="2.6"/><circle cx="120" cy="29" r="2.6"/><circle cx="152" cy="29" r="2.6"/></g>
  </g>
</svg>`;

export function createScene(root) {
  let stations = 0;
  let at = 0;
  let geom = null;

  const svg = document.createElementNS(SVGNS, "svg");
  svg.classList.add("scene-svg");
  svg.setAttribute("aria-hidden", "true");
  const train = document.createElement("div");
  train.className = "train";
  train.innerHTML = `<div class="beam"></div><div class="train-body">${TRAIN_SVG}</div>`;
  root.append(svg, train);

  function stationX(k) {
    const { W } = geom;
    const left = Math.min(W * 0.14, 190) + 40;
    const right = W - Math.min(W * 0.08, 90);
    return stations <= 0 ? left : left + ((right - left) * k) / stations;
  }

  function render() {
    const W = Math.max(320, root.clientWidth);
    const H = Math.max(180, root.clientHeight);
    const deckY = Math.round(H * 0.6);
    const waterY = Math.round(H * 0.84);
    geom = { W, H, deckY, waterY };
    const rnd = seededRandom("scene");
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.setAttribute("width", W);
    svg.setAttribute("height", H);

    let stars = "";
    for (let i = 0; i < Math.round(W / 9); i++) {
      const x = rnd() * W, y = rnd() * deckY * 0.75, r = 0.4 + rnd() * rnd() * 1.4;
      stars += `<circle class="star" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r.toFixed(2)}" style="animation-delay:${(rnd() * 6).toFixed(2)}s;animation-duration:${(3 + rnd() * 5).toFixed(2)}s"/>`;
    }

    // Viaduct arches as one even-odd path.
    const span = W < 600 ? 74 : 104, pier = W < 600 ? 12 : 16, deckH = 9;
    const top = deckY + deckH;
    let arches = `M0 ${top} H${W} V${waterY} H0 Z`;
    for (let x = -span / 2; x < W + span; x += span) {
      const rx = (span - pier) / 2;
      const ry = Math.max(4, Math.min(rx * 0.9, waterY - top - 8));
      const springY = top + 5 + ry;
      arches += ` M${x + pier} ${waterY} V${springY} A${rx} ${ry} 0 0 1 ${x + span} ${springY} V${waterY} Z`;
    }

    let lamps = "";
    for (let x = span; x < W; x += span * 2) {
      lamps += `<line x1="${x}" y1="${deckY}" x2="${x}" y2="${deckY - 15}" stroke="#2a2d42" stroke-width="1.5"/>
        <circle cx="${x}" cy="${deckY - 16}" r="9" fill="url(#lampGlow)"/><circle cx="${x}" cy="${deckY - 16}" r="1.6" fill="#e3bd80"/>`;
    }

    let signs = "";
    for (let k = 1; k <= stations; k++) {
      const x = stationX(k);
      signs += `<g class="stop${k <= at ? " reached" : ""}${k === at + 1 ? " next" : ""}" data-k="${k}">
        <line x1="${x}" y1="${deckY}" x2="${x}" y2="${deckY - 30}" stroke="#3a3d57" stroke-width="2"/>
        <rect x="${x - 12}" y="${deckY - 46}" width="24" height="15" rx="3" class="stop-plate"/>
        <text x="${x}" y="${deckY - 35.5}" text-anchor="middle" class="stop-num">${String(k).padStart(2, "0")}</text>
        <circle cx="${x}" cy="${deckY - 2}" r="3" class="stop-dot"/>
      </g>`;
    }

    let shimmer = "";
    for (let i = 0; i < Math.round(W / 26); i++) {
      const x = rnd() * W, y = waterY + 6 + rnd() * (H - waterY - 8), w = 8 + rnd() * 34;
      const warm = rnd() < 0.35;
      shimmer += `<rect class="shim" x="${x.toFixed(0)}" y="${y.toFixed(0)}" width="${w.toFixed(0)}" height="1.2" rx=".6" fill="${warm ? "#dfa75e" : "#7c82b2"}" style="animation-delay:${(rnd() * 4).toFixed(2)}s"/>`;
    }

    const farHills = ridge(rnd, W, deckY + 4, H * 0.3, 40, 38);
    const nearHills = ridge(rnd, W, deckY + 10, H * 0.17, 28, 26);

    svg.innerHTML = `
      <defs>
        <radialGradient id="moonGlow"><stop offset="0" stop-color="#ffe9c2" stop-opacity=".2"/><stop offset="1" stop-color="#ffe9c2" stop-opacity="0"/></radialGradient>
        <radialGradient id="lampGlow"><stop offset="0" stop-color="#dfa75e" stop-opacity=".38"/><stop offset="1" stop-color="#dfa75e" stop-opacity="0"/></radialGradient>
        <linearGradient id="water" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#1a1a36"/><stop offset="1" stop-color="#0b0e14"/></linearGradient>
        <linearGradient id="horizon" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ff9e5e" stop-opacity="0"/><stop offset="1" stop-color="#d98d5e" stop-opacity=".14"/></linearGradient>
        <filter id="soft"><feGaussianBlur stdDeviation="2.2"/></filter>
        <filter id="cloud"><feGaussianBlur stdDeviation="14"/></filter>
      </defs>
      <rect x="0" y="${deckY - H * 0.35}" width="${W}" height="${H * 0.35}" fill="url(#horizon)"/>
      <g class="stars">${stars}</g>
      <circle cx="${W * 0.84}" cy="${H * 0.2}" r="70" fill="url(#moonGlow)"/>
      <circle cx="${W * 0.84}" cy="${H * 0.2}" r="15" fill="#e6dac2"/>
      <circle cx="${W * 0.84 + 6}" cy="${H * 0.2 - 4}" r="13" fill="#e6dac2" opacity=".0"/>
      <g class="clouds" filter="url(#cloud)" opacity=".5">
        <ellipse cx="${W * 0.18}" cy="${H * 0.18}" rx="110" ry="18" fill="#3a3a68"/>
        <ellipse cx="${W * 0.62}" cy="${H * 0.3}" rx="140" ry="16" fill="#433b66"/>
      </g>
      <path d="${farHills}" fill="#29264a"/>
      <path d="${nearHills}" fill="#1d1c38"/>
      <rect x="0" y="${waterY}" width="${W}" height="${H - waterY}" fill="url(#water)"/>
      <g class="reflection" transform="translate(0 ${waterY * 2}) scale(1 -1)" opacity=".22" filter="url(#soft)">
        <path d="${arches}" fill="#2c2f4d" fill-rule="evenodd"/>
        ${lamps}
      </g>
      <g class="shimmer">${shimmer}</g>
      <path d="${arches}" fill="#10131f" fill-rule="evenodd"/>
      <rect x="0" y="${deckY}" width="${W}" height="${deckH}" fill="#0d1019"/>
      <line x1="0" y1="${deckY + 0.5}" x2="${W}" y2="${deckY + 0.5}" stroke="#4a4b6e" stroke-width="1"/>
      <line x1="0" y1="${deckY + deckH - 0.5}" x2="${W}" y2="${deckY + deckH - 0.5}" stroke="#1d2133" stroke-width="1"/>
      ${lamps}
      <g class="stops">${signs}</g>
    `;
    placeTrain(false);
  }

  function placeTrain(animate) {
    if (!geom) return;
    const scale = geom.W < 600 ? 0.68 : 1;
    const x = stationX(at) - 168 * scale;
    train.style.setProperty("--scale", scale);
    train.style.transition = animate ? "" : "none";
    train.style.transform = `translate(${x}px, ${geom.deckY - 33 * scale}px)`;
    if (!animate) void train.offsetWidth, (train.style.transition = "");
  }

  function setLine(n, k) {
    stations = n;
    at = k;
    render();
  }

  function moveTo(k) {
    at = k;
    train.classList.add("moving");
    placeTrain(true);
    svg.querySelectorAll(".stop").forEach((g) => {
      const n = +g.dataset.k;
      g.classList.toggle("reached", n <= k);
      g.classList.toggle("next", n === k + 1);
    });
    setTimeout(() => train.classList.remove("moving"), 1900);
  }

  let t;
  new ResizeObserver(() => { clearTimeout(t); t = setTimeout(render, 60); }).observe(root);
  render();
  return { setLine, moveTo };
}
