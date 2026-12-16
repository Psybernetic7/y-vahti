"""The shared message contract between Sensor Units, the backend and the frontend.

These models are the single source of truth: `python -m yovahti.export_schemas`
writes them to `schemas/*.schema.json` for the frontend and hardware.
Positions on the wire are WGS84 lon/lat; the backend converts to EPSG:3067 internally.
Terms follow GLOSSARY.md.
"""

from enum import StrEnum
from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field

Lon = Annotated[float, Field(ge=-180, le=180, description="WGS84 longitude, degrees")]
Lat = Annotated[float, Field(ge=-90, le=90, description="WGS84 latitude, degrees")]
PoleId = Annotated[str, Field(min_length=1, examples=["POLE_04"])]
TrackId = Annotated[str, Field(min_length=1, examples=["trk_7f3a"])]


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid")


# --- A. Sensor Unit -> backend: POST /api/sensor/event -------------------------


class Posture(StrEnum):
    STANDING = "standing"
    WALKING = "walking"
    SITTING = "sitting"
    LYING = "lying"


class Detection(Contract):
    """One Sensor Unit's reading of one body at one moment."""

    sensor_track_id: str = Field(
        min_length=1,
        description="ID the Sensor Unit uses for this body. Only meaningful to that one Pole; "
        "the backend merges these into Tracks.",
        examples=["anon_01"],
    )
    lon: Lon
    lat: Lat
    posture: Posture
    motion_level: float = Field(ge=0, le=1, description="0 = completely still, 1 = vigorous movement")
    breathing_bpm: float | None = Field(
        default=None, ge=0, le=80, description="Breaths per minute, if the sensor can measure it"
    )


class SensorEvent(Contract):
    """Message A: everything one Sensor Unit sees at one moment. No images, MACs or identities."""

    pole_id: PoleId
    timestamp: AwareDatetime
    source: str = Field(description="What produced the event", examples=["mmwave_esp32", "simulator"])
    detections: list[Detection]


# --- B. backend -> frontend & Pole hardware: WebSocket /ws/live ----------------


class Stage(StrEnum):
    NORMAL = "NORMAL"
    CHECK_IN = "CHECK_IN"
    PATROL_ALERT = "PATROL_ALERT"


class Concern(StrEnum):
    IMMOBILE = "IMMOBILE"
    WANDERING = "WANDERING"


class GuidedRoute(Contract):
    warm_place_name: str = Field(examples=["Taxi rank, Hämeenkatu"])
    pole_ids: list[PoleId] = Field(description="Poles to light, in walking order from the Track")


class Incident(Contract):
    """A Track above Normal."""

    track_id: TrackId = Field(description="Backend-owned, anonymous, rotates; never an identity")
    nearest_pole_id: PoleId
    lon: Lon
    lat: Lat
    posture: Posture
    concern: Concern
    freeze_risk_score: float = Field(
        ge=0,
        le=100,
        description="Check-in at 40, Patrol Alert at 75. Wandering: risk built up from the local wind chill. Lying or "
        "sitting still: how far along its timed alarm the Track is (0 to 40 until the Check-in, 40 to 75 until the "
        "Patrol Alert is due, 100 once it is raised)",
    )
    stage: Stage
    local_wind_chill_c: float | None = Field(default=None, description="Cold Map value at the Track")
    guided_route: GuidedRoute | None = None
    patrol_requested: bool = Field(default=False, description="True once the Operator confirmed a Patrol Alert")
    recommended_action: str = Field(examples=["Send a Patrol to east of Raatihuone; confirm before calling 112."])


class LightMode(StrEnum):
    OFF = "off"
    STEADY = "steady"
    PULSE_GUIDE = "pulse_guide"


class LightCommand(Contract):
    pole_id: PoleId
    brightness: int = Field(ge=0, le=100, description="Percent")
    color: str = Field(examples=["warm_amber", "neutral_white"])
    mode: LightMode
    pulse_hz: float | None = Field(
        default=None, gt=0, le=2, description="Only for pulse_guide; capped at 2 Hz (no strobing)"
    )


class VoicePrompt(Contract):
    pole_id: PoleId
    message: str = Field(examples=["Hei, oletko kunnossa? Are you okay?"])


