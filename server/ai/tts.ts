// Amicable's speaking voice, made on the server so keys never reach the browser.
//
// Which voice is used, best first:
//  1. ElevenLabs, with a voice cloned from a sample the owner uploads (ELEVENLABS_API_KEY).
//     ELEVENLABS_VOICE_ID can preset one voice for every business.
//  2. Groq's Orpheus voices, on the same GROQ_API_KEY the chat already uses
//     (the org admin must accept the model's terms once in the Groq console).
//  3. Nothing: the browser falls back to its built-in speechSynthesis voice.
//
// Voice and personality settings live in the existing settings table ("amicable_voice").
import crypto from "node:crypto";
import type { DB } from "../db";
import { getSetting, setSetting } from "../db";

export interface AmicableVoiceSettings {
  /** ElevenLabs voice cloned from the owner's sample. */
  voiceId?: string;
  voiceName?: string;
  clonedBy?: string;
  clonedAt?: number;
  /** The owner's own words about Amicable's personality (style only). */
  persona?: string;
}
export type VoiceProvider = "elevenlabs" | "groq" | "browser";
export interface VoiceStatus {
  provider: VoiceProvider;
  cloned: { name: string; clonedAt: number | null } | null;
  canClone: boolean;
  persona: string;
  note: string | null;
}

export const MAX_PERSONA = 600;
export const MAX_TTS_CHARS = 400;
const KEY = "amicable_voice";
const ELEVEN = "https://api.elevenlabs.io/v1";
const GROQ_TTS = "https://api.groq.com/openai/v1/audio/speech";

export class TTSError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export class VoiceService {
  private cache = new Map<string, { audio: Buffer; type: string }>();
  /** Set when Groq says the TTS model isn't usable yet (e.g. terms not accepted); retried later. */
  private groqOffUntil = 0;
  private groqNote: string | null = null;

  constructor(
    private db: DB,
    private env: { elevenKey?: string; elevenVoiceId?: string; groqKey?: string; groqModel: string; groqVoice: string },
    private fetchFn: typeof fetch = fetch,
    private clock: () => number = Date.now,
  ) {}

  static fromEnv(db: DB, fetchFn: typeof fetch = fetch, clock: () => number = Date.now): VoiceService {
    const e = process.env;
    return new VoiceService(db, {
      elevenKey: e.ELEVENLABS_API_KEY?.trim() || undefined,
      elevenVoiceId: e.ELEVENLABS_VOICE_ID?.trim() || undefined,
      groqKey: e.GROQ_API_KEY?.trim() || undefined,
      groqModel: e.GROQ_TTS_MODEL?.trim() || "canopylabs/orpheus-v1-english",
      groqVoice: e.GROQ_TTS_VOICE?.trim() || "troy",
    }, fetchFn, clock);
  }

  settings(bid: string): AmicableVoiceSettings {
    return getSetting<AmicableVoiceSettings>(this.db, bid, KEY) ?? {};
  }
  private save(bid: string, next: AmicableVoiceSettings) {
    setSetting(this.db, bid, KEY, next);
  }

  persona(bid: string): string {
    return (this.settings(bid).persona ?? "").trim();
  }
  setPersona(bid: string, text: string) {
    const persona = String(text ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_PERSONA);
    this.save(bid, { ...this.settings(bid), persona });
  }

  private elevenVoice(bid: string): string | null {
    if (!this.env.elevenKey) return null;
    return this.settings(bid).voiceId ?? this.env.elevenVoiceId ?? null;
  }

  provider(bid: string): VoiceProvider {
    if (this.elevenVoice(bid)) return "elevenlabs";
    if (this.env.groqKey && this.clock() >= this.groqOffUntil) return "groq";
    return "browser";
  }

  status(bid: string): VoiceStatus {
    const s = this.settings(bid);
    const provider = this.provider(bid);
    return {
      provider,
      cloned: s.voiceId && this.env.elevenKey ? { name: s.voiceName ?? "Your voice", clonedAt: s.clonedAt ?? null } : null,
      canClone: !!this.env.elevenKey,
      persona: s.persona ?? "",
      note: provider === "browser" ? this.groqNote : null,
    };
  }

  /** Speak one short piece of text. Returns null when only the browser voice is available. */
  async speak(bid: string, text: string): Promise<{ audio: Buffer; type: string } | null> {
    const t = String(text ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_TTS_CHARS);
    if (!t) return null;
    const provider = this.provider(bid);
    if (provider === "browser") return null;
    const voice = provider === "elevenlabs" ? this.elevenVoice(bid)! : this.env.groqVoice;
    const key = crypto.createHash("sha256").update(`${provider}|${voice}|${t}`).digest("hex");
    const hit = this.cache.get(key);
    if (hit) return hit;
    const out = provider === "elevenlabs" ? await this.eleven(voice, t) : await this.groq(t);
    if (!out) return null;
    this.cache.set(key, out);
    if (this.cache.size > 150) this.cache.delete(this.cache.keys().next().value!);
    return out;
  }

