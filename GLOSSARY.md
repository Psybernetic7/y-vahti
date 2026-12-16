# Yövahti

A camera-free night watch for Keskustori: it senses people at risk from the cold after the square empties, judges how much danger they are in, and responds through the square's lights, speakers and human patrols.

## Sensing

**Pole**:
A light pole on the square, which can be brightened, dimmed or pulsed by the system.
_Avoid_: Streetlight, lamp, light

**Sensor Unit**:
A camera-free radar or low-resolution thermal device mounted on a Pole, which reports bodies it can see without identifying anyone.
_Avoid_: Edge node, pole unit, sensor node

**Detection**:
One Sensor Unit's reading of one body at one moment: where it is, its posture, how much it moves and how it breathes.
_Avoid_: Observation, sighting, person

**Track**:
The anonymous, short-lived thread that ties together Detections of the same body over time, across every Pole that sees it. A Track carries no identity and is forgotten when it ends.
_Avoid_: Person, individual, target, user

## Judging danger

**Ambient Weather**:
The air temperature and wind measured at the reference weather station, before any shelter on the square is accounted for. One value for the whole city.
_Avoid_: Weather, conditions, city weather

**Cold Map**:
The wind chill at each spot on the square right now, worked out from the Ambient Weather by accounting for how buildings, market stalls, solid market scenery (huts, saunas, cabins, igloos, the ball, the present, the sleigh, green trees), printed fences and tram shelters (at 2.7 m) shelter a spot from the wind or leave it exposed; the carousel and the blue light tree shelter it only a little, and gates and picket fences let the wind through.
_Avoid_: Heatmap, microclimate map, wind-chill map

**Freeze-Risk Score**:
A 0–100 measure of how much cold danger a Track is in, built up from local wind chill while the Track is Immobile, or Wandering without getting closer to a Warm Place.
_Avoid_: Risk score, danger level, hypothermia score

**Concern**:
What kind of trouble a Track appears to be in: Immobile or Wandering. A Track's Concern can change while it is being watched.
_Avoid_: Behaviour, condition, type

**Immobile**:
A Concern: the Track is lying or sitting and barely moving its body. Someone who is cold but alright keeps shifting to stay warm, so stillness is the warning sign, whatever the posture.
_Avoid_: Collapsed, fallen, motionless

**Wandering**:
A Concern: the Track is moving erratically without making progress anywhere, as someone lost or disoriented would. Its Freeze-Risk keeps building as it crosses from one Pole's view to the next.
_Avoid_: Lost, staggering, roaming

## Responding

**Stage**:
How serious a Track's situation is: Normal, Check-in or Patrol Alert. A Track's Stage follows its Freeze-Risk Score, whatever its Concern; what the system does at a Stage depends on the Concern.
_Avoid_: Level, state, status, phase

**Check-in**:
The Stage at which the system brightens the Pole over the Track and asks through a speaker whether they are okay.
_Avoid_: Yellow, warning, stage 1

**Patrol Alert**:
The Stage at which the Operator is asked to send a Patrol to the Track's exact spot.
_Avoid_: Red, alarm, emergency, stage 2

**Incident**:
A Track's episode above Normal: it opens when the Track first leaves Normal and closes when the situation is resolved.
_Avoid_: Alert, event, case

**Warm Place**:
A heated place that is open right now and reachable on foot, such as a 24-hour kiosk, taxi rank or police station. A tram or bus stop counts only while a departure is due soon, because the warmth is the vehicle, not the stop.
_Avoid_: Sanctuary, haven, warm destination, shelter

**Guided Route**:
A sequence of Poles lit in turn to lead a Wandering Track to the nearest Warm Place. It has no time limit: it follows the Track, is re-planned whenever the Track strays, and ends only when the Track reaches the Warm Place or leaves the square.
_Avoid_: Follow the lights, wayfinding, path, chase

## People

**Operator**:
The person watching the dashboard who confirms or dismisses Patrol Alerts. Only the Operator decides to escalate to emergency services.
_Avoid_: Dispatcher, admin, user

**Patrol**:
The city security or police staff on foot who are sent to a Track.
_Avoid_: Guard, responder, officer
