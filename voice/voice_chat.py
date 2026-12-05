"""Talk to Gemini out loud, in real time, from the terminal.

    python voice_chat.py            (Ctrl+C to quit)
    python voice_chat.py --levels   (also shows a live mic meter, to tune BARGE_IN_LEVEL)

Speak into the mic; Gemini answers through the speakers. Start talking while it is
speaking and it stops and listens. Wear headphones, or the bot hears itself.

Uses the Gemini Live API (free tier) via the official google-genai SDK.
The API key is read from GEMINI_API_KEY in voice/.env (never hard-code it).
"""

from __future__ import annotations

import array
import asyncio
import math
import os
import sys
import time
from pathlib import Path

import pyaudio
from dotenv import load_dotenv
from google import genai
from google.genai import types

# --- settings you can change -------------------------------------------------------------

MODEL = "gemini-4-live"          # free-tier Live model; "gemini-3.1-flash-live-preview" also works (legacy)
VOICE = "Puck"                   # prebuilt voices include Puck, Charon, Kore, Fenrir, Aoede
SYSTEM_PROMPT = (
    "You are a friendly, upbeat voice assistant. Keep answers short and conversational: "
    "one to three sentences unless the user asks for more detail."
)

# Interrupting the bot. While it speaks, the mic only gets through when you are clearly
# louder than the room (and its own echo) for a moment. Raise BARGE_IN_LEVEL if it still
# cuts itself off; lower it if it's hard to interrupt. Run with --levels to see your numbers.
BARGE_IN_LEVEL = 2500            # mic loudness (0-32767) that counts as you talking over it
BARGE_IN_CHUNKS = 3              # how many loud chunks in a row (~64 ms each) it takes
ECHO_TAIL_SECONDS = 0.4          # keep the gate up this long after the bot's audio ends
SILENCE_MS = 800                 # how long a pause ends your turn (higher = fewer cut-offs)

# --- audio format (fixed by the Live API) --------------------------------------------------

FORMAT = pyaudio.paInt16         # 16-bit PCM
CHANNELS = 1                     # mono
MIC_RATE = 16_000                # what Gemini expects from us
SPEAKER_RATE = 24_000            # what Gemini sends back
CHUNK = 1024                     # frames per mic read (~64 ms)

SHOW_LEVELS = "--levels" in sys.argv

load_dotenv(Path(__file__).with_name(".env"))


def loudness(pcm: bytes) -> int:
    """Root-mean-square level of a chunk of 16-bit audio (0 = silence, 32767 = max)."""
    samples = array.array("h", pcm)
    return int(math.sqrt(sum(s * s for s in samples) / len(samples))) if samples else 0