class WeatherMode(StrEnum):
    FIXED = "fixed"  # demo weather, set by the presenter
    LIVE = "live"  # read from the Finnish Meteorological Institute


class LiveState(Contract):
    """Message B: the full current picture, sent every tick. Clients replace, never merge."""

    timestamp: AwareDatetime = Field(description="Engine clock time, which may run faster than real time")
    ambient_temp_c: float
    wind_ms: float = Field(ge=0)
    wind_dir_deg: float = Field(ge=0, lt=360, description="Direction the wind blows FROM, degrees from north")
    weather_mode: WeatherMode = Field(description="Whether the Ambient Weather is a demo setting or a live reading")
    weather_observed_at: AwareDatetime | None = Field(
        description="When the live reading was observed; null in fixed mode"
    )
    cold_map_version: int = Field(
        ge=0, description="Changes whenever the Cold Map does; reload the map only when this moves"
    )
    active_incidents: list[Incident]
    light_commands: list[LightCommand] = Field(description="Only Poles that differ from their normal state")
    voice_prompts: list[VoicePrompt] = Field(description="Play once each; empty most ticks")
    forecast_scenario: bool = Field(
        default=False, description="A scripted demo forecast is running in place of FMI's; ask for the forecast"
    )


# --- C. frontend -> backend: POST /api/operator/action -------------------------


class OperatorDecision(StrEnum):
    CONFIRM = "confirm"
    DISMISS = "dismiss"


class OperatorAction(Contract):
    """The Operator's answer to a Patrol Alert."""

    track_id: TrackId
    decision: OperatorDecision


# --- D. frontend demo controls -> backend ------------------------------------


class ScenarioName(StrEnum):
    COLLAPSE = "collapse"  # walks in, falls and lies still
    LOST_WANDERER = "lost_wanderer"  # circles around, drifting across Poles
    TRAM_STOP_SITTER = "tram_stop_sitter"  # sits at the tram stop, soon goes still and needs a Check-in
    PASSER_BY = "passer_by"  # walks straight across and leaves
    SHELTER_CONTRAST = "shelter_contrast"  # two people sit still at once, one exposed, one in a stall's lee


class DemoScenario(Contract):
    """POST /api/demo/scenario: add a scenario's scripted people (one or more) to the square now."""

    name: ScenarioName


class DemoSpeed(Contract):
    """POST /api/demo/speed: how many engine seconds pass per real second."""

    speed: float = Field(gt=0, le=600, examples=[60])


class DemoWeather(Contract):
    """POST /api/demo/weather: switch the Ambient Weather to fixed values, or to live readings from FMI.

    In fixed mode, omitted values take the default demo cold. In live mode give no values: they come from FMI every
    10 minutes, and a failed request keeps the last valid reading.
    """

    mode: WeatherMode
    temp_c: float | None = Field(default=None, ge=-90, le=60, description="Air temperature, °C")
    wind_ms: float | None = Field(default=None, ge=0, le=100, description="Wind speed, m/s")
    wind_dir_deg: float | None = Field(
        default=None, ge=0, lt=360, description="Direction the wind blows FROM, degrees from north"
    )


# --- E. frontend layout editor <-> backend: GET and PUT /api/layout -------------


class Stall(Contract):
    """A market stall: a box centred on lon/lat."""

    stall_id: str = Field(min_length=1, examples=["STALL_01"])
    lon: Lon
    lat: Lat
    heading_deg: float = Field(ge=0, lt=360, description="Direction the front faces, degrees from north")
    width_m: float = Field(gt=0, le=100, description="Side to side, seen from the front")
    depth_m: float = Field(gt=0, le=100, description="Front to back")
    height_m: float = Field(gt=0, le=100)


class SensorUnit(Contract):
    """A placed Sensor Unit. It sees bodies within range_m and half of fov_deg to either side of heading_deg."""

    unit_id: str = Field(min_length=1, examples=["UNIT_01"])
    mount_id: str = Field(
        min_length=1,
        description="The pole_id or stall_id it is mounted on, or a gate or fence in market-2026.json",
        examples=["POLE_04"],
    )
    lon: Lon
    lat: Lat
    height_m: float = Field(default=2.5, gt=0, le=100, description="Above the ground")
    heading_deg: float = Field(ge=0, lt=360, description="Direction it faces, degrees from north")
    range_m: float = Field(default=6.0, gt=0, le=100)
    fov_deg: float = Field(default=120.0, gt=0, le=360, description="Full width of the horizontal field of view")


