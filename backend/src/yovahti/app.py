"""HTTP and WebSocket surface around one Engine. Weather is constant until the FMI source exists."""

import asyncio
import contextlib
from collections.abc import AsyncIterator

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect

from yovahti.clock import Clock, RealClock
from yovahti.contracts import OperatorAction, SensorEvent
from yovahti.engine import Engine
from yovahti.weather import Weather

TICK_WALL_S = 1.0  # how often clients get a LiveState, in real seconds, whatever the clock speed

clock: Clock = RealClock()
engine = Engine(Weather(temp_c=-15.2, wind_ms=6.4, wind_dir_deg=200))
clients: set[WebSocket] = set()


async def broadcast_forever() -> None:
    while True:
        message = engine.step(clock.now()).model_dump_json()
        for ws in list(clients):
            try:
                await ws.send_text(message)
            except Exception:
                clients.discard(ws)
        await asyncio.sleep(TICK_WALL_S)


@contextlib.asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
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


@app.websocket("/ws/live")
async def live(ws: WebSocket) -> None:
    await ws.accept()
    clients.add(ws)
    try:
        while True:
            await ws.receive_text()  # we don't expect messages; this just notices disconnects
    except WebSocketDisconnect:
        clients.discard(ws)
