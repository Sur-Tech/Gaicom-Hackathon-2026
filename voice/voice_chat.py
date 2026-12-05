"""Talk to Gemini out loud, in real time, from the terminal.

    python voice_chat.py        (Ctrl+C to quit)

Speak into the mic; Gemini answers through the speakers. Start talking while it is
speaking and it stops and listens. Wear headphones, or the bot hears itself.

Uses the Gemini Live API (free tier) via the official google-genai SDK.
The API key is read from GEMINI_API_KEY in voice/.env (never hard-code it).
"""

from __future__ import annotations

import asyncio
import os
import sys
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

# --- audio format (fixed by the Live API) --------------------------------------------------

FORMAT = pyaudio.paInt16         # 16-bit PCM
CHANNELS = 1                     # mono
MIC_RATE = 16_000                # what Gemini expects from us
SPEAKER_RATE = 24_000            # what Gemini sends back
CHUNK = 1024                     # frames per mic read (~64 ms)

load_dotenv(Path(__file__).with_name(".env"))


class VoiceChat:
    def __init__(self) -> None:
        self.audio = pyaudio.PyAudio()
        self.mic_queue: asyncio.Queue[bytes] = asyncio.Queue(maxsize=5)
        self.speaker_queue: asyncio.Queue[bytes] = asyncio.Queue()
        self.mic = None
        self.speaker = None

    async def listen(self) -> None:
        """Read the microphone and queue chunks for sending."""
        info = self.audio.get_default_input_device_info()
        self.mic = await asyncio.to_thread(
            self.audio.open, format=FORMAT, channels=CHANNELS, rate=MIC_RATE, input=True,
            input_device_index=info["index"], frames_per_buffer=CHUNK)
        while True:
            data = await asyncio.to_thread(self.mic.read, CHUNK, exception_on_overflow=False)
            await self.mic_queue.put(data)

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
