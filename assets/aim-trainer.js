/* Aim Assist, the aim trainer page: scenario choice, settings, mouse capture, the game loop
   and results. Rules live in aim-drills.js, drawing in aim-scene.js and sound in
   aim-audio.js. Runs and settings stay in this browser; only runs at a set
   difficulty go to the leaderboard, through aim-leaderboard.js, and only once
   the player has signed in. */

import {
  DIFFICULTIES, DRILLS, LENGTHS, SIZES, SPEEDS, addRun, createRun, degreesPerCount, inchesPer360, matchingRuns, runRecord
} from "./aim-drills.js?v=20261228-center-dot";
import {
  discordName, dropPending, fetchBoards, fetchTicket, finishSignIn, keepPending, pendingRuns, postRun, problemText, signIn, signOut, signedInAs
} from "./aim-leaderboard.js?v=20261228-center-dot";
import { createScene } from "./aim-scene.js?v=20261228-center-dot";
import { playEnd, playHit, playMiss, playTick, previewSound, setSound, setVolume, startAudio } from "./aim-audio.js?v=20261228-center-dot";

const STORAGE_KEY = "kdm-aim-trainer";
const CUSTOM = "custom";
// size, speed and length are what Custom uses.
const DEFAULTS = { drill: "moving", level: "intermediate", board: "kdm", size: "medium", speed: "medium", length: "1 min", dpi: 800, sens: 25, fov: 103, fullscreen: true, text: "medium", crosshair: "#ffffff", crossSize: 2, crossWidth: 2, centerDot: true, orbs: "#ed6b2e", volume: 55, sound: "impact" };
const DPI_RANGE = [100, 64000];
// The scoreboard, countdown and key hints during a run, as a multiple of the small size.
const TEXT_SIZES = { small: 1, medium: 1.5, large: 2.1 };
const validDpi = (value) => value >= DPI_RANGE[0] && value <= DPI_RANGE[1];
const CAPTURE_FAILED = "The mouse could not be captured. Use a desktop browser such as Chrome or Edge, and try again.";

function loadSaved() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY)) ?? {};
    const settings = { ...DEFAULTS, ...saved.settings };
    if (!DRILLS[settings.drill]) settings.drill = DEFAULTS.drill;
    if (!DIFFICULTIES[settings.level] && settings.level !== CUSTOM) settings.level = DEFAULTS.level;
    if (!SIZES[settings.size]) settings.size = DEFAULTS.size;
    if (!SPEEDS[settings.speed]) settings.speed = DEFAULTS.speed;
    if (!LENGTHS[settings.length]) settings.length = DEFAULTS.length;
    if (!TEXT_SIZES[settings.text]) settings.text = DEFAULTS.text;
    for (const name of ["crossSize", "crossWidth"]) if (![1, 2, 3, 4, 5].includes(settings[name])) settings[name] = DEFAULTS[name];
    if (!validDpi(settings.dpi)) settings.dpi = DEFAULTS.dpi;
    return { settings, log: Array.isArray(saved.log) ? saved.log.filter((entry) => DRILLS[entry?.drill] && [entry.score, entry.shots, entry.hits, entry.at].every(Number.isFinite)) : [] };
  } catch {
    return { settings: { ...DEFAULTS }, log: [] };
  }
}

const number = (value) => Math.round(value).toLocaleString("en-US");
const percent = (part, whole) => `${whole ? Math.round((part / whole) * 100) : 0}%`;
const title = (word) => word[0].toUpperCase() + word.slice(1);
/** What the chosen difficulty, or Custom, makes of a run. */
const setupOf = ({ drill, level, size, speed, length }) => (level === CUSTOM ? { drill, size, speed, seconds: LENGTHS[length] }
  : { drill, size: DIFFICULTIES[level].size, speed: DIFFICULTIES[level].speed });
const customLabel = ({ drill, size, speed, seconds }) =>
  [size, DRILLS[drill].flies && speed, Object.keys(LENGTHS).find((name) => LENGTHS[name] === seconds)].filter(Boolean).map(title).join(" / ");
const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
const averageLabel = (count) => (count === 1 ? "Last run" : `Last ${count} average`);
const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;
const TICKET_FRESH = 10 * 60 * 1000;
// Discord's own logo and "Blurple" button, unaltered as its branding guidelines ask.
const DISCORD_LOGO = `<img src="assets/discord-logo.svg?v=20261228-center-dot" alt="Discord" width="110" height="16">`;
const BOARD_ROWS = 10;
const OWN_ROWS = 5;
const RECENT = 10; // runs that make up "your average"
const CHART_RUNS = 20;
const PREVIEW_PITCH = 6;
// In pixels, for the settings 1 to 5. All odd, so the middle is always the same pixel.
const CROSSHAIR = { opening: 9, dot: 3, sizes: [15, 23, 33, 45, 61], widths: [1, 3, 5, 7, 9] };
// Seconds between Start and the countdown's first number: the browser covers the scoreboard with its "press Esc" message for about 4 seconds.
const START_PAUSE = 1;
// How long the preview goes on showing the crosshair after a change to it.
const CROSSHAIR_SHOWN = 2000;
// Seconds left when the clock turns orange, and when the ticks start.
const ENDING = 10;
const TICKS = 3;
const newSeed = () => crypto.getRandomValues(new Uint32Array(1))[0];
const options = (names, chosen) =>
  names.map((name) => `<option value="${name}"${name === chosen ? " selected" : ""}>${title(name)}</option>`).join("");

