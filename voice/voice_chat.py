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

from amicable_api import Amicable, AmicableError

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

# --- calendar tools (Amicable Appointments) ------------------------------------------------

CALENDAR_TOOLS = [{"function_declarations": [
    {
        "name": "book_appointment",
        "description": "Put a meeting or appointment on the owner's Amicable Appointments calendar. "
                       "Call it as soon as you know who, what, the date and the start time.",
        "parameters": {
            "type": "object",
            "properties": {
                "who": {"type": "string", "description": "Person it's with, e.g. 'Griffin'."},
                "what": {"type": "string", "description": "Short title, e.g. 'Meeting' or 'Haircut'."},
                "date": {"type": "string", "description": "YYYY-MM-DD, worked out from today's date."},
                "time": {"type": "string", "description": "Start time, 24-hour HH:MM, e.g. '16:00' for 4 pm."},
                "duration_minutes": {"type": "integer", "description": "Length in minutes. Default 60."},
                "notes": {"type": "string", "description": "Anything else the owner said about it."},
            },
            "required": ["who", "what", "date", "time"],
        },
    },
    {
        "name": "list_appointments",
        "description": "What's on the owner's Amicable Appointments calendar for one day.",
        "parameters": {
            "type": "object",
            "properties": {"date": {"type": "string", "description": "YYYY-MM-DD"}},
            "required": ["date"],
        },
    },
]}]


def calendar_prompt(cal: Amicable) -> str:
    now = cal.now()
    return (
        f"\n\nYou can manage the Appointments calendar of {cal.business_name} in the Amicable app. "
        f"Right now it is {now:%A %B %-d, %Y, %-I:%M %p} ({cal.tz.key}). "
        "Work out dates like 'tomorrow' or 'next Friday' from that. "
        "When the user asks to schedule, book or add something to the calendar, call book_appointment "
        "right away (default 60 minutes); only ask a question if the day or time is missing. "
        "Never say it's booked unless book_appointment returned ok: true. If it returns an error, say "
        "what went wrong in plain words. After booking, confirm the day and time back briefly."
    )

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
        self.calendar: Amicable | None = None
        self.tool_tasks: set[asyncio.Task] = set()   # keep refs so tasks aren't garbage-collected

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
                if response.tool_call:
                    task = asyncio.create_task(self.answer_tool_calls(session, response.tool_call.function_calls or []))
                    self.tool_tasks.add(task)
                    task.add_done_callback(self.tool_tasks.discard)
                    continue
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

    def run_tool(self, name: str, args: dict) -> dict:
        """Do what Gemini asked on the real calendar. Errors go back to Gemini to say out loud."""
        if self.calendar is None:
            return {"ok": False, "error": "The calendar isn't connected. Add your Amicable login to voice/.env."}
        try:
            if name == "book_appointment":
                booked = self.calendar.book(
                    who=args["who"], what=args.get("what") or "Meeting", date=args["date"], time=args["time"],
                    duration_minutes=int(args.get("duration_minutes") or 60), notes=args.get("notes") or "")
                print(f"\n[calendar] Booked: {booked['what']} with {booked['who']}, {booked['starts']}")
                return {"ok": True, "booked": booked}
            if name == "list_appointments":
                return {"ok": True, "appointments": self.calendar.on_date(args["date"])}
            return {"ok": False, "error": f"Unknown tool {name}"}
        except AmicableError as e:
            print(f"\n[calendar] {name} failed: {e}")
            return {"ok": False, "error": str(e)}
        except (KeyError, ValueError, TypeError) as e:
            return {"ok": False, "error": f"Missing or bad detail: {e}"}

    async def answer_tool_calls(self, session, calls) -> None:
        responses = []
        for fc in calls:
            result = await asyncio.to_thread(self.run_tool, fc.name, dict(fc.args or {}))
            responses.append(types.FunctionResponse(id=fc.id, name=fc.name, response=result))
        await session.send_tool_response(function_responses=responses)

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

        system = SYSTEM_PROMPT
        self.calendar = Amicable.from_env()
        if self.calendar is None:
            print("Calendar: off (add AMICABLE_EMAIL and AMICABLE_PASSWORD to voice/.env to turn it on).")
        else:
            try:
                await asyncio.to_thread(self.calendar.connect)
                system += calendar_prompt(self.calendar)
                print(f"Calendar: on, booking into {self.calendar.business_name} ({self.calendar.tz.key}).")
            except AmicableError as e:
                print(f"Calendar: off ({e}).")
                self.calendar = None

        client = genai.Client(api_key=api_key, http_options={"api_version": "v1beta"})
        config = types.LiveConnectConfig(
            response_modalities=["AUDIO"],
            system_instruction=system,
            tools=CALENDAR_TOOLS if self.calendar else None,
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
