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
A 0–100 measure of how much cold danger a Track is in. While the Track is Wandering without getting closer to a Warm Place, it builds up from local wind chill. While the Track is on its Alarm Timeline, it shows how far along it is: 40 at the Check-in, 75 when the Patrol Alert is due, 100 once it is raised.
_Avoid_: Risk score, danger level, hypothermia score

**Concern**:
What kind of trouble a Track appears to be in: Immobile or Wandering. A Track's Concern can change while it is being watched.
_Avoid_: Behaviour, condition, type

**Immobile**:
A Concern: the Track is lying or sitting and barely moving its body. Someone who is cold but alright keeps shifting to stay warm, so stillness is the warning sign. Posture sets the pace: lying is treated three times as urgently as sitting.
_Avoid_: Collapsed, fallen, motionless

**Wandering**:
A Concern: the Track is moving erratically without making progress anywhere, as someone lost or disoriented would. Its Freeze-Risk keeps building as it crosses from one Pole's view to the next.
_Avoid_: Lost, staggering, roaming

**Alarm Timeline**:
The timed path of a Track that lies down, or sits still: a Check-in after a set time, and a Patrol Alert at a hard cap whatever Responses it gives meanwhile. Both times depend on the wind chill at its spot, through the Alarm Bands, and only ever get shorter during one Alarm Timeline. Sitting takes three times as long as lying; once a Track has lain down, the lying times hold until it gets up. Lying down starts it whatever the movement: someone convulsing on the ground is not alright. It ends when the Track gets up or leaves, or, sitting, after 2 min of continuous clear movement. The times are a time-to-discovery budget, not a measure of how fast someone cools.
_Avoid_: Timer, countdown, still spell, episode

**Alarm Band**:
One of five wind chill ranges (0 °C or milder; 0 to −10; −10 to −20; −20 to −28; colder than −28 °C), each with a Check-in time and hard cap for lying still and a target time to reach the person. The Cold Map forecast shows whole bands; the live alarm takes each band's times at its middle and slides between them, so every degree of shelter counts.
_Avoid_: Level, tier, zone

## Responding

**Stage**:
How serious a Track's situation is: Normal, Check-in or Patrol Alert. A Wandering Track's Stage follows its Freeze-Risk Score; a Track on its Alarm Timeline follows that. What the system does at a Stage depends on the Concern.
_Avoid_: Level, state, status, phase

**Check-in**:
The Stage at which the system brightens the Pole over the Track and asks through a speaker whether they are okay. On an Alarm Timeline, a Response must follow within 90 s (lying) or 3 min (sitting), or the Patrol Alert comes; someone who responds but stays down is asked again 3 min (lying) or 9 min (sitting) later.
_Avoid_: Yellow, warning, stage 1

**Response**:
What shows that a Track at Check-in is conscious: a change of posture, or clear movement for 10 s. It answers the Check-in but never stops the Alarm Timeline's hard cap.
_Avoid_: Reaction, answer, acknowledgement

**Patrol Alert**:
The Stage at which the Operator is asked to send a Patrol to the Track's exact spot. If the Operator neither confirms nor dismisses it within 22 s, the Patrol is sent anyway. On an Alarm Timeline it comes at the latest after 10 min lying or 30 min sitting, sooner the colder the spot.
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

**Risk Window**:
A run of hours in the Cold Map forecast in which a patrol would have to reach someone faster than the assumed patrol response time. It is square-wide, and it names the zones flagged within it. The notices name its causes: the wind chill, ice and the quiet hours after closing.
_Avoid_: Danger period, alert window, flagged period

**Patrol Notice**:
A message to the planner in the viewer: a shift summary, a heads-up before a Risk Window, a "move now" when it begins, a stand-down when it leaves the forecast, or a live alert (Patrol Alert, Check-in). It is not a push message to a patrol.
_Avoid_: Notification, push, alarm

## People

**Operator**:
The person watching the dashboard who confirms or dismisses Patrol Alerts. The Operator, or the Patrol on the spot, calls emergency services; the Operator can also choose to have them called at once on every Patrol Alert.
_Avoid_: Dispatcher, admin, user

**Patrol**:
The city security or police staff on foot who are sent to a Track.
_Avoid_: Guard, responder, officer
