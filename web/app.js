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

// Fetches and decodes /api/render.wav once per query (the query carries the file's stamp).
function loadBuffer(q) {
  let p = buffers.get(q);
  if (!p) {
    p = fetch(`/api/render.wav?${q}`)
      .then((r) => {
        if (!r.ok) throw new Error(`render failed (${r.status})`);
        return r.arrayBuffer();
      })
      .then((data) => audio().decodeAudioData(data));
    p.catch(() => buffers.delete(q));
    buffers.set(q, p);
    if (buffers.size > 64) buffers.delete(buffers.keys().next().value);
  }
  return p;
}

function getBuffer(v) {
  return loadBuffer(query(v));
}

function stopAll() {
  adHalt();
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

function startBuffer(buf, { when = 0, rate = 1, offset = 0, track = true, variation, loop = false, loopStart = 0, dest = null } = {}) {
  const c = audio();
  const src = c.createBufferSource();
  src.buffer = buf;
  src.loop = loop; // seamless: loops are rendered exactly one cycle long (songs: from loopStart to the end)
  if (loop && loopStart > 0) {
    src.loopStart = loopStart;
    src.loopEnd = buf.duration;
  }
  src.playbackRate.value = rate;
  src.connect(dest ?? out);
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
    if (ab.id) {
      // A/B: both versions run in sync and the switch only moves the volume, so the same moment is compared.
      const bbuf = await loadBuffer(versionQuery(v));
      const c = audio();
      const when = 0.03;
      ab.gainA = c.createGain();
      ab.gainB = c.createGain();
      ab.gainA.connect(out);
      ab.gainB.connect(out);
      ab.gainA.gain.value = ab.side === "A" ? 1 : 0;
      ab.gainB.gain.value = ab.side === "B" ? 1 : 0;
      const a = startBuffer(buf, { when, offset, variation: v, loop, loopStart: state.info.loopStart ?? 0, dest: ab.gainA });
      const b = startBuffer(bbuf, { when, offset: Math.min(offset, bbuf.duration), track: false, loop: ab.info?.loop ?? loop, loopStart: ab.info?.loopStart ?? 0, dest: ab.gainB });
      markPlaying(v);
      if (!loop) scheduleLoop(Math.max(a.duration, b.duration), () => play(v));
      return;
    }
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

// ---------- dialogue: a line spoken with a voice ----------

async function say(text = $("sayText").value) {
  if (!state.info?.voice || !text.trim()) return;
  stopAll();
  const q = new URLSearchParams({ name: state.current, text, t: state.info.updated });
  if ($("sayRate").value) q.set("rate", $("sayRate").value);
  try {
    const buf = await fetch(`/api/speech.wav?${q}`)
      .then((r) => {
        if (!r.ok) throw new Error(`render failed (${r.status})`);
        return r.arrayBuffer();
      })
      .then((d) => audio().decodeAudioData(d));
    startBuffer(buf, { track: false });
  } catch (e) {
    toast(`Could not speak: ${e.message}`);
  }
}

$("say").onclick = () => say();
$("sayText").onkeydown = (e) => {
  if (e.key === "Enter") say();
};
$("exportVoice").onclick = () => exportAs("godot-voice");

// ---------- A/B: compare with an earlier version ----------

const ab = {
  versions: [], // from /api/history: { id, at, changes, diff }
  id: null, // the version playing as B
  side: "A",
  info: null, // B's length, level and loop (from /api/version)
  gainA: null,
  gainB: null,
};

function versionQuery(v) {
  return String(new URLSearchParams({ name: state.current, v: String(v), version: ab.id }));
}

function ago(ms) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(ms).toLocaleDateString();
}

async function loadVersions() {
  if (!state.current || !state.info) return;
  try {
    const r = await fetch(`/api/history?name=${encodeURIComponent(state.current)}`).then((x) => x.json());
    ab.versions = r.versions ?? [];
  } catch {
    ab.versions = [];
  }
  if (ab.id && !ab.versions.some((v) => v.id === ab.id)) setCompare(null);
  renderCompare();
}

async function setCompare(id) {
  const wasPlaying = active.size > 0;
  ab.id = id || null;
  ab.side = "A";
  ab.info = null;
  renderCompare();
  if (ab.id) {
    try {
      const q = new URLSearchParams({ name: state.current, id: ab.id, v: String(state.variation) });
      ab.info = await fetch(`/api/version?${q}`).then((x) => x.json());
    } catch {}
    renderCompare();
  }
  refreshStrip();
  if (wasPlaying) play(state.variation);
}

function setSide(side) {
  if (!ab.id) return;
  ab.side = side;
  const c = audio();
  // A 10 ms crossfade: no click, but no audible gap either.
  if (ab.gainA) ab.gainA.gain.setTargetAtTime(side === "A" ? 1 : 0, c.currentTime, 0.003);
  if (ab.gainB) ab.gainB.gain.setTargetAtTime(side === "B" ? 1 : 0, c.currentTime, 0.003);
  renderCompare();
  refreshStrip();
}

async function restoreB() {
  if (!ab.id) return;
  const r = await fetch("/api/restore", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: state.current, id: ab.id }),
  });
  const j = await r.json();
  if (!r.ok) return toast(j.error ?? "Restore failed");
  toast("Restored B as the current version (Undo brings the other one back).");
  stopAll();
  ab.id = null;
  await loadSound(state.current, { keepState: true });
}

