/**
 * Godot resources as text: the AudioStreamRandomizer for sound variations, and adaptive music as an
 * AudioStreamSynchronized (stems) or an AudioStreamInteractive (clips, each a wrapper that tells Godot
 * its tempo, so switches can wait for the next bar), plus a small player script with set_intensity()
 * and switch_to(). Formats checked against Godot 4.7.
 */
import path from "node:path";
import type { Adaptive, Transition } from "./song.ts";
import { PAUSES, SENTENCE_END } from "./speech.ts";

/** A quoted string in a .tres or .gd file. */
export const gdString = (s: string) =>
  `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\t/g, "\\t")}"`;
const gdDict = (d: Readonly<Record<string, number>>) => `{${Object.entries(d).map(([k, v]) => `${gdString(k)}: ${v}`).join(", ")}}`;
/** A float in a .tres file (always with a decimal point). */
export const gdFloat = (n: number) => (Number.isInteger(n) ? `${n}.0` : String(Math.round(n * 100000) / 100000));
const packed = (xs: readonly string[]) => `PackedStringArray(${xs.map(gdString).join(", ")})`;

/**
 * How a .tres written as <name>.tres refers to another exported file: by res:// path when the export
 * lands in a Godot project (resDir, e.g. "res://sfx/"), otherwise relative to the .tres.
 */
export function tresRef(name: string, resDir: string | null | undefined): (file: string) => string {
  const dir = path.posix.dirname(name);
  return (file) => (resDir ? `${resDir}${file}` : path.posix.relative(dir === "." ? "" : dir, file));
}

/** An AudioStreamRandomizer over the WAV variations; playbackMode is Godot's enum value, randomPitch in semitones. */
export function randomizerTres(
  wavs: readonly string[],
  o: { ref: (file: string) => string; playbackMode: number; randomPitch: number; randomVolumeDb: number; voice?: { rate: number; variance: number } },
): string {
  const lines = [`[gd_resource type="AudioStreamRandomizer" load_steps=${wavs.length + 1} format=3]`, ""];
  wavs.forEach((w, i) => lines.push(`[ext_resource type="AudioStream" path=${gdString(o.ref(w))} id="${i + 1}_sfx"]`));
  lines.push("", "[resource]");
  lines.push(`playback_mode = ${o.playbackMode}`);
  lines.push(`random_pitch = ${gdFloat(Math.pow(2, Math.max(0, o.randomPitch) / 12))}`);
  lines.push(`random_volume_offset_db = ${gdFloat(Math.max(0, o.randomVolumeDb))}`);
  lines.push(`streams_count = ${wavs.length}`);
  wavs.forEach((_, i) => lines.push(`stream_${i}/stream = ExtResource("${i + 1}_sfx")`, `stream_${i}/weight = 1.0`));
  if (o.voice) lines.push(`metadata/tonequill_voice = {\n"rate": ${gdFloat(o.voice.rate)},\n"variance": ${gdFloat(o.voice.variance)}\n}`);
  return lines.join("\n") + "\n";
}

