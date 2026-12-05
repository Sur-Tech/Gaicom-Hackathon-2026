# Voice chat (Gemini Live, free tier)

Talk to Gemini out loud from the terminal. Separate from the Streamlit app: its own
`.venv`, `requirements.txt` and `.env`, so `uv sync` in the main app never touches it.

## Setup (once)

```bash
brew install portaudio                 # Mac. Linux: sudo apt install portaudio19-dev
cd voice
python3.12 -m venv .venv               # or: uv venv --python 3.12 .venv
source .venv/bin/activate
pip install -r requirements.txt        # or: uv pip install -r requirements.txt
```

Get a free key at https://aistudio.google.com/apikey and put it in `voice/.env`:

```
GEMINI_API_KEY=your-key-here
```

## Calendar (book appointments by voice)

Say "schedule a meeting with Griffin tomorrow at 4 pm" and it lands on the Amicable
app's **Appointments** calendar. The bot signs in with your Amicable login and books
through the app's own API, so overlap checks still apply. In `voice/.env`:

```
AMICABLE_URL=http://127.0.0.1:3001
AMICABLE_EMAIL=you@example.com
AMICABLE_PASSWORD=your-amicable-password
```

The Amicable server must be running (`npm run dev` in the TypeScript app) and the
Appointments tool turned on for your business. On start the bot prints
`Calendar: on, booking into <business>` or why it's off.

## Run

```bash
cd voice && source .venv/bin/activate
python voice_chat.py                   # Ctrl+C to quit
```

Wear headphones, or the bot hears its own voice and interrupts itself.
Change `MODEL`, `VOICE` or `SYSTEM_PROMPT` at the top of `voice_chat.py`.