function renderCompare() {
  const info = state.info;
  const show = !!info && !info.error && ab.versions.length > 0;
  $("comparePanel").hidden = !show;
  if (!show) return;
  const sel = $("versions");
  sel.textContent = "";
  const off = document.createElement("option");
  off.value = "";
  off.textContent = `Off · ${ab.versions.length} earlier version${ab.versions.length === 1 ? "" : "s"}`;
  sel.append(off);
  ab.versions.forEach((v, i) => {
    const o = document.createElement("option");
    o.value = v.id;
    const what = v.changes < 0 ? "unreadable" : v.changes === 0 ? "same as now" : `${v.changes}${v.changes >= 40 ? "+" : ""} change${v.changes === 1 ? "" : "s"}`;
    o.textContent = `−${i + 1} · ${ago(v.at)} · ${what}`;
    sel.append(o);
  });
  sel.value = ab.id ?? "";
  $("abGroup").hidden = !ab.id;
  $("restoreB").hidden = !ab.id;
  $("abA").classList.toggle("active", ab.side === "A");
  $("abB").classList.toggle("active", ab.side === "B");
  const v = ab.versions.find((x) => x.id === ab.id);
  const bi = ab.info;
  $("abInfo").textContent = !ab.id
    ? "Pick an earlier version to hear it against now."
    : `B: ${bi ? `${fmt.ms(bi.duration)}, ${fmt.db(bi.loudness, "LUFS")}` : "…"} · press B to switch while it plays`;
  const ul = $("abDiff");
  ul.hidden = !v || !v.diff.length;
  ul.innerHTML = v
    ? v.diff.map((d) => `<li><span class="path">${esc(d.path)}</span>: ${esc(d.from)} → <span class="to">${esc(d.to)}</span></li>`).join("")
    : "";
}

$("versions").onchange = (e) => setCompare(e.target.value);
$("abA").onclick = () => setSide("A");
$("abB").onclick = () => setSide("B");
$("restoreB").onclick = restoreB;

// ---------- adaptive music: stems and clips, played the way the Godot export plays them ----------

const AD_FADE = 1.5; // seconds an intensity change takes (as tonequill_music.gd)
const ad = {
  playing: false,
  level: null, // intensity level name
  cur: null, // the clip playing (or about to): { name, info, bus, voices, t0 }
  pending: null, // { to, at, via } while a switch waits for its moment
  queued: null, // a clip asked for while a switch was pending
  shown: null, // clip whose piano roll the strip shows
  live: new Set(), // every started clip, for stopping
  timers: [],
  gen: 0, // bumped on stop, so late async work is dropped
};

const adInfo = () => state.info?.adaptive ?? null;
const adClip = (name) => adInfo()?.clips.find((c) => c.name === name) ?? null;
const adBeat = () => 60 / state.info.tempo;
const adBar = () => adBeat() * adInfo().beats;

function adStemOn(stem) {
  const a = adInfo();
  if (!stem || !a?.levels.length || ad.level === null) return true;
  return a.levels.find((l) => l.name === ad.level)?.stems.includes(stem) ?? true;
}

