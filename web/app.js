// Tonequill player: lists sounds, plays variations through Web Audio, follows Claude's edits live.
"use strict";

const $ = (id) => document.getElementById(id);

const state = {
  sounds: [],
  focus: null,
  current: null, // sound name
  info: null, // /api/sound response
  variation: 1,
  mute: new Set(),
  solo: null,
  lastNonce: null,
  dirty: false, // editor has unsaved text
};

const buffers = new Map(); // key → Promise<AudioBuffer>
let ctx = null;
let out = null;
const active = new Set(); // playing AudioBufferSourceNodes
let head = null; // { start, duration, offset } for the playhead
let loopTimer = null;

// ---------- audio ----------

function audio() {
  if (!ctx) {
    ctx = new AudioContext();
    out = ctx.createGain();
    out.gain.value = Number($("volume").value);
    out.connect(ctx.destination);
    ctx.onstatechange = updateUnlock;
  }
  return ctx;
}

function updateUnlock() {
  $("unlock").hidden = !!ctx && ctx.state === "running";
}

function unlock() {
  audio()
    .resume()
    .then(updateUnlock)
    .catch(() => {});
}
document.addEventListener("pointerdown", unlock, true);
document.addEventListener("keydown", unlock, true);

function muteList() {
  if (!state.info || !state.info.layers) return [];
  if (state.solo !== null) return state.info.layers.map((_, i) => i).filter((i) => i !== state.solo);
  return [...state.mute].sort((a, b) => a - b);
}

function query(v, extra = {}) {
  const q = new URLSearchParams({ name: state.current, v: String(v), t: state.info?.updated ?? "", ...extra });
  const m = muteList();
  if (m.length) q.set("mute", m.join(","));
  return q.toString();
}

function getBuffer(v) {
  const key = query(v);
  let p = buffers.get(key);
  if (!p) {
    p = fetch(`/api/render.wav?${key}`)
      .then((r) => {
        if (!r.ok) throw new Error(`render failed (${r.status})`);
        return r.arrayBuffer();
      })
      .then((data) => audio().decodeAudioData(data));
    p.catch(() => buffers.delete(key));
    buffers.set(key, p);
    if (buffers.size > 64) buffers.delete(buffers.keys().next().value);
  }
  return p;
}

function stopAll() {
  clearTimeout(loopTimer);
  loopTimer = null;
  for (const s of active) {
    try {
      s.stop();
    } catch {}
  }
  active.clear();
  head = null;
  $("playhead").hidden = true;
  markPlaying(null);
}

function startBuffer(buf, { when = 0, rate = 1, offset = 0, track = true, variation, loop = false, loopStart = 0 } = {}) {
  const c = audio();
  const src = c.createBufferSource();
  src.buffer = buf;
  src.loop = loop; // seamless: loops are rendered exactly one cycle long (songs: from loopStart to the end)
  if (loop && loopStart > 0) {
    src.loopStart = loopStart;
    src.loopEnd = buf.duration;
  }
  src.playbackRate.value = rate;
  src.connect(out);
  const at = c.currentTime + when;
  src.start(at, offset);
  active.add(src);
  src.onended = () => active.delete(src);
  if (track) {
    head = { start: at, duration: buf.duration / rate, offset: offset / rate, total: buf.duration / rate, variation, loop, loopStart: loopStart / rate };
    $("playhead").hidden = false;
    requestAnimationFrame(tick);
  }
  return { at, duration: (buf.duration - offset) / rate };
}

function tick() {
  if (!head || !ctx) return;
  let t = ctx.currentTime - head.start + head.offset;
  if (head.loop && t > head.total) t = head.loopStart + ((t - head.loopStart) % (head.total - head.loopStart));
  if (t > head.total) {
    $("playhead").hidden = true;
    head = null;
    markPlaying(null);
    return;
  }
  if (head.variation === state.variation) {
    $("playhead").hidden = false;
    $("playhead").style.left = `${Math.max(0, (t / head.total) * 100)}%`;
  } else $("playhead").hidden = true;
  requestAnimationFrame(tick);
}

