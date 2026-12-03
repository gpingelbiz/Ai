#!/usr/bin/env python3
"""Word-level transcription with faster-whisper (CPU, int8).

Usage: python3 transcribe_words.py INPUT -o words.json [--model small] [--lang en] [--every-window "Ghost P&L, ... ."]
Writes {"engine","model","language","duration","words":[{"text","start","end","prob"}]}.
"""
import argparse
import json
import os
import subprocess
import sys
import tempfile


def main():
    p = argparse.ArgumentParser()
    p.add_argument("input")
    p.add_argument("-o", "--out", required=True)
    p.add_argument("--model", default="small")
    p.add_argument("--revision", default=None)
    p.add_argument("--lang", default="en")
    p.add_argument("--prompt", default="")
    # Like --prompt, but given to every 30 s window, not only the first. With --prompt alone the later windows of a
    # reel get nothing (condition_on_previous_text is off), and Whisper at times writes those with no punctuation.
    p.add_argument("--every-window", default="")
    p.add_argument("--device", default=os.environ.get("REEL_WHISPER_DEVICE", "cpu"))
    p.add_argument("--compute", default=os.environ.get("REEL_WHISPER_COMPUTE", "int8"))
    # The ear check hears a short window alone, packed against others with a real gap of silence between them:
    # Whisper's own voice-activity filter can read that gap as "no speech here" and drop the window entirely. Off
    # by default (every other caller wants it); the ear check always passes this.
    p.add_argument("--no-vad", action="store_true")
    a = p.parse_args()

    try:
        from faster_whisper import WhisperModel
    except ImportError:
        sys.exit("faster-whisper is not installed: pip install faster-whisper")

    with tempfile.TemporaryDirectory() as tmp:
        wav = os.path.join(tmp, "audio.wav")
        subprocess.run(
            ["ffmpeg", "-y", "-loglevel", "error", "-i", a.input, "-vn", "-ac", "1", "-ar", "16000", wav],
            check=True,
        )
        model_path = a.model
        if a.revision:
            # Open the exact cached snapshot; a newer model on the server cannot change this release.
            from huggingface_hub import snapshot_download
            model_path = snapshot_download(
                repo_id=a.model,
                revision=a.revision,
                allow_patterns=["config.json", "preprocessor_config.json", "model.bin", "tokenizer.json", "vocabulary.*"],
            )
        model = WhisperModel(model_path, device=a.device, compute_type=a.compute)
        options = dict(
            language=a.lang or None,
            vad_filter=not a.no_vad,
            beam_size=5,
            word_timestamps=True,
            initial_prompt=a.prompt or None,
            condition_on_previous_text=False,
        )
        given = None
        if a.every_window:
            import inspect
            if "hotwords" in inspect.signature(model.transcribe).parameters:
                options["hotwords"] = a.every_window
                given = "hotwords"
            else:
                # faster-whisper before 1.0.2 has no hotwords: the first window gets it, the old way.
                options["initial_prompt"] = a.every_window
                given = "prompt"
        segments, info = model.transcribe(wav, **options)
        words = []
        for seg in segments:
            for w in seg.words or []:
                text = w.word.strip()
                if not text:
                    continue
                words.append({
                    "text": text,
                    "start": round(w.start, 3),
                    "end": round(w.end, 3),
                    "prob": round(w.probability, 3),
                })

    out = {
        "engine": "faster-whisper",
        "model": a.model,
        **({"revision": a.revision} if a.revision else {}),
        "language": info.language,
        "duration": round(info.duration, 3),
        # How --every-window reached faster-whisper: "hotwords" (every window) or "prompt" (first window only).
        **({"everyWindow": given} if given else {}),
        "words": words,
    }
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    with open(a.out, "w") as fh:
        json.dump(out, fh, indent=2)
    print(f"{len(words)} words, {info.duration:.1f}s of audio", file=sys.stderr)


if __name__ == "__main__":
    main()
