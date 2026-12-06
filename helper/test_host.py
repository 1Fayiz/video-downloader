import json, struct, subprocess, sys, unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
from host import build_cmd, parse_line, safe_name


def call(msg):
    """Runs host.py the way Chrome does and returns its reply."""
    data = json.dumps(msg).encode()
    out = subprocess.run([sys.executable, str(Path(__file__).parent / "host.py")],
                         input=struct.pack("<I", len(data)) + data, capture_output=True, timeout=30).stdout
    return json.loads(out[4:4 + struct.unpack("<I", out[:4])[0]])


class HostTest(unittest.TestCase):
    def test_cmd(self):
        cmd = build_cmd("yt-dlp", "ffmpeg", {"url": "https://a/b.m3u8", "name": 'A: B?', "referer": "https://site/"}, Path("D:/out"))
        self.assertEqual(cmd[-2:], ["--", "https://a/b.m3u8"])
        self.assertIn("A_ B_.%(ext)s", cmd)
        self.assertEqual(cmd[cmd.index("--referer") + 1], "https://site/")

    def test_signed_playlist_passes_query(self):
        signed = build_cmd("y", None, {"url": "https://luna.loom.com/id/x/resource/hls/playlist.m3u8?Policy=p&Signature=s&Key-Pair-Id=k"}, Path("."))
        self.assertEqual(signed[signed.index("--extractor-args") + 1], "generic:fragment_query;variant_query")
        self.assertNotIn("--extractor-args", build_cmd("y", None, {"url": "https://a/b.m3u8"}, Path(".")))
        self.assertNotIn("--extractor-args", build_cmd("y", None, {"url": "https://a/video.mp4?token=t"}, Path(".")))

    def test_rejects_non_http(self):
        with self.assertRaises(ValueError):
            build_cmd("yt-dlp", None, {"url": "--exec=calc"}, Path("."))
        self.assertNotIn("--referer", build_cmd("y", None, {"url": "https://a", "referer": "file:///x"}, Path(".")))

    def test_parse(self):
        self.assertEqual(parse_line("PROGRESS  45.3%|2.50MiB/s|00:31\n"), {"type": "progress", "percent": 45.3, "speed": "2.50MiB/s", "eta": "00:31"})
        self.assertEqual(parse_line("PROGRESS   N/A|Unknown|Unknown")["percent"], None)
        self.assertEqual(parse_line(r"FILE C:\x\a.mp4"), {"type": "file", "path": r"C:\x\a.mp4"})
        self.assertIsNone(parse_line("[hlsnative] Downloading m3u8 manifest"))

    def test_safe_name(self):
        self.assertEqual(safe_name(""), "video")
        self.assertEqual(safe_name("..a/b.."), "a_b")
        self.assertEqual(safe_name(r"a\b"), "a_b")

    def test_protocol(self):
        self.assertEqual(call({"action": "ping"})["type"], "pong")
        self.assertIn("Only http", call({"action": "download", "url": "ftp://x"})["error"])


if __name__ == "__main__":
    unittest.main()
