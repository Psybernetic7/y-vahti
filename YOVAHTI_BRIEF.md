# Yövahti — Team Brief & Technical Playbook

> **Team:** The Notorious G.P.T.
> **Challenge:** Tampere Joulutori Innovation Challenge 2026
> **One-liner:** *When your phone dies, the city should still know you're there.*

---

## 1. The Idea in 60 Seconds

Every winter, Finland loses roughly **80–100 people** to natural cold exposure (about half while intoxicated). During the Tampere Christmas Market (*Joulutori*) season—long dark nights, -15°C, *pikkujoulu* office parties, and last trams leaving—anyone who gets lost, slips, or collapses after the square empties becomes invisible. Phones die fast in sub-zero weather, and patrols can't be everywhere.

**Yövahti** turns Keskustori's smart light poles and Tampere's digital twin into a **privacy-first physical AI night watch**:

1. **Sense:** Camera-free **mmWave radar** and **low-res thermal** sensors mounted on light poles detect human posture (standing, staggering, lying motionless) and breathing—through darkness, snow, and fog, with zero faces or identities.
2. **Think:** Tampere's **digital twin** combines 3D building geometry with live IoT temperature and wind data to compute a per-square-meter **wind-chill cold map** and a live **Freeze-Risk Score** for every detected person.
3. **Act:** Escalates calmly and physically:
   - **Stage 1 (Yellow):** The nearest streetlight gently brightens over the person; a speaker checks in (*"Hei, are you okay?"*).
   - **Stage 2 (Red):** No movement → alerts a human patrol with the exact spot in the digital twin. The operator can stop the alert within 22 s; unanswered, the patrol is sent automatically, and the patrol on the spot decides on 112 (see `docs/adr/0003`).
   - **Guided Wayfinding ("Follow the Lights Home"):** For someone wandering lost with a dead phone, streetlights illuminate sequentially along the warmest, safest route to the nearest open warm place (24h kiosk, taxi rank, tram stop, police station).

### Why This Beats Other Teams
Tampere **already has** crowd forecasting (*Tampere Pulse*). Don't pitch "we predict crowds." Pitch:
> *"Tampere Pulse tells you what will happen during the day. Yövahti builds on it at night—sensing danger, computing freeze risk in the digital twin, and acting in the physical world."*

---

## 2. How We Nail All 4 Judging Criteria

| Criterion | How Yövahti Wins It |
|---|---|
| **Problem Fit** | Solves a life-or-death Nordic winter problem directly tied to Joulutori & late-night Tampere. |
| **Use of Data & Digital Twin** | The twin isn't a pretty 3D viewer—it computes the **wind-chill cold map**, optimizes **sensor sightlines**, generates **synthetic training data**, calculates **warm guided routes**, and runs a **historical December replay benchmark**. |
| **Physical AI Relevance** | Complete **Sense → Think → Act** loop: mmWave/thermal sensing → real-time risk inference → physical lighting, voice check-in, and patrol dispatch. |
| **Feasibility & Business Potential** | Zero-camera GDPR-safe architecture. Clear path from Keskustori pilot → Tammerkoski riverside & night routes → light-pole add-on product for Nordic cities. |

---

## 3. System Architecture

```mermaid
flowchart LR
    subgraph Physical_World["Physical World (Keskustori)"]
        S["mmWave Radar + Low-Res Thermal\n(ESP32 Edge Node or Simulator)"]
        ACT["Smart Streetlights + Speaker\n(LED Strip / Smart Bulb)"]
    end

    subgraph Data_Feeds["City & Open Data"]
        IOT["Keskustori IoT\n(Temp, Wind, Humidity)"]
        OPEN["FMI Weather + Tampere Pulse\n+ Nysse Last Departures + OSM"]
        TWIN_DATA["Tampere Digital Twin\n(CityGML / Lidar / WFS / Unity)"]
    end

    subgraph Core_Backend["Yövahti Engine (Python)"]
        COLD["Microclimate Cold Map\n(Wind-Chill per m²)"]
        SIGHT["Sightline & Coverage Optimizer"]
        RISK["Freeze-Risk & Behavior Engine\n(Immobile / Wandering Scoring)"]
        ROUTE["Warm Route Planner\n(Shortest + Warmest + Open)"]
        FORECAST["18:00 Nightly Risk Forecast"]
        REPLAY["Last-December Replay Benchmark"]
    end

    subgraph Frontend_UI["Operator & Twin Dashboard (Frontend)"]
        MAP["3D/2.5D Digital Twin View\n(Cold Map + Sightlines + Live Alerts)"]
        PANEL["Forecast Panel + Replay Proof\n+ Escalation Controls"]
    end

    S -->|"MQTT / WebSocket JSON"| RISK
    IOT --> COLD
    TWIN_DATA --> COLD
    TWIN_DATA --> SIGHT
    TWIN_DATA --> ROUTE
    OPEN --> FORECAST
    OPEN --> ROUTE
    COLD --> RISK
    RISK -->|"Light / Voice / Route Commands"| ACT
    RISK -->|"Live State Stream"| MAP
    SIGHT --> MAP
    ROUTE --> MAP
    FORECAST --> PANEL
    REPLAY --> PANEL
```

