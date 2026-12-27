# /// script
# requires-python = ">=3.11,<3.14"
# dependencies = ["mlx-whisper"]
# ///
# Agentic Platform – long-lived dictation process (phase 3). Started by extras.js via `uv run transcribe-server.py`.
# The whisper-large-v3 model (mlx, local, the voice never leaves the Mac) loads once at start, then transcribes
# recordings one by one. Full large-v3 instead of turbo (2026-12-02): turbo has 4 decoder layers instead of 32 and is
# noticeably worse in Slovak (words, diacritics); slower, but dictation can wait. MESTO_WHISPER_MODEL overrides it.
# Protocol: on stdin a JSON line {"id": 1, "file": "/path/recording.webm", "words": "optional vocabulary", "language": "sk"},
#           language = "sk" with the City in Slovak, otherwise Whisper recognizes it by itself;
# on stdout a JSON line {"id": 1, "text": "...", "ms": 812} or {"id": 1, "error": "..."}.
import json, sys, time, os, tempfile, subprocess

import mlx_whisper

MODEL = os.environ.get("MESTO_WHISPER_MODEL") or "mlx-community/whisper-large-v3-mlx"
# Whisper copies the style of the prompt: a natural Slovak sentence with diacritics and punctuation works better than a
# bare word list (that one sometimes leaked into the transcript as odd words at the start)
PROMPT_SK = ("Ahoj, v Meste agentov pracujem s Claudom. Vedúci poschodia rozdelí úlohu zamestnancom, "
             "upravíme súbor v priečinku, spustíme kontrolu a potom spravíme commit a push.")
PROMPT_EN = ("Hi, I work with Claude in the city. The floor lead splits the task among the team, we edit a file in the folder, "
             "run the check and then commit and push.")
LEAD_IN = 0.6  # seconds of silence before the recording: Whisper often drops the first words when speech starts at 0 s


def send(o):
    sys.stdout.write(json.dumps(o, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def padded(file):
    """16 kHz mono wav with LEAD_IN s of silence in front and a short tail; on ffmpeg error the original file."""
    out = file + ".pad.wav"
    try:
        ms = int(LEAD_IN * 1000)
        subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-i", file, "-ac", "1", "-ar", "16000",
                        "-af", f"adelay={ms}:all=1,apad=pad_dur=0.3", out], check=True)
        return out
    except Exception as e:
        print("doplnenie ticha zlyhalo:", e, file=sys.stderr)
        return file


def transcription(file, words="", language=""):
    prompt = (PROMPT_SK if language == "sk" else PROMPT_EN) + (" " + words.strip()[-400:] if words and words.strip() else "")
    src = padded(file)
    try:
        return mlx_whisper.transcribe(src, path_or_hf_repo=MODEL, language="sk" if language == "sk" else None, initial_prompt=prompt,
                                      condition_on_previous_text=False, temperature=(0.0, 0.2, 0.4))["text"].strip()
    finally:
        if src != file:
            try: os.remove(src)
            except OSError: pass


# warm-up: a short silence so the model loads right away and the first real message is fast
t = time.time()
try:
    quiet = os.path.join(tempfile.gettempdir(), "city-quiet.wav")
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono", "-t", "0.5", quiet], check=True)
    transcription(quiet)
except Exception as e:  # warm-up is optional
    print("zahriatie zlyhalo:", e, file=sys.stderr)
send({"ready": True, "ms": round((time.time() - t) * 1000)})

for row in sys.stdin:
    try:
        z = json.loads(row)
    except ValueError:
        continue
    t = time.time()
    try:
        send({"id": z.get("id"), "text": transcription(z["file"], z.get("words") or "", z.get("language") or ""), "ms": round((time.time() - t) * 1000)})
    except Exception as e:
        send({"id": z.get("id"), "error": str(e)})