  private async eleven(voiceId: string, text: string) {
    const res = await this.fetchFn(`${ELEVEN}/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_128`, {
      method: "POST",
      headers: { "xi-api-key": this.env.elevenKey!, "Content-Type": "application/json", Accept: "audio/mpeg" },
      body: JSON.stringify({
        text, model_id: "eleven_flash_v2_5",
        voice_settings: { stability: 0.45, similarity_boost: 0.85, style: 0.25, use_speaker_boost: true },
      }),
    });
    if (!res.ok) {
      console.warn(`[voice] ElevenLabs speech failed: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
      return null;
    }
    return { audio: Buffer.from(await res.arrayBuffer()), type: "audio/mpeg" };
  }

  private async groq(text: string) {
    const res = await this.fetchFn(GROQ_TTS, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.env.groqKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: this.env.groqModel, voice: this.env.groqVoice, input: text, response_format: "wav" }),
    });
    if (!res.ok) {
      const body = (await res.text()).slice(0, 400);
      console.warn(`[voice] Groq speech failed: HTTP ${res.status} ${body}`);
      if (res.status === 400 || res.status === 403 || res.status === 404) {
        // Terms not accepted, model or voice missing: stop trying for a while, use the browser voice.
        this.groqOffUntil = this.clock() + 10 * 60_000;
        this.groqNote = /terms/i.test(body)
          ? "To use the natural Groq voice, accept the Orpheus model's terms once in the Groq console (Playground → canopylabs/orpheus-v1-english)."
          : "The natural Groq voice isn't available right now, so the browser's voice is used.";
      }
      return null;
    }
    return { audio: Buffer.from(await res.arrayBuffer()), type: "audio/wav" };
  }

  /** Clone a voice from the owner's recording (ElevenLabs Instant Voice Cloning). */
  async clone(bid: string, input: { name: string; filename: string; buffer: Buffer; mime: string; by: string }): Promise<VoiceStatus> {
    if (!this.env.elevenKey) throw new TTSError(400, "Voice cloning needs ELEVENLABS_API_KEY in the server's .env file.");
    if (input.buffer.length < 20_000) throw new TTSError(400, "That recording is too short. Record at least 30 seconds of clear talking.");
    const form = new FormData();
    form.append("name", input.name.slice(0, 60) || "Amicable");
    form.append("description", "Amicable assistant voice, cloned with the speaker's consent.");
    form.append("remove_background_noise", "true");
    form.append("files", new Blob([new Uint8Array(input.buffer)], { type: input.mime || "audio/mpeg" }), input.filename || "sample.webm");
    const res = await this.fetchFn(`${ELEVEN}/voices/add`, { method: "POST", headers: { "xi-api-key": this.env.elevenKey }, body: form });
    const body = (await res.json().catch(() => ({}))) as { voice_id?: string; detail?: { message?: string; status?: string } | string };
    if (!res.ok || !body.voice_id) {
      const detail = typeof body.detail === "string" ? body.detail : body.detail?.message ?? body.detail?.status ?? `HTTP ${res.status}`;
      console.warn("[voice] cloning failed:", detail);
      throw new TTSError(502, /subscription|plan|tier|can_not_use_instant_voice_cloning/i.test(String(detail))
        ? "ElevenLabs says this account's plan can't clone voices. Instant voice cloning needs their Starter plan or higher."
        : `ElevenLabs couldn't clone the voice: ${String(detail).slice(0, 160)}`);
    }
    const old = this.settings(bid).voiceId;
    this.save(bid, { ...this.settings(bid), voiceId: body.voice_id, voiceName: input.name.slice(0, 60), clonedBy: input.by, clonedAt: this.clock() });
    if (old && old !== body.voice_id) void this.deleteRemote(old);
    this.cache.clear();
    return this.status(bid);
  }

  async removeClone(bid: string): Promise<VoiceStatus> {
    const s = this.settings(bid);
    if (s.voiceId) void this.deleteRemote(s.voiceId);
    this.save(bid, { persona: s.persona });
    this.cache.clear();
    return this.status(bid);
  }

  private async deleteRemote(voiceId: string) {
    if (!this.env.elevenKey) return;
    await this.fetchFn(`${ELEVEN}/voices/${encodeURIComponent(voiceId)}`, { method: "DELETE", headers: { "xi-api-key": this.env.elevenKey } })
      .catch((e) => console.warn("[voice] couldn't delete old voice:", e instanceof Error ? e.message : e));
  }
}
