// Mic button and "read replies aloud" toggle for the chat boxes. See src/voice.ts.
import { Icon } from "./ui";
import type { useVoiceChat } from "../voice";

type Voice = ReturnType<typeof useVoiceChat>;

export function MicButton({ voice, disabled }: { voice: Voice; disabled?: boolean }) {
  if (!voice.canListen) return null;
  const label = voice.listening ? "Stop listening" : "Speak your message";
  return (
    <button
      type="button" className={`b mic-btn${voice.listening ? " is-listening" : ""}`} disabled={disabled}
      onClick={() => (voice.listening ? voice.stopListening() : voice.listen())} aria-label={label} title={label} aria-pressed={voice.listening}
    >
      <Icon name={voice.listening ? "MicOff" : "Mic"} size={16} />
    </button>
  );
}

export function SpeakerToggle({ voice }: { voice: Voice }) {
  if (!voice.canSpeak) return null;
  const on = voice.voiceReplies;
  const label = voice.speaking ? "Stop reading aloud" : on ? "Voice replies on" : "Voice replies off";
  return (
    <button
      type="button" className={`icon-btn speaker-btn${on ? " is-on" : ""}`} aria-pressed={on} aria-label={label} title={label}
      onClick={() => (voice.speaking ? voice.stopSpeaking() : voice.setVoiceReplies(!on))}
    >
      <Icon name={voice.speaking ? "Square" : on ? "Volume2" : "VolumeX"} size={16} />
    </button>
  );
}

/** "Listening…" line with the live transcript, or a voice error, shown above the input. */
export function VoiceStatus({ voice }: { voice: Voice }) {
  if (voice.listening) {
    return (
      <div className="voice-status" role="status">
        <span className="voice-wave" aria-hidden="true"><i /><i /><i /><i /></span>
        <span className="grow">{voice.interim || "Listening… speak now"}</span>
      </div>
    );
  }
  if (voice.error) return <div className="voice-status is-error" role="alert">{voice.error}</div>;
  return null;
}
