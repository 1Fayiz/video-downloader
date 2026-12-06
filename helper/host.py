"""Chrome native-messaging helper: downloads any video with yt-dlp and saves it as MP4 (via ffmpeg).

Chrome starts one copy of this per download and talks over stdin/stdout
(4-byte little-endian length + JSON). Closing the download tab closes stdin,
which cancels the job.
"""
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import threading
from pathlib import Path

OUT_DIR = Path.home() / "Downloads"


def send(msg):
    data = json.dumps(msg).encode("utf-8")
    sys.stdout.buffer.write(struct.pack("<I", len(data)) + data)
    sys.stdout.buffer.flush()


def read():
    raw = sys.stdin.buffer.read(4)
    if len(raw) < 4:
        return None
    return json.loads(sys.stdin.buffer.read(struct.unpack("<I", raw)[0]))


def safe_name(name):
    return re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "_", name or "").strip(" .")[:120] or "video"


def build_cmd(ytdlp, ffmpeg, req, out_dir):
    url = req.get("url", "")
    if not re.match(r"^https?://", url):
        raise ValueError("Only http(s) URLs can be downloaded")
    cmd = [
        ytdlp, "--newline", "--progress", "--no-playlist", "--encoding", "utf-8",
        "--progress-template", "download:PROGRESS %(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s",
        "--print", "after_move:FILE %(filepath)s",
        # Merge separate audio+video into MP4. Anything that still isn't MP4 (e.g. VP8/Vorbis WebM,
        # which MP4 can't hold) is re-encoded to H.264/AAC; files already MP4 are left untouched.
        "--merge-output-format", "mp4", "--recode-video", "mp4",
        "-P", str(out_dir), "-o", safe_name(req.get("name")) + ".%(ext)s",
    ]
    if ffmpeg:
        cmd += ["--ffmpeg-location", ffmpeg]
    if re.match(r"^https?://", req.get("referer") or ""):
        cmd += ["--referer", req["referer"]]
    if is_signed_playlist(url):
        # Signed CDNs (Loom's CloudFront) sign only the playlist URL; their player copies the query onto every
        # link in it. Tell yt-dlp to do the same, or those links get HTTP 403.
        cmd += ["--extractor-args", "generic:fragment_query;variant_query"]
    return cmd + ["--", url]  # "--" so a URL can never be read as an option


def is_signed_playlist(url):
    """An HLS/DASH playlist URL that carries a query (signature or token) its links may need."""
    path, _, query = url.partition("?")
    return bool(query) and path.lower().endswith((".m3u8", ".mpd"))


def parse_line(line):
    """Turns one yt-dlp output line into a message for the extension, or None."""
    line = line.strip()
    if line.startswith("PROGRESS "):
        pct, speed, eta = (line[9:].split("|") + ["", ""])[:3]
        try:
            pct = float(pct.strip().rstrip("%"))
        except ValueError:
            pct = None
        return {"type": "progress", "percent": pct, "speed": speed.strip(), "eta": eta.strip()}
    if line.startswith("FILE "):
        return {"type": "file", "path": line[5:]}
    return None


def download(req):
    ytdlp = shutil.which("yt-dlp")
    if not ytdlp:
        return send({"type": "error", "error": "yt-dlp was not found. Install it (winget install yt-dlp) and restart Chrome."})
    try:
        cmd = build_cmd(ytdlp, shutil.which("ffmpeg"), req, OUT_DIR)
    except ValueError as e:
        return send({"type": "error", "error": str(e)})
    proc = subprocess.Popen(
        cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
        text=True, encoding="utf-8", errors="replace",
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )

    def cancel_on_close():
        # Raw fd read (not sys.stdin) so this thread holds no lock that blocks interpreter exit.
        while os.read(sys.stdin.fileno(), 4096):
            pass
        proc.kill()  # EOF: Chrome closed the pipe (tab closed / cancel)

    threading.Thread(target=cancel_on_close, daemon=True).start()
    path, tail = None, []
    for line in proc.stdout:
        msg = parse_line(line)
        if msg and msg["type"] == "file":
            path = msg["path"]
        elif msg:
            send(msg)
        elif line.strip():
            tail = (tail + [line.strip()])[-8:]
    if proc.wait() == 0 and path:
        send({"type": "done", "path": path})
    else:
        errors = [l for l in tail if "ERROR" in l]
        send({"type": "error", "error": (errors or tail or ["yt-dlp failed"])[-1]})


def main():
    req = read()
    if not req:
        return
    action = req.get("action")
    if action == "ping":
        send({"type": "pong", "ytdlp": bool(shutil.which("yt-dlp")), "ffmpeg": bool(shutil.which("ffmpeg")), "dir": str(OUT_DIR)})
    elif action == "reveal":
        p = Path(req.get("path", ""))
        if p.is_file():
            subprocess.Popen(["explorer", "/select,", str(p)])
        send({"type": "ok"})
    elif action == "download":
        download(req)
    else:
        send({"type": "error", "error": f"Unknown action: {action}"})


if __name__ == "__main__":
    main()