---

## 4. The 5 Digital Twin & Data Pillars (Read Carefully!)

This is what separates a winning entry from a basic IoT project:

1. **Microclimate Cold Map:** A single city weather sensor doesn't capture wind tunnels between buildings or shaded stone corners. Using CityGML/3D building footprints + IoT wind direction/speed + temperature, we generate a per-square-meter **wind-chill heatmap** across Keskustori. The same motionless person freezes faster in an exposed wind corridor than behind a sheltered stall.
2. **Synthetic Training in the Twin:** You cannot ethically film real people collapsing in -15°C snow. We use the digital twin environment to simulate falls, motionless postures, and erratic staggering under snow/darkness to generate synthetic training/test signals for our detector.
3. **Annual Sensor Placement Optimizer:** Market stall layouts change every December, creating radar blind spots. We cast 2D/3D sightlines from Keskustori's existing light poles through the stall geometry to calculate the minimum number of sensors needed for maximum coverage (e.g., *"6 pole units cover 94% of the square; blind spot flagged behind row B"*).
4. **Warm Light-Guided Routing:** Using WFS/GeoJSON walkways + our cold map + OpenStreetMap opening hours, we compute the lowest-exposure route from a lost person to the nearest **currently open** warm sanctuary (taxi rank, late tram stop, 24h kiosk, police station).
5. **Last-December Historical Replay (The Proof Slide):** We run last December's real Tampere IoT weather/crowd timestamps through our engine, drop simulated stragglers into the twin across 31 nights, and benchmark **Yövahti vs. standard periodic patrol rounds** (e.g., average detection time dropping from ~40 min to <2 min).
6. **18:00 Nightly Freeze-Risk Forecast:** Combines FMI overnight forecast + Tampere Pulse crowd drop-off + Nysse last tram/bus times + Friday/Saturday *pikkujoulu* patterns to publish a nightly risk level so the city knows *before* midnight when to schedule extra patrols.

---

## 5. Team Roles & Ownership

We are building **software-first** during the virtual days so nothing is blocked on hardware delivery. Hardware plugs into the exact same API contract once ready.

### 🐍 Member 1 — Python / Data & AI Lead
**Owns:** Backend API, data pipelines, risk logic, simulation, and proof numbers.
- **Data Ingestion:** Pull/mock Keskustori IoT feeds (temp, wind, humidity), FMI open weather API, Nysse GTFS/SIRI last departures, and OSM warm destinations around Keskustori.
- **Cold Map Engine:** Compute a grid of `(x, y, wind_chill_c, exposure_factor)` over Keskustori using building/stall polygons + wind vector.
- **Freeze-Risk & Escalation State Machine:**
  - Ingests person detections `(id, x, y, posture, speed, duration_sec, breathing_bpm)`.
  - Computes real-time **Freeze-Risk Score (0–100)** using local wind-chill + immobility/wandering duration + time of night.
  - Emits escalation states: `NORMAL` → `CHECK_IN` (light + voice) → `PATROL_ALERT` (exact coords) or `GUIDED_ROUTE` (sequence of pole IDs to illuminate).
- **Sensor Sightline Script:** Raycasting from light pole coordinates against stall/building polygons → coverage % + blind-spot polygons.
- **December Replay Benchmark:** Batch script simulating 31 real December nights → outputs clean JSON/CSV stats comparing Yövahti vs. standard patrols.
- **Mock Sensor Streamer:** A replay/interactive simulator sending the exact JSON payload the ESP32 will send, so Frontend can test live right away.
- **Suggested Stack:** FastAPI + WebSockets, Shapely/GeoPandas, NumPy, SciPy/NetworkX (for warm routing).