function scheduleLoop(duration, again) {
  if (!$("loop").checked) return;
  loopTimer = setTimeout(again, duration * 1000 + 120);
}

async function play(v = state.variation, offset = 0) {
  if (!state.info || state.info.error) return;
  stopAll();
  try {
    const buf = await getBuffer(v);
    const loop = !!state.info.loop;
    const { duration } = startBuffer(buf, { offset, variation: v, loop, loopStart: state.info.loopStart ?? 0 });
    markPlaying(v);
    if (!loop) scheduleLoop(duration, () => play(v));
  } catch (e) {
    toast(`Could not play: ${e.message}`);
  }
}

async function playRandom() {
  if (!state.info || state.info.error) return;
  stopAll();
  const n = state.info.variations;
  const v = 1 + Math.floor(Math.random() * n);
  const j = Number($("jitter").value) || 0;
  const rate = Math.pow(2, ((Math.random() * 2 - 1) * j) / 12);
  try {
    const buf = await getBuffer(v);
    const loop = !!state.info.loop;
    const { duration } = startBuffer(buf, { rate, variation: v, loop });
    markPlaying(v);
    if (!loop) scheduleLoop(duration, playRandom);
  } catch (e) {
    toast(`Could not play: ${e.message}`);
  }
}

async function playSequence() {
  if (!state.info || state.info.error) return;
  stopAll();
  const n = state.info.variations;
  const gap = Math.max(0.04, (Number($("interval").value) || 300) / 1000);
  try {
    const bufs = await Promise.all(Array.from({ length: n }, (_, i) => getBuffer(i + 1)));
    let end = 0;
    bufs.forEach((buf, i) => {
      const { duration } = startBuffer(buf, { when: i * gap, track: i + 1 === state.variation, variation: i + 1 });
      setTimeout(() => markPlaying(i + 1), i * gap * 1000);
      end = Math.max(end, i * gap + duration);
    });
    setTimeout(() => markPlaying(null), end * 1000);
    scheduleLoop(n * gap, playSequence);
  } catch (e) {
    toast(`Could not play: ${e.message}`);
  }
}

function playMode(mode) {
  if (mode === "random") return playRandom();
  if (mode === "sequence") return playSequence();
  const v = Number(mode) || 1;
  if (state.info && v >= 1 && v <= state.info.variations) selectVariation(v);
  return play(state.variation);
}

// ---------- UI ----------

function toast(text, action) {
  const t = $("toast");
  t.textContent = text;
  if (action) {
    const b = document.createElement("button");
    b.textContent = action.label;
    b.onclick = () => {
      t.hidden = true;
      action.run();
    };
    t.append(b);
  }
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), action ? 8000 : 4000);
}

function markPlaying(v) {
  for (const b of $("vars").children) b.classList.toggle("playing", Number(b.dataset.v) === v);
}

function renderList() {
  const filter = $("search").value.trim().toLowerCase();
  const ul = $("sounds");
  ul.textContent = "";
  const items = state.sounds.filter((s) => !filter || s.name.toLowerCase().includes(filter) || (s.category ?? "").includes(filter));
  for (const s of items) {
    const li = document.createElement("li");
    li.className = (s.name === state.current ? "sel " : "") + (state.focus?.name === s.name ? "focus" : "");
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = s.name;
    const meta = document.createElement("span");
    meta.className = "meta";
    meta.textContent = s.error ? "error" : s.kind === "song" ? `♪ ${s.tempo ?? ""}${s.loop ? " ∞" : ""}` : `${s.category ?? "other"}${s.loop ? " ∞" : ""}${s.variations > 1 ? ` ×${s.variations}` : ""}`;
    li.append(name, meta);
    li.title = s.notes ?? "";
    li.onclick = () => {
      location.hash = encodeURIComponent(s.name);
    };
    ul.append(li);
  }
  $("noSounds").hidden = state.sounds.length > 0;
}

