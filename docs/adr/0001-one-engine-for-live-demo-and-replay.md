# One engine for live, demo and replay

The live system, the sped-up demo with its scripted scenarios, and the December replay benchmark all run the same engine. The engine never reads the wall clock or knows where Detections come from: each run gives it a clock (real time, sped up, or as fast as possible) and a Detection source (Sensor Units, the fake sensor, scripted scenarios, or simulated stragglers in historical weather). We chose this over a separate benchmark script so the replay numbers measure the very system being demonstrated, not a copy of its logic that can drift.

## Consequences

- No engine code may call `time.time()`, `datetime.now()` or `asyncio.sleep()` for domain timing; it asks the injected clock.
- Anything time-based (how long a Track has been Immobile, Guided Route pulses, Nysse departures) is measured on the injected clock.
