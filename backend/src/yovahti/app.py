"""HTTP and WebSocket surface around one Engine. Weather is constant until a live weather source exists."""

import asyncio
import contextlib
import json
from collections.abc import AsyncIterator
from datetime import UTC, datetime

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect

from yovahti.clock import ScaledClock
from yovahti.contracts import DemoScenario, DemoSpeed, OperatorAction, ScenarioName, SensorEvent, SiteLayout
from yovahti.engine import Engine
from yovahti.layout import LAYOUT_FILE, check_layout, load_layout, save_layout
from yovahti.poles import POLES_FILE, load_poles
from yovahti.routing import RoutePlanner, load_buildings
from yovahti.scenarios import ScenarioSource
from yovahti.warm_places import WARM_PLACES_FILE, load_warm_places
from yovahti.weather import Weather

TICK_WALL_S = 1.0  # how often clients get a LiveState, in real seconds, whatever the clock speed

clock = ScaledClock(start=datetime.now(UTC), speed=1.0)  # speed 1 = real time
poles = load_poles()
engine = Engine(
    Weather(temp_c=-15.2, wind_ms=6.4, wind_dir_deg=200),
    poles=poles,
    planner=RoutePlanner(poles, load_warm_places(), load_buildings()),
)
scenarios = ScenarioSource(poles)
clients: set[WebSocket] = set()


def tick() -> str:
    now = clock.now()
    for t, event in scenarios.events_until(now):
        engine.ingest(event, t)
    return engine.step(now).model_dump_json()


async def broadcast_forever() -> None:
    while True:
        message = tick()
        for ws in list(clients):
            try:
                await ws.send_text(message)
            except Exception:
                clients.discard(ws)
        await asyncio.sleep(TICK_WALL_S)


@contextlib.asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    scenarios.layout = load_layout(LAYOUT_FILE, poles)
    task = asyncio.create_task(broadcast_forever())
    yield
    task.cancel()


app = FastAPI(title="Yövahti", lifespan=lifespan)


@app.post("/api/sensor/event", status_code=202)
async def sensor_event(event: SensorEvent) -> dict[str, int]:
    engine.ingest(event, clock.now())
    return {"accepted": len(event.detections)}


@app.post("/api/operator/action", status_code=202)
async def operator_action(action: OperatorAction) -> dict[str, str]:
    if not engine.operator_action(action):
        raise HTTPException(404, f"No active Track {action.track_id}")
    return {"track_id": action.track_id, "decision": action.decision}


@app.get("/api/demo/scenarios")
async def demo_scenarios() -> list[str]:
    return [s.value for s in ScenarioName]


@app.post("/api/demo/scenario", status_code=202)
async def demo_scenario(req: DemoScenario) -> dict[str, str]:
    return {"actor_id": scenarios.start(req.name, clock.now())}


@app.post("/api/demo/speed")
async def demo_speed(req: DemoSpeed) -> dict[str, float]:
    clock.set_speed(req.speed)
    return {"speed": clock.speed}


@app.post("/api/demo/reset")
async def demo_reset() -> dict[str, float]:
    scenarios.reset()
    engine.reset()
    clock.set_speed(1.0)
    return {"speed": clock.speed}


@app.get("/api/poles")
async def get_poles() -> dict:
    """The Poles as GeoJSON, for the map."""
    return json.loads(POLES_FILE.read_text(encoding="utf-8"))


@app.get("/api/warm-places")
async def get_warm_places() -> dict:
    """The Warm Places as GeoJSON, for the map."""
    return json.loads(WARM_PLACES_FILE.read_text(encoding="utf-8"))


@app.get("/api/layout")
async def get_layout() -> SiteLayout:
    return scenarios.layout


@app.put("/api/layout")
async def put_layout(layout: SiteLayout) -> SiteLayout:
    """Replace the whole layout."""
    try:
        check_layout(layout, poles)
    except ValueError as error:
        raise HTTPException(422, str(error)) from error
    save_layout(layout, LAYOUT_FILE)
    scenarios.layout = layout
    return layout


@app.websocket("/ws/live")
async def live(ws: WebSocket) -> None:
    await ws.accept()
    clients.add(ws)
    try:
        while True:
            await ws.receive_text()  # we don't expect messages; this just notices disconnects
    except WebSocketDisconnect:
        clients.discard(ws)