/** Speaks dialogue with a voice exported as "godot-voice"; plans lines exactly as speech.ts does (its tables come from there). */
export const VOICE_SCRIPT = `extends AudioStreamPlayer
## Dialogue blips made with Tonequill (export "godot-voice"). Set voice to the exported .tres, then
## say("Hello there!") speaks a line, or call speak_char(c) for each character your text box reveals.
## Letters get the same syllables and pitches as in Tonequill's preview.

signal line_finished

## The exported voice (.tres): every variation is a syllable.
@export var voice: AudioStreamRandomizer
## Characters per second for say(); 0 = the voice's own (set in Tonequill).
@export var chars_per_second := 0.0
## Semitones of pitch movement between letters; -1 = the voice's own.
@export var variance := -1.0

const PAUSES := ${gdDict(PAUSES)}
const SENTENCE_END := ${gdString(SENTENCE_END)}

var _line := 0


func _ready() -> void:
	var meta: Dictionary = voice.get_meta("tonequill_voice", {}) if voice else {}
	if chars_per_second <= 0.0:
		chars_per_second = float(meta.get("rate", 15.0))
	if variance < 0.0:
		variance = float(meta.get("variance", 1.0))
	var poly := AudioStreamPolyphonic.new()
	poly.polyphony = 16
	stream = poly


## Speaks a line; await it, or connect to line_finished.
func say(text: String) -> void:
	_line += 1
	var me := _line
	var t := 0.0
	for b in plan_line(text):
		if b.time > t:
			await get_tree().create_timer(b.time - t).timeout
			t = b.time
		if me != _line:
			return
		_blip(b)
	if me == _line:
		line_finished.emit()


## Stops the line say() is speaking.
func stop_talking() -> void:
	_line += 1


## One character, for text boxes that reveal text themselves (spaces and punctuation are silent).
func speak_char(c: String) -> void:
	for b in plan_line(c, false):
		_blip(b)


## The syllables of a line as Tonequill plans them: [{time, index, semitones, gain_db}].
func plan_line(text: String, intonation := true) -> Array:
	var count: int = maxi(1, voice.streams_count) if voice else 1
	var blips := []
	var step := 0
	var sentence := 0
	var lower := text.to_lower()
	for i in lower.length():
		var c := lower[i]
		if PAUSES.has(c):
			step += PAUSES[c]
			if intonation and SENTENCE_END.contains(c):
				_intone(blips, sentence, c)
				sentence = blips.size()
			continue
		var code := c.unicode_at(0)
		var vowel := "aeiou".find(c)
		blips.append({"time": step / chars_per_second, "index": (vowel if vowel >= 0 else code) % count, "semitones": ((code * 3) % 5 - 2) * variance * 0.5, "gain_db": 0.0})
		step += 1
	if intonation:
		_intone(blips, sentence, ".")
	return blips


func _intone(blips: Array, from: int, end: String) -> void:
	var n := blips.size() - from
	if n <= 0:
		return
	if end == "?":
		var k := mini(3, n)
		for j in k:
			blips[blips.size() - k + j].semitones += variance * (j + 1)
	elif end == "!":
		for j in range(from, blips.size()):
			blips[j].semitones += variance * 0.5
			blips[j].gain_db += 2.0
	else:
		blips[blips.size() - 1].semitones -= variance


func _blip(b: Dictionary) -> void:
	if voice == null or voice.streams_count == 0:
		return
	if not playing:
		play()
	var pb := get_stream_playback() as AudioStreamPlaybackPolyphonic
	pb.play_stream(voice.get_stream(b.index), 0.0, b.gain_db, pow(2.0, b.semitones / 12.0))
`;

/** Wraps a WAV (or a stem group) and reports its tempo: WAV files carry none, and without it Godot switches clips at once. */
export const CLIP_SCRIPT = `@tool
extends AudioStream
## A music clip exported by Tonequill: plays \`stream\` and tells AudioStreamInteractive its tempo,
## so clip switches can wait for the next beat or bar (WAV files carry no tempo).

@export var stream: AudioStream
@export var bpm := 120.0
## Length of the clip in beats.
@export var beat_count := 0
@export var bar_beats := 4
@export var looping := true


func _instantiate_playback() -> AudioStreamPlayback:
	return stream.instantiate_playback() if stream else null


func _get_stream_name() -> String:
	return resource_name


func _get_length() -> float:
	return stream.get_length() if stream else 0.0


func _has_loop() -> bool:
	return looping


func _get_bpm() -> float:
	return bpm


func _get_beat_count() -> int:
	return beat_count


func _get_bar_beats() -> int:
	return bar_beats
`;

