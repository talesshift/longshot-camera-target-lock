# Camera Target Lock (`talesshift/camera_target_lock`)

Modern camera-directed **Z-Targeting / Lock-On**, **Dark Souls / Elden Ring target switching**, **sticky toggle lock (`R3` / `Q`)**, **Breath of the Wild-style adaptive follow camera**, and a **real-time 3D isometric heatmap & calibration panel (`F7`)** for **Longshot** (*The Legend of Zelda: Ocarina of Time* native PC recompilation).

> [!IMPORTANT]
> **Compatibility Requirement (Fork / Pending Upstream PR)**
>
> This mod uses new Attention & Camera Mod API hooks (`player.setAttentionDirection`, `player.setAttentionScoring`, `player.attentionCandidates`, `camera.nudge`, `camera.lookDelta`, `camera.suppressAutoCenter`, `camera.suppressLockOnLook`).
>
> Until the upstream Pull Request to `MagicBeanDev/Longshot` is merged into an official Longshot release, you must run it on a build of **[talesshift/Longshot](https://github.com/talesshift/Longshot)** (`feat/attention-camera-direction` branch).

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
- **Full-Screen Target Switching:** While locked on, switch cleanly to any visible candidate on screen (`player.attentionCandidates`) even outside the initial lock-on cone:
  - **Elden Ring (Right Stick + Mouse flick)** *(default)*
  - **Right Stick flick (Dark Souls)**
  - **Free Camera Position**
  - **D-Pad Left / Right**
- **Sticky Lock-On (`R3` / `Q`) + Classic `ZL`:** One-click toggle lock-on coexists seamlessly with holding `ZL`.
- **Auto-Switch on Target Death:** Automatically jumps to the next visible target when your locked target dies during sticky lock-on.
- **Clean No-Target Guard:** Pressing left/right when no valid neighbor exists in that direction never re-triggers the initial lock-on animation.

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
   Longshot.exe mod add talesshift.camera_target_lock_0.4.0.lsmod
   ```
3. Enable **Camera Target Lock** in your mod list and launch the game (built from `talesshift/Longshot` `feat/attention-camera-direction`).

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

# Headless tests on Longshot's fake-game harness
longshot-builder mod test .

# Offline mathematical simulations (11 priority scenarios + 13 target-switching scenarios)
node sim/priority_sim.ts
node sim/switch_sim.ts
```

---

## License

Licensed under **GPL-3.0-or-later**. See [LICENSE](LICENSE) for details.
