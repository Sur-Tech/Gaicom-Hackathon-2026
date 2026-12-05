// Browser voice for the chatbots: speech-to-text (Web Speech recognition) and text-to-speech (speechSynthesis).
// Both run in the browser — no API keys or extra services. Recognition works in Chrome, Edge and Safari;
// where it's missing the mic button is hidden and typing still works.
import { useCallback, useEffect, useRef, useState } from "react";

// Minimal typings for the Web Speech API (Chrome/Edge/Safari expose it with a webkit prefix).
interface SpeechRecognitionResultLike { isFinal: boolean; 0: { transcript: string } }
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

export function pickVoice(): SpeechSynthesisVoice | null {
  if (!ttsAvailable) return null;
  const voices = window.speechSynthesis.getVoices().filter((v) => v.lang.startsWith("en"));
  const prefs = ["Samantha", "Google US English", "Microsoft Aria", "Microsoft Jenny", "Ava", "Allison", "Karen"];
  for (const name of prefs) {
    const v = voices.find((x) => x.name.includes(name));
    if (v) return v;
  }
  return voices.find((v) => v.lang === "en-US") ?? voices[0] ?? null;
}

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
  }, []);

  useEffect(() => {
    if (ttsAvailable) window.speechSynthesis.getVoices(); // warm the voice list
    return () => {
      recRef.current?.abort();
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
    try {
      rec.start();
    } catch {
      recRef.current = null;
      setListening(false);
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
    u.rate = 1.03;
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
