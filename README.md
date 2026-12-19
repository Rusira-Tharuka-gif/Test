<div align="center">

<!-- Top Badge Navigation -->
<a href="#surround-x"><img src="https://img.shields.io/badge/Surround_X-5.1_Studio-6D28D9?style=for-the-badge&labelColor=090D1F" alt="Surround X" /></a>
<a href="#51-surround-channel-separation"><img src="https://img.shields.io/badge/Audio-48_kHz_6ch_DSP-0284C7?style=for-the-badge&labelColor=090D1F" alt="48 kHz 6ch DSP" /></a>
<a href="#3d-acoustic-stage--liquid-glass-ui"><img src="https://img.shields.io/badge/Stage-Emerald_Forest_3D-059669?style=for-the-badge&labelColor=090D1F" alt="Emerald 3D Stage" /></a>
<a href="#cross-platform--build-stack"><img src="https://img.shields.io/badge/Platforms-Web_·_Android_·_Windows-1E293B?style=for-the-badge&labelColor=090D1F" alt="Platforms" /></a>
<a href="../../releases"><img src="https://img.shields.io/badge/Releases-APK_&_EXE-4F46E5?style=for-the-badge&labelColor=090D1F" alt="Releases" /></a>

<br /><br />

<!-- Animated Purple/Blue & Emerald Liquid Glass Hero Panel -->
<img src="./.github/assets/surround-x-panel.svg" alt="Surround X — Liquid Glass 5.1 Surround Sound Studio by Rusira Tharuka" width="100%" />

<br /><br />

<a href="./.github/assets/surround-x-review.mp4"><img src="https://img.shields.io/badge/Watch_Review_Video-Full_Features_(.mp4)-0EA5E9?style=for-the-badge&labelColor=090D1F" alt="Watch Review Video" /></a>

</div>

---

### Surround X

**Surround X** is a stereo-to-5.1 surround mastering studio and **8D spatial audio** converter built for fast local processing, discrete 6-channel calibration, and cross-platform playback across **Web**, **Android**, and **Windows**.

---

### 5.1 Surround Channel Separation

Surround X routes stereo audio into six discrete, phase-clean channels so vocals, deep bass, and ambience stay distinct:

| Channel | Role in 5.1 Mix | Signal Routing |
| :--- | :--- | :--- |
| **FL / FR** | Front Left & Front Right | Wide stereo front tallboy soundstage with preserved imaging |
| **C** | Center | Full-range DPLII mix (kick/beat punch, primary vocals, and snare/hi-hat air) |
| **LFE** | Subwoofer (Low-Frequency Effects) | Low-pass filtered bass enclosure with emerald reactive pulse & shake |
| **SL / SR** | Surround Left & Surround Right | Ambient spatial cues with controlled delay and calibrated levels |

- Export formats: **AC3 5.1**, **DTS 5.1**, **FLAC 5.1**, **8D Headphone** (`.mp3` / `.wav`), and **True 5.1 Rotating 8D AC3** (discrete 6-channel clockwise speaker orbit `C → FR → SR → SL → FL` with steady `LFE` bass for DVD players & home theaters).

---

### 3D Acoustic Stage & Liquid Glass UI

- **Samsung HT-F453RK/XL 5.1 Stage**: Glossy tallboy front towers (`FL`, `FR`), compact surround satellites (`SL`, `SR`), horizontal center bar (`C`), and low-profile DVD/AV player deck (`DVD 5.1` VFD, `USB`, dual `MIC` jacks) set inside a lush forest-green stage with an ivy-draped emerald **LFE** subwoofer.
- **Audio-Reactive Lighting**: Subtle cabinet micro-shake and soft backlight glow behind each small speaker with stationary lit rings, alongside full reactive excursion and emerald floor glow on the subwoofer.
- **Voice Channel Check**: Clicking any speaker or running **Channel Sweep** announces the channel name in English (`Front Left`, `Center Channel`, `Front Right`, `Subwoofer`, `Surround Left`, `Surround Right`).
- **Smooth Performance**: GPU-isolated backdrop layers, zero nested heavy blurs, off-screen `IntersectionObserver` pausing for animations and spectrum analyzer, and lightweight CSS Liquid Glass controls.

---

### Feature Review Video

- Full walkthrough & review recording: **[`./.github/assets/surround-x-review.mp4`](./.github/assets/surround-x-review.mp4)** (1.7 MB H.264 MP4, 1:24, Sinhala & English feature overlays — covers Welcome highlight, Source Deck, all 5 export formats, True 5.1 Rotating 8D AC3 radar, Samsung HT-F453RK/XL 3D Acoustic Stage, 6-Channel Mixer Matrix, and Rusira Tharuka credits).

---

### Cross-Platform & Build Stack

| Platform | Runtime & Packaging | Notes |
| :--- | :--- | :--- |
| **Web** | React + Vite + TypeScript | Web Audio 6-channel routing, DSP Workers, FFmpeg WASM |
| **Android** | Capacitor + Gradle (`.apk`) | Mobile WebView downloads & native notifications |
| **Windows** | Electron (`.exe` NSIS & Portable) | Multi-channel hardware audio output flags |

```bash
npm install
npm test        # Run unit tests
npm run lint    # Type-check with TypeScript
npm run build   # Production Vite bundle
```

- **Automated Releases**: Every push to `main` triggers `.github/workflows/release-builds.yml` to build and publish **Android APK** and **Windows EXE** releases.

---

<div align="center">
  <strong>Creative Thinking by Rusira Tharuka</strong><br />
  <sub><a href="../../releases">Download Latest Releases</a></sub>
</div>