### 🎨 Member 2 — Frontend / Digital Twin Lead
**Owns:** The interactive command center & digital twin visualization that judges see on screen.
- **Keskustori Twin Map (3D/2.5D):** MapLibre GL / Deck.gl / Three.js / Cesium (or Unity WebGL if the city hands us a Unity project) centered on Keskustori with extruded buildings, market stalls, and light pole markers.
- **Interactive Data Layers (Toggleable):**
  - 🌬️ **Wind-Chill Cold Map** (color-coded thermal/exposure overlay).
  - 📡 **Sensor Coverage & Blind Spots** (sightline cones from poles + coverage % readout).
  - 🔦 **Smart Streetlight Poles** (visually dim/brighten in real time when triggered).
- **Live Incident & Escalation View:**
  - Real-time person dot moving / lying down inside the square.
  - Live **Freeze-Risk Gauge** climbing 🟢 → 🟡 → 🔴 with estimated time-to-hypothermia risk.
  - Visual & audio escalation: pole halo lights up, speech bubble/audio plays *"Hei, are you okay?"*, patrol dispatch card pops up with **Confirm / Dismiss** and a 22 s countdown, after which the patrol is sent automatically.
  - **"Follow the Lights Home" Animation:** Pole-by-pole glowing path leading to the nearest open warm destination.
- **Executive Panels:**
  - **18:00 Tonight's Forecast** widget (FMI + Pulse + Nysse timeline showing the danger window).
  - **December Replay Proof** view (side-by-side metric comparison: Patrols vs. Yövahti).
  - **Demo Control Bar:** Time-speed slider (e.g. 60x fast-forward) + buttons to trigger *"Simulate Collapse"*, *"Simulate Lost Wanderer"*, and *"Reset"* (critical backup if hardware glitches on stage).

### ⚡ Member 3 — Hardware, Integration & Pitch Lead
**Owns:** Physical prototype, mentor/Slack intelligence, ethics framing, and winning the pitch.
- **Day 1 Slack Recon (First 30 mins):**
  - Confirm exact IoT API endpoints / historical December datasets provided by Tampere.
  - Confirm what format the Keskustori Digital Twin is delivered in (Unity, CityGML, GeoJSON, Cesium, etc.) and grab access links.
  - Check if organizers/partners have spare hardware (ESP32, 24GHz/60GHz mmWave radar like LD2410/MR60BHA1, NeoPixel LED strip, or smart bulb) to borrow.
- **Hardware Prototype (ESP32 + mmWave + LED):**
  - Wire ESP32 + mmWave radar (presence, distance, stillness, breathing if supported) + addressable LED strip (representing 3–5 streetlights in a row!).
  - Stream detection JSON over Wi-Fi/Serial to the Python backend.
  - Subscribe to actuator commands from backend: brighten LED over person, trigger sequential "follow the lights" chase animation, play TTS *"Hei, are you okay?"* via laptop/BT speaker.
  - **Smart Backup:** If radar hardware arrives late, use a laptop/phone bridge (e.g., manual posture toggle or phone accelerometer/presence trigger) driving the **real LED strip** so the physical ACT part still works live!
- **Pitch Deck & 2-Minute Demo Script:**
  - Verify official Statistics Finland (*Tilastokeskus*) hypothermia numbers so every stat on slide 2 is rock-solid.
  - Craft the personal story opening (*"My friend spent a whole night lost at -15°C with a dead phone..."* — with his permission).
  - Rehearse the 60-second live demo choreography with the team.

---

## 6. Shared API Contract (Zero-Blocking Interface)

Agree on this JSON shape on Day 1 so **Python, Frontend, and Hardware** can build independently and snap together cleanly.

### A. Sensor → Backend (`POST /api/sensor/event` or WebSocket)
```json
{
  "pole_id": "POLE_04",
  "timestamp": "2026-12-15T02:18:05Z",
  "source": "mmwave_esp32",
  "detections": [
    {
      "track_id": "anon_01",
      "x": 23.7609,
      "y": 61.4981,
      "posture": "lying",
      "motion_level": 0.04,
      "breathing_bpm": 11,
      "dwell_seconds": 240
    }
  ]
}
```
*(No MAC addresses, no images, no identity—`track_id` is ephemeral and rotates per session.)*

