// Browser voice for the chatbots: speech-to-text (Web Speech recognition) and text-to-speech (speechSynthesis).
// Both run in the browser — no API keys or extra services. Recognition works in Chrome, Edge and Safari;
// where it's missing the mic button is hidden and typing still works.
import { useCallback, useEffect, useRef, useState } from "react";

// Minimal typings for the Web Speech API (Chrome/Edge/Safari expose it with a webkit prefix).
interface SpeechRecognitionResultLike { isFinal: boolean; 0: { transcript: string; confidence?: number } }
interface SpeechRecognitionEventLike { resultIndex: number; results: ArrayLike<SpeechRecognitionResultLike> }
export interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type SRCtor = new () => SpeechRecognitionLike;
export const SpeechRecognitionImpl: SRCtor | undefined =
  typeof window !== "undefined"
    ? ((window as unknown as { SpeechRecognition?: SRCtor; webkitSpeechRecognition?: SRCtor }).SpeechRecognition ??
      (window as unknown as { webkitSpeechRecognition?: SRCtor }).webkitSpeechRecognition)
    : undefined;
export const ttsAvailable = typeof window !== "undefined" && "speechSynthesis" in window;

// ---------- Amicable's voice settings (saved in this browser) ----------
const VOICE_NAME_KEY = "amicable.voiceName";
const VOICE_RATE_KEY = "amicable.voiceRate";
export const DEFAULT_RATE = 1.05;

export function voicePrefs(): { name: string | null; rate: number } {
  if (typeof localStorage === "undefined") return { name: null, rate: DEFAULT_RATE };
  const rate = Number(localStorage.getItem(VOICE_RATE_KEY));
  return { name: localStorage.getItem(VOICE_NAME_KEY), rate: rate >= 0.6 && rate <= 1.6 ? rate : DEFAULT_RATE };
}
export function setVoicePrefs(p: { name?: string | null; rate?: number }) {
  if (p.name !== undefined) (p.name ? localStorage.setItem(VOICE_NAME_KEY, p.name) : localStorage.removeItem(VOICE_NAME_KEY));
  if (p.rate !== undefined) localStorage.setItem(VOICE_RATE_KEY, String(p.rate));
}

export function englishVoices(): SpeechSynthesisVoice[] {
  if (!ttsAvailable) return [];
  return window.speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith("en"));
}

/** The chosen voice, else the most natural-sounding English voice the browser has. */
export function pickVoice(): SpeechSynthesisVoice | null {
  const voices = englishVoices();
  if (!voices.length) return null;
  const chosen = voicePrefs().name;
  const mine = chosen && voices.find((v) => v.name === chosen);
  if (mine) return mine;
  const local = navigator.language || "en-US";
  const score = (v: SpeechSynthesisVoice) =>
    (/natural|neural/i.test(v.name) ? 100 : 0) +
    (/^Google (US|UK) English/.test(v.name) ? 60 : 0) +
    (/Samantha|Ava|Allison|Aria|Jenny|Serena|Karen|Daniel/.test(v.name) ? 40 : 0) +
    (v.lang === local ? 15 : v.lang === "en-US" ? 10 : 0) +
    (v.localService ? 0 : 5);
  return [...voices].sort((a, b) => score(b) - score(a))[0];
}