class SiteLayout(Contract):
    """Everything placed on the square. PUT replaces the whole layout, never merges."""

    stalls: list[Stall] = Field(default_factory=list)
    sensor_units: list[SensorUnit] = Field(
        default_factory=list, description="When empty, every Pole is taken to have a Sensor Unit"
    )


# --- F. backend -> frontend: GET /api/cold-map ---------------------------------


class AmbientWeather(Contract):
    temp_c: float
    wind_ms: float = Field(ge=0)
    wind_dir_deg: float = Field(ge=0, lt=360, description="Direction the wind blows FROM, degrees from north")


class ColdMapGrid(Contract):
    """Message F: the Cold Map as a grid of 1 m cells in EPSG:3067. Reload it only when `version` changes.

    Row 0 is the southern edge and column 0 the western edge, so the cell at (row, col) is
    `wind_chill_c[row * cols + col]` and its south-west corner is
    (origin_e_m + col * cell_size_m, origin_n_m + row * cell_size_m).
    """

    crs: Literal["EPSG:3067"]
    origin_e_m: float = Field(description="Easting of the grid's south-west corner")
    origin_n_m: float = Field(description="Northing of the grid's south-west corner")
    cell_size_m: float = Field(gt=0)
    rows: int = Field(ge=1)
    cols: int = Field(ge=1)
    wind_chill_c: list[float | None] = Field(
        description="rows × cols wind chills in °C, row-major from the south-west; null inside a building or stall"
    )
    version: int = Field(ge=0, description="Equals LiveState.cold_map_version at the moment of the read")
    weather: AmbientWeather = Field(
        description="The Ambient Weather the values are worked out from. The shelter was drawn for a wind direction "
        "within 10° of this one"
    )


# --- G. backend -> frontend: GET /api/cold-map/forecast ------------------------


class AlarmBand(Contract):
    """One wind chill band of the alarm rule, the same table the live alarm uses. Times are for someone lying
    still; sitting still takes three times as long. Placeholders until security confirms real response times."""

    lowest_wind_chill_c: float | None = Field(
        description="The band holds wind chills from this value up to the next milder band's; null: no lower limit"
    )
    check_in_min: float = Field(ge=0, description="Check-in this long after someone lies down still")
    patrol_alert_cap_min: float = Field(ge=0, description="Patrol Alert at the latest this long after someone is down")
    target_to_reach_min: float = Field(ge=0, description="Reach the person within this long")
    response_needed_min: float = Field(description="target_to_reach_min minus patrol_alert_cap_min")


class ForecastAssumptions(Contract):
    """The settings the forecast rests on. Show them as assumed while `confirmed` is false."""

    confirmed: bool = Field(description="False while these are placeholders, not confirmed by the market's security")
    patrol_response_min: float = Field(ge=0, description="How fast a patrol is assumed to reach a spot")
    temp_offset_c: float = Field(
        description="Added to the forecast temperature: city centre minus Siilinkari; 0 for a scenario, which is "
        "scripted for the square itself"
    )
    wind_ratio: float = Field(ge=0, description="The forecast wind speed is multiplied by this; 1 for a scenario")
    bands: list[AlarmBand] = Field(description="Mildest band first")
    live_alarm_slides: bool = Field(
        description="True: the live alarm's Check-in and cap slide linearly with the wind chill between the bands' "
        "middles rather than stepping at their edges; this forecast still reports whole bands"
    )


class ForecastHour(Contract):
    """The whole square in one forecast hour."""

    time: AwareDatetime
    weather: AmbientWeather = Field(
        description="The forecast Ambient Weather after the seam, the temperature offset and the wind ratio"
    )
    worst_wind_chill_c: float = Field(description="The coldest open cell of the Cold Map that hour")
    median_wind_chill_c: float = Field(description="The wind chill at the median shelter over the open cells")
    band: int = Field(ge=0, description="Index into assumptions.bands, from the worst wind chill")
    response_needed_min: float = Field(description="How fast a patrol must be able to reach the square that hour")
    flagged: bool = Field(description="response_needed_min is below assumptions.patrol_response_min")