// The rule for a switch: most specific first, like Godot.
function adTransition(from, to) {
  const ts = adInfo().transitions;
  for (const [f, t] of [[from, to], [from, "any"], ["any", to], ["any", "any"]]) {
    const hit = ts.find((x) => x.from === f && x.to === t);
    if (hit) return hit;
  }
  return { from: "any", to: "any", at: "bar", start: "start", fade: "out", beats: 1, via: null };
}

function adBuffer(clip, stem) {
  return loadBuffer(String(new URLSearchParams({ name: state.current, clip, stem, t: state.info.updated })));
}

async function adLoad(name) {
  const c = adClip(name);
  if (!c) throw new Error(`no clip "${name}"`);
  const stems = c.stems.length ? c.stems : [""];
  return { c, stems, bufs: await Promise.all(stems.map((st) => adBuffer(name, st))) };
}

// Seconds into the clip at context time t, following its loop.
function adPos(clip, t) {
  let p = t - clip.t0;
  const { duration, loopStart } = clip.info;
  if (loopStart !== null && p > duration) p = loopStart + ((p - loopStart) % (duration - loopStart));
  return p;
}

// Starts a loaded clip at context time when, offset seconds in, optionally fading in.
function adStart(loaded, when, offset = 0, fadeIn = 0) {
  const c = audio();
  const bus = c.createGain();
  bus.connect(out);
  if (fadeIn > 0) {
    bus.gain.setValueAtTime(0, when);
    bus.gain.linearRampToValueAtTime(1, when + fadeIn);
  }
  const voices = loaded.bufs.map((buf, i) => {
    const g = c.createGain();
    g.gain.value = adStemOn(loaded.stems[i]) ? 1 : 0;
    const src = c.createBufferSource();
    src.buffer = buf;
    if (loaded.c.loopStart !== null) {
      src.loop = true;
      src.loopStart = loaded.c.loopStart;
      src.loopEnd = buf.duration;
    }
    src.connect(g).connect(bus);
    src.start(when, offset);
    return { stem: loaded.stems[i], src, gain: g };
  });
  const clip = { name: loaded.c.name, info: loaded.c, bus, voices, t0: when - offset };
  ad.live.add(clip);
  voices[0].src.onended = () => ad.live.delete(clip);
  return clip;
}

function adEnd(clip, at, fade = 0) {
  if (fade > 0) {
    clip.bus.gain.cancelScheduledValues(at);
    clip.bus.gain.setValueAtTime(1, at);
    clip.bus.gain.linearRampToValueAtTime(0, at + fade);
  }
  for (const v of clip.voices) {
    try {
      v.src.stop(at + fade + 0.02);
    } catch {}
  }
}

function adLater(at, fn) {
  const gen = ad.gen;
  ad.timers.push(setTimeout(() => gen === ad.gen && fn(), Math.max(0, (at - audio().currentTime) * 1000)));
}

// From `at` on, the strip, playhead and buttons follow this clip; one-shots go on to their next clip.
function adBecome(clip, at, advance = true) {
  adLater(at, () => {
    ad.shown = clip.name;
    head = { start: clip.t0, duration: clip.info.duration, offset: 0, total: clip.info.duration, variation: state.variation, loop: clip.info.loopStart !== null, loopStart: clip.info.loopStart ?? 0 };
    $("playhead").hidden = false;
    requestAnimationFrame(tick);
    refreshStrip();
    renderAdaptive();
  });
  const end = clip.t0 + clip.info.bars * adBar();
  if (clip.info.loopStart !== null || !advance) return; // a filler (via) never goes on by itself, as in Godot
  if (clip.info.next) {
    const next = adLoad(clip.info.next);
    adLater(end - 0.4, async () => {
      const loaded = await next;
      if (ad.cur !== clip) return;
      const tr = adTransition(clip.name, clip.info.next);
      const fade = tr.fade === "none" ? 0 : tr.beats * adBeat();
      const n = adStart(loaded, end, 0, tr.fade === "in" || tr.fade === "cross" ? fade : 0);
      ad.cur = n;
      adBecome(n, end);
    });
  } else {
    adLater(end + 0.1, () => {
      if (ad.cur === clip) {
        ad.playing = false;
        renderAdaptive();
      }
    });
  }
}

