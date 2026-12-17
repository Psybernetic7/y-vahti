# Yövahti

**A camera-free night watch for city squares.**
*When your phone dies, the city should still know you're there.*

Yövahti ("night watch" in Finnish) uses the light poles a city already has to notice when someone is in danger from the cold after a square empties at night. It works out how much danger they are in from the local wind chill and responds in steps: first a light and a friendly voice, then a human patrol. It never uses cameras, faces, phones or any personal data.

It is built for Keskustori, Tampere's central square, for the **Tampere Joulutori Innovation Challenge 2026**.

**Watch the demo:**

<!-- Replace this line with the github.com/user-attachments/assets/... link from the upload -->

**Try it live:**

- **[3D operator dashboard](https://y-vahti-demo-9rxxgj9ww5p3xpq6-5173.app.github.dev/)**: the digital twin of Keskustori with live scenarios. Best viewed on a desktop.
- **[Sensor unit proof of concept](https://timozo.github.io/y-vahti-sensor-unit/)**: the pole-mounted sensor unit.

![The Yövahti operator dashboard: Keskustori at 03:15 on the Reality Twin scan, with the Christmas market, the light poles and the placed sensor units' coverage](docs/screenshots/overview.jpg)

---

## Why it matters

Every winter, Finland loses roughly 80–100 people to cold exposure, and about half of them are intoxicated. The Christmas market season concentrates the risk in one place: long dark nights, temperatures around −15 °C, office parties and a last tram that has already left. Someone who slips, sits down or gets lost after the square empties can go unnoticed for hours.

The usual safety nets fail in exactly this situation:

- **Phones die quickly** in sub-zero weather, so the person cannot call for help and cannot be located.
- **Patrols cannot be everywhere.** A periodic round can pass a sheltered corner and miss someone lying behind a stall.
- **CCTV raises privacy concerns** and does not work well in darkness, snow or fog.

## What Yövahti does

Yövahti closes this gap in a **Sense → Think → Act** loop.

| Step | What happens |
| --- | --- |
| **Sense** | Radar and low-resolution thermal sensors on the light poles report a person's position, posture, movement and breathing. They cannot see faces or identify anyone. |
| **Think** | A digital twin of the square works out the wind chill at every square metre, accounting for how buildings, market stalls and fences shelter each spot. Using this and how long someone has been still or wandering, the system judges how urgent their situation is. |
| **Act** | It escalates calmly. **Check-in:** the light over the person brightens and a speaker asks *"Hei, oletko kunnossa? Are you okay?"* **Patrol Alert:** if there is no response, an operator is asked to send a patrol to the exact spot. If the operator does not respond within 22 seconds, the patrol is sent automatically. **Guided Route:** someone wandering lost is led pole by pole along the lights to the nearest warm place that is open at that hour. |

Before each night, a **Cold Map forecast** shows planners when and where the square will become dangerous. **Patrol notices** turn that forecast into a shift summary, a heads-up before a risk window and a "move now" message when it starts. An **ice banner** warns when the paving may be slippery.

## A night on the square

These screenshots come from the running prototype, driven by its scripted scenarios at 03:15 in the default demo weather (−15 °C, wind 6.4 m/s).

### Someone collapses

In the `collapse` scenario a person walks behind the market huts and lies down. The nearest pole asks *"Hei, oletko kunnossa? Are you okay?"*. With no response the Freeze-Risk Score climbs to 100 and the incident becomes a **Patrol Alert**. The pole's beacon locks on, and the operator has 22 seconds to send a patrol, call 112 or mark it a false alarm before the patrol is sent automatically.

![Patrol Alert: a person lying at POLE_20 in −20 °C wind chill, the voice Check-in bubble and the operator card counting down to auto-dispatch](docs/screenshots/patrol-alert.jpg)

Once the operator presses **Send patrol**, the police car drives to the exact pole while the beacon stays on to guide it through snow or fog.

![Patrol dispatched: the police car is on its way to POLE_20 and the card shows its arrival countdown](docs/screenshots/patrol-dispatched.jpg)

### Someone is lost

In the `lost_wanderer` scenario a person walks in circles across the square. Yövahti treats this as a Check-in for a wandering person. It speaks to them and lights a **Guided Route** pole by pole to the nearest Warm Place open at that hour, here Hämpin Pizzeria, four poles away.

![Guided Route: red light arrows lead a wandering person along the poles to Hämpin Pizzeria](docs/screenshots/guided-route.jpg)

### Where the cold bites, now and later

The **Cold Map** shows the wind chill at every square metre. The market huts and buildings shelter some spots (light) while open ground is much colder (dark blue). The 12-hour forecast slider shows the same map hours ahead. Below, the scripted **cold snap** is shown ten hours on.

| Cold Map now | Cold snap, 10 hours ahead |
| --- | --- |
| ![Cold Map of Keskustori now: wind chill from −25 °C on open ground to −20 °C in the lee of the market](docs/screenshots/cold-map.jpg) | ![Cold Map forecast during the cold snap at 13:15: almost the whole square at the cold end of the scale](docs/screenshots/cold-snap-forecast.jpg) |

The **Intel** drawer turns the forecast into a plan for the patrol: an ice warning, a shift summary of the risk windows, the next heads-up notice, and an hour-by-hour timeline with how quickly a patrol must reach each zone.

![Intel drawer during the cold snap: ice refreeze warning, shift summary, and a timeline whose last four hours are flagged as risk windows](docs/screenshots/patrol-intel.jpg)

## Privacy by design

Privacy is part of the architecture, not something added afterwards:

- **No cameras, faces or images.** Radar and low-resolution thermal sensing cannot identify a person.
- **No phone tracking.** Yövahti needs no app, Bluetooth or Wi-Fi identifiers. It is meant for the moment a phone has died.
- **Anonymous and short-lived.** Each person is an anonymous track that is forgotten when it ends. No identity is ever stored.
- **Edge-first.** Raw sensor signals stay on the pole. Only position and posture leave the device.
- **People stay in charge.** An operator can stop any alert within 22 seconds, and a patrol sees the person before emergency services are called, unless the operator has chosen to have 112 called at once.

## Value for cities

- **Uses existing infrastructure.** Smart light poles are already on the square. Yövahti adds a sensor unit to each pole and software, not a new surveillance network.
- **Faster discovery.** The aim is to find someone in minutes rather than whenever the next patrol round passes. The colder the spot, the sooner the alert.
- **Better use of patrols.** The forecast and patrol notices tell planners in advance when extra staff are needed and where to station them.
- **Builds on city data.** It complements Tampere's existing daytime tools, such as Tampere Pulse crowd forecasting, with a night-time layer that acts in the physical world.
- **A path to scale.**
  1. A pilot at Keskustori during the Christmas market.
  2. Tammerkoski riverside and the city's night-time walking routes.
  3. A light-pole add-on product for Nordic cities.

---

## Project status

This is a hackathon prototype. Sensor hardware is simulated with scripted scenarios, and the real devices will connect through the same API.

| Capability | Status |
| --- | --- |
| Detection engine: alarm timeline, Freeze-Risk Score, stages | Built |
| Cold Map: wind chill per square metre from building and market shelter | Built (an estimate; the organisers' weather stations are not connected yet) |
| Live weather and 72-hour forecast from the Finnish Meteorological Institute | Built |
| Cold Map forecast, risk windows and patrol notices | Built |
| Ice warning banner | Built |
| Guided Routes to open warm places | Partly built |
| 3D operator dashboard on the Reality Twin scan of Keskustori | Built |
| Interactive placement of sensor units in the twin | Built |
| Demo controls: scenarios, time speed-up, weather and cold snaps | Built |
| Physical sensor and light hardware | [Proof of concept](https://timozo.github.io/y-vahti-sensor-unit/); the demo uses simulated sensors |
| Automatic sensor placement and coverage optimisation | Planned |
| Historical December replay benchmark | Planned |

---

## Technical overview

```mermaid
flowchart LR
    S["Sensor Units on Poles<br/>(simulated: fake_sensor, scenarios)"] -->|"POST /api/sensor/event"| E
    FMI["FMI open data<br/>(weather, forecast, warnings)"] --> W
    GEO["geodata/<br/>Poles, buildings, market,<br/>warm places"] --> C
    subgraph Backend["Backend (FastAPI)"]
        W["Ambient Weather"] --> C["Cold Map + forecast"]
        C --> E["Engine<br/>Tracks, alarm timeline, stages"]
        E --> R["Guided Route planner"]
        C --> N["Patrol notices, ice banner"]
    end
    E -->|"WebSocket /ws/live"| V["3D viewer<br/>(Three.js, MapLibre)"]
    N --> V
    V -->|"POST /api/operator/action"| E
```

- **Backend** (`backend/`): Python 3.12+, FastAPI, NumPy and pyproj, managed with [uv](https://docs.astral.sh/uv/). A single engine runs the live system, the sped-up demo and replays. It never reads the wall clock and takes an injected clock instead ([ADR 0001](docs/adr/0001-one-engine-for-live-demo-and-replay.md)).
- **Frontend** (`frontend/`): a TypeScript and Vite operator dashboard that renders the Reality Twin scan of Keskustori as Gaussian splats (Spark), with city buildings, terrain and live overlays (Three.js, MapLibre GL).
- **Contract** (`schemas/`): JSON Schemas generated from `backend/src/yovahti/contracts.py`, with an example of every message in `schemas/examples/`. Sensor hardware, backend and frontend all build against it.
- **Geodata** (`geodata/`): small committed reference data, including the Reality Twin → EPSG:3067 transform that we fitted ourselves ([ADR 0002](docs/adr/0002-georeference-the-scan-ourselves.md)), pole positions, the 2026 market layout and warm places.

### Repository layout

```text
backend/      FastAPI service, engine and tests
frontend/     3D operator dashboard (Vite + TypeScript)
schemas/      Shared message contract (JSON Schema) and examples
geodata/      Committed reference geodata
docs/         Architecture decisions (adr/) and data notes
data/         data extracted from organisers and SolidComp (gitignored)
GLOSSARY.md   Domain terms used across code and docs
```

### Quick start

You need [uv](https://docs.astral.sh/uv/getting-started/installation/) and Node.js 22.13 or newer.

Start the backend:

```bash
cd backend
uv run uvicorn yovahti.app:app --reload
```

Start the viewer in a second terminal:

```bash
cd frontend
npm ci
npm run dev
```

Then open http://127.0.0.1:5173. The viewer needs the 3D files in `data/derived/viewer/`, which are not in Git because they come from the organisers. [frontend/SETUP.md](frontend/SETUP.md) explains how to get them, and how to add optional map keys.

### Running a scenario without the viewer

Play a scripted scenario against a running backend, the way a sensor unit would send it:

```bash
cd backend
uv run python -m yovahti.fake_sensor collapse
```

Watch the backend's live state, one line per tick, at 60× speed:

```bash
uv run python -m yovahti.watch --reset --scenario collapse --speed 60
```

The scenarios are `collapse`, `lost_wanderer`, `tram_stop_sitter`, `passer_by` and `shelter_contrast`.

### Main API

| Endpoint | Purpose |
| --- | --- |
| `POST /api/sensor/event` | Detections from a sensor unit |
| `WS /ws/live` | Live state: weather, incidents, light and voice commands |
| `POST /api/operator/action` | Operator confirms or dismisses a Patrol Alert |
| `GET /api/cold-map`, `/api/cold-map/forecast` | Cold Map now and in the coming hours |
| `GET /api/notices`, `/api/ice` | Patrol notices and the ice banner |
| `GET /api/poles`, `/api/warm-places` | Reference data |
| `GET`/`PUT /api/layout` | Placed sensor units and market stalls |
| `/api/demo/*` | Demo controls: scenarios, speed, time, weather, spawn, reset |

The request and response shapes are in `schemas/`.

### Development checks

CI runs these on every push and pull request:

```bash
# backend/
uv run ruff check .
uv run ruff format --check .
uv run pyright
uv run pytest

# frontend/
npm run check
```

### Further reading

- [YOVAHTI_BRIEF.md](YOVAHTI_BRIEF.md): the full concept and team brief
- [GLOSSARY.md](GLOSSARY.md): the domain language (Track, Stage, Check-in, Cold Map and others)
- [docs/adr/](docs/adr/): architecture decisions
- [frontend/NOTES.md](frontend/NOTES.md): how the viewer works
- [docs/iot-sensors.md](docs/iot-sensors.md): the organisers' IoT sensors
- [CODING_STANDARDS.md](CODING_STANDARDS.md)

---

Built by **The Notorious G.P.T.** for the Tampere Joulutori Innovation Challenge 2026.