class ZoneHour(Contract):
    """One zone in one forecast hour. The values are null when the zone has no open cell on the Cold Map.

    The band, the response time and the flag follow the zone's typical spot; the worst spot is a detail.
    """

    time: AwareDatetime
    typical_wind_chill_c: float | None = Field(
        default=None, description="The wind chill at the zone's median open cell: its typical spot"
    )
    worst_wind_chill_c: float | None = Field(default=None, description="The zone's most exposed open cell")
    band: int | None = Field(default=None, ge=0, description="Index into assumptions.bands, from the typical spot")
    response_needed_min: float | None = Field(default=None, description="From the band of the typical spot")
    flagged: bool


class ZoneForecast(Contract):
    zone_id: str = Field(min_length=1, examples=["zone_tent"])
    name: str = Field(examples=["Tents and north gate"])
    first_flagged_at: AwareDatetime | None = Field(description="The first flagged hour; null if none is")
    hours: list[ZoneHour]


class ColdMapForecast(Contract):
    """Message G: when the square turns dangerous in the coming hours, square-wide and per zone. An estimate."""

    source: str = Field(examples=["FMI edited point forecast, place=tampere, hourly"])
    scenario: bool = Field(description="True for a scripted demo forecast: not a real forecast")
    fetched_at: AwareDatetime | None = Field(description="When the backend last fetched the forecast")
    computed_at: AwareDatetime = Field(description="The engine clock time the forecast was worked out for")
    seam_c: float | None = Field(
        description="Observed minus forecast temperature at computed_at, added to the forecast and fading out "
        "over 6 hours; null without a live observation from the last hour"
    )
    assumptions: ForecastAssumptions
    first_flagged_at: AwareDatetime | None = Field(description="The first flagged hour of the square; null if none")
    hours: list[ForecastHour] = Field(description="Hourly, from the hour nearest computed_at")
    zones: list[ZoneForecast] = Field(description="Empty when there are no zones")


# --- H. backend -> frontend: GET /api/ice ------------------------------------


class IceLevel(StrEnum):
    NONE = "none"  # nothing to show
    REGIONAL = "regional"  # a region-wide or indirect sign: a quiet notice, not a banner
    LOCAL = "local"  # our own refreeze rule, or real ice at the road station: the banner


class IceSourceState(StrEnum):
    ACTIVE = "active"  # this source gives a reason now, at either level
    CLEAR = "clear"  # read in time, and gives no reason
    UNKNOWN = "unknown"  # not read yet, or older than its limit: never read this as OK


class IceSource(Contract):
    name: str = Field(examples=["Road surface, Rautaharkko"])
    state: IceSourceState
    values: dict[str, float | str] = Field(description="The source's key values, for showing as they are")
    fetched_at: AwareDatetime | None = Field(description="When the backend last read this source; null: never")


class IceReason(Contract):
    level: Literal[IceLevel.REGIONAL, IceLevel.LOCAL]
    text: str = Field(description="In plain words, times in Helsinki time")


class IceBanner(Contract):
    """Message H: whether the square's paving may be icy, at two levels. An estimate, not a measurement."""

    level: IceLevel = Field(description="The highest level with a reason (or a hold): local, regional or none")
    reasons: list[IceReason] = Field(description="Every reason, local ones first; empty at level none")
    since: AwareDatetime | None = Field(description="When the reasons at `level` began, where known")
    until: AwareDatetime | None = Field(description="When `level` should end, including its hold, where known")
    sources: list[IceSource]
    note: str


CONTRACTS: dict[str, type[Contract]] = {
    "sensor-event": SensorEvent,
    "live-state": LiveState,
    "operator-action": OperatorAction,
    "demo-scenario": DemoScenario,
    "demo-speed": DemoSpeed,
    "demo-weather": DemoWeather,
    "site-layout": SiteLayout,
    "cold-map": ColdMapGrid,
    "cold-map-forecast": ColdMapForecast,
    "ice-banner": IceBanner,
}