/** Split a reply into sentences so speech starts fast and never hits Chrome's long-utterance cut-off. */
export function sentences(text: string): string[] {
  return speakable(text)
    .split(/(?<=[.!?…])\s+(?=["'(]?[A-Z0-9])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** "stop", "that's all", "bye Amicable"... ends a hands-free conversation. */
export const STOP_PHRASE = /^\s*(ok(ay)?[, ]+|thanks?[, ]+|thank you[, ]+)?(stop( listening)?|that'?s all( for now)?|that is all|bye( bye)?( amicable)?|goodbye( amicable)?|we'?re done|end (the )?(chat|conversation))[.!\s]*$/i;

/** Turn a markdown reply into something pleasant to listen to (no asterisks, hashes or raw links). */
export function speakable(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/[*~>|]/g, "")
    .replace(/_/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const PREF_KEY = "amicable.voiceReplies";

// Only one speech recognizer can listen at a time. When a page's own mic button is in use,
// the always-on Amicable listener steps aside, then picks up again afterwards.
const micListeners = new Set<(busy: boolean) => void>();
let micBusy = false;
function setPageMic(busy: boolean) {
  if (micBusy === busy) return;
  micBusy = busy;
  micListeners.forEach((f) => f(busy));
}

// ---------- sound: unlocked on the first click, so wake-ups can play sound later ----------
let sharedCtx: AudioContext | null = null;
function audioCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  sharedCtx ??= new Ctx();
  return sharedCtx;
}
if (typeof window !== "undefined") {
  const unlock = () => {
    const c = audioCtx();
    if (c && c.state === "suspended") void c.resume();
    window.removeEventListener("pointerdown", unlock, true);
    window.removeEventListener("keydown", unlock, true);
  };
  window.addEventListener("pointerdown", unlock, true);
  window.addEventListener("keydown", unlock, true);
}
/** False until the person has clicked or typed on the page (browsers block sound before that). */
export function canPlaySound(): boolean {
  const ua = (navigator as unknown as { userActivation?: { hasBeenActive: boolean } }).userActivation;
  return ua ? ua.hasBeenActive : true;
}

/**
 * Voice input + spoken replies for a chat box.
 * `onHeard(text)` is called with the final transcript when the person stops talking.
 */
export function useVoiceChat(onHeard: (text: string) => void) {
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [interim, setInterim] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [voiceReplies, setVoiceRepliesState] = useState(() => ttsAvailable && localStorage.getItem(PREF_KEY) === "1");
  const recRef = useRef<SpeechRecognitionLike | null>(null);
  const heardRef = useRef(onHeard);
  heardRef.current = onHeard;
  // A question asked by voice gets a spoken answer, even with voice replies switched off.
  const lastWasVoice = useRef(false);

  const stopSpeaking = useCallback(() => {
    if (ttsAvailable) window.speechSynthesis.cancel();
    setSpeaking(false);
  }, []);

  const stopListening = useCallback(() => {
    recRef.current?.abort();
    recRef.current = null;
    setListening(false);
    setInterim("");
    setPageMic(false);
  }, []);

  useEffect(() => {
    if (ttsAvailable) window.speechSynthesis.getVoices(); // warm the voice list
    return () => {
      recRef.current?.abort();
      if (recRef.current) setPageMic(false);
      if (ttsAvailable) window.speechSynthesis.cancel();
    };
  }, []);

  const listen = useCallback(() => {
    if (!SpeechRecognitionImpl) return;
    stopSpeaking();
    recRef.current?.abort();
    setError(null);
    const rec = new SpeechRecognitionImpl();
    rec.lang = navigator.language || "en-US";
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    let finalText = "";
    rec.onresult = (e) => {
      let partial = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finalText += r[0].transcript;
        else partial += r[0].transcript;
      }
      setInterim(finalText + partial);
    };
    rec.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") setError("Microphone access is blocked. Allow it for this site, or type instead.");
      else if (e.error !== "no-speech" && e.error !== "aborted") setError(`Couldn't hear that (${e.error}). You can type instead.`);
    };
    rec.onend = () => {
      if (recRef.current !== rec) return; // replaced or cancelled
      recRef.current = null;
      setPageMic(false);
      setListening(false);
      setInterim("");
      const said = finalText.trim();
      if (said) {
        lastWasVoice.current = true;
        heardRef.current(said);
      }
    };
    recRef.current = rec;
    setListening(true);
    setPageMic(true); // the always-on listener steps aside first
    try {
      rec.start();
    } catch {
      recRef.current = null;
      setListening(false);
      setPageMic(false);
    }
  }, [stopSpeaking]);

  const speak = useCallback((text: string) => {
    if (!ttsAvailable) return;
    const line = speakable(text);
    if (!line) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(line);
    const v = pickVoice();
    if (v) u.voice = v;
    u.rate = voicePrefs().rate;
    u.onend = () => setSpeaking(false);
    u.onerror = () => setSpeaking(false);
    setSpeaking(true);
    window.speechSynthesis.speak(u);
  }, []);

  /** Call with each new AI reply; speaks it if voice replies are on or the question was spoken. */
  const replied = useCallback((text: string) => {
    const wasVoice = lastWasVoice.current;
    lastWasVoice.current = false;
    if (voiceReplies || wasVoice) speak(text);
  }, [voiceReplies, speak]);

  const setVoiceReplies = useCallback((on: boolean) => {
    setVoiceRepliesState(on);
    localStorage.setItem(PREF_KEY, on ? "1" : "0");
    if (!on) stopSpeaking();
  }, [stopSpeaking]);

  return {
    canListen: !!SpeechRecognitionImpl,
    canSpeak: ttsAvailable,
    listening, speaking, interim, error,
    listen, stopListening, speak, stopSpeaking, replied,
    voiceReplies, setVoiceReplies,
  };
}

// ---------- hands-free conversation ----------

export type TalkPhase = "idle" | "listening" | "thinking" | "speaking";

/**
 * When each stage of one spoken turn happened (ms since the epoch; 0 = didn't happen).
 * speechEnd: the last words were heard. sent: the transcript went to the server (after the
 * silence wait). reply: the answer came back. firstByte: the first piece of natural-voice audio
 * arrived. playing: sound started (natural or browser voice).
 */
export interface TurnTiming { text: string; speechEnd: number; sent: number; firstText: number; reply: number; firstByte: number; playing: number; voice: "natural" | "browser" | "none" }

/** Words a sentence doesn't end on: hearing one of these last means they're mid-thought. */
const UNFINISHED = /(?:\b(?:and|or|but|so|because|the|a|an|to|for|with|of|in|on|at|from|my|our|your|is|are|was|um|uh|like|then|also|about|if|when|that|than|some|any)|,)$/i;
/**
 * How long a pause means "done talking": quick (~0.7 s) after a complete-sounding sentence,
 * longer after "and…" or "the…" so a breath mid-sentence doesn't send half a request.
 */
export function endpointMs(text: string): number {
  const t = text.trim();
  if (UNFINISHED.test(t)) return 1600;
  if (t.split(/\s+/).length <= 2 && !SHORT_OK.test(t)) return 1100; // "Add the…" style starts
  return 700;
}

/**
 * "Hey Amicable", or just "Amicable". Speech engines sometimes hear the name a little
 * differently ("hey amiable", "ami cable"); "amiable" alone is an everyday word, so it only
 * counts after "hey". Everything else said while dozing is ignored.
 */
export const WAKE_WORD = /\b(?:(?:hey|hi|hello|ok|okay|yo)[ ,]+(?:amicable|amicabl[ea]|amica bull|ami cable|a mickable|amigable|amicabel|amiable|amicabe|i'?m a cable)|amicable|amicabl[ea]|amica bull|ami cable|a mickable|amicabel)\b[,.!?]?/i;

/** A one-word answer worth sending ("yes", "no", "stop"); other single words are usually noise. */
const SHORT_OK = /^(yes|yeah|yep|yup|no|nope|nah|sure|ok(ay)?|stop|cancel|thanks|thank you|done|go|correct|right|please|hi|hello|\d+)[.!?]?$/i;
/** Too short or too unsure to act on: a cough, a stray word, a mumble. */
export function tooShort(text: string): boolean {
  const t = text.trim();
  if (t.length < 2) return true;
  return t.split(/\s+/).length === 1 && !SHORT_OK.test(t);
}
/** Below this the speech engine is mostly guessing (0 means it didn't say): far-off or muffled voices. */
export const MIN_CONFIDENCE = 0.55;

/** True when the words heard are part of what Amicable itself is saying (its voice through the speakers). */
export function isOwnVoice(heard: string, spoken: string): boolean {
  const norm = (t: string) => ` ${t.toLowerCase().replace(/[^a-z0-9']+/g, " ").trim()} `;
  const h = norm(heard);
  return h.trim().length > 0 && norm(spoken).includes(h);
}

// ---------- a cleaner microphone ----------
// The browser's speech recognizer opens the mic itself; asking for the same mic with echo
// cancellation, noise suppression and automatic gain turns that processing on for the device
// where the browser supports it. It reduces background noise and echo; it can't single out one voice.
let micStream: MediaStream | null = null;
let micAsk: Promise<MediaStream | null> | null = null;
export const MIC_CONSTRAINTS: MediaStreamConstraints = { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } };
export function cleanMic(on: boolean): void {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) return;
  if (!on) {
    unwatchLevel();
    micStream?.getTracks().forEach((tr) => tr.stop());
    micStream = null;
    micAsk = null;
    return;
  }
  if (micStream || micAsk) return;
  micAsk = navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS).then((s) => { micStream = s; watchLevel(s); return s; }).catch(() => null).finally(() => { micAsk = null; });
}

// ---------- whose voice: a loudness gate on the cleaned mic ----------
// The speech recognizer transcribes anything it hears, including people across the room or on
// another call. Someone talking into the mic is much louder than that, so a transcript only counts
// when the mic (after echo cancellation and noise suppression) actually picked up close-up speech.

/** Voice-activity thresholds. */
export const VAD = {
  /** Mic level (RMS, 0..1) that counts as speech, however quiet the room is... */
  minRms: 0.015,
  /** ...and never more than this, however loud the room gets (so the owner always gets through). */
  maxRms: 0.06,
  /** Speech must be this many times louder than the room's background. */
  overFloor: 3,
  /** At least this much loud audio (ms) before a sentence is acted on (a short "yes" needs less). */
  minSpeechMs: 300,
  minShortMs: 150,
  /** How often the level is read (ms). */
  frameMs: 50,
} as const;
/** After Amicable stops talking the mic stays deaf this long, so the tail of its own voice isn't heard. */
export const POST_SPEECH_MS = 450;

/** Follows the mic level: the room's background (noise floor) and when someone was talking loudly. */
export class LevelGate {
  private floor = 0.004;
  private loud: number[] = [];
  private frames = 0;
  private peak = 0;
  threshold(): number {
    return Math.min(VAD.maxRms, Math.max(VAD.minRms, this.floor * VAD.overFloor));
  }
  push(rms: number, t: number): void {
    this.frames++;
    this.peak = Math.max(this.peak, rms);
    const loud = rms >= this.threshold();
    // The background level drops quickly in quiet moments and rises only slowly while someone talks.
    this.floor += (rms - this.floor) * (rms < this.floor ? 0.2 : loud ? 0.002 : 0.02);
    if (loud) this.loud.push(t);
    while (this.loud.length && this.loud[0] < t - 20_000) this.loud.shift();
  }
  /** Enough readings to judge (a blocked or muted mic reads all zeros: then nothing is gated). */
  get ready(): boolean {
    return this.frames >= 10 && this.peak > 1e-4;
  }
  /** Milliseconds of loud audio since `since`. */
  speechMs(since: number): number {
    let n = 0;
    for (const t of this.loud) if (t >= since) n++;
    return n * VAD.frameMs;
  }
  reset(): void {
    this.floor = 0.004;
    this.loud = [];
    this.frames = 0;
    this.peak = 0;
  }
}

const level = new LevelGate();
let levelTimer: ReturnType<typeof setInterval> | null = null;
let levelSrc: MediaStreamAudioSourceNode | null = null;
function watchLevel(stream: MediaStream): void {
  const ctx = audioCtx();
  if (!ctx || levelTimer) return;
  try {
    levelSrc = ctx.createMediaStreamSource(stream);
    const an = ctx.createAnalyser();
    an.fftSize = 1024;
    levelSrc.connect(an); // measured only, never played
    const buf = new Float32Array(an.fftSize);
    levelTimer = setInterval(() => {
      if (ctx.state !== "running") return;
      an.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      level.push(Math.sqrt(sum / buf.length), Date.now());
    }, VAD.frameMs);
  } catch {
    /* no level reading: transcripts are judged on their words alone */
  }
}
function unwatchLevel(): void {
  if (levelTimer) clearInterval(levelTimer);
  levelTimer = null;
  try { levelSrc?.disconnect(); } catch { /* already gone */ }
  levelSrc = null;
  level.reset();
}
/**
 * Someone spoke into the mic for at least `minMs` since `since` (epoch ms). When the level can't
 * be read (no permission yet, sound still locked), it says yes, so voice never just stops working.
 */
export function closeSpeech(since: number, minMs: number = VAD.minSpeechMs): boolean {
  if (!micStream || !level.ready || sharedCtx?.state !== "running") return true;
  return level.speechMs(since) >= minMs;
}

/** Split a sentence that's too long for one speech request (at commas, then spaces). */
export function chunks(sentence: string, max = 180): string[] {
  if (sentence.length <= max) return [sentence];
  const out: string[] = [];
  let rest = sentence;
  while (rest.length > max) {
    const cut = Math.max(rest.lastIndexOf(", ", max - 1), rest.lastIndexOf("; ", max - 1));
    const at = cut > 40 ? cut + 1 : rest.lastIndexOf(" ", max) > 0 ? rest.lastIndexOf(" ", max) : max;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * Group a reply into speech requests for a natural voice: the first sentence alone so speech starts
 * quickly, then the rest in phrases of up to ~300 characters so the voice keeps its rhythm.
 */
export function phrases(text: string, max = 300): string[] {
  const parts = sentences(text).flatMap((s) => chunks(s, max));
  const out: string[] = [];
  for (const p of parts) {
    const last = out[out.length - 1];
    if (out.length > 1 && last.length + 1 + p.length <= max) out[out.length - 1] = `${last} ${p}`;
    else if (out.length === 1 && last.length < 25 && last.length + 1 + p.length <= max) out[0] = `${last} ${p}`;
    else out.push(p);
  }
  return out;
}

/** Amicable's wake-up sound: two soft, low notes, quiet enough not to startle anyone. */
export function chime() {
  try {
    const ctx = audioCtx();
    if (!ctx) return;
    if (ctx.state === "suspended") void ctx.resume();
    const out = ctx.createGain();
    out.gain.value = 0.12;
    out.connect(ctx.destination);
    const now = ctx.currentTime + 0.01;
    [587.33, 880].forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = "sine";
      o.frequency.value = f;
      const t0 = now + i * 0.12;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.6, t0 + 0.04);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.7);
      o.connect(g).connect(out);
      o.start(t0);
      o.stop(t0 + 0.75);
    });
  } catch {
    /* no audio: fine */
  }
}