function pageHtml(settings) {
  const reset = (id, label) =>
    `<button type="button" class="trainer-reset" data-reset="${id}" title="Reset to default" aria-label="Reset ${label.toLowerCase()} to default">↺</button>`;
  const slider = (id, label, min, max, extra = "") => `
    <label class="trainer-setting" for="trainer-${id}">
      <span>${label}</span>${extra}
      <input id="trainer-${id}" data-setting="${id}" type="range" min="${min}" max="${max}" value="${Number(settings[id])}">
      <output for="trainer-${id}"></output>
    </label>`;
  return `
    <div class="trainer-heading">
      <div class="page-heading-row"><h1 class="page-title">Aim Assist</h1></div>
      <p class="page-sub">The KDM aim trainer. Four 60-second orb scenarios, each with its own leaderboards.</p>
    </div>
    <div class="trainer-drills" role="group" aria-label="Scenario">
      ${Object.entries(DRILLS).map(([id, drill]) => `
        <button type="button" class="trainer-drill" data-drill="${id}">
          <strong>${drill.name}</strong><span>Best <b data-best="${id}"></b></span><em>${drill.brief}</em>
        </button>`).join("")}
    </div>
    <div class="trainer-bar">
      <div class="trainer-levels" role="group" aria-label="Difficulty">
        ${Object.entries({ ...DIFFICULTIES, [CUSTOM]: { name: "Custom" } }).map(([id, level]) => `<button type="button" data-level="${id}">${level.name}</button>`).join("")}
      </div>
      <div class="trainer-custom">
        <label>Size <select data-setting="size">${options(Object.keys(SIZES), settings.size)}</select></label>
        <label>Speed <select data-setting="speed">${options(Object.keys(SPEEDS), settings.speed)}</select></label>
        <label>Length <select data-setting="length">${options(Object.keys(LENGTHS), settings.length)}</select></label>
      </div>
      <div class="trainer-info">
        <p id="trainer-setup"></p>
        <button type="button" id="trainer-sens-link">Sensitivity: <span></span> per 360° <u>Change</u></button>
      </div>
      <button type="button" class="trainer-start" id="trainer-start">Start</button>
    </div>
    <p class="trainer-message" id="trainer-message" role="status"></p>
    <div class="trainer-grid">
    <div class="trainer-frame">
      <div class="trainer-stage" id="trainer-stage">
        <canvas aria-label="Aim Assist arena"></canvas>
        <div class="trainer-crosshair" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>
        <div class="trainer-hud" hidden>
          <div class="trainer-readout">
            <span><small>Time</small><b data-hud="time"></b></span>
            <span><small data-hud="unit"></small><b data-hud="score"></b></span>
            <span><small>Hits</small><b data-hud="accuracy"></b></span>
          </div>
          <div class="trainer-count"><b data-hud="count"></b><strong data-hud="name"></strong><span data-hud="brief"></span><em data-hud="ranked"></em></div>
          <div class="trainer-result" role="status" hidden></div>
          <p class="trainer-keys"><kbd>R</kbd> restart <kbd>Esc / Y</kbd> leave</p>
        </div>
      </div>
    </div>
    <section class="trainer-side" aria-labelledby="trainer-board-title">
      <div class="trainer-side-head">
        <h2 id="trainer-board-title">Leaderboard</h2>
        <div class="trainer-levels trainer-tabs" role="group" aria-label="Whose runs">
          <button type="button" data-board="kdm">KDM</button><button type="button" data-board="you">Your runs</button>
        </div>
      </div>
      <div class="trainer-board"></div>
      <div class="trainer-account">
        <p id="trainer-account-text" role="status"></p>
        <button type="button" id="trainer-account"></button>
      </div>
      <div class="trainer-own"><h2>Your runs</h2><div></div></div>
    </section>
    <section aria-labelledby="trainer-settings-title">
      <h2 id="trainer-settings-title" class="sr-only">Settings</h2>
      <div class="trainer-settings">
      <label class="trainer-setting" for="trainer-dpi"><span>Mouse DPI</span>
        <input id="trainer-dpi" data-setting="dpi" type="number" inputmode="numeric" min="${DPI_RANGE[0]}" max="${DPI_RANGE[1]}" step="50" value="${Number(settings.dpi)}"></label>
      ${slider("sens", "BF6 Mouse sensitivity", 1, 100)}
      <div class="trainer-setting trainer-turn">
        <span>360° turn</span>
        <output id="trainer-turn" for="trainer-dpi trainer-sens"></output>
      </div>
      ${slider("fov", "Field of view", 70, 120)}
      <label class="trainer-setting" for="trainer-text"><span>In-game text size</span>
        <select id="trainer-text" data-setting="text">${options(Object.keys(TEXT_SIZES), settings.text)}</select></label>
      <div class="trainer-setting"><span>Hit sound</span>
        <select data-setting="sound" aria-label="Hit sound">${options(["impact", "steel", "crack"], settings.sound)}</select>
        <input data-setting="volume" type="range" min="0" max="100" value="${Number(settings.volume)}" aria-label="Volume" title="Volume">
        <output></output></div>
      ${slider("crossSize", "Crosshair size", 1, 5, reset("crossSize", "Crosshair size"))}
      ${slider("crossWidth", "Crosshair thickness", 1, 5, reset("crossWidth", "Crosshair thickness"))}
      <div class="trainer-setting"><span>Colors</span>
        <label for="trainer-crosshair">${reset("crosshair", "Crosshair color")}Crosshair <input id="trainer-crosshair" data-setting="crosshair" type="color" value="${DEFAULTS.crosshair}"></label>
        <label for="trainer-orbs">${reset("orbs", "Orb color")}Orbs <input id="trainer-orbs" data-setting="orbs" type="color" value="${DEFAULTS.orbs}"></label></div>
      <div class="trainer-setting"><span><label for="trainer-fullscreen">Start in fullscreen</label></span>
        <input id="trainer-fullscreen" data-setting="fullscreen" type="checkbox"${settings.fullscreen ? " checked" : ""}>
        <label for="trainer-centerDot">Center dot <input id="trainer-centerDot" data-setting="centerDot" type="checkbox"${settings.centerDot ? " checked" : ""}></label></div>
      </div>
    </section>
    </div>`;
}