async function adPlay(clip = "main", level) {
  const a = adInfo();
  if (!a) return;
  stopAll();
  const gen = ++ad.gen;
  if (level && a.levels.some((l) => l.name === level)) ad.level = level;
  else if (!a.levels.some((l) => l.name === ad.level)) ad.level = a.levels[0]?.name ?? null;
  ad.playing = true;
  renderAdaptive();
  try {
    const loaded = await adLoad(adClip(clip) ? clip : "main");
    if (gen !== ad.gen) return;
    const when = audio().currentTime + 0.05;
    ad.cur = adStart(loaded, when);
    adBecome(ad.cur, when);
  } catch (e) {
    ad.playing = false;
    renderAdaptive();
    toast(`Could not play: ${e.message}`);
  }
}

async function adSwitch(to) {
  if (!ad.playing || !ad.cur) return adPlay(to);
  if (ad.pending) {
    ad.queued = to;
    renderAdaptive();
    return;
  }
  const from = ad.cur;
  if (to === from.name) return;
  const tr = adTransition(from.name, to);
  const gen = ad.gen;
  const [target, via] = await Promise.all([adLoad(to), tr.via ? adLoad(tr.via) : null]);
  if (gen !== ad.gen || ad.cur !== from || ad.pending) return;
  const beat = adBeat();
  const bar = adBar();
  const now = audio().currentTime + 0.03;
  const pos = adPos(from, now);
  const toEnd = from.info.loopStart !== null ? from.info.duration - pos : Math.max(0, from.info.bars * bar - pos);
  const wait = { now: 0, beat: beat - (pos % beat), bar: bar - (pos % bar), end: toEnd }[tr.at];
  const at = now + wait;
  const fade = tr.fade === "none" ? 0 : tr.beats * beat;
  adEnd(from, at, tr.fade === "out" || tr.fade === "cross" ? fade : 0);
  let start = at;
  if (via) {
    const f = adStart(via, at);
    ad.cur = f;
    adBecome(f, at, false);
    start = at + via.c.bars * bar;
  }
  let offset = 0;
  if (tr.start === "same" && !via) offset = adPos(from, at) < target.c.duration ? adPos(from, at) : 0;
  const next = adStart(target, start, offset, tr.fade === "in" || tr.fade === "cross" ? fade : 0);
  if (!via) ad.cur = next;
  ad.pending = { to, at: start, via: tr.via };
  renderAdaptive();
  adLater(start, () => {
    ad.cur = next;
    ad.pending = null;
    const q = ad.queued;
    ad.queued = null;
    if (q && q !== to) adSwitch(q);
  });
  adBecome(next, start);
}

function adSetLevel(name) {
  ad.level = name;
  if (!ad.playing) return adPlay(ad.cur?.name ?? "main", name);
  const now = audio().currentTime;
  for (const clip of ad.live) {
    for (const v of clip.voices) {
      const target = adStemOn(v.stem) ? 1 : 0;
      v.gain.gain.cancelScheduledValues(now);
      v.gain.gain.setValueAtTime(v.gain.gain.value, now);
      v.gain.gain.linearRampToValueAtTime(target, now + AD_FADE);
    }
  }
  renderAdaptive();
}

// Stops adaptive playback (stopAll calls it).
function adHalt() {
  ad.gen++;
  for (const t of ad.timers) clearTimeout(t);
  ad.timers = [];
  const now = ctx ? ctx.currentTime : 0;
  for (const clip of ad.live) adEnd(clip, now);
  ad.live.clear();
  const wasShown = ad.shown;
  Object.assign(ad, { playing: false, cur: null, pending: null, queued: null, shown: null });
  if (wasShown) refreshStrip();
  if (state.info) renderAdaptive();
}

