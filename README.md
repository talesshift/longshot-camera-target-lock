# Camera Target Lock (`talesshift/camera_target_lock`)

Modern camera-directed **Z-Targeting / Lock-On**, **Dark Souls / Elden Ring target switching**, **sticky toggle lock (`R3` / `Q`)**, **Breath of the Wild-style adaptive follow camera**, and a **real-time 3D isometric heatmap & calibration panel (`F7`)** for **Longshot** (*The Legend of Zelda: Ocarina of Time* native PC recompilation).

> [!IMPORTANT]
> **Compatibility Requirement (Fork / Pending Upstream PR)**
>
> This mod uses new Attention & Camera Mod API hooks (`player.setAttentionDirection`, `player.setAttentionScoring`, `player.attentionCandidates`, `camera.nudge`, `camera.lookDelta`). On Longshot builds containing upstream **`#4786`** (`camera.setAutoTurn`) and **`#4388`** (`input.pad.transform`), it uses those official APIs directly (falling back cleanly to legacy `suppressAutoCenter` / `suppressLockOnLook` on older fork builds).
>
> Until the upstream Pull Requests to `MagicBeanDev/Longshot` are merged into an official Longshot release, run it on a build from **[talesshift/Longshot](https://github.com/talesshift/Longshot)**:
> - **Modular PR branches** (based on `77c322ac`): `pr/player-attention-direction`, `pr/player-attention-candidates`, `pr/player-attention-scoring`, `pr/camera-nudge-and-look-delta`
> - **Legacy combined fork branch** (based on `73d9745b`): `feat/attention-camera-direction`

---

## Key Features

### 1. Camera-Directed Z-Targeting & Multiplicative Priority Gradient
- **Aim with your camera, not Link's feet:** Redirects Navi hover and initial Z-Targeting toward where your camera is pointing (`player.setAttentionDirection`) rather than Link's body facing.
- **Multiplicative Priority Gradient (`Multiply`):** Combines **Radial Proximity × Central Aim Corridor** (with an optional angular cone blend) so picking a distant center enemy between two closer flanking enemies feels natural and predictable.
- **Full-Game Safety Presets:** Built on an audit of all **668 unique `Attention/ClientParam/*.bgyml`** client files in the game:
  - **Boss-safe range ceiling:** Preserves large arena lock ranges (e.g., Bongo Bongo `40 m`, Twinrova `36 m`).
  - **Receiver-owned zone protection:** Respects `exp=False` actor zones (e.g., Ganon `145°`, shopkeepers `45°–60°`, King Zora `1.0 m`, front-only signs & tombstones).
  - **Non-combat preservation:** Leaves `(A)` prompts (Talk / Check / Open / Grab) and Ocarina proximity triggers untouched.

### 2. Dark Souls / Elden Ring Target Switching & Sticky Lock-On
- **3-Tier Full-Screen & Flank Target Switching:** While locked on, switch cleanly to any valid target (`player.attentionCandidates`) even outside the initial lock-on cone:
  - **Tier 0:** On-screen targets in front of Link (always prioritized first)
  - **Tier 1:** Off-screen flank targets up to ~95° (controlled by **`Trocar para alvos fora da tela (laterais)`**, default ON)
  - **Tier 2:** Side/rear targets up to 130° behind Link
- **4 Switch Modes:**
  - **Elden Ring (Right Stick + Mouse flick)** *(default)*
  - **Right Stick flick (Dark Souls)**
  - **Free Camera Position**
  - **D-Pad Left / Right**
- **Sticky Lock-On (`R3` / `Q`) + Classic `ZL`:** One-click toggle lock-on coexists seamlessly with holding `ZL`.
- **Auto-Switch on Target Death:** Automatically jumps to the next visible target when your locked target dies during sticky lock-on.
- **Clean No-Target Guard & Adaptive Handshake:** Pressing left/right when no valid neighbor exists never re-triggers the initial lock-on animation, and prefers zero-pulse switches before falling back to a single clean `ZL` release handshake.

### 3. Adaptive Follow Camera (BotW / Action RPG Style)
- Gently aligns the camera behind Link's movement direction while exploring (`camera.nudge` + `camera.suppressAutoCenter`).
- Includes tuned presets: **Breath of the Wild** *(default)*, **Elden Ring**, **Mario Odyssey**, and **Custom**.
- Features an **anti-whip deadzone** (prevents sudden 180° swings when running toward the camera) and **manual-control yield timer** (pauses automatically whenever you move the right stick or mouse).

### 4. Real-Time 3D Isometric Heatmap & Calibration Panel (`F7`)
- Press **`F7`** in-game to open the live calibration window with:
  - **3 one-click full-game presets:** `Preset Jogo Completo (Recomendado)` *(default)*, `Preset Vanilla Segurissimo`, and `Preset Heatmap Puro (Avancado)`.
  - Real-time sliders for central corridor weight, radial proximity weight, cone angle, multiplier range, max lock distance, switching sensitivity, and follow-camera behavior.
  - **2D Radar + 3D Isometric Priority Contours & Cone Geometry** rendered on the ground around Link, plus `[M#k]` / `[NAVI]` candidate score tags.

---

## Installation

### Option A — `.lsmod` Package (Recommended)
1. Download the latest `.lsmod` file from the **[GitHub Releases](https://github.com/talesshift/longshot-camera-target-lock/releases)** page.
2. Open the **Longshot Launcher** → **Mods** → install the `.lsmod` file, or run from CLI:
   ```powershell
   Longshot.exe mod add talesshift.camera_target_lock_0.5.0.lsmod
   ```
3. Enable **Camera Target Lock** in your mod list and launch the game (built from `talesshift/Longshot` with the modular PR branches or `feat/attention-camera-direction`).

### Option B — Add Git Repository as a Longshot Source
```powershell
Longshot.exe mod source add https://github.com/talesshift/longshot-camera-target-lock.git --yes
```

---

## Default Controls

| Action | Default Binding | Notes |
|---|---|---|
| **Sticky Lock-On Toggle** | `R3` (Right Stick Click) / `Q` | Works alongside classic `ZL` hold |
| **Switch Target Left / Right** | Right Stick flick / Mouse flick / D-Pad | Configurable under *Forma de trocar alvo* |
| **Open Calibration & Heatmap Panel** | `F7` | Customizable in mod settings |

---

## Development, Testing & Offline Simulations

Validate manifest, TypeScript, and headless engine tests using `longshot-builder`:

```powershell
# Manifest, permissions, lint, and bundle check
longshot-builder mod check .

# Headless tests on Longshot's fake-game harness (17 passed, 0 failed)
longshot-builder mod test .

# Offline mathematical simulations (11 priority scenarios + 15 target-switching scenarios)
node sim/priority_sim.ts
node sim/switch_sim.ts
```

---

## License

Licensed under **GPL-3.0-or-later**. See [LICENSE](LICENSE) for details.