export interface HandsFreeOptions {
  /** Fetches a natural voice recording for some text (null = use the browser voice). */
  fetchAudio?: (text: string, around?: { prev?: string; next?: string }) => Promise<Blob | null>;
  /** Wake word on: listen quietly for "Amicable" while no conversation is running. */
  wake?: boolean;
  /** Called when the wake word is heard (e.g. to open the panel). */
  onWake?: () => void;
  /** A short spoken "Yeah?" after the wake word, when no command followed it. */
  ackLine?: () => string | null;
  /** Called with a turn's timings once its audio starts (or it ends without audio). */
  onTiming?: (t: TurnTiming) => void;
}

/**
 * A hands-free loop: listen, send after a short silence (see endpointMs), think, speak sentence
 * by sentence, listen again. Talking over Amicable stops it (barge-in). Ends on stop() or a stop
 * phrase. With `wake` on, it dozes between conversations and wakes up when someone says "Amicable".
 * `ask(text, onPiece)` sends what was heard and resolves with the whole reply (or null). If it
 * calls `onPiece` with sentences as they're written, those are spoken right away, while the rest
 * of the reply is still on its way.
 */
export type OnPiece = (text: string, kind: "say" | "filler") => void;
/** Sends what was heard; `signal` aborts when a newer message replaces this one. */
export type Ask = (text: string, onPiece?: OnPiece, signal?: AbortSignal) => Promise<string | null>;
export function useHandsFree(ask: Ask, opts: HandsFreeOptions = {}) {
  const [phase, setPhaseState] = useState<TalkPhase>("idle");
  const [dozing, setDozingState] = useState(false);
  const [heard, setHeard] = useState("");
  const [reply, setReply] = useState("");
  const [saying, setSaying] = useState("");
  const [error, setError] = useState<string | null>(null);
  const askRef = useRef(ask);
  askRef.current = ask;
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const r = useRef({
    active: false, dozing: false, phase: "idle" as TalkPhase, rec: null as SpeechRecognitionLike | null,
    base: 0, len: 0, wakeIdx: -1, text: "", timer: 0 as unknown as ReturnType<typeof setTimeout>,
    queue: [] as { text: string; audio: Promise<Blob | null> }[], utter: null as SpeechSynthesisUtterance | null,
    audio: null as HTMLAudioElement | null, reply: "", fails: 0, speakId: 0,
    /** When the latest words were heard, and the timing record of the turn in flight. */
    heardAt: 0, turn: null as TurnTiming | null,
    /** Streaming: the turn's number (a barge-in or stop moves it on, so late pieces are dropped),
     *  whether the reply is still arriving, whether a piece is playing, and what's been spoken. */
    seq: 0, streaming: false, playing: false, streamed: "",
    /** The mic is deaf until then (Amicable just stopped talking). When listening (re)started. */
    quietUntil: 0, listenAt: 0,
    /** The request in flight (one at a time), and the last thing sent, to drop repeated transcripts. */
    inflight: null as AbortController | null, lastSent: { text: "", at: 0 },
    /** Finished results that were someone else talking (no close-up voice): never part of a request. */
    skip: new Set<number>(),
  });
  /** Finish the turn's timing record and hand it over. */
  const timed = (patch: Partial<TurnTiming>) => {
    const t = r.current.turn;
    if (!t) return;
    Object.assign(t, patch);
    if (t.playing || patch.voice === "none") {
      r.current.turn = null;
      optsRef.current.onTiming?.({ ...t });
    }
  };
  const setPhase = (p: TalkPhase) => { r.current.phase = p; setPhaseState(p); };
  const setDozing = (on: boolean) => { r.current.dozing = on; setDozingState(on); };

  /** Stop any speech. keepTurn: about to say the reply, so the turn's timing record stays open. */
  const silence = (keepTurn = false) => {
    const c = r.current;
    if (c.turn?.reply && !keepTurn) timed({ voice: "none" });
    if (!keepTurn) {
      // Anything still streaming in for this turn is dropped, and its request cancelled.
      c.seq++;
      c.streaming = false;
      c.inflight?.abort();
      c.inflight = null;
    }
    if (c.playing || c.audio || c.utter) c.quietUntil = Date.now() + POST_SPEECH_MS;
    c.speakId++;
    c.queue = [];
    c.utter = null;
    c.playing = false;
    if (c.audio) {
      c.audio.pause();
      URL.revokeObjectURL(c.audio.src);
      c.audio = null;
    }
    if (ttsAvailable) window.speechSynthesis.cancel();
    setSaying("");
  };

  const stopRecognition = () => {
    const c = r.current;
    const rec = c.rec;
    c.rec = null;
    rec?.abort();
  };

  /** End the conversation (and go back to dozing if the wake word is on). */
  const stop = useCallback(() => {
    const c = r.current;
    c.active = false;
    clearTimeout(c.timer);
    silence();
    setPhase("idle");
    if (optsRef.current.wake && SpeechRecognitionImpl) {
      // Keep the recognizer running; just ignore everything said so far.
      c.base = c.len;
      c.wakeIdx = -1;
      setDozing(true);
      if (!c.rec) setTimeout(startRecognition, 300);
    } else {
      setDozing(false);
      stopRecognition();
      cleanMic(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toListening = () => {
    const c = r.current;
    c.base = c.len; // forget anything heard while Amicable was talking
    c.listenAt = Date.now();
    c.wakeIdx = -1;
    c.text = "";
    setHeard("");
    setPhase("listening");
  };

  const speakNext = async () => {
    const c = r.current;
    const id = c.speakId;
    const next = c.queue.shift();
    if (!c.active) { c.playing = false; return; }
    if (!next) {
      // Done talking: the mic stays deaf a moment longer so the end of its own voice isn't heard.
      if (c.playing) c.quietUntil = Date.now() + POST_SPEECH_MS;
      c.utter = null;
      c.playing = false;
      setSaying("");
      // More of the reply is on its way (e.g. after "Checking the kitchen."): wait for it.
      if (c.streaming) { setPhase("thinking"); return; }
      toListening();
      return;
    }
    c.playing = true;
    if (c.phase !== "speaking") setPhase("speaking");
    setSaying(next.text);
    const blob = await next.audio.catch(() => null);
    if (id !== c.speakId || !c.active) return; // interrupted while the audio was loading
    const firstPiece = !!c.turn && !c.turn.playing;
    if (firstPiece && blob) timed({ firstByte: c.turn!.firstByte || Date.now() });
    const rate = voicePrefs().rate;
    // Never silent: the natural voice first; if its recording can't play, the browser's voice says it.
    const browserVoice = () => {
      if (!ttsAvailable || id !== r.current.speakId || !r.current.active) { void speakNext(); return; }
      const u = new SpeechSynthesisUtterance(next.text);
      const v = pickVoice();
      if (v) u.voice = v;
      u.rate = rate;
      const words = next.text.split(/\s+/).length;
      const watchdog = setTimeout(() => { if (r.current.utter === u) { window.speechSynthesis.cancel(); void speakNext(); } }, (words / (2.6 * u.rate)) * 1000 + 2500);
      u.onend = u.onerror = () => { clearTimeout(watchdog); if (r.current.utter === u) void speakNext(); };
      if (firstPiece) u.onstart = () => timed({ playing: Date.now(), voice: "browser" });
      r.current.utter = u;
      window.speechSynthesis.speak(u);
    };
    if (blob) {
      const el = new Audio(URL.createObjectURL(blob));
      el.playbackRate = rate;
      let finished = false;
      const done = (failed: boolean) => {
        if (finished) return;
        finished = true;
        URL.revokeObjectURL(el.src);
        if (r.current.audio !== el) return;
        r.current.audio = null;
        if (failed) browserVoice();
        else void speakNext();
      };
      el.onended = () => done(false);
      el.onerror = () => done(true);
      if (firstPiece) el.onplaying = () => timed({ playing: Date.now(), voice: "natural" });
      c.audio = el;
      el.play().catch((err: unknown) => {
        if (err instanceof DOMException && err.name === "NotAllowedError") {
          setError("Click anywhere on the page once so I can talk out loud (browsers block sound until you do).");
          done(false);
          return;
        }
        done(true);
      });
      return;
    }
    if (!ttsAvailable) { void speakNext(); return; }
    const u = new SpeechSynthesisUtterance(next.text);
    const v = pickVoice();
    if (v) u.voice = v;
    u.rate = rate;
    // Chrome sometimes never fires onend (and some setups have no audio output at all), so a
    // watchdog moves on after the sentence's expected length plus a margin.
    const words = next.text.split(/\s+/).length;
    const watchdog = setTimeout(() => { if (r.current.utter === u) { window.speechSynthesis.cancel(); void speakNext(); } }, (words / (2.6 * u.rate)) * 1000 + 2500);
    u.onend = u.onerror = () => { clearTimeout(watchdog); if (r.current.utter === u) void speakNext(); };
    if (firstPiece) u.onstart = () => timed({ playing: Date.now(), voice: "browser" });
    c.utter = u;
    window.speechSynthesis.speak(u);
  };

  const say = (text: string) => {
    const c = r.current;
    silence(true);
    c.reply = text;
    setReply(text);
    const fetchAudio = optsRef.current.fetchAudio;
    // Ask for every piece at once so the next one is ready while the current one plays.
    // A natural voice gets bigger pieces plus the text around each one, so it flows like one breath.
    const pieces = fetchAudio ? phrases(text) : sentences(text).flatMap((s) => chunks(s));
    c.queue = pieces.map((piece, i) => ({
      text: piece,
      audio: fetchAudio
        ? fetchAudio(piece, { prev: pieces.slice(0, i).join(" ").slice(-300) || undefined, next: pieces.slice(i + 1).join(" ").slice(0, 300) || undefined })
          .then((blob) => { if (i === 0 && blob && r.current.turn && !r.current.turn.firstByte) r.current.turn.firstByte = Date.now(); return blob; })
          .catch(() => null)
        : Promise.resolve(null),
    }));
    setPhase("speaking");
    void speakNext();
  };

  /** A streamed sentence: start fetching its voice now, and play it as soon as the one before ends. */
  const enqueue = (text: string, kind: "say" | "filler") => {
    const c = r.current;
    const first = !c.streamed;
    if (first) silence(true);
    const prev = c.streamed.slice(-300) || undefined;
    c.streamed += (c.streamed ? " " : "") + text;
    c.reply = c.streamed; // so its own voice coming back through the mic isn't taken as an interruption
    if (kind === "say") setReply((x) => (first || !x ? text : `${x} ${text}`));
    const fetchAudio = optsRef.current.fetchAudio;
    for (const piece of fetchAudio ? chunks(text, 300) : chunks(text)) {
      const audio = fetchAudio
        ? fetchAudio(piece, { prev })
          .then((blob) => { if (blob && r.current.turn && !r.current.turn.firstByte) r.current.turn.firstByte = Date.now(); return blob; })
          .catch(() => null)
        : Promise.resolve(null);
      c.queue.push({ text: piece, audio });
    }
    if (!c.playing) void speakNext();
  };

  const submit = async (text: string) => {
    const c = r.current;
    clearTimeout(c.timer);
    c.base = c.len;
    c.wakeIdx = -1;
    c.text = "";
    // The same words again straight away: a repeated transcript, not a new request.
    const norm = text.toLowerCase().replace(/[^a-z0-9']+/g, " ").trim();
    if (norm && norm === c.lastSent.text && (c.inflight || Date.now() - c.lastSent.at < 2500)) return;
    c.lastSent = { text: norm, at: Date.now() };
    setHeard(text);
    if (STOP_PHRASE.test(text)) {
      stop();
      return;
    }
    // One request at a time: this one replaces (cancels) anything still being said or fetched.
    silence();
    const ctl = new AbortController();
    c.inflight = ctl;
    setPhase("thinking");
    const sent = Date.now();
    const turn: TurnTiming = { text, speechEnd: c.heardAt || sent, sent, firstText: 0, reply: 0, firstByte: 0, playing: 0, voice: "none" };
    c.turn = turn;
    const seq = ++c.seq;
    c.streaming = true;
    c.streamed = "";
    let said = 0;
    const onPiece: OnPiece = (piece, kind) => {
      if (seq !== r.current.seq || !r.current.active) return; // interrupted or stopped: drop the rest
      if (!turn.firstText) turn.firstText = Date.now();
      if (kind === "say") said++;
      enqueue(piece, kind);
    };
    let answer: string | null;
    try {
      answer = await askRef.current(text, onPiece, ctl.signal);
    } catch (e) {
      if (ctl.signal.aborted) return;
      answer = e instanceof Error && e.message ? e.message : "Sorry, I lost that one. Could you say it again?";
    }
    if (c.inflight === ctl) c.inflight = null;
    if (seq !== c.seq || ctl.signal.aborted) return; // replaced (or stopped) while it was coming in
    c.streaming = false;
    turn.reply = Date.now();
    if (!c.active) { timed({ voice: "none" }); return; }
    if (answer && said) {
      // Already spoken (or still speaking) sentence by sentence: show the whole reply, then listen when it's done.
      setReply(answer);
      if (!c.playing && !c.queue.length) toListening();
    } else if (answer && c.streamed) {
      // Only a filler went out ("One sec."), then an error or a reply that wasn't streamed: carry on after it.
      for (const s of sentences(answer)) enqueue(s, "say");
      setReply(answer);
      if (!c.playing && !c.queue.length) toListening();
    } else if (answer) say(answer);
    else { timed({ voice: "none" }); if (!c.playing) toListening(); }
  };

  /** Text heard since `base`, without the wake word itself. */
  const collect = (results: ArrayLike<SpeechRecognitionResultLike>) => {
    const c = r.current;
    let text = "";
    let prevFinal = "";
    for (let i = Math.min(c.base, results.length); i < results.length; i++) {
      if (c.skip.has(i)) continue; // someone else in the room
      const conf = results[i][0].confidence ?? 0;
      if (results[i].isFinal && conf > 0 && conf < MIN_CONFIDENCE) continue; // a mumble the engine guessed at
      let tr = results[i][0].transcript;
      if (results[i].isFinal) {
        // Some engines send the same finished sentence twice: keep one.
        const norm = tr.toLowerCase().replace(/[^a-z0-9']+/g, " ").trim();
        if (norm && norm === prevFinal) continue;
        prevFinal = norm;
      }
      if (i === c.wakeIdx) {
        const m = tr.match(WAKE_WORD);
        tr = m ? tr.slice((m.index ?? 0) + m[0].length) : tr;
      }
      text += text && tr && !/^\s/.test(tr) ? ` ${tr}` : tr;
    }
    return text.trim();
  };

  const armSilence = () => {
    const c = r.current;
    clearTimeout(c.timer);
    c.timer = setTimeout(() => {
      const said = r.current.text.trim();
      if (!r.current.active || r.current.phase !== "listening" || !said) return;
      const short = said.split(/\s+/).length <= 2;
      if (tooShort(said) || !closeSpeech(r.current.listenAt - 500, short ? VAD.minShortMs : VAD.minSpeechMs)) {
        // A stray word, a cough, or someone else in the room: drop it and keep listening.
        r.current.base = r.current.len;
        r.current.listenAt = Date.now();
        r.current.text = "";
        setHeard("");
        return;
      }
      void submit(said);
    }, endpointMs(c.text));
  };

  const wakeUp = (idx: number) => {
    const c = r.current;
    setDozing(false);
    c.active = true;
    c.base = idx;
    c.wakeIdx = idx;
    c.text = "";
    c.listenAt = Date.now() - 2500; // the wake word itself was close-up speech
    setHeard("");
    setReply("");
    setError(null);
    chime();
    setPhase("listening");
    optsRef.current.onWake?.();
    // Like a person looking up: if they didn't go straight into a command, say "Yeah?".
    setTimeout(() => {
      const cur = r.current;
      const line = optsRef.current.ackLine?.();
      if (line && cur.active && cur.phase === "listening" && !cur.text) say(line);
    }, 650);
  };

  function startRecognition() {
    const c = r.current;
    if (!SpeechRecognitionImpl || c.rec || (!c.active && !c.dozing) || micBusy) return;
    const rec = new SpeechRecognitionImpl();
    rec.lang = navigator.language || "en-US";
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    c.base = 0;
    c.len = 0;
    c.wakeIdx = -1;
    c.skip.clear();
    rec.onresult = (e) => {
      if (c.rec !== rec) return;
      c.fails = 0;
      c.len = e.results.length;
      if (!c.active) {
        if (!c.dozing) return;
        // Dozing: only listen for the name.
        for (let i = Math.min(c.base, e.results.length); i < e.results.length; i++) {
          if (WAKE_WORD.test(e.results[i][0].transcript) && closeSpeech(Date.now() - 2500, VAD.minShortMs)) {
            wakeUp(i);
            break;
          }
        }
        if (!c.active) return;
      }
      const text = collect(e.results);
      if (!text) return;
      const now = Date.now();
      const muted = c.phase === "speaking" || c.playing || now < c.quietUntil;
      if (muted || c.phase === "thinking") {
        // The mic is off while Amicable talks (and just after), and nothing new is taken while it
        // thinks. Only a clear "stop" from the person at the mic (not its own words) gets through.
        if (STOP_PHRASE.test(text) && !isOwnVoice(text, c.reply) && closeSpeech(now - 2500, VAD.minShortMs)) { stop(); return; }
        if (muted) c.base = e.results.length; // whatever was heard meanwhile is dropped: mostly its own voice
        return;
      }
      // Words without close-up speech behind them: someone else in the room, or on another call.
      // Finished ones are dropped for good, so they don't get glued onto the owner's next request.
      if (!closeSpeech(now - 2500, VAD.minShortMs)) {
        for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) c.skip.add(i);
        return;
      }
      if (text !== c.text) c.heardAt = now;
      c.text = text;
      setHeard(text);
      armSilence();
    };
    rec.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        setError("I can't hear you: the microphone is blocked. Click the mic icon in the address bar to allow it, or just type below.");
        c.active = false;
        setDozing(false);
        silence();
        setPhase("idle");
        stopRecognition();
      } else if (e.error === "audio-capture") {
        setError("No microphone found. Plug one in, or type below.");
        c.active = false;
        setDozing(false);
        setPhase("idle");
        stopRecognition();
      } else if (e.error !== "no-speech" && e.error !== "aborted" && ++c.fails >= 3) {
        setError(e.error === "network"
          ? "Voice recognition needs an internet connection (the browser sends audio to its speech service). Type below instead."
          : `Voice stopped working (${e.error}). Type below, or tap Talk to try again.`);
        c.active = false;
        setDozing(false);
        silence();
        setPhase("idle");
        stopRecognition();
      }
    };
    rec.onend = () => {
      if (c.rec !== rec) return;
      c.rec = null;
      // Chrome ends recognition every so often; keep going (slower after errors).
      if (c.active || c.dozing) setTimeout(startRecognition, c.fails ? 600 * c.fails : 120);
    };
    c.rec = rec;
    cleanMic(true);
    try {
      rec.start();
    } catch {
      c.rec = null;
    }
  }

  /** Begin a conversation. `greeting` (optional) is spoken first. */
  const start = useCallback(async (greeting?: () => Promise<string | null>) => {
    const c = r.current;
    if (c.active) return;
    setError(null);
    setDozing(false);
    c.active = true;
    c.fails = 0;
    setHeard("");
    setReply("");
    c.listenAt = Date.now();
    if (c.rec) { c.base = c.len; c.wakeIdx = -1; } else startRecognition();
    if (greeting) {
      setPhase("thinking");
      const g = await greeting().catch(() => null);
      if (!c.active) return;
      if (g) { say(g); return; }
    }
    toListening();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Send typed text into the same conversation (spoken reply if the loop is running). */
  const send = useCallback(async (text: string) => {
    const c = r.current;
    if (c.active) { await submit(text); return; }
    setHeard(text);
    if (STOP_PHRASE.test(text)) { setReply("Talk soon!"); return; }
    setPhase("thinking");
    const sent = Date.now();
    c.turn = { text, speechEnd: 0, sent, firstText: 0, reply: 0, firstByte: 0, playing: 0, voice: "none" };
    // One request at a time: a newer message replaces one still on its way.
    c.inflight?.abort();
    const ctl = new AbortController();
    c.inflight = ctl;
    let answer: string | null;
    try {
      answer = await askRef.current(text, undefined, ctl.signal);
    } catch (e) {
      if (ctl.signal.aborted) return;
      answer = e instanceof Error ? e.message : "Something went wrong.";
    }
    if (ctl.signal.aborted) return;
    if (c.inflight === ctl) c.inflight = null;
    timed({ reply: Date.now(), voice: "none" });
    setReply(answer ?? "");
    setPhase("idle");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Speak a line outside a conversation (e.g. a voice sample). */
  const preview = useCallback((text: string) => {
    const c = r.current;
    const was = c.active;
    c.active = true;
    say(text);
    // Return to idle once it's done, unless a conversation started meanwhile.
    const check = setInterval(() => {
      if (r.current.phase !== "speaking") {
        clearInterval(check);
        if (!was) { r.current.active = false; setPhase("idle"); }
      }
    }, 300);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Step aside while a page's own mic button is listening, then pick up again.
  useEffect(() => {
    const onMic = (busy: boolean) => {
      const c = r.current;
      if (busy) stopRecognition();
      else if (c.active || c.dozing) setTimeout(startRecognition, 250);
    };
    micListeners.add(onMic);
    return () => { micListeners.delete(onMic); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Wake word switched on or off.
  useEffect(() => {
    const c = r.current;
    if (opts.wake && SpeechRecognitionImpl) {
      if (!c.active) {
        setDozing(true);
        startRecognition();
      }
    } else if (c.dozing) {
      setDozing(false);
      if (!c.active) { stopRecognition(); cleanMic(false); }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opts.wake]);

  useEffect(() => () => {
    const c = r.current;
    c.active = false;
    c.dozing = false;
    clearTimeout(c.timer);
    silence();
    stopRecognition();
    cleanMic(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { phase, dozing, active: phase !== "idle", heard, reply, saying, error, setError, start, stop, send, preview, canListen: !!SpeechRecognitionImpl, canSpeak: ttsAvailable };
}
