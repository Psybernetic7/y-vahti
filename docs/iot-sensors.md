# Organiser IoT sensors

On 2026-12-15 the organisers sent three Word files listing sensor IDs: `data/raw/iot/Downtown area mini weather station data.docx`, `data/raw/iot/Keskustori D traffic data.docx` and `data/raw/iot/Pedestrian street traffic data.docx` (gitignored). None of them holds readings, only IDs. The IDs are in `geodata/iot-sensors.json`, grouped by station or counter and then by measurement.

## What they are

**9 downtown mini weather stations** ("Sensorihubi" 8, 14, 15, 16, 18, 20, 24, 25, 32), each with 49 measurements. The ones Yövahti needs:

| Measurement | Use |
|---|---|
| `temp`, `hum` | Air temperature and humidity |
| `wind_speed_avg_last_1_min` / `_2_min` / `_10_min`, `wind_speed_hi_last_*` | Wind speed for the Cold Map |
| `wind_dir_scalar_avg_last_1_min` / `_2_min` / `_10_min` | Wind direction for the Cold Map's shelter model |
| `wind_chill` | The station's own wind chill, to check our formula against |
| `light` | Light level: tells night from day, and could confirm a Pole has brightened |
| `latitude`, `longitude` | Where the station is (these are sensor values, not fixed metadata) |

The rest are indoor readings (`*_in`), rain, pressure and transmitter housekeeping, which we don't need.

**1 traffic counting site, "Keskustori D"**, with 10 counters (directions east/west on the road, the north and south walkways, and the north and south cycle lanes), each counting pedestrians, bicycles, e-scooters, cars, buses, trams, trucks and motorcycles. `pedestrian_count` on the walkways is the one we need.

**1 more counting site on the pedestrian street ("Kävelykatu"), "Tuomiokirkonkatu 30 - Jalankulkuväylä"**, with 2 counters (southbound and northbound), the same 11 measurements each. It is a few hundred metres east of the square, not on it: it shows flow along the walking route to and from the square, for example people heading home late at night.

## Why we keep them

- **Weather stations** are much better than the FMI station 2 km away: nine stations inside the city centre give real local temperature and wind, and the differences between them show the microclimate the Cold Map models. They replace FMI as the live weather source if we can read them; FMI stays the fallback and the source for December 2025 history if these have none.
- **Pedestrian counts** show when Keskustori empties at night. That is the input the brief wanted from Tampere Pulse (which has no API): it drives when the night watch matters most, the 18:00 forecast, and how many stragglers the December replay drops into the square at each hour.

## How to read them (open question)

The files say "use id in the tag Sensor ID value": the values are shown inside Reality Twin by creating an "Iot Sensor" tag with the ID. Reality Twin's code includes a CSV export of sensor history (`IotCsvExport`), which may be a way to get history out. We do not yet have a way to read these sensors from our own backend; see the questions for the organisers below.

## Questions for the organisers

1. Can we read these sensor IDs outside Reality Twin, through an API (endpoint, authentication, rate limits)? Which platform do they come from?
2. Is there history, ideally December 2025, for the weather stations and the Keskustori D pedestrian counters? In what time resolution?
3. Are there any counters on Keskustori itself besides Keskustori D, or other pedestrian counters downtown?
4. What exactly does `pedestrian_count` count: people crossing a line per interval, and what interval?