/** Attach to an AudioStreamPlayer whose stream is the exported .tres. */
export const MUSIC_SCRIPT = `extends AudioStreamPlayer
## Plays music exported by Tonequill (export "godot-adaptive"): set_intensity("combat") fades stems
## in and out, switch_to("battle") changes clips on the next bar (or as the song's transitions say).
## Attach it to an AudioStreamPlayer (bus "Music") whose stream is the exported .tres.

## Seconds an intensity change takes unless set_intensity is given another value.
@export var fade_time := 1.5
## Intensity level to start at (empty: the first level).
@export var start_intensity := ""

## The current intensity level ("" when the music has none).
var intensity := ""
var _tweens := {}


func _ready() -> void:
	var levels := get_levels()
	if not levels.is_empty():
		set_intensity(start_intensity if levels.has(start_intensity) else levels[0], 0.0)


## Intensity levels, calm to intense.
func get_levels() -> PackedStringArray:
	return stream.get_meta("tonequill_levels", PackedStringArray()) if stream else PackedStringArray()


## Clip names ("main", "battle" …); empty for music without clips.
func get_clips() -> PackedStringArray:
	var out := PackedStringArray()
	var s := stream as AudioStreamInteractive
	if s:
		for i in s.clip_count:
			out.append(s.get_clip_name(i))
	return out


## Fades to an intensity level: its stems up, the others out.
func set_intensity(level: String, seconds: float = fade_time) -> void:
	var levels: Dictionary = stream.get_meta("tonequill_intensity", {}) if stream else {}
	if not levels.has(level):
		push_warning("Tonequill: no intensity level \\"%s\\" (levels: %s)." % [level, ", ".join(get_levels())])
		return
	intensity = level
	var on: PackedStringArray = levels[level]
	for sync in _synced():
		var stems: PackedStringArray = sync.get_meta("tonequill_stems", PackedStringArray())
		for i in stems.size():
			_fade(sync, i, 1.0 if on.has(stems[i]) else 0.0, seconds)


## Switches to a clip as the song's transitions say; when stopped, starts playing with it.
func switch_to(clip: String) -> void:
	var s := stream as AudioStreamInteractive
	if s == null:
		push_warning("Tonequill: this music has no clips.")
		return
	if not playing:
		for i in s.clip_count:
			if s.get_clip_name(i) == clip:
				s.initial_clip = i
		play()
		return
	(get_stream_playback() as AudioStreamPlaybackInteractive).switch_to_clip_by_name(clip)


## The clip playing now ("" when stopped or without clips).
func current_clip() -> String:
	var s := stream as AudioStreamInteractive
	if s == null or not playing:
		return ""
	var i := (get_stream_playback() as AudioStreamPlaybackInteractive).get_current_clip_index()
	return String(s.get_clip_name(i)) if i >= 0 else ""


func _fade(sync: AudioStreamSynchronized, i: int, to: float, seconds: float) -> void:
	var key := "%d/%d" % [sync.get_instance_id(), i]
	if _tweens.has(key) and (_tweens[key] as Tween).is_valid():
		(_tweens[key] as Tween).kill()
	var apply := func(g: float) -> void: sync.set_sync_stream_volume(i, maxf(-80.0, linear_to_db(g)))
	if seconds <= 0.0:
		apply.call(to)
		return
	var tween := create_tween()
	tween.tween_method(apply, db_to_linear(sync.get_sync_stream_volume(i)), to, seconds)
	_tweens[key] = tween


func _synced() -> Array[AudioStreamSynchronized]:
	var out: Array[AudioStreamSynchronized] = []
	if stream is AudioStreamSynchronized:
		out.append(stream)
	elif stream is AudioStreamInteractive:
		var s := stream as AudioStreamInteractive
		for i in s.clip_count:
			var clip := s.get_clip_stream(i)
			var inner: Variant = clip.get("stream") if clip else null
			if inner is AudioStreamSynchronized:
				out.append(inner)
	return out
`;

export interface AdaptiveClipFiles {
  name: string;
  /** Beats in the clip (bars × beats per bar). */
  beats: number;
  loops: boolean;
  /** One WAV per stem that sounds in this clip (stem null: the clip's full mix). */
  wavs: { stem: string | null; path: string }[];
}


const FROM_TIME = { now: 0, beat: 1, bar: 2, end: 3 } as const;
const TO_TIME = { same: 0, start: 1 } as const;
const FADE = { none: 0, in: 1, out: 2, cross: 3 } as const;

/**
 * The .tres text: AudioStreamSynchronized when the song has stems but no clips, otherwise
 * AudioStreamInteractive. ref turns a file path into what the .tres refers to (res:// or relative).
 */
