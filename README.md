<div align="center">

<img src="build/icon.png" width="96" alt="XR SensLab icon" />

# XR SensLab

**Find the mouse sensitivity you actually aim best with, measured instead of guessed.**

Performance-based sensitivity finder and aim trainer for **Counter-Strike 2**, **VALORANT**, **Apex Legends** and **Fortnite**.

![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11%20x64-0b7bd6)
![Electron](https://img.shields.io/badge/Electron-45-47848f)
![three.js](https://img.shields.io/badge/three.js-r187-000000)
![Tests](https://img.shields.io/badge/tests-57%20passing-2ea44f)
![License](https://img.shields.io/badge/license-Apache--2.0-blue)

<img src="docs/images/results.png" alt="Result screen: recommended sensitivity, confidence interval and conversions" width="900" />

</div>

---

## Table of contents

- [What it does](#what-it-does)
- [Screenshots](#screenshots)
- [Installation](#installation)
- [Usage](#usage)
- [How the recommendation is computed](#how-the-recommendation-is-computed)
- [Accuracy and validation](#accuracy-and-validation)
- [Per-game sensitivity math](#per-game-sensitivity-math)
- [Training modes and weapons](#training-modes-and-weapons)
- [Build from source](#build-from-source)
- [Project structure](#project-structure)
- [FAQ](#faq)
- [Limitations and disclaimer](#limitations-and-disclaimer)

## What it does

Most "sensitivity finders" ask you to pick a feeling or run one flick test, then round the answer. XR SensLab plays you through short aim scenarios at several sensitivities around your current one, scores each run, and fits a performance curve to find the peak.

- **Four games, real formulas.** It uses each game's own yaw (degrees per mouse count) and field of view. The answer is a value you type straight into the game menu.
- **No DPI field.** Your mouse is read in raw counts and multiplied by the game's yaw, exactly as the game does. DPI cancels out (see the [FAQ](#faq)).
- **Seven benchmark scenarios** covering what the games ask of you: static flick, micro-adjustment, wide turns, target switching, head-level tracking, smooth tracking and spray transfer. Each game weighs them differently.
- **Four test lengths:**

  | Length | Duration |
  |---|---|
  | Quick | ~12 min |
  | Short | up to ~31 min |
  | Medium | up to ~44 min (recommended) |
  | Long | up to ~73 min |

  Every test starts with 5 blind sensitivities, then picks each next one where it will settle the answer fastest. Short, medium and long tests stop early once the answer is clear.
- **Session checks.** A run where the mouse barely moved, or where you never fired in a click scenario, is not counted. The first time you get a short warning; the second time in a row the test pauses and asks whether to continue, finish with the data so far, or quit. Repeated runs with zero hits and a low frame rate also get a warning.
- **An honest result screen.**
  - Recommended value, an 80% interval and a "comfort zone".
  - The expected gain over your current sensitivity in percent, and the probability that it is really better.
  - When the expected gain is under 1% or too uncertain, it says so and tells you to stay on your current sensitivity instead of pushing a random change.
  - *Copy result* puts the full run data (JSON) on the clipboard, so you can keep or share it.
  - Flick over/undershoot analysis and tracking lag.
  - Conversions to the other three games.
- **Game-specific training modes:**
  - Rifle spray control, pistol tapping and headshot drills.
  - A peek arena: step out of cover with A / D, stop (counter-strafe in CS2) and shoot before the enemy shoots back. Enemies appear on the ground or on raised platforms.
  - Reflex and close-range tracking.
- **First-person weapon models with recoil animation:**
  - CS2: AK-47, M4A4, MP9 and USP-S.
  - VALORANT: Vandal, Phantom and Ghost.
  - Apex Legends: R-301, R-99 and P2020.
  - Fortnite: Assault Rifle and Pistol.
- **Smooth by design.**
  - Rendering is synced to your monitor's refresh rate (165 FPS on a 165 Hz screen, worst frame 6.3 ms while firing).
  - The 3D engine loads in the background after the menu appears and stays idle in menus.
  - Raw-input pointer lock is used when available.

> The interface is in Turkish; this README is in English. Every on-screen term is explained below.

## Screenshots

| Home | Sensitivity test setup |
|---|---|
| ![Home](docs/images/home.png) | ![Test lengths](docs/images/find.png) |

| Rifle mode: AK-47 spray control | Pistol mode: USP-S |
|---|---|
| ![AK-47 spray](docs/images/rifle-spray.png) | ![USP-S pistol](docs/images/pistol.png) |

| Peek drill | Training modes |
|---|---|
| ![Peek](docs/images/peek.png) | ![Training](docs/images/training.png) |

| Results: performance curve | Settings: crosshair colors, weapon model |
|---|---|
| ![Curve](docs/images/results-curve.png) | ![Settings](docs/images/settings.png) |

## Installation

### Option A: portable executable (recommended)

1. Download `XR-SensLab.exe` from the [Releases](../../releases) page.
2. Double-click it. No installer and no admin rights are needed. The first launch unpacks the app once to `%LOCALAPPDATA%\XR-SensLab` (about 315 MB), which can take around half a minute and shows a progress window; later launches start from there directly in a second or two. Delete that folder and the exe to remove the app. Settings and history are stored in `%APPDATA%\XR SensLab`.
3. If Windows SmartScreen warns about an unknown publisher (the exe is not code-signed), click **More info → Run anyway**.

**Requirements:** Windows 10 or 11 (x64), a GPU with WebGL 2. A high-refresh-rate monitor is recommended but not required.

### Option B: run from source

See [Build from source](#build-from-source).

## Usage

1. **Set up your game.** Open **Ayarlar** (Settings), pick your game and enter your **current in-game sensitivity**.
   - CS2: tick *4:3 stretched* if you play stretched.
   - Apex: set your FOV slider value.
   - Fortnite: enter both X and Y values.
2. **Optional: personalize.** Choose a crosshair from the 10 color presets or any custom color, and set its length, thickness, gap, dot and outline. Toggle the weapon model if you prefer only a crosshair.
3. **Start a test.** Go to **Sens Bul** (Find Sensitivity), choose a length and click start.
   - The window captures the mouse (pointer lock); press `Esc` at any time to pause.
   - Use the mouse and mousepad you play with, sitting the way you play.
4. **Play every run as if it counts.** Each run lasts 17–45 seconds and short breaks are built in. Your sensitivity changes between blocks but is shown only as a blind letter ("Sens B"), so you cannot bias toward a number.
5. **Read the result.** The **recommended sensitivity** is the peak of your performance curve, already rounded to what the game menu accepts.
   - *Güven aralığı (80%)*: an 80% confidence interval.
   - *Rahat bölge*: the comfort zone, where the fitted performance stays within 1% of the peak; any value inside it is practically as good.
   - *Kayıt*: click to save the value to settings, or train with it right away.
   - Equivalent values for the other three games are listed below.
6. **Train.** **Antrenman** (Training) holds modes that are *not* part of the measurement. Use them to get used to a new sensitivity.

### Controls

| Action | Input |
|---|---|
| Shoot / hold to spray | Left mouse button |
| Peek left / right (Peek mode) | `A` / `D` (or arrow keys) |
| Pause / release mouse | `Esc` |
| Fullscreen | `F11` |

## How the recommendation is computed

The method is documented in `src/js/analysis.js` and `src/js/protocol.js`.

1. **Blind start.** You play blocks at 0.64×, 0.80×, 1.00×, 1.25× and 1.57× of your current sensitivity in random order.
2. **Score.** Each run gets a scenario-specific score.
   - Click scenarios: throughput and accuracy (Fitts-style).
   - Tracking: time on target and closeness to it.
   - Spray: kills per second and accuracy.
3. **Fit.** A Bayesian curve model (Gaussian process, `src/js/estimator.js`) explains the logarithm of every score as:
   - how hard the scenario is, plus a performance curve over log-sensitivity shared by all scenarios, plus a smaller deviation per scenario;
   - minus warm-up, fatigue and "this block just went badly" effects;
   - runs that do not fit (a lapse, a distraction) are automatically given less weight.

   The curves are then averaged with the game's scenario weights. For example, smooth tracking carries 28% in Apex but 6% in CS2.
4. **Adapt.** After each block the curve is refitted and the next sensitivity is the one expected to reduce the remaining doubt about the peak the most.
5. **Decide.** The recommendation is the peak of the curve. Thousands of curves that are still plausible given your data yield the 80% interval, the expected gain and the probability of being better. When the performance you could still be missing is negligible, the test ends early.
6. **Report, don't blend.** The flick over/undershoot balance point is shown for information only. Simulations showed it measures habit rather than the optimum and pulled answers ~25% too low, so it is **not** mixed into the recommendation.

## Accuracy and validation

The full pipeline runs headless against simulated players with a human-like motor model:
- reaction time;
- signal-dependent noise (Fitts' law);
- corrective sub-movements;
- arm-versus-wrist range;
- fatigue;
- a habit tuned to their current sensitivity.

For every simulated player a brute-force search over 22 sensitivities (10 repetitions each) finds the **true optimum**. The real test sessions are then compared against it.

Each cell shows the **average performance lost** by using the recommendation instead of the true optimum, with the worst single session in brackets. It covers 4 player types (average, shaky, wrist-only, inconsistent), 3 starting sensitivities and 3 sessions each: 36 sessions per cell, 576 in total.

| Game | Quick (~12 min) | Short (≤31 min) | **Medium (≤44 min)** | Long (≤73 min) |
|---|---|---|---|---|
| CS2 | 0.68% (≤7.7%) | 0.22% (≤1.1%) | 0.23% (≤2.5%) | 0.16% (≤2.5%) |
| VALORANT | 0.33% (≤2.5%) | 0.27% (≤1.1%) | 0.46% (≤5.2%) | 0.12% (≤0.6%) |
| Apex Legends | 0.48% (≤2.9%) | 0.42% (≤1.9%) | 0.20% (≤0.9%) | 0.14% (≤1.0%) |
| Fortnite | 0.65% (≤5.0%) | 0.69% (≤3.1%) | 0.59% (≤2.5%) | 0.10% (≤0.7%) |
| **All** | 0.54% (≤7.7%) | 0.40% (≤3.1%) | 0.37% (≤5.2%) | 0.13% (≤2.5%) |

- Distance from the true optimum (RMSE): quick 14%, short 12%, medium 11%, long 6%. Aim performance is flat near its peak, which is why a 10% sensitivity error usually costs well under 1% performance.
- The 80% interval contained the true optimum in 564 of 576 sessions (98%). It is wider than it needs to be for these simulated players; real people are noisier.
- Early stopping: the medium test used 46 runs on average, the long test 74.
- **These are simulations, not measurements of real players.** They show that the math recovers a known optimum, not how large your own gain will be.

Run the validation yourself:

```powershell
npm run validate
```

```powershell
$env:SIM_GAME='valorant'; $env:SIM_BASES='0.8,0.4,0.2'; npm run validate
```

## Per-game sensitivity math

Mouse counts are converted to view rotation with each game's **yaw**: the degrees turned per mouse count at sensitivity 1. Converting between games keeps **cm/360 identical** for the same mouse and DPI.

| Game | Yaw (°/count × sens) | FOV used for rendering | Conversion |
|---|---|---|---|
| Counter-Strike 2 | 0.022 | 90° horizontal at 4:3 (106.26° at 16:9), optional 4:3 stretched | — |
| VALORANT | 0.07 | 103° horizontal at 16:9 | VAL = CS2 ÷ 3.1818 |
| Apex Legends | 0.022 | Your FOV slider (4:3-based horizontal degrees) | Apex = CS2 |
| Fortnite | 0.005555 per 1% | 80° (approximation; see below) | FN% = VAL × 12.6 = CS2 × 3.96 |

- `degrees per count = yaw × sensitivity`
- `counts per 360° = 360 / (yaw × sensitivity)`
- `cm/360 = counts per 360° / DPI × 2.54`

FOV changes only what you *see*, not hipfire cm/360. That is why the in-game sensitivity is the same regardless of FOV. Rendering each game's FOV keeps target sizes and on-screen speeds familiar. Fortnite does not publish whether its fixed FOV of 80 is measured vertically or horizontally, so its rendering FOV is an approximation. **Its sensitivity math is not affected.**

## Training modes and weapons

Training results are shown after each session and are never mixed into the sensitivity measurement.

| Mode | What you practise | Weapons |
|---|---|---|
| **Rifle: spray control** (*Tüfek: Sprey Atma*) | Full-magazine spray on one bot while compensating recoil. Bullet impacts appear on the backboard; the bot relocates after each magazine. | CS2 AK-47 (default), M4A4, MP9 · VAL Vandal, Phantom · Apex R-301, R-99 · FN Assault Rifle |
| **Pistol** (*Tabanca*) | Semi-auto tapping against strafing bots. 100 HP with per-weapon head and body damage; spamming makes recoil climb. | CS2 USP-S · VAL Ghost · Apex P2020 · FN Pistol |
| **Spray transfer** | Spray across three bots in a row. | The same rifles as spray control |
| **Headshot one-tap** (*Kafadan Tek Tık*) | Crosshair placement; only headshots count. | — |
| **Peek** (*Peek Atma*) | An arena with a wall in front of you and raised platforms behind it. An arrow shows where the enemy is: left, right, upper left or upper right (on a platform). Press **A** or **D** to step out a few steps, stop and shoot; hold the mouse button to spray with the weapon's pattern. If you stay exposed too long the enemy shoots back. After each round you are teleported back to the start plate; the next enemy comes after you stand on it for about a second. **CS2** uses Source-style movement (friction 5.2, stop speed 80, acceleration 5.5, 215 u/s with a rifle): releasing the key stops you in ~200 ms, counter-strafing (tapping the opposite key) in ~70 ms, and shots are accurate below 34% of max speed. The HUD shows your speed, and the summary reports counter-strafe stops and stop times. Also reports time from arrow and from first sight in ms, deaths, wrong-side peeks, shots fired while moving and ground vs platform times. `R` reloads. | The game's default rifle |
| **Reflex** | Shrinking targets that disappear quickly. | — |
| **Close tracking** (*Yakın Takip*) | Strafing and jumping bot at close range (Apex/Fortnite style). | — |

Each game gets its own recommended list, and all seven benchmark scenarios can also be played freely. In the reaction modes (peek, reflex), hits faster than 100 ms after the target became visible are counted as hits but labeled *guess* (*tahmin*) and left out of the reaction-time averages: no human reacts that fast, so they come from pre-aiming or click spam.

Pistol damage against an unarmored 100 HP bot:

| Weapon | Head | Body | Rate of fire | Magazine |
|---|---|---|---|---|
| USP-S (CS2) | 140 | 35 | 352 rpm | 12 |
| Ghost (VALORANT) | 105 | 30 | 405 rpm | 15 |
| P2020 (Apex) | 27 | 18 | 420 rpm | 14 |
| Pistol (Fortnite) | 38 | 25 | 405 rpm | 16 |

> **About the weapons:**
> - Rate of fire, magazine size, reload time and damage are approximations of the in-game values and may drift with game patches.
> - CS2 AK-47: the bullet-by-bullet shape comes from the 30-shot list used by the community spray trainer [cs2-ak-aim-train](https://github.com/captainzero93/cs2-ak-aim-train), scaled to the measured ~11° total climb ([turbosmurfs.gg](https://turbosmurfs.gg/article/cs2-spray-patterns)): straight up for ~9 bullets, then left, then right, then left again. The M4A4 uses the same measured magnitudes (~9° climb) with an approximate shape. Other patterns follow each weapon's general direction and strength. None of them are extracted from game files.
> - The 3D weapon models are original and built procedurally in code for this app (`src/js/gunmodels.js`): bevelled extruded parts, rails, sights, procedural wood and polymer textures and gloved hands, about 7–11k triangles each. They follow the general shape of each weapon but are not copies, and no game assets are used.

## Build from source

Requirements: [Node.js](https://nodejs.org/) 20+ (tested with 24) and Git.

1. Clone the repository and install dependencies:

   ```powershell
   git clone https://github.com/Xyronb1/XR-SensLab.git
   ```

   ```powershell
   cd XR-SensLab
   ```

   ```powershell
   npm install
   ```

2. npm 11 may skip Electron's download step. If `npm start` says Electron failed to install, run:

   ```powershell
   node node_modules/electron/install.js
   ```

3. Run the app:

   ```powershell
   npm start
   ```

4. Run the tests (synthetic analysis tests plus headless end-to-end sessions):

   ```powershell
   npm test
   ```

5. Build the portable exe. Output: `dist/XR-SensLab.exe`.

   ```powershell
   $env:CSC_IDENTITY_AUTO_DISCOVERY='false'; npm run dist
   ```

**Developer debug mode:** set the environment variable `XR_DEBUG=1` to print renderer logs to the terminal.
- `XR_DEBUG_SCRIPT=<path to steps.json>` runs a list of `{ "wait": ms, "js": "...", "shot": "file.png" }` steps inside the app.
- `XR_DEBUG_EXIT=1` quits when the steps are done.

## Project structure

```
main.js              Electron main process (window, raw input, debug mode)
preload.js           Minimal, isolated bridge
src/index.html       App shell
src/style.css        UI styles
src/js/
  app.js             Views, navigation, settings, result screen
  engine.js          three.js renderer, pointer lock, raw mouse input, hit tests
  viewmodel.js       First-person weapon models and recoil animation
  scenarios.js       The 7 benchmark scenarios
  training.js        Training modes (spray, pistol, headshot, peek, reflex, close tracking)
  weapons.js         Weapon data, recoil patterns, semi-auto kick model
  protocol.js        Test lengths, block plans, per-game weights
  session.js         Test and training session flow
  estimator.js       Bayesian performance curve, next-sensitivity choice, decision
  analysis.js        Run scoring, session analysis, result texts
  games.js           Per-game yaw, FOV and conversions
test/
  *.test.mjs         Unit and integration tests (node --test)
  sim/               Headless engine, simulated players, validation
tools/               Single-file launcher script (NSIS) and packer
docs/images/         Screenshots used in this README
```

## FAQ

**Why is there no DPI setting?**
The app reads raw mouse counts and turns them into degrees with `counts × yaw × sensitivity`, exactly like the game. Your DPI affects both the app and the game identically, so it cancels out. If you change DPI later, scale your sensitivity inversely to keep the same cm/360.

**Does Windows pointer speed matter?**
Not when raw input is available; the test setup screen shows whether it is. All four games use raw input as well.

**Should I change my sensitivity right away?**
If the recommendation sits inside your *comfort zone*, your current value is already fine. If it is outside, switch and spend a few sessions in Training. A second test after a week of play gives the most reliable answer.

**Why does the quick test show a warning?**
With ~12 minutes of data the error is larger than in the longer tests (see [validation](#accuracy-and-validation)). Use it for a first estimate and the medium test for a decision.

**Is my data sent anywhere?**
No. The app makes no network requests (its content security policy blocks them). Settings and history stay on your PC.

## Limitations and disclaimer

- XR SensLab measures **hipfire** aim. ADS and scope multipliers are not tested; keep your in-game ADS multipliers as they are.
- The result is the sensitivity at which you performed best **in these scenarios, on that day**. Sleep, warm-up and hardware changes all matter, so re-test occasionally.
- Weapon stats and recoil are approximations for training purposes only.
- Not affiliated with, endorsed by or connected to Valve, Riot Games, Electronic Arts / Respawn Entertainment or Epic Games. Game names are used only to identify which sensitivity scale is being converted.

## License

Released under the [Apache License 2.0](LICENSE). Copyright © 2026 Xyron.
