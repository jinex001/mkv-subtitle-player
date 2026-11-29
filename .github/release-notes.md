**Web version (no install):** https://jinex001.github.io/mkv-subtitle-player/ — Chrome, Edge or Firefox.

**Mac app:** download the zip for your Mac — `arm64` for Apple Silicon (M1/M2/M3/M4), `x64` for Intel.

The app isn't notarized by Apple yet, so macOS blocks it on first launch. After moving it to Applications, run once in Terminal:

```bash
xattr -cr "/Applications/MKV Subtitle Player.app"
```

### New in 1.3.0
- **Captions from speech**: for movies without subtitles, *+ Captions from speech* (end of the subtitle row) transcribes the audio on your Mac with whisper.cpp — in the original language or translated to English. It starts where you are watching and captions appear as they're ready; the result is saved as `Movie.auto.<lang>.srt`. Needs `brew install whisper-cpp`; the speech model (~500 MB) downloads on first use

### New in 1.2.0
- **AirPlay**: click the AirPlay icon at the top left of the video. The app makes an MP4 copy with your subtitles as tracks (timing offset included) and opens it in QuickTime Player where you were — choose your TV with QuickTime's AirPlay button. Needs ffmpeg (`brew install ffmpeg`)

### New in 1.1.0
- **Fix sound** for AC-3, E-AC-3, DTS and TrueHD audio (re-encodes only the audio to AAC with ffmpeg)
- Subtitles inside MP4/MOV files are shown

### What's in it
- Subtitles inside MKV files (SRT, ASS/SSA, WebVTT) are read while the video plays
- `.srt`, `.smi`/`.sami`, `.vtt`, `.ass`/`.ssa` files; multi-language SMI is split per language
- Automatic encoding detection for old subtitle files: UTF-8/16, EUC-KR, Shift_JIS, GBK, Big5, Windows-1250…1258, KOI8-R
- Interface in English, 한국어, 日本語, 简体中文, 繁體中文, Español, Português, Deutsch, Français — follows your system language
- Mac app: Open With from Finder, drop on the Dock icon, subtitle files next to the movie are added automatically
- Subtitle size, timing ±0.25 s, background toggle, keyboard shortcuts
