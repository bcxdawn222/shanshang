"""Extract timestamped video frames for local review."""
import argparse
from datetime import datetime
import logging
from pathlib import Path
import shutil
import subprocess

import cv2
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("video", type=Path)
    parser.add_argument("--interval", type=float, default=5)
    parser.add_argument("--transcribe", action="store_true")
    parser.add_argument("--model", choices=["base", "small", "medium"], default="small")
    args = parser.parse_args()
    if args.interval <= 0:
        parser.error("interval must be positive")
    logs = ROOT / "logs"
    logs.mkdir(exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s",
                        handlers=[logging.FileHandler(logs / f"video-review-{stamp}.log", encoding="utf-8"),
                                  logging.StreamHandler()])
    output = ROOT / "discuss/video-review" / args.video.stem
    output.mkdir(parents=True, exist_ok=True)
    with (output / "media-info.json").open("w", encoding="utf-8") as metadata:
        subprocess.run(["ffprobe", "-v", "error", "-show_format", "-show_streams",
                        "-of", "json", str(args.video)], stdout=metadata, check=True)
    audio = output / "audio.wav"
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
                    "-i", str(args.video), "-vn", "-ar", "16000", "-ac", "1", str(audio)], check=True)
    logging.info("Audio %s", audio)
    capture = cv2.VideoCapture(str(args.video))
    if not capture.isOpened():
        raise RuntimeError("Cannot open video")
    frames: list[Image.Image] = []
    try:
        duration = capture.get(cv2.CAP_PROP_FRAME_COUNT) / capture.get(cv2.CAP_PROP_FPS)
        at = 0.0
        while at < duration:
            capture.set(cv2.CAP_PROP_POS_MSEC, at * 1000)
            ok, frame = capture.read()
            if not ok:
                raise RuntimeError(f"Cannot decode frame at {at}")
            image = Image.fromarray(cv2.cvtColor(frame, cv2.COLOR_BGR2RGB))
            image.save(output / f"frame-{at:05.1f}.jpg")
            image.thumbnail((216, 384))
            tile = Image.new("RGB", (224, 414), "#222222")
            tile.paste(image, ((224 - image.width) // 2, 26))
            ImageDraw.Draw(tile).text((8, 6), f"{at:.1f}s", fill="white")
            frames.append(tile)
            at += args.interval
    finally:
        capture.release()
    sheet = Image.new("RGB", (224 * 5, 414 * ((len(frames) + 4) // 5)), "#222222")
    for index, frame in enumerate(frames):
        sheet.paste(frame, ((index % 5) * 224, (index // 5) * 414))
    target = output / "contact-sheet.jpg"
    sheet.save(target)
    shutil.copyfile(target, output / "frames.jpg")
    logging.info("Duration %.2fs; frames %s; contact sheet %s", duration, len(frames), target)
    if args.transcribe:
        from faster_whisper import WhisperModel

        logging.info("Transcribing locally with cached %s model", args.model)
        model = WhisperModel(args.model, device="cpu", compute_type="int8",
                             cpu_threads=6, local_files_only=True)
        segments, _ = model.transcribe(str(audio), language="zh", beam_size=3, vad_filter=True)
        transcript = output / f"transcript-{args.model}.txt"
        with transcript.open("w", encoding="utf-8-sig", newline="\r\n") as file:
            for segment in segments:
                line = f"{segment.start:05.1f}-{segment.end:05.1f} {segment.text.strip()}"
                logging.info("%s", line)
                file.write(line + "\n")
        logging.info("Transcript %s", transcript)
        shutil.copyfile(transcript, output / "transcript.txt")


if __name__ == "__main__":
    main()