/**
 * Fills `app` with the page and returns a function that takes it down again.
 * names: Discord ID -> player name. grant: what Discord sign-in came back with.
 */
export function mountAimTrainer(app, { names, profileHref, esc, grant }) {
  const { settings, log: savedLog } = loadSaved();
  let log = savedLog;
  app.innerHTML = pageHtml(settings);
  const $ = (selector) => app.querySelector(selector);
  const stage = $("#trainer-stage");
  const canvas = $("canvas");
  const hud = $(".trainer-hud");
  const result = $(".trainer-result");
  const message = $("#trainer-message");
  const startButton = $("#trainer-start");
  const readout = Object.fromEntries([...app.querySelectorAll("[data-hud]")].map((node) => [node.dataset.hud, node]));

  const save = () => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ settings, log }));
    } catch {
      // Private windows can refuse storage; the trainer still plays.
    }
  };

  const listening = new AbortController();
  const on = (target, type, handler) => target.addEventListener(type, handler, { signal: listening.signal });
  const stillPicture = matchMedia("(prefers-reduced-motion: reduce)");
  const scene = createScene(canvas);
  const aim = { yaw: 0, pitch: 0 };
  let run = null; // the run being played, or just finished; null on the page
  let preview = null;
  let ticket = null; // the next ranked run's seed, fetched ahead
  let boards; // undefined while loading, null when they could not be read
  let notice = ""; // what the leaderboard last had to say
  let held = false;
  let crosshairDrawn;
  let crosshairTimer;
  let last = performance.now();
  let frameId = 0;

  /* ---------- page ---------- */

  function renderChoice() {
    const { drill, level } = settings;
    const setup = setupOf(settings);
    const custom = level === CUSTOM;
    for (const button of app.querySelectorAll("[data-drill], [data-level]")) {
      const active = button.dataset.drill === drill || button.dataset.level === level;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    }
    for (const node of app.querySelectorAll("[data-best]")) {
      const scores = matchingRuns(log, { ...setup, drill: node.dataset.best }).map((entry) => entry.score);
      node.textContent = scores.length ? number(Math.max(...scores)) : "–";
    }
    $(".trainer-custom").hidden = !custom;
    $('[data-setting="speed"]').disabled = !DRILLS[drill].flies;
    $("#trainer-setup").textContent = custom ? "Unranked practice"
      : `${title(setup.size)} size${DRILLS[drill].flies ? `, ${setup.speed} speed` : ""}. Ranked.`;
    renderBoard();
    startPreview();
  }

  function startPreview() {
    preview = createRun({ ...setupOf(settings), seed: 7 });
    preview.step(3.2, aim);
  }

  /**
   * Four lines around an opening that is the same at any setting, and a dot in it if chosen. Everything is worked out in the
   * screen's own pixels, as a line that covers half of one looks dim and blurred.
   */
  function renderCrosshair() {
    const box = stage.getBoundingClientRect();
    const size = CROSSHAIR.sizes[settings.crossSize - 1];
    const thickness = CROSSHAIR.widths[settings.crossWidth - 1];
    const color = $("#trainer-crosshair").value;
    const key = [box.left, box.top, box.width, box.height, devicePixelRatio, size, thickness, settings.centerDot, color].join();
    if (key === crosshairDrawn) return;
    crosshairDrawn = key;
    const odd = (length) => 2 * Math.round((length * devicePixelRatio - 1) / 2) + 1;
    const width = odd(thickness);
    const open = (odd(CROSSHAIR.opening) - width) / 2;
    const long = (odd(size) - odd(CROSSHAIR.opening)) / 2;
    const middle = (start, length) => Math.floor((start + length / 2) * devicePixelRatio + 0.01);
    const dot = odd(CROSSHAIR.dot);
    const inset = (width - dot) / 2;
    const x = middle(box.left, box.width) - (width - 1) / 2;
    const y = middle(box.top, box.height) - (width - 1) / 2;
    const cross = $(".trainer-crosshair");
    cross.style.color = color;
    cross.lastElementChild.hidden = !settings.centerDot;
    cross.style.setProperty("--pixel", `${1 / devicePixelRatio}px`);
    [[x, y - open - long, width, long], [x, y + width + open, width, long], [x - open - long, y, long, width], [x + width + open, y, long, width], [x + inset, y + inset, dot, dot]]
      .forEach(([left, top, wide, high], index) => Object.assign(cross.children[index].style, {
        left: `${left / devicePixelRatio - box.left}px`, top: `${top / devicePixelRatio - box.top}px`,
        width: `${wide / devicePixelRatio}px`, height: `${high / devicePixelRatio}px`
      }));
  }

  function renderSettings() {
    for (const input of app.querySelectorAll('input[type="range"][data-setting]')) {
      input.nextElementSibling.textContent = input.value;
    }
    const inches = inchesPer360(settings.sens, settings.dpi);
    const cm = (inches * 2.54).toFixed(1);
    $("#trainer-turn").innerHTML = `<b>${inches.toFixed(1)}</b> in <b>${cm}</b> cm`;
    $("#trainer-sens-link span").textContent = `${cm} cm`;
    for (const name of ["crosshair", "orbs"]) $(`#trainer-${name}`).value = settings[name];
    for (const button of app.querySelectorAll("[data-reset]")) {
      button.style.visibility = settings[button.dataset.reset] === DEFAULTS[button.dataset.reset] ? "hidden" : "";
    }
    renderCrosshair();
    stage.style.setProperty("--text-size", TEXT_SIZES[settings.text]);
    setVolume(settings.volume / 100);
  }

  /* ---------- leaderboard ---------- */

  const boardName = ({ drill, level }) => `${DRILLS[drill].name} ${DIFFICULTIES[level].name}`;

  /** The player's own runs at the chosen setup: where they stand, how they are going, and the best ones. */
  function ownRunsHtml() {
    const { unit } = DRILLS[settings.drill];
    const runs = matchingRuns(log, setupOf(settings));
    const stat = (label, value) => `<span>${label} <b>${value}</b></span>`;
    if (!runs.length) {
      return `<p class="muted">${setupOf(settings).seconds === Infinity ? "Endless runs are not kept. Choose a length to track your progress." : "No runs yet. Play this setup to start tracking your progress."}</p>`;
    }
    const scores = runs.map((entry) => entry.score);
    const recent = scores.slice(-RECENT);
    const top = [...runs].sort((a, b) => b.score - a.score).slice(0, OWN_ROWS);
    return `
      <p class="trainer-stats">${stat("Best", number(Math.max(...scores)))}${stat(averageLabel(recent.length), number(mean(recent)))}${stat("Runs", number(runs.length))}</p>
      ${runs.length > 1 ? chart(scores.slice(-CHART_RUNS)) : ""}
      <div class="table-wrap"><table>
        <thead><tr><th class="num">#</th><th class="num">${title(unit)}</th><th class="num">Hits</th><th class="num">Played</th></tr></thead>
        <tbody>${top.map((entry, index) => `<tr class="${entry === runs.at(-1) ? "trainer-me" : ""}"><td class="num">${index + 1}</td>
          <td class="num">${number(entry.score)}</td><td class="num">${percent(entry.hits, entry.shots)}</td>
          <td class="num">${new Date(entry.at).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</td></tr>`).join("")}</tbody>
      </table></div>`;
  }

  const playerHtml = ({ discordId, name }) =>
    names.has(discordId) ? `<a href="${esc(profileHref(discordId))}">${esc(names.get(discordId))}</a>` : esc(name);

  /** Where a posted score stands, and who is next. */
  function standing({ drill, level }, { score, rank }) {
    const rows = boards[drill][level];
    const mine = rows[rank - 1];
    if (!mine) return "Saved, but hidden while your BF6 profile is not on the site";
    const other = rows[rank === 1 ? 1 : rank - 2];
    const apart = other && Math.abs(other.score - mine.score);
    const { unit } = DRILLS[drill];
    const place = score < mine.score ? `Your posted ${number(mine.score)} is #${rank} in KDM` : `#${rank} in KDM`;
    if (!other) return place;
    const gap = apart ? `${number(apart)} ${apart === 1 ? unit.replace(/s$/, "") : unit} ${rank === 1 ? "ahead of" : "behind"}` : "level with";
    return `${place}, ${gap} ${names.get(other.discordId) ?? other.name}`;
  }

  function renderBoard() {
    const { drill, level, board } = settings;
    for (const button of app.querySelectorAll("[data-board]")) {
      const active = button.dataset.board === board;
      button.classList.toggle("active", active);
      button.setAttribute("aria-pressed", String(active));
    }
    const me = signedInAs();
    const pending = pendingRuns();
    const [first] = pending;
    const account = $("#trainer-account");
    account.className = me ? "share-button" : "trainer-discord";
    account.innerHTML = me ? (first ? "Post" : "Sign out") : `${first ? "Post" : "Sign in"} with ${DISCORD_LOGO}`;
    $("#trainer-account-text").textContent = notice
      || (first ? `${pending.length > 1 ? `Your best runs on ${pending.length} leaderboards are` : `Your ${boardName(first)} run (${number(first.score)}) is`} ready to post.${me ? "" : " Runs are saved; names and scores are public."}`
        : !me ? "KDM members can sign in to post ranked runs. Runs are saved; names and scores are public."
        : names.has(me) ? `Signed in as ${names.get(me)}`
        : `Signed in as ${discordName()}. To show your BF6 profile, run /bf6-link in the KDM server.`);
    const rows = (boards?.[drill]?.[level] ?? []).map((row, index) => ({ ...row, rank: index + 1 }));
    const open = Array.from({ length: Math.max(0, BOARD_ROWS - rows.length) }, (_, index) =>
      `<tr class="trainer-open"><td class="num">${rows.length + index + 1}</td><td colspan="3">${boards ? "Open" : "&nbsp;"}</td></tr>`).join("");
    const isMine = (row) => me && row.mine;
    const shown = rows.filter((row) => row.rank <= BOARD_ROWS || isMine(row));
    const side = $(".trainer-side");
    side.dataset.view = board;
    side.classList.toggle("custom", level === CUSTOM);
    $(".trainer-own div").innerHTML = ownRunsHtml();
    $(".trainer-board").innerHTML = level === CUSTOM
      ? `<p class="muted">Custom runs are for practice. Choose ${Object.values(DIFFICULTIES).map(({ name }) => name).join(", ").replace(/, (?=\w+$)/, " or ")} to see its leaderboard.</p>`
      : boards === null
      ? `<p class="muted">The leaderboard is not available right now. You can still play.</p>`
        : `<div class="table-wrap"><table>
            <thead><tr><th class="num">#</th><th class="trainer-name">Player</th><th class="num">${title(DRILLS[drill].unit)}</th><th class="num">Hits</th></tr></thead>
            <tbody>${shown.map((row) => `<tr class="${isMine(row) ? "trainer-me" : ""}"><td class="num">${row.rank}</td>
              <td class="trainer-name" title="${esc(names.get(row.discordId) ?? row.name)}">${playerHtml(row)}</td>
              <td class="num">${number(row.score)}</td><td class="num">${percent(row.hits, row.shots)}</td></tr>`).join("")}${open}</tbody>
          </table></div>`;
  }

  async function loadBoards() {
    boards = await fetchBoards().catch(() => null);
    if (!listening.signal.aborted) renderBoard();
  }

  /** Sends the waiting runs. Returns a line about the run on `board`, for the result card. */
  async function postPending(board) {
    let line;
    const lines = [];
    for (const pending of pendingRuns()) {
      let said;
      try {
        const posted = await postRun(pending);
        dropPending(pending);
        boards = posted.boards;
        said = standing(pending, posted);
        lines.push(`${boardName(pending)}: ${said}`);
      } catch (error) {
        said = problemText(error);
        lines.push(said);
        // Anything else would stop the other runs too; they stay for another try.
        if (!["run_expired", "invalid_run"].includes(error.code)) {
          line ??= said;
          break;
        }
        dropPending(pending);
      }
      if (pending.drill === board?.drill && pending.level === board.level) line = said;
    }
    notice = lines.join(". ");
    if (!listening.signal.aborted) renderBoard();
    return line;
  }

  /** The seed for a ranked run, or { unranked: why } when the run cannot count. */
  async function takeTicket() {
    const { drill, level } = settings;
    if (level === CUSTOM) return { unranked: "Unranked practice" };
    const ready = ticket;
    ticket = null;
    if (ready?.drill === drill && ready.level === level && Date.now() - ready.at < TICKET_FRESH) return ready;
    const fresh = await fetchTicket(drill, level).catch(() => null);
    if (!fresh) return { unranked: "Unranked: the leaderboard could not be reached" };
    // A page left open across an update would play by old rules.
    return fresh.rules === DRILLS[drill].rules ? fresh : { unranked: "Unranked: Aim Assist was updated. Reload the page to post runs" };
  }

  async function rank(finished) {
    const line = result.querySelector("[data-rank]");
    const { drill, level, score } = finished;
    const { ticket: id, rules, at, unranked } = finished.ticket;
    if (unranked) {
      line.textContent = unranked;
    } else if (score > 0) {
      keepPending({ ticket: id, rules, at, shots: finished.fired, settings: finished.settings, drill, level, score });
      notice = "";
      renderBoard();
      line.textContent = signedInAs() ? "Posting…" : "Press Y to go back and post your best score with Discord";
      if (signedInAs()) line.textContent = await postPending({ drill, level });
    }
  }

  /* ---------- playing ---------- */

  let opening;

  function begin(ranked, pause = 0) {
    const { drill, level } = settings;
    run = createRun({
      ...setupOf(settings), seed: ranked.seed ?? newSeed(),
      onHit: (orb, popped) => {
        playHit(popped);
        if (popped) scene.burst(orb.position, orb.radius);
      }
    });
    Object.assign(aim, { yaw: 0, pitch: 0 });
    scene.clearSparks();
    result.hidden = true;
    readout.unit.textContent = title(run.def.unit);
    readout.name.textContent = `${run.def.name} ${level === CUSTOM ? "Custom" : DIFFICULTIES[level].name}`;
    readout.brief.textContent = run.def.brief;
    readout.ranked.textContent = ranked.unranked ?? (signedInAs() ? "Ranked" : "Ranked. You can sign in and post after the run");
    readout.ranked.classList.toggle("warn", Boolean(ranked.unranked) && level !== CUSTOM);
    last = performance.now();
    Object.assign(run, { ticket: ranked, level, pause, settings: { dpi: settings.dpi, sens: settings.sens, fov: settings.fov } });
    // Have the next seed at hand, so a restart does not wait for it.
    if (!ranked.unranked) fetchTicket(drill, level).then((next) => { if (next.rules === DRILLS[drill].rules) ticket = next; }, () => {});
  }

  async function restart() {
    const current = run;
    const ranked = await takeTicket();
    if (run === current && run) begin(ranked);
  }

  /** Recent scores at one setup, oldest first, with the best as a dashed line. */
  function chart(scores) {
    const [width, height, edge] = [424, 72, 7];
    const [low, high] = [Math.min(...scores), Math.max(...scores)];
    const x = (index) => edge + (index * (width - 2 * edge)) / (scores.length - 1);
    const y = (score) => (high === low ? height / 2 : edge + ((high - score) * (height - 2 * edge)) / (high - low));
    const end = scores.length - 1;
    return `<div class="trainer-chart"><svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Your last ${scores.length} scores: ${scores.map(number).join(", ")}">
        <path class="top" d="M0 ${y(high)}H${width}"/>
        <path d="M${scores.map((score, index) => `${x(index).toFixed(1)} ${y(score).toFixed(1)}`).join("L")}"/>
        <circle cx="${x(end)}" cy="${y(scores[end])}" r="5"/>
      </svg>
      <small>Your last ${scores.length} runs. Dashed line: the best of them.</small></div>`;
  }

  /** The finished run against the player's earlier ones at the same setup. */
  function comparison(before) {
    if (!before.length) return `<p>Your first run at this setup. Play again to start comparing.</p>`;
    const recent = before.slice(-RECENT);
    const accuracy = Math.round(run.accuracy * 100);
    const tile = (label, usual, now, suffix = "") => {
      const change = Math.round(now) - Math.round(usual);
      const word = change ? `${change > 0 ? "+" : "−"}${number(Math.abs(change))}${suffix}` : "same";
      return `<div><small>${label}</small><b>${number(usual)}${suffix}</b><span class="${change > 0 ? "up" : ""}">${word}</span></div>`;
    };
    const best = Math.max(...before.map((entry) => entry.score));
    return `
      <div class="trainer-compare">
        ${tile(run.score > best ? "Previous best" : "Your best", best, run.score)}
        ${tile(averageLabel(recent.length), mean(recent.map((entry) => entry.score)), run.score)}
        ${tile("Usual hits", mean(recent.map((entry) => (entry.shots ? (entry.hits / entry.shots) * 100 : 0))), accuracy, "%")}
      </div>
      ${chart([...before.map((entry) => entry.score), run.score].slice(-CHART_RUNS))}`;
  }

  function finish() {
    const before = matchingRuns(log, run);
    log = addRun(log, runRecord(run, Date.now()));
    save();
    const newBest = before.length > 0 && before.every((entry) => run.score > entry.score);
    const detail = run.def.unit === "damage"
      ? `On target ${percent(run.onTarget, run.seconds)} of the time`
      : `${run.def.unit === "points" ? `${number(run.popped)} orbs, ` : ""}${percent(run.hits, run.shots)} of shots hit${run.popped ? `, ${(run.seconds / run.popped).toFixed(2)} s per orb` : ""}`;
    result.innerHTML = `
      <p>${run.def.name} <span>${run.level === CUSTOM ? `Custom ${customLabel(run)}` : DIFFICULTIES[run.level].name}</span></p>
      <strong>${number(run.score)} <small>${run.def.unit}</small></strong>
      ${newBest ? `<p class="best">New best</p>` : ""}
      <p>${detail}</p>
      ${comparison(before)}
      <p class="trainer-rank" data-rank></p>
      <div class="trainer-next"><span><kbd>R</kbd> Play again</span><span><kbd>Y</kbd> Scenarios and leaderboard</span></div>`;
    result.hidden = false;
    renderChoice();
    rank(run);
  }

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /** Asks for raw mouse input first. Chrome refuses any capture for about a second after Esc, so it retries. */
  async function capture() {
    for (let attempt = 0; attempt < 6 && !listening.signal.aborted; attempt += 1) {
      for (const request of [{ unadjustedMovement: true }, undefined]) {
        try {
          await canvas.requestPointerLock(request);
          return true;
        } catch (error) {
          if (error.name !== "NotSupportedError") break;
        }
      }
      await wait(300);
    }
    return false;
  }

  async function start() {
    if (startButton.disabled) return;
    startButton.disabled = true;
    message.textContent = "";
    startAudio();
    opening = await takeTicket();
    const captured = canvas.requestPointerLock ? await capture() : false;
    startButton.disabled = false;
    if (!captured) message.textContent = CAPTURE_FAILED;
  }

  function leaveFullscreen() {
    if (document.fullscreenElement === stage) document.exitFullscreen().catch(() => {});
  }

  function setPlaying(playing) {
    document.documentElement.classList.toggle("trainer-playing", playing);
    hud.hidden = !playing;
    held = false;
    if (playing) {
      begin(opening, START_PAUSE);
      // Only once the mouse is captured: both need the click's permission, and going
      // fullscreen uses it up. Refused, the run plays in the window.
      if (settings.fullscreen) stage.requestFullscreen?.().then(() => run || leaveFullscreen(), () => {});
    } else {
      // A long practice run left early, or an endless one, still says how it went.
      if (run?.level === CUSTOM && !run.done && run.t > 0) {
        message.textContent = `${run.def.name}: ${number(run.score)} ${run.def.unit}, ${percent(run.hits, run.shots)} of shots hit in ${clock(run.t)}.`;
      }
      run = null;
      Object.assign(aim, { yaw: 0, pitch: 0 });
      scene.clearSparks();
      leaveFullscreen();
      if (boards === null) loadBoards();
    }
  }

  function updateHud() {
    const set = (node, text) => {
      if (node.textContent !== text) node.textContent = text;
    };
    const played = Math.max(0, run.t);
    const left = Math.ceil(run.seconds - played);
    set(readout.time, clock(left === Infinity ? played : left));
    readout.time.classList.toggle("ending", left <= ENDING);
    if (left < run.left && left <= TICKS && left > 0) playTick();
    run.left = left;
    set(readout.score, number(run.score));
    set(readout.accuracy, percent(run.hits, run.shots));
    set(readout.count, String(Math.ceil(-run.t)));
    readout.count.style.visibility = run.pause > 0 ? "hidden" : "";
    readout.count.parentNode.hidden = run.t >= 0;
  }

  /** The preview's orbs at their real size, turned towards the middle so that all of them fit. */
  function gather({ def, orbs }, part) {
    const half = Math.atan((Math.tan((settings.fov * Math.PI) / 360) * 9 / 16) * part * (canvas.clientWidth / canvas.clientHeight)) * (180 / Math.PI);
    const turn = ((1 - Math.min(1, (half - 2) / def.deg)) * Math.PI) / 180;
    return orbs().map((orb) => {
      const [x, y, z] = orb.position;
      const by = ((Math.atan2(x, -z) * 180) / Math.PI) * turn;
      return { ...orb, position: [x * Math.cos(by) + z * Math.sin(by), y, z * Math.cos(by) - x * Math.sin(by)] };
    });
  }

  function frame(now) {
    frameId = requestAnimationFrame(frame);
    const dt = Math.max(0, now - last) / 1000;
    last = now;
    let shown = run;
    if (run) {
      if (run.pause > 0) {
        run.pause = Math.max(0, run.pause - dt);
      } else if (!run.done) {
        run.step(dt, aim, held);
        if (run.done) {
          playEnd();
          finish();
        }
      }
      updateHud();
    } else {
      if (!stillPicture.matches) preview.step(Math.min(dt, 0.1), aim);
      if (preview.done) startPreview();
      shown = preview;
    }
    // The preview is a crop of the screen the run will fill, looking at the middle of the orbs.
    const view = run ? { ...aim, part: 1 }
      : { yaw: 0, pitch: PREVIEW_PITCH, part: canvas.clientHeight / (settings.fullscreen ? screen.height : innerHeight) };
    const orbs = run ? run.orbs() : gather(preview, view.part);
    renderCrosshair();
    scene.draw({ ...view, fov: settings.fov, color: $("#trainer-orbs").value, orbs, time: shown.t, dt });
  }

  /* ---------- input ---------- */

  on(app, "click", (event) => {
    const { reset } = event.target.dataset;
    if (reset) {
      const input = $(`#trainer-${reset}`);
      input.value = DEFAULTS[reset];
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.focus();
      return;
    }
    const button = event.target.closest("[data-drill], [data-level], [data-board]");
    if (!button) return;
    Object.assign(settings, button.dataset);
    save();
    if (button.dataset.board) return renderBoard();
    notice = "";
    renderChoice();
  });
  on(app, "input", (event) => {
    const { setting } = event.target.dataset;
    if (!setting) return;
    const { type, value, checked } = event.target;
    // Half-typed DPI values are left alone until they make sense.
    if (setting === "dpi" && !validDpi(Number(value))) return;
    settings[setting] = type === "checkbox" ? checked : type === "range" || type === "number" ? Number(value) : value;
    save();
    renderSettings();
    if (["size", "speed", "length"].includes(setting)) renderChoice();
    if (["crossSize", "crossWidth", "centerDot", "crosshair"].includes(setting)) {
      const { classList } = $(".trainer-crosshair");
      classList.add("shown");
      clearTimeout(crosshairTimer);
      crosshairTimer = setTimeout(() => classList.remove("shown"), CROSSHAIR_SHOWN);
    }
    if (setting === "sound") {
      setSound(value);
      previewSound();
    }
  });
  on($("#trainer-dpi"), "change", (event) => {
    event.target.value = settings.dpi;
  });
  on(startButton, "click", start);
  on($("#trainer-sens-link"), "click", () => {
    $("#trainer-dpi").scrollIntoView({ block: "center" });
    $("#trainer-dpi").select();
  });
  on($("#trainer-account"), "click", async (event) => {
    event.currentTarget.disabled = true;
    notice = "";
    if (!signedInAs()) await signIn();
    else if (pendingRuns().length) await postPending();
    else signOut();
    $("#trainer-account").disabled = false;
    renderBoard();
  });
  on(document, "pointerlockchange", () => setPlaying(document.pointerLockElement === canvas));
  on(document, "mousemove", (event) => {
    if (!run) return;
    const turn = degreesPerCount(settings.sens);
    aim.yaw += event.movementX * turn;
    aim.pitch = Math.min(89, Math.max(-89, aim.pitch - event.movementY * turn));
  });
  on(document, "mousedown", (event) => {
    if (!run || event.button !== 0) return;
    held = true;
    const { shots, hits } = run;
    run.click(aim);
    if (run.shots > shots && run.hits === hits) playMiss();
  });
  on(document, "mouseup", (event) => {
    if (event.button === 0) held = false;
  });
  on(document, "keydown", (event) => {
    if (!run || event.repeat) return;
    if (event.code === "KeyR") restart();
    // Leaving by script lets the next start capture the mouse at once; Esc does not.
    if (event.code === "KeyY") document.exitPointerLock();
  });

  setSound(settings.sound);
  renderSettings();
  renderChoice();
  // After signing in, so the player's own rows come back marked. Posting returns the boards too.
  (async () => {
    if (grant) {
      try {
        await finishSignIn(grant);
        if (pendingRuns().length) await postPending();
      } catch (error) {
        notice = problemText(error);
      }
    }
    if (boards) renderBoard();
    else await loadBoards();
  })();
  if (scene) {
    frameId = requestAnimationFrame(frame);
  } else {
    startButton.disabled = true;
    message.textContent = "Aim Assist needs WebGL2, which this browser does not offer.";
  }
  if (!matchMedia("(any-pointer: fine)").matches) {
    startButton.disabled = true;
    message.textContent = "Aim Assist needs a mouse. Open this page on a computer to play.";
  }

  return () => {
    listening.abort();
    cancelAnimationFrame(frameId);
    if (document.pointerLockElement === canvas) document.exitPointerLock();
    document.documentElement.classList.remove("trainer-playing");
    leaveFullscreen();
    scene?.dispose();
  };
}