class VoiceChat:
    def __init__(self) -> None:
        self.audio = pyaudio.PyAudio()
        self.mic_queue: asyncio.Queue[bytes] = asyncio.Queue(maxsize=5)
        self.speaker_queue: asyncio.Queue[bytes] = asyncio.Queue()
        self.mic = None
        self.speaker = None
        self.speaking_until = 0.0     # time.monotonic() until which the bot counts as talking
        self.held: list[bytes] = []   # loud chunks held back while deciding if it's a barge-in
        self.barged_in = False

    def bot_speaking(self) -> bool:
        return not self.speaker_queue.empty() or time.monotonic() < self.speaking_until

    def gate(self, data: bytes) -> list[bytes]:
        """What to send for one mic chunk. While the bot talks, send silence unless the
        user is clearly talking over it; then release the held chunks so nothing is lost."""
        if not self.bot_speaking():
            self.held.clear()
            self.barged_in = False
            return [data]
        if self.barged_in:
            return [data]
        if loudness(data) < BARGE_IN_LEVEL:
            self.held.clear()
            return [bytes(len(data))]          # silence keeps the stream steady
        self.held.append(data)
        if len(self.held) < BARGE_IN_CHUNKS:
            return [bytes(len(data))]
        self.barged_in = True
        released, self.held = self.held, []
        return released

    async def listen(self) -> None:
        """Read the microphone and queue chunks for sending."""
        info = self.audio.get_default_input_device_info()
        self.mic = await asyncio.to_thread(
            self.audio.open, format=FORMAT, channels=CHANNELS, rate=MIC_RATE, input=True,
            input_device_index=info["index"], frames_per_buffer=CHUNK)
        while True:
            data = await asyncio.to_thread(self.mic.read, CHUNK, exception_on_overflow=False)
            if SHOW_LEVELS:
                level = loudness(data)
                bar = "#" * min(40, level // 250)
                print(f"\rmic {level:5d} {'(bot talking)' if self.bot_speaking() else '             '} {bar:<40}",
                      end="", flush=True)
            for chunk in self.gate(data):
                await self.mic_queue.put(chunk)

    async def send(self, session) -> None:
        """Stream queued mic audio to Gemini."""
        while True:
            data = await self.mic_queue.get()
            await session.send_realtime_input(
                audio=types.Blob(data=data, mime_type=f"audio/pcm;rate={MIC_RATE}"))

    async def receive(self, session) -> None:
        """Queue Gemini's spoken audio; on interruption, drop whatever hasn't played yet."""
        while True:  # session.receive() ends after each turn, so call it again for the next one
            async for response in session.receive():
                content = response.server_content
                if content is None:
                    continue
                if content.interrupted:
                    while not self.speaker_queue.empty():
                        self.speaker_queue.get_nowait()
                    self.speaking_until = 0.0
                    continue
                if content.model_turn:
                    for part in content.model_turn.parts or []:
                        if part.inline_data and part.inline_data.data:
                            self.speaker_queue.put_nowait(part.inline_data.data)

    async def play(self) -> None:
        """Play queued audio through the speakers."""
        self.speaker = await asyncio.to_thread(
            self.audio.open, format=FORMAT, channels=CHANNELS, rate=SPEAKER_RATE, output=True)
        while True:
            data = await self.speaker_queue.get()
            seconds = len(data) / 2 / SPEAKER_RATE
            self.speaking_until = time.monotonic() + seconds + ECHO_TAIL_SECONDS
            await asyncio.to_thread(self.speaker.write, data)

    async def run(self) -> None:
        api_key = os.getenv("GEMINI_API_KEY", "").strip()
        if not api_key or api_key == "paste-your-key-here":
            sys.exit("No GEMINI_API_KEY found. Put your key in voice/.env (see voice/README.md).")

        client = genai.Client(api_key=api_key, http_options={"api_version": "v1beta"})
        config = types.LiveConnectConfig(
            response_modalities=["AUDIO"],
            system_instruction=SYSTEM_PROMPT,
            speech_config=types.SpeechConfig(
                voice_config=types.VoiceConfig(
                    prebuilt_voice_config=types.PrebuiltVoiceConfig(voice_name=VOICE))),
            # Less twitchy turn-taking: needs clearer speech to start, a real pause to end.
            realtime_input_config=types.RealtimeInputConfig(
                automatic_activity_detection=types.AutomaticActivityDetection(
                    start_of_speech_sensitivity=types.StartSensitivity.START_SENSITIVITY_LOW,
                    end_of_speech_sensitivity=types.EndSensitivity.END_SENSITIVITY_LOW,
                    prefix_padding_ms=200,
                    silence_duration_ms=SILENCE_MS)),
        )
        async with client.aio.live.connect(model=MODEL, config=config) as session:
            print(f"Connected to {MODEL} (voice: {VOICE}). Start talking. Ctrl+C to quit.")
            async with asyncio.TaskGroup() as tg:
                tg.create_task(self.listen())
                tg.create_task(self.send(session))
                tg.create_task(self.receive(session))
                tg.create_task(self.play())

    def close(self) -> None:
        for stream in (self.mic, self.speaker):
            if stream is not None:
                try:
                    stream.stop_stream()
                    stream.close()
                except OSError:
                    pass
        self.audio.terminate()


def main() -> None:
    chat = VoiceChat()
    try:
        asyncio.run(chat.run())
    except KeyboardInterrupt:
        print("\nBye!")
    except ExceptionGroup as group:  # errors from inside the TaskGroup arrive grouped
        for e in group.exceptions:
            print(f"Error: {e}", file=sys.stderr)
        sys.exit(1)
    except Exception as e:  # e.g. a bad key or model name, raised while connecting
        print(f"Error: {e}", file=sys.stderr)
        sys.exit(1)
    finally:
        chat.close()


if __name__ == "__main__":
    main()
