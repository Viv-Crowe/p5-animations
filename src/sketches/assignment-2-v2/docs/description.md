# Vestibular System Installation — Technical Document v0.3

## Final state (submitted ARCH3345 A3, June 2026)

Three-layer visualization complete: crystal field (WebGL fluid + procedural crystals), gel layer (wave surface), nerve layer (Golgi-style background + outline animation). Face tracking via MediaPipe FaceMesh as primary interaction. Assignment submitted — further changes are post-submission.

---

## Concept Summary

A wide-format interactive installation that immerses participants in a close-up, alien-feeling world they gradually discover is inside their own head. The visual is a cross-section of the otolith organ — the structure responsible for detecting linear acceleration — blown up to fill a large screen. Participant movement drives the animation in real time.

The experience is intentionally ambiguous at first: a strange, beautiful microscopic landscape. The biology reveals itself through interaction and, later, through supporting screens.

---

## Screen Specification

**Physical dimensions:** Approx. 3m high × wide landscape format (aspect ratio TBD based on venue)  
**Rendering environment:** Browser-based (p5.js or Three.js — see stack notes)  
**Interaction input:** Webcam + MediaPipe FaceMesh (v1); depth sensor upgrade planned  
**Participants:** 1–2 at a time, walking past the screen

---

## Visual Layout

The screen is divided into three horizontal bands, read top to bottom as a cross-section of the macula (otolith organ):

```
┌─────────────────────────────────────────────┐
│                                             │
│                                             │
│           CRYSTAL FIELD   (~4/6)   ✓ DONE  │
│         [otoconia — calcium crystals]       │
│         [WebGL fluid + procedural PNGs]     │
│                                             │
│                                             │
├─────────────────────────────────────────────┤
│           GEL LAYER       (~1/6)   ✓ DONE  │
│         [otolithic membrane]                │
│         [wave surface mesh]                 │
├─────────────────────────────────────────────┤
│           NERVE NETWORK   (~1/6)   ✓ DONE  │
│         [hair cells + vestibular nerve]     │
│         [Golgi bg + outline animation]      │
└─────────────────────────────────────────────┘
```

---

## Layer 3 — Nerve Network

- Represents the hair cells and vestibular nerve fibres below the membrane
- **Background:** static image (`assets/nerves/bg_neural_layer.png`) — Golgi/Cajal-style nerve illustration, colour-adjusted in Affinity
- **Animation:** outline animation derived from Affinity mask geometry — the mask outlines became the animated element by accident and were leaned into. Masks were generated from processed Golgi plate images.
- Face movement drives nerve animation intensity
- Resting state: low-level idle pulse

### Assets available

- `bg_neural_layer.png` — primary background (Golgi-style nerve illustration, processed)
- `Cajal_Retina.jpg`, `golgi-nervous-system.webp`, `golgi-olfactory-*.webp`, `Golgi_1885_Plate_*.webp` — reference/alternative backgrounds
- `41586_2013_BFnature12107_MOESM25_ESM.mov` — reference video of nerve firing

---

## Future Scope (not active)

### Layer 1 — Crystal Field (top ~67%)

- Procedurally generated crystal sprites (`crystal-library.js`, rendered to PNGs in `assets/stones/`)
- Crystal geometry derived from AI-assisted analysis of SEM micrograph (see `docs/a3-ai-appendix.md`)
- Crystals float in a WebGL fluid simulation (`fluid/`) — particles move through 3D simulated flow
- 3D box placed at distance to avoid close-up rendering artifacts (Z=20, W=111 × H=2 × D=38)
- Face position drives fluid force input

### Layer 2 — Gel Layer (middle ~17%)

- Wave surface mesh (`WaveSurface.js`) — bell curve deformation driven by face acceleration
- Asymmetric shape: steeper leading edge, longer trailing tail (mimics physical gel compression/stretch)
- Background idle wave persists when no motion detected

### Interaction Design — MediaPipe FaceMesh

|Signal|Derived from|Used for|
|---|---|---|
|Lateral position|Face centroid X|Absolute position in frame|
|Lateral velocity|ΔX per frame|Horizontal acceleration proxy|
|Lateral acceleration|ΔΔX|Crystal displacement magnitude|
|Vertical position|Face centroid Y|Absolute position in frame|
|Vertical velocity|ΔY per frame|Vertical movement detection|
|Rough depth|Face bounding box size|Scale compensation (pre-depth sensor)|
|Head tilt / orientation|FaceMesh landmarks|Optional: fine-grain crystal tilt response|

**Smoothing:** Raw mediapipe values will need exponential smoothing or a low-pass filter to avoid jitter driving visual noise.

**Calibration:** Camera position relative to the 3m screen needs careful calibration. Camera should be mounted separately (not embedded in screen), ideally at approximately participant head height, centred horizontally.

### Resting State (full scene)

- Slow, autonomous drift of crystal layer (very low amplitude)
- Gentle gel undulation
- Occasional spontaneous low-intensity nerve pulse (ambient / idle)

### Triggered State (full scene)

1. Crystal field displacement proportional to acceleration magnitude
2. Gel layer deformation (lagged, viscous recovery)
3. Nerve firing pulse — colour and intensity determined by movement axis

### Multiple Participants

With two participants, each face tracked independently:
- Average signals if both active simultaneously, or
- Each participant drives a separate region of the crystal field (left/right split)

### Asset Pipeline — Crystal Field

- **Source:** Existing microscope images of otoconia
- **Approach (in order of preference):**
    1. Photoshop Generative Fill — extend existing images
    2. AI generation (Midjourney / Stable Diffusion) — generate matching images at high resolution
    3. Tiling with variation — programmatic tiling with per-tile transform offsets

### Technical Stack

**Recommended:** p5.js (with WEBGL where needed)
- MediaPipe integration straightforward via ml5.js or direct JS interop
- Gel physics and crystal texture at screen resolution may hit performance ceiling — benchmark early

**Alternative:** Three.js
- Better for 3D model assets, shader effects, large texture manipulation

---

## Open Questions

1. **Screen aspect ratio** — confirm venue dimensions to finalise layer proportions
2. **Camera mounting** — position and height relative to screen
3. **Layer boundary treatment** — hard edge vs. soft dissolve between bands
4. **Gel simulation approach** — spring mesh (CPU) vs. GLSL displacement shader (GPU)
5. **Ambient audio?** — low hum / fluid sound design

---

## Prototype Milestones

|Phase|Goal|Status|
|---|---|---|
|P1|Static layout: crystal image, placeholder gel + nerve bands|done|
|P2|MediaPipe integration: face position + velocity|done|
|P3|Crystal layer responds to lateral movement|done|
|P4|Nerve layer animation|done (outline approach — see description above)|
|P5|Gel layer deformation — bell curve wave surface|done|
|P6|Two-colour axis differentiation (utricle/saccule)|future|
|P7|Full resting state polish|future|
|P8|Performance optimisation + camera calibration for installation|future|

---

_Document version: 0.3 — updated to final submission state (June 2026)_  
_v0.2: nerve layer active development_  
_v0.1: initial design conversations_
