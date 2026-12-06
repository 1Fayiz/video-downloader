"""Registers the MP4 helper with Chrome (current Windows user only).

    python install.py            install / repair
    python install.py --remove   uninstall
"""
import json
import shutil
import sys
import winreg
from pathlib import Path

NAME = "com.videograbber.helper"
HERE = Path(__file__).resolve().parent
REG_PATH = rf"Software\Google\Chrome\NativeMessagingHosts\{NAME}"


def install():
    ext_id = (HERE / "extension_id.txt").read_text().strip()
    bat = HERE / "host.bat"
    # Chrome can only launch .exe/.bat, so the .bat pins the Python that ran this installer.
    bat.write_text(f'@echo off\r\n"{sys.executable}" -u "{HERE / "host.py"}" %*\r\n')
    manifest = HERE / f"{NAME}.json"
    manifest.write_text(json.dumps({
        "name": NAME,
        "description": "Video Grabber MP4 helper (yt-dlp + ffmpeg)",
        "path": str(bat),
        "type": "stdio",
        "allowed_origins": [f"chrome-extension://{ext_id}/"],
    }, indent=2))
    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, REG_PATH) as k:
        winreg.SetValueEx(k, "", 0, winreg.REG_SZ, str(manifest))
    print(f"Installed for extension {ext_id}.")
    for tool in ("yt-dlp", "ffmpeg"):
        print(f"  {tool}: {shutil.which(tool) or 'NOT FOUND - install it: winget install ' + ('yt-dlp' if tool == 'yt-dlp' else 'Gyan.FFmpeg')}")
    print("Restart Chrome, then reload the extension.")


def remove():
    try:
        winreg.DeleteKey(winreg.HKEY_CURRENT_USER, REG_PATH)
    except FileNotFoundError:
        pass
    for f in ("host.bat", f"{NAME}.json"):
        (HERE / f).unlink(missing_ok=True)
    print("Removed.")


if __name__ == "__main__":
    remove() if "--remove" in sys.argv else install()