function renderAdaptive() {
  const a = state.info && !state.info.error ? state.info.adaptive : null;
  $("adaptivePanel").hidden = !a;
  if (!a) return;
  $("adPlay").textContent = ad.playing ? "■ Stop adaptive" : "▶ Play adaptive";
  $("adPlay").classList.toggle("primary", !ad.playing);
  $("adLevelsRow").hidden = !a.levels.length;
  const levels = $("adLevels");
  levels.textContent = "";
  for (const l of a.levels) {
    const b = document.createElement("button");
    b.textContent = l.name;
    b.className = l.name === (ad.level ?? a.levels[0]?.name) ? "active" : "";
    b.title = `${l.stems.join(" + ") || "silence"} · ${fmt.db(l.loudness, "LUFS")}`;
    b.onclick = () => adSetLevel(l.name);
    levels.append(b);
  }
  const lv = a.levels.find((l) => l.name === (ad.level ?? a.levels[0]?.name));
  $("adStems").textContent = a.stems.length ? `stems: ${a.stems.map((st) => (lv && !lv.stems.includes(st) ? `(${st})` : st)).join(" ")}` : "";
  $("adClipsRow").hidden = a.clips.length < 2;
  const clips = $("adClips");
  clips.textContent = "";
  for (const c of a.clips) {
    const b = document.createElement("button");
    b.textContent = c.name;
    const now = ad.playing && ad.shown === c.name;
    b.className = (now ? "playing " : "") + (ad.pending?.to === c.name || ad.queued === c.name ? "next" : "");
    b.title = `${c.bars} bar${c.bars === 1 ? "" : "s"}, ${c.loopStart === null ? (c.next ? `then ${c.next}` : "plays once") : "loops"} · ${fmt.db(c.loudness, "LUFS")}`;
    b.onclick = () => adSwitch(c.name);
    clips.append(b);
  }
  const p = ad.pending;
  $("adStatus").textContent = !ad.playing
    ? `${a.clips.length > 1 ? `${a.clips.length} clips` : "1 clip"}${a.stems.length ? `, ${a.stems.length} stems` : ""}`
    : p
      ? `→ ${p.to}${p.via ? ` via ${p.via}` : ""} in ${Math.max(0, p.at - audio().currentTime).toFixed(1)} s${ad.queued ? `, then ${ad.queued}` : ""}`
      : `playing ${ad.shown ?? ""}${ad.level ? ` at ${ad.level}` : ""}`;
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
  $("exportAdaptive").hidden = !info.adaptive;
  $("exportVoice").hidden = !info.voice;
  $("sayRow").hidden = !info.voice;
  if (info.voice && !$("sayRate").matches(":focus")) $("sayRate").placeholder = String(info.voice.rate);
  renderAdaptive();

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
  if (ab.id && ab.side === "B" && !ad.shown) {
    const q = new URLSearchParams({ name: state.current, v: String(state.variation), version: ab.id, w: String(w) });
    $("stripImg").src = `/api/strip.png?${q}`;
    return;
  }
  if (ad.shown && state.info.adaptive) {
    const q = new URLSearchParams({ name: state.current, clip: ad.shown, w: String(w), t: state.info.updated });
    $("stripImg").src = `/api/strip.png?${q}`;
    return;
  }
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
  loadVersions();
}

async function select(name) {
  if (!name) return;
  if (name !== state.current) {
    stopAll();
    Object.assign(ab, { versions: [], id: null, side: "A", info: null });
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
    const { name, sample } = JSON.parse(e.data);
    if (!sample) await loadList();
    // A sound or song also re-renders when a recording it plays, or (songs) a sound effect it uses, changes.
    const affected = sample ? state.info?.samples?.includes(sample) : name === state.current || state.info?.sounds?.includes(name);
    if (affected) {
      const adaptiveClip = ad.playing ? ad.cur?.name ?? "main" : null;
      await loadSound(state.current, { keepState: true });
      if (adaptiveClip && state.info?.adaptive) adPlay(adClip(adaptiveClip) ? adaptiveClip : "main");
      else if ($("autoplay").checked) play(state.variation);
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
        else if ((focus.play.clip || focus.play.intensity) && state.info?.adaptive) adPlay(focus.play.clip || "main", focus.play.intensity);
        else if (focus.play.text && state.info?.voice) {
          $("sayText").value = focus.play.text;
          say(focus.play.text);
        } else if (focus.play.compare) {
          await loadVersions();
          if (ab.versions[0]) await setCompare(ab.versions[0].id);
          playMode(focus.play.variation);
        } else playMode(focus.play.variation);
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
$("exportAdaptive").onclick = () => exportAs("godot-adaptive");
$("adPlay").onclick = () => (ad.playing ? stopAll() : adPlay("main"));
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
  else if (e.key.toLowerCase() === "a" && state.info?.adaptive) ad.playing ? stopAll() : adPlay("main");
  else if (e.key.toLowerCase() === "b" && ab.id) setSide(ab.side === "A" ? "B" : "A");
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