async function loadList() {
  const r = await fetch("/api/sounds").then((x) => x.json());
  state.sounds = r.sounds;
  state.focus = r.focus;
  $("ws").textContent = r.workspaceLabel;
  if (state.lastNonce === null) state.lastNonce = r.focus?.play?.nonce ?? "";
  renderList();
  return r;
}

const fmt = {
  ms: (s) => (s < 1 ? `${Math.round(s * 1000)} ms` : `${s.toFixed(2)} s`),
  db: (d, u = "dB") => (d === null || d === undefined || !isFinite(d) || d < -99 ? `−∞ ${u}` : `${d.toFixed(1)} ${u}`),
};

function metric(k, v, cls = "") {
  return `<div class="metric"><div class="k">${k}</div><div class="v ${cls}">${v}</div></div>`;
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}

function renderSound() {
  const info = state.info;
  $("empty").hidden = !!info;
  $("sound").hidden = !info;
  if (!info) return;
  $("title").textContent = info.name;
  if (!$("json").matches(":focus") && !state.dirty) $("json").value = info.raw;
  if (info.error) {
    $("category").textContent = "error";
    $("notes").textContent = "The file has a problem; fix it in Edit JSON below or ask Claude.";
    $("metrics").innerHTML = "";
    $("layers").innerHTML = "";
    $("findings").innerHTML = `<li class="error">${esc(info.error)}</li>`;
    $("editor").open = true;
    $("stripImg").removeAttribute("src");
    return;
  }
  $("category").textContent = info.category;
  $("notes").textContent = info.notes;
  const song = info.kind === "song";
  $("sfxControls").hidden = song;
  $("strip").classList.toggle("song", song);
  $("layersTitle").textContent = song ? "Instruments" : "Layers";
  $("layersHint").textContent = song
    ? "M mutes and S solos an instrument for listening; the level stays as in the full mix."
    : "M mutes and S solos a layer for listening; the level stays as in the full mix.";
  $("harmonyPanel").hidden = !song;
  $("harmony").textContent = song ? info.harmony : "";
  $("exportGodot").hidden = song;
  $("exportMidi").hidden = !song;

  const vars = $("vars");
  vars.textContent = "";
  for (let v = 1; v <= info.variations; v++) {
    const b = document.createElement("button");
    b.textContent = String(v);
    b.dataset.v = String(v);
    b.title = `Variation ${v} (${v <= 9 ? `key ${v}` : ""})`;
    b.className = v === state.variation ? "active" : "";
    b.onclick = () => {
      selectVariation(v);
      play(v);
    };
    vars.append(b);
  }
  $("random").disabled = false;
  $("sequence").disabled = info.variations < 2;

  const r = info.renders[state.variation - 1] ?? info.renders[0];
  $("axisEnd").textContent = fmt.ms(r.duration);
  const t = info.target;
  const songMetrics = info.kind === "song"
    ? metric("Tempo", `${info.tempo} BPM`) + metric("Key", esc(info.key ?? "—")) + metric("Bars", String(info.bars)) +
      metric("Loop", info.loopStart === null ? "no" : `from ${fmt.ms(info.loopStart)}`)
    : "";
  $("metrics").innerHTML =
    songMetrics +
    metric("Length", fmt.ms(r.duration)) +
    metric("Loudness", fmt.db(r.loudness, "LUFS"), r.shortfallDb > 0.5 ? "warn" : "") +
    metric("Target", t.mode === "loudness" ? `${t.target} LUFS` : t.mode) +
    metric("Peak", fmt.db(r.peakDb, "dBFS")) +
    metric("Gain", `${r.gainDb >= 0 ? "+" : ""}${r.gainDb.toFixed(1)} dB`) +
    (info.kind === "song" ? "" : metric("Pitch", r.pitch.length ? esc(r.pitch.join(" → ")) : "noise"));

  const table = $("layers");
  table.textContent = "";
  info.layers.forEach((l, i) => {
    const tr = document.createElement("tr");
    const off = l.muted || state.mute.has(i) || (state.solo !== null && state.solo !== i);
    tr.className = off ? "off" : "";
    const peak = r.layers[i]?.peakDb;
    tr.innerHTML = `<td class="lname">${esc(l.name)}</td><td class="lwave">${esc(l.wave)}</td><td class="lpeak">${l.muted ? "muted in file" : fmt.db(peak, "dBFS")}</td><td class="lbtn"></td>`;
    const cell = tr.lastElementChild;
    const m = document.createElement("button");
    m.textContent = "M";
    m.title = "Mute while listening";
    m.disabled = l.muted;
    m.className = state.mute.has(i) ? "active" : "";
    m.onclick = () => {
      if (state.mute.has(i)) state.mute.delete(i);
      else state.mute.add(i);
      state.solo = null;
      refreshAudio(true);
    };
    const s = document.createElement("button");
    s.textContent = "S";
    s.title = "Solo while listening";
    s.disabled = l.muted;
    s.className = state.solo === i ? "active" : "";
    s.onclick = () => {
      state.solo = state.solo === i ? null : i;
      refreshAudio(true);
    };
    cell.append(m, " ", s);
    table.append(tr);
  });

  const f = $("findings");
  f.innerHTML = info.findings.length
    ? info.findings.map((x) => `<li class="${x.level}">${esc(x.text)}</li>`).join("")
    : `<li class="good">No problems found.</li>`;
  refreshStrip();
}

