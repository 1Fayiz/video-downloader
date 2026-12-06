# Video Grabber

A Chrome extension that saves videos from websites as MP4 files. It does two things:

- It puts a download button on every video on a page.
- It lists every video file and stream the page loads. Click the extension icon to see the list.

## Install the extension

1. Download or clone this repository.
2. In Chrome, open `chrome://extensions`.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose this folder (the one with `manifest.json` in it).

The extension's ID is always `ohodmjfopohldgkgfofkbdjhfhnmnoag`, because `manifest.json` contains a fixed key. The helper below relies on that ID.

## Install the MP4 helper (recommended, Windows)

The extension works on its own, but it can only save plain video files and unencrypted HLS streams (including streams that send audio separately, like Skool's). The helper uses [yt-dlp](https://github.com/yt-dlp/yt-dlp) and [ffmpeg](https://ffmpeg.org/) to handle every other format and to always save as MP4.

1. Install Python 3, yt-dlp and ffmpeg:

   ```powershell
   winget install Python.Python.3.13
   ```

   ```powershell
   winget install yt-dlp
   ```

   ```powershell
   winget install Gyan.FFmpeg
   ```

2. Register the helper with Chrome:

   ```powershell
   python helper\install.py
   ```

   The script tells you whether it found yt-dlp and ffmpeg.

3. Restart Chrome, then reload the extension on `chrome://extensions`.

To uninstall the helper, run `python helper\install.py --remove`.

If you move this folder later, run `install.py` again, because it saves the folder's path.

## Use it

- **On a video:** click the red **⬇ Download** button in the video's top-right corner.
- **From the toolbar:** click the Video Grabber icon. You'll see the videos the current tab has loaded. Click **Download** next to the one you want.
- The download runs in the background and shows in the popup under **Downloads**, with a progress bar, speed, time left and a **Stop** button. It keeps going after you close the popup. When it's done, the MP4 is in your `Downloads` folder; click **Show in folder** to open it.
- For a stream the extension can't save by itself, the popup can copy a yt-dlp command for you to paste into a terminal.

Tip: most videos show up as soon as the page loads, but some players only load their stream after you press play. If the list is empty, start playing the video, then open the popup again.

More details:

- The number on the toolbar icon is how many videos the current tab has loaded.
- The list is per tab and is cleared when the page reloads or you navigate away.
- Videos found before you press play are listed too: Mux streams (from the player's thumbnail) as **Stream**, and embedded Vimeo, Loom, YouTube, Wistia and Bunny players as **Player**. A Player needs the MP4 helper, or use **Copy yt-dlp**.
- Videos in embedded players, like a Loom video inside a Skool lesson, download too once you press play. The extension sends what the player sends: its own site as Referer/Origin, and the playlist's signature on every link (Loom signs only the playlist).
- Plain `.mp4` files are saved straight to `Downloads` by Chrome. HLS streams are downloaded and joined into an MP4 by the extension itself. With the helper installed, everything else goes through yt-dlp and is converted to MP4.

## Troubleshooting

| Problem | Fix |
|---------|-----|
| "No video found yet. Press play first." | Play the video for a few seconds, then click the button again. |
| "yt-dlp was not found" | Install yt-dlp (`winget install yt-dlp`), then restart Chrome. |
| "This video needs the MP4 helper" | Run `python helper\install.py`, restart Chrome and reload the extension. If you moved this folder, run it again. |
| The video list is empty | Reload the page (pages opened before you installed the extension aren't scanned), then start playing the video. |
| "refused the download (HTTP 403)" | The video link has expired. Reload the video page, press play, and download again. |
| "This video plays in an embedded player" | Use **Copy yt-dlp** in the popup and run the command in a terminal, or install the MP4 helper. |
| The download fails on a streaming service | The video is probably DRM-protected, which can't be saved (see Limits). |

## Permissions and privacy

| Permission | Why |
|------------|-----|
| `webRequest`, `<all_urls>` | See which video files and streams a page loads |
| `downloads` | Save files to your `Downloads` folder |
| `storage` | Keep each tab's video list while the browser session lasts |
| `clipboardWrite` | Copy the yt-dlp command from the popup |
| `nativeMessaging` | Talk to the MP4 helper |
| `offscreen` | A hidden page that joins HLS segments into one MP4 while you browse |
| `declarativeNetRequestWithHostAccess` | Send the video site as Referer/Origin on the extension's download requests, as the site's own player does. Many video CDNs refuse requests without them. |

The extension sends nothing to any server of its own. Only this extension's ID can start the helper, and the helper only downloads `http`/`https` URLs.

## Limits

- DRM-protected video (most paid streaming services) can't be saved.
- Without the helper, encrypted HLS streams, DASH streams and embedded players (Vimeo, Loom, YouTube…) can't be saved.
- The helper installer is Windows-only (it writes Chrome's registry key).

## Run the tests

```powershell
npm test
```

```powershell
python -m unittest helper/test_host.py
```

## Files

| File | What it does |
|------|--------------|
| `manifest.json` | Extension manifest (Manifest V3) |
| `content.js` | Adds the button on videos |
| `background.js` | Watches network requests for videos and runs the downloads |
| `popup.html`, `popup.js` | The toolbar popup with the video list |
| `offscreen.html`, `offscreen.js` | Hidden page that downloads HLS streams (and their separate audio) |
| `mp4join.js` | Builds one MP4 from the downloaded stream(s): joins separate video and audio, keeps them in sync, writes durations QuickTime can read |
| `classify.js`, `hls.js` | Find video URLs and read HLS playlists |
| `vendor/mux.min.js` | [mux.js](https://github.com/videojs/mux.js), turns HLS segments into MP4 in the browser |
| `helper/host.py` | The native helper that runs yt-dlp |
| `helper/install.py` | Registers the helper with Chrome |
