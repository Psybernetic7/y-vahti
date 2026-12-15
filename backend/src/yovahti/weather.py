from dataclasses import dataclass


@dataclass(frozen=True)
class Weather:
    temp_c: float
    wind_ms: float
    wind_dir_deg: float  # direction the wind blows FROM


FIXED_WEATHER = Weather(temp_c=-15.2, wind_ms=6.4, wind_dir_deg=200)  # the demo's default cold


def wind_chill_c(temp_c: float, wind_ms: float) -> float:
    """Wind chill temperature, the JAG/TI formula FMI and Environment Canada use.

    Defined only for temp <= 10 °C and wind >= 4.8 km/h; outside that it is just the air temperature.
    """
    v = wind_ms * 3.6
    if temp_c > 10 or v < 4.8:
        return temp_c
    k = v**0.16
    return 13.12 + 0.6215 * temp_c - 11.37 * k + 0.3965 * temp_c * k