function refreshStrip() {
  if (!state.info || state.info.error) return;
  const w = Math.round(($("strip").clientWidth || 900) * Math.min(2, window.devicePixelRatio || 1));
  $("stripImg").src = `/api/strip.png?${query(state.variation, { w: String(w) })}`;
}

function refreshAudio(replay) {
  renderSound();
  if (replay) play(state.variation);
}

function selectVariation(v) {
  state.variation = v;
  for (const b of $("vars").children) b.classList.toggle("active", Number(b.dataset.v) === v);
  if (state.info && !state.info.error) {
    const r = state.info.renders[v - 1];
    if (r) renderSound();
  }
}

async function loadSound(name, { keepState = false } = {}) {
  const res = await fetch(`/api/sound?name=${encodeURIComponent(name)}`);
  if (!res.ok) {
    state.info = null;
    renderSound();
    return;
  }
  const info = await res.json();
  if (name !== state.current) return;
  if (!keepState) {
    state.variation = 1;
    state.mute.clear();
    state.solo = null;
    state.dirty = false;
    $("saveError").textContent = "";
    $("exportResult").textContent = "";
  }
  if (!info.error && state.variation > info.variations) state.variation = 1;
  if (info.layers) {
    for (const i of [...state.mute]) if (i >= info.layers.length) state.mute.delete(i);
    if (state.solo !== null && state.solo >= info.layers.length) state.solo = null;
  }
  state.info = info;
  renderSound();
}

async function select(name) {
  if (!name) return;
  if (name !== state.current) {
    stopAll();
    state.current = name;
    state.info = null;
    renderList();
    await loadSound(name);
  }
}

// ---------- live updates ----------

function connect() {
  const es = new EventSource("/api/events");
  es.onopen = () => {
    $("status").classList.add("on");
    $("status").title = "Live updates: connected";
  };
  es.onerror = () => {
    $("status").classList.remove("on");
    $("status").title = "Live updates: reconnecting…";
  };
  es.addEventListener("change", async (e) => {
    const { name } = JSON.parse(e.data);
    await loadList();
    // A song also re-renders when a sound effect it uses changes.
    if (name === state.current || state.info?.sounds?.includes(name)) {
      await loadSound(state.current, { keepState: true });
      if ($("autoplay").checked) play(state.variation);
    }
  });
  es.addEventListener("focus", async (e) => {
    const focus = JSON.parse(e.data);
    state.focus = focus;
    renderList();
    const nonce = focus.play?.nonce;
    const fresh = nonce && nonce !== state.lastNonce;
    if (fresh) state.lastNonce = nonce;
    if ($("follow").checked) {
      if (focus.name !== state.current) location.hash = encodeURIComponent(focus.name);
      await select(focus.name);
      if (fresh) {
        if (!ctx || ctx.state !== "running") toast(`Claude sent "${focus.name}". Click anywhere to enable sound, then press Space.`);
        else playMode(focus.play.variation);
      }
    } else if (fresh) {
      toast(`Claude wants you to hear "${focus.name}".`, {
        label: "Play",
        run: async () => {
          location.hash = encodeURIComponent(focus.name);
          await select(focus.name);
          playMode(focus.play.variation);
        },
      });
    }
  });
}