### B. Backend → Frontend & Hardware (WebSocket `/ws/live`)
```json
{
  "timestamp": "2026-12-15T02:18:05Z",
  "ambient_temp_c": -15.2,
  "wind_ms": 6.4,
  "local_wind_chill_c": -24.8,
  "active_incidents": [
    {
      "track_id": "anon_01",
      "pole_id": "POLE_04",
      "x": 23.7609,
      "y": 61.4981,
      "posture": "lying",
      "freeze_risk_score": 88,
      "stage": "PATROL_ALERT",
      "recommended_action": "Send a Patrol to POLE_04 (E 327588, N 6822566)."
    }
  ],
  "light_commands": [
    { "pole_id": "POLE_04", "brightness": 100, "color": "warm_amber", "mode": "steady" },
    { "pole_id": "POLE_05", "brightness": 85, "color": "warm_amber", "mode": "pulse_guide" }
  ],
  "voice_prompt": {
    "pole_id": "POLE_04",
    "play": true,
    "message": "Hei, oletko kunnossa? Are you okay?"
  }
}
```

---

## 7. Ethics & Privacy Guardrails (Judges Will Ask!)

Keep these answers sharp for Q&A:
- **No cameras, no faces, no PII:** mmWave radar and ultra-low-res thermal blobs physically cannot identify individuals.
- **No phone tracking:** Works specifically *because* it doesn't need Bluetooth, Wi-Fi MACs, or an app—it protects people whose phones are dead.
- **Edge-first:** Raw radar signals stay on the pole microcontroller; only anonymized posture/coordinate metadata leaves the device.
- **Nobody left waiting:** The operator can stop any alert within 22 s, but an unanswered alert sends the patrol automatically, so a person lying in the cold never waits on someone away from the screen. The patrol sees the person before calling 112, unless the operator has chosen to have 112 called at once.
- **Day vs. Night Mode:** Primarily activates during low-occupancy freezing windows (e.g., when temp < 0°C and Tampere Pulse shows the square emptying).

---

## 8. Suggested 2-Day Virtual Sprint Plan

### Day 1 — Foundation & Data Integration
- **Morning:** Grab Tampere IoT data, open APIs, and digital twin assets from Slack. Lock Keskustori coordinates & light pole locations.
- **Midday:**
  - *Python:* FastAPI server + WebSocket + mock sensor generator + basic Freeze-Risk formula running.
  - *Frontend:* Base Keskustori map/twin rendered with light poles + connected to live WebSocket.
  - *Hardware/Pitch:* Source/test hardware components + verify Statistics Finland numbers + outline pitch deck.
- **Evening Checkpoint:** Click *"Simulate Collapse"* → backend calculates risk → frontend shows person marker turning 🟢 → 🟡 → 🔴 and pole lighting up.

### Day 2 — The "Mind-Blowing" Twin Features & Polish
- **Morning:**
  - *Python:* Add **Wind-Chill Cold Map**, **Sensor Sightline Coverage**, **Warm Guided Routing**, and **18:00 Forecast**.
  - *Frontend:* Render cold map layer, sightline coverage toggle, sequential "Follow the Lights" animation, and voice audio playback.
  - *Hardware/Pitch:* Wire real ESP32/LED (if acquired) into `/api/sensor/event` & `/ws/live`; build pitch slides.
- **Afternoon:**
  - *Python:* Run **Last-December Historical Replay** on real Tampere IoT data to generate the headline proof metrics.
  - *Frontend:* Wire the Replay Proof dashboard card + polish visual theme (deep navy, icy cyan, warm amber—matching the Yövahti brand).
  - *All:* End-to-end demo rehearsal + stress-test fallback modes.

---

## 9. The 2-Minute Demo Script (Target Flow)

1. **Hook (20s):** Real story (friend stranded at -15°C with a dead phone) + Finland cold-exposure stat. *"When your phone dies, the city should still know you're there."*
2. **Nightly Forecast (15s):** Show the 18:00 dashboard predicting a high-risk night using FMI + Tampere Pulse + Nysse last departures.
3. **The Twin Brain (20s):** Toggle the **Wind-Chill Cold Map** and **Sensor Sightline Coverage** over Keskustori's layout. Mention synthetic training in the twin.
4. **Live Physical AI Moment (35s):** Trigger collapse (live radar or simulator) → risk climbs based on local wind chill → light brightens, voice asks *"Hei, are you okay?"* → patrol alert appears in twin; unanswered for 22 s, the patrol drives out on its own. Then trigger *"Lost Wanderer"* → streetlights illuminate a warm path to an open sanctuary.
5. **Proof & Business Path (30s):** Show the **Last-December Replay** results (detection time reduction) + scaling roadmap: Keskustori pilot → Tammerkoski riverside & night corridors → light-pole module for Nordic cities.