export function adaptiveTres(
  ad: Adaptive,
  clips: readonly AdaptiveClipFiles[],
  o: { tempo: number; beatsPerBar: number; clipScript: string; ref: (p: string) => string },
): string {
  const ext: string[] = [];
  const sub: string[] = [];
  const wavId = new Map<string, string>();
  for (const c of clips) {
    for (const w of c.wavs) {
      const id = `${wavId.size + 1}_wav`;
      wavId.set(w.path, id);
      ext.push(`[ext_resource type="AudioStream" path=${gdString(o.ref(w.path))} id="${id}"]`);
    }
  }
  const first = ad.intensity[0]?.stems;
  const volume = (stem: string | null) => (stem && first && !first.includes(stem) ? "-80.0" : "0.0");
  const syncBody = (c: AdaptiveClipFiles) => [
    `stream_count = ${c.wavs.length}`,
    ...c.wavs.flatMap((w, i) => [`stream_${i}/stream = ExtResource("${wavId.get(w.path)}")`, `stream_${i}/volume = ${volume(w.stem)}`]),
    `metadata/tonequill_stems = ${packed(c.wavs.map((w) => w.stem ?? ""))}`,
  ];
  const meta: string[] = [];
  if (ad.intensity.length) {
    meta.push(`metadata/tonequill_levels = ${packed(ad.intensity.map((l) => l.name))}`);
    meta.push(`metadata/tonequill_intensity = {\n${ad.intensity.map((l) => `${gdString(l.name)}: ${packed(l.stems)}`).join(",\n")}\n}`);
  }

  if (clips.length === 1) {
    const lines = [`[gd_resource type="AudioStreamSynchronized" format=3]`, "", ...ext, "", "[resource]", ...syncBody(clips[0]), ...meta];
    return lines.join("\n") + "\n";
  }

  ext.unshift(`[ext_resource type="Script" path=${gdString(o.ref(o.clipScript))} id="clip_script"]`);
  const streamRef = clips.map((c, i) => {
    if (c.wavs.length === 1 && c.wavs[0].stem === null) return `ExtResource("${wavId.get(c.wavs[0].path)}")`;
    sub.push(`[sub_resource type="AudioStreamSynchronized" id="sync_${i}"]`, ...syncBody(c), "");
    return `SubResource("sync_${i}")`;
  });
  clips.forEach((c, i) => {
    sub.push(
      `[sub_resource type="AudioStream" id="clip_${i}"]`,
      `resource_name = ${gdString(c.name)}`,
      `script = ExtResource("clip_script")`,
      `stream = ${streamRef[i]}`,
      `bpm = ${gdFloat(o.tempo)}`,
      `beat_count = ${c.beats}`,
      `bar_beats = ${o.beatsPerBar}`,
      `looping = ${c.loops}`,
      "",
    );
  });
  const index = (n: string) => (n === "any" ? -1 : clips.findIndex((c) => c.name === n));
  const res = [`clip_count = ${clips.length}`];
  clips.forEach((c, i) => {
    const next = ad.clips.find((x) => x.name === c.name)?.next ?? null;
    res.push(`clip_${i}/name = &${gdString(c.name)}`, `clip_${i}/stream = SubResource("clip_${i}")`, `clip_${i}/auto_advance = ${next ? 1 : 0}`);
    if (next) res.push(`clip_${i}/next_clip = ${index(next)}`);
  });
  const ts: Transition[] = [...ad.transitions];
  if (!ts.some((t) => t.from === "any" && t.to === "any")) ts.push({ from: "any", to: "any", at: "bar", start: "start", fade: "out", beats: 1, via: null });
  const entries = ts.map((t) => {
    const fields = [
      `"fade_beats": ${gdFloat(t.beats)}`,
      `"fade_mode": ${FADE[t.fade]}`,
      ...(t.via ? [`"filler_clip": ${index(t.via)}`] : []),
      `"from_time": ${FROM_TIME[t.at]}`,
      `"to_time": ${TO_TIME[t.start]}`,
      ...(t.via ? [`"use_filler_clip": true`] : []),
    ];
    return `Vector2i(${index(t.from)}, ${index(t.to)}): {\n${fields.join(",\n")}\n}`;
  });
  res.push(`_transitions = {\n${entries.join(",\n")}\n}`, ...meta);
  const lines = [`[gd_resource type="AudioStreamInteractive" format=3]`, "", ...ext, "", ...sub, "[resource]", ...res];
  return lines.join("\n") + "\n";
}