// ---------- actions ----------

async function save() {
  if (!state.current) return;
  $("saveError").textContent = "";
  const r = await fetch("/api/save", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: state.current, text: $("json").value }),
  });
  const j = await r.json();
  if (!r.ok) {
    $("saveError").textContent = j.error ?? "Save failed";
    return;
  }
  state.dirty = false;
  await loadSound(state.current, { keepState: true });
  if ($("autoplay").checked) play(state.variation);
}

async function undo() {
  if (!state.current) return;
  const r = await fetch("/api/undo", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: state.current }),
  }).then((x) => x.json());
  state.dirty = false;
  if (!r.undone) toast("Nothing to undo.");
  await loadSound(state.current, { keepState: true });
}

async function exportAs(format) {
  if (!state.current) return;
  $("exportResult").textContent = "Exporting…";
  const r = await fetch("/api/export", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: state.current, format }),
  });
  const j = await r.json();
  $("exportResult").textContent = r.ok ? `Saved ${j.paths.join(", ")}` : (j.error ?? "Export failed");
}

$("play").onclick = () => play(state.variation);
$("stop").onclick = stopAll;
$("random").onclick = playRandom;
$("sequence").onclick = playSequence;
$("save").onclick = save;
$("undo").onclick = undo;
$("exportWav").onclick = () => exportAs("wav");
$("exportGodot").onclick = () => exportAs("godot-randomizer");
$("exportMidi").onclick = () => exportAs("midi");
$("search").oninput = renderList;
$("unlock").onclick = unlock;
$("volume").oninput = () => {
  if (out) out.gain.value = Number($("volume").value);
};
$("loop").onchange = () => {
  if (!$("loop").checked) clearTimeout(loopTimer);
};
$("json").oninput = () => (state.dirty = true);
$("json").onkeydown = (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
    e.preventDefault();
    save();
  } else if (e.key === "Tab") {
    e.preventDefault();
    const t = e.target;
    const s = t.selectionStart;
    t.setRangeText("  ", s, t.selectionEnd, "end");
    state.dirty = true;
  }
};
$("strip").onclick = (e) => {
  if (!state.info || state.info.error) return;
  const r = state.info.renders[state.variation - 1];
  const rect = $("strip").getBoundingClientRect();
  const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  play(state.variation, frac * r.duration);
};

document.addEventListener("keydown", (e) => {
  if (e.target.matches("input, textarea, select") || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === " ") {
    e.preventDefault();
    play(state.variation);
  } else if (e.key === "Escape") stopAll();
  else if (e.key.toLowerCase() === "r") playRandom();
  else if (e.key.toLowerCase() === "s") playSequence();
  else if (/^[1-9]$/.test(e.key) && state.info && Number(e.key) <= state.info.variations) {
    selectVariation(Number(e.key));
    play(Number(e.key));
  }
});

let resizeTimer = null;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(refreshStrip, 200);
});
window.addEventListener("hashchange", () => select(decodeURIComponent(location.hash.slice(1))));

(async () => {
  audio();
  updateUnlock();
  const r = await loadList();
  connect();
  const fromHash = decodeURIComponent(location.hash.slice(1));
  const start = fromHash || r.focus?.name || r.sounds[0]?.name;
  if (start && start !== fromHash) location.hash = encodeURIComponent(start);
  else if (start) select(start);
})();
