"""
XplorePrint - Bambu Lab Client (bambulabs_api wrapper)
FRC Team 11019 Xplore

Wraps the bambulabs_api library for communication with Bambu Lab 3D printers.
- github.com/Bambu-Research-Group/bambulabs_api
- Uses MQTT (port 8883) for real-time status and control
- Uses FTPS (port 990) for file transfer
- Uses RTSP (port 322) for camera streaming

Connection algorithm:
- Non-blocking connect with adaptive polling
- Exponential backoff reconnection on disconnect
- 1s poll interval when printing, 3s when idle
- Thread-safe state access via lock
"""

import json
import logging
import os
import re
import socket
import ssl
import subprocess
import threading
import time
import traceback
from datetime import datetime
from typing import Optional, Callable

import bambulabs_api as bl
import paho.mqtt.client as mqtt_module

from .models import Printer, PrinterStatus, PrinterModel, AMSStatus

logger = logging.getLogger(__name__)

_original_tls_set = mqtt_module.Client.tls_set


def _patched_tls_set(self, *args, **kwargs):
    """Force TLS 1.2+ to avoid SSLV3_ALERT_HANDSHAKE_FAILURE with Bambu printers.

    The bambulabs_api library uses ssl.PROTOCOL_TLS which enables deprecated
    TLS 1.0/1.1 in Python 3.13+. Bambu printers reject these, causing handshake
    failures. We intercept tls_set to use PROTOCOL_TLS_CLIENT instead.
    """
    if "tls_version" in kwargs:
        if kwargs["tls_version"] == ssl.PROTOCOL_TLS:
            kwargs["tls_version"] = ssl.PROTOCOL_TLS_CLIENT
    elif len(args) >= 1 and args[0] == ssl.PROTOCOL_TLS:
        args = list(args)
        args[0] = ssl.PROTOCOL_TLS_CLIENT
        args = tuple(args)
    return _original_tls_set(self, *args, **kwargs)


mqtt_module.Client.tls_set = _patched_tls_set


class BambuClient:

    POLL_BUSY = 1.0
    POLL_IDLE = 5.0  # Optimized: reduced from 3s for idle printers
    RECONNECT_BASE = 1.0
    RECONNECT_MAX = 60.0
    CONNECT_TIMEOUT = 15.0
    MAX_CONSECUTIVE_ERRORS = 5
    AMS_CACHE_TTL = 10.0  # seconds: cache AMS data to reduce query frequency

    STATE_MAP = {
        bl.GcodeState.IDLE: PrinterStatus.IDLE,
        bl.GcodeState.PREPARE: PrinterStatus.PRINTING,
        bl.GcodeState.RUNNING: PrinterStatus.PRINTING,
        bl.GcodeState.PAUSE: PrinterStatus.PAUSED,
        bl.GcodeState.FINISH: PrinterStatus.FINISHING,
        bl.GcodeState.FAILED: PrinterStatus.ERROR,
    }

    def __init__(self, printer: Printer):
        self.printer = printer
        self._api = bl.Printer(
            ip_address=printer.ip_address,
            access_code=printer.access_code,
            serial=printer.serial_number,
        )
        self._lock = threading.Lock()
        self._connected = False
        self._callbacks: list[Callable] = []
        self._thread: Optional[threading.Thread] = None
        self._stop = threading.Event()
        self._cached_ams_data: list[dict] = []
        self._cached_hms: list[dict] = []
        self._error_count = 0
        self._reconnect_delay = self.RECONNECT_BASE
        self._last_ams_query_time: float = 0.0
        self._last_state_hash: str = ""  # for change detection
        self._patch_mqtt_dump()

    def _patch_mqtt_dump(self):
        """Monkey-patch the MQTT client to ensure data integrity.

        The bambulabs_api library assumes ``_data["print"]`` is always a dict,
        but the printer can occasionally send data where it is a list, causing
        `'list' object has no attribute 'get'` errors in __get_print.
        This patch wraps dump() and the internal __get_print/__get_info methods
        to handle non-dict data gracefully.
        """
        mqtt = self._api.mqtt_client
        _original_dump = mqtt.dump

        def _safe_dump():
            data = _original_dump()
            if not isinstance(data, dict):
                return {}
            for key in ("print", "info", "upgrade", "system"):
                if key in data and not isinstance(data[key], dict):
                    data[key] = {}
            return data

        mqtt.dump = _safe_dump

        # Patch internal __get_print / __get_info (name-mangled)
        # These access _data directly, bypassing dump().
        orig_get_print = getattr(mqtt, "_PrinterMQTTClient__get_print", None)
        if orig_get_print:
            def _safe_get_print(key, default=None):
                try:
                    return orig_get_print(key, default)
                except AttributeError:
                    return default
            mqtt._PrinterMQTTClient__get_print = _safe_get_print

        orig_get_info = getattr(mqtt, "_PrinterMQTTClient__get_info", None)
        if orig_get_info:
            def _safe_get_info(key, default=None):
                try:
                    return orig_get_info(key, default)
                except AttributeError:
                    return default
            mqtt._PrinterMQTTClient__get_info = _safe_get_info

    # ──────────────────── public API ────────────────────

    def register_callback(self, callback: Callable):
        self._callbacks.append(callback)

    def connect(self):
        if self._connected:
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._run_loop, daemon=True)
        self._thread.start()

    def disconnect(self):
        self._stop.set()
        with self._lock:
            self._connected = False
        self._stop_camera()
        try:
            self._api.disconnect()
        except Exception:
            pass
        self.printer.status = PrinterStatus.OFFLINE

    @property
    def is_connected(self) -> bool:
        return self._connected

    # ──────────────────── main run loop ────────────────────

    def _run_loop(self):
        while not self._stop.is_set():
            try:
                if not self._connected:
                    self._do_connect()
                    if not self._connected:
                        self._stop.wait(self._reconnect_delay)
                        continue
                    self._reconnect_delay = self.RECONNECT_BASE
                    self._error_count = 0

                self._update_state()
                self._error_count = 0

                interval = self.POLL_BUSY if self._is_busy() else self.POLL_IDLE
                self._stop.wait(interval)

            except Exception as e:
                self._handle_error(e)

    def _do_connect(self):
        try:
            if not self._pre_check():
                return

            logger.info(f"Connecting to {self.printer.name} ({self.printer.ip_address})...")
            self._api.connect()
            logger.info(f"{self.printer.name}: MQTT connecting, waiting for readiness...")

            deadline = time.time() + self.CONNECT_TIMEOUT
            while not self._api.mqtt_client_ready():
                if self._stop.is_set() or time.time() >= deadline:
                    logger.warning(f"{self.printer.name}: MQTT ready timeout")
                    try:
                        self._api.disconnect()
                    except Exception:
                        pass
                    return
                time.sleep(0.5)

            with self._lock:
                self._connected = True

            self.printer.status = PrinterStatus.ONLINE
            self._start_camera()
            logger.info(
                f"{self.printer.name}: connected (model={self.printer.model.value}, "
                f"serial={self.printer.serial_number})"
            )

        except ssl.SSLError as e:
            logger.warning(
                f"{self.printer.name}: SSL handshake failed ({e}). "
                f"Check printer firmware and network. Will retry..."
            )
            self._connected = False
        except (socket.timeout, TimeoutError, ConnectionError) as e:
            logger.warning(f"{self.printer.name}: connect failed - {e}")
            self._connected = False
        except Exception as e:
            logger.warning(f"{self.printer.name}: connect failed ({e})")
            self._connected = False

    def _pre_check(self) -> bool:
        """Quick TCP connectivity check before attempting full MQTT handshake.

        Returns True if the printer is reachable on the configured MQTT port.
        """
        ip = self.printer.ip_address
        port = self.printer.mqtt_port
        try:
            sock = socket.create_connection((ip, port), timeout=3.0)
            sock.close()
            return True
        except (socket.timeout, TimeoutError, ConnectionRefusedError, OSError) as e:
            logger.debug(f"{self.printer.name}: pre-check failed ({ip}:{port} - {e})")
            return False

    def _handle_error(self, e: Exception):
        self._error_count += 1
        if self._error_count == 1:
            logger.warning(f"{self.printer.name}: poll error ({e})")

        if self._error_count >= self.MAX_CONSECUTIVE_ERRORS:
            logger.error(
                f"{self.printer.name}: {self._error_count} consecutive errors, "
                f"disconnecting (reconnect in {self._reconnect_delay:.0f}s)"
            )
            with self._lock:
                self._connected = False
            self.printer.status = PrinterStatus.OFFLINE
            try:
                self._api.disconnect()
            except Exception:
                pass
            self._reconnect_delay = min(self._reconnect_delay * 2, self.RECONNECT_MAX)

    def _is_busy(self) -> bool:
        return self.printer.status in (
            PrinterStatus.PRINTING, PrinterStatus.PAUSED,
            PrinterStatus.FINISHING,
        )

    # ──────────────────── state update ────────────────────

    def _update_state(self):
        if not self._api.mqtt_client_ready():
            return

        api = self._api
        mqtt = api.mqtt_client

        try:
            gcode_state = api.get_state()

            with self._lock:
                self.printer.status = self.STATE_MAP.get(gcode_state, PrinterStatus.IDLE)

                if gcode_state == bl.GcodeState.FAILED:
                    self.printer.error_message = str(api.print_error_code)
                else:
                    self.printer.error_message = ""

                hms = _parse_hms(mqtt)
                if hms:
                    self.printer.hms_code = hms["code"]
                    if hms.get("description"):
                        self.printer.error_message = self.printer.error_message or hms["description"]
                else:
                    self.printer.hms_code = 0

                self.printer.nozzle_temp = _safe_float(api.get_nozzle_temperature())
                self.printer.target_nozzle_temp = _safe_float(mqtt.get_nozzle_temperature_target())
                self.printer.bed_temp = _safe_float(api.get_bed_temperature())
                self.printer.target_bed_temp = _safe_float(mqtt.get_bed_temperature_target())
                self.printer.chamber_temp = _safe_float(api.get_chamber_temperature())
                self.printer.print_progress = _safe_float(api.get_percentage())
                # get_time() doc says seconds but actual MQTT mc_remaining_time is in MINUTES
                self.printer.print_time_remaining = _safe_int(api.get_time()) * 60
                self.printer.current_file = _safe_str(api.get_file_name())
                self.printer.subtask_name = _safe_str(api.subtask_name())
                self.printer.layer_num = _safe_int(api.current_layer_num())
                self.printer.total_layers = _safe_int(api.total_layer_num())
                # wifi_signal() returns str like "-45" (dBm)
                self.printer.wifi_signal = _safe_int(api.wifi_signal())
                # Use explicit MQTT client methods for fan speeds
                self.printer.fan_speed = _safe_int(mqtt.get_part_fan_speed())
                self.printer.aux_fan_speed = _safe_int(mqtt.get_aux_fan_speed())
                self.printer.fan_gear = _safe_int(mqtt.get_fan_gear())
                self.printer.speed_level = _safe_int(mqtt.get_print_speed())
                self.printer.print_speed = _safe_int(api.get_print_speed())
                # Nozzle info
                self.printer.nozzle_diameter = _safe_float(api.nozzle_diameter())
                try:
                    self.printer.nozzle_type = _safe_str(str(api.nozzle_type()))
                except ValueError:
                    # bambulabs_api NozzleType enum may not cover all types (e.g. "HX01")
                    self.printer.nozzle_type = _safe_str(
                        mqtt.dump().get("print", {}).get("nozzle_type", "unknown")
                    )
                # Light state & print type
                self.printer.light_state = _safe_str(api.get_light_state())
                self.printer.print_type = _safe_str(api.print_type())
                self.printer.last_updated = datetime.now()

            self._update_ams()

            # Change detection: only notify callbacks if state actually changed
            state_hash = (
                f"{self.printer.status.value}|{self.printer.print_progress}|"
                f"{self.printer.nozzle_temp}|{self.printer.bed_temp}|"
                f"{self.printer.current_file}|{self.printer.hms_code}"
            )
            if state_hash != self._last_state_hash:
                self._last_state_hash = state_hash
                for cb in self._callbacks:
                    cb(self.printer)

        except Exception as e:
            if self._error_count == 0:
                logger.warning(
                    f"{self.printer.name}: poll error ({e})\n{traceback.format_exc()}"
                )
            # Don't re-raise: transient library data-format errors
            # (e.g. 'list' object has no attribute 'get') should not
            # trigger disconnection. The MQTT layer handles real issues.

    def _update_ams(self):
        # AMS cache: only query every AMS_CACHE_TTL seconds
        now = time.time()
        if now - self._last_ams_query_time < self.AMS_CACHE_TTL:
            return
        self._last_ams_query_time = now
        try:
            hub = self._api.ams_hub()
            if hub is None or not hub.ams_hub:
                return
            ams_units = []
            raw_data = []
            raw_ams = self._get_raw_ams()

            for ams_id, ams in hub.ams_hub.items():
                trays = []
                raw_trays = raw_ams[ams_id].get("tray", []) if ams_id < len(raw_ams) else []
                for tray_idx, tray in ams.filament_trays.items():
                    color = _normalize_color(_safe_getattr_obj(tray, "tray_color", ""))
                    material = _normalize_material(_safe_getattr_obj(tray, "tray_type", ""))
                    remaining = _safe_int(
                        raw_trays[tray_idx].get("remain", 100)
                        if tray_idx < len(raw_trays) else 100
                    )

                    ams_units.append(AMSStatus(
                        tray_id=int(f"{ams_id}{tray_idx}"),
                        color=color,
                        material=material,
                        temperature=_safe_float(ams.temperature),
                        humidity=_safe_float(ams.humidity),
                        remaining=remaining,
                        # Extended FilamentTray metadata
                        tray_id_name=_safe_str(_safe_getattr_obj(tray, "tray_id_name", "")),
                        tray_sub_brands=_safe_str(_safe_getattr_obj(tray, "tray_sub_brands", "")),
                        tray_weight=_safe_str(_safe_getattr_obj(tray, "tray_weight", "")),
                        tray_diameter=_safe_str(_safe_getattr_obj(tray, "tray_diameter", "")),
                        nozzle_temp_min=_safe_int(_safe_getattr_obj(tray, "nozzle_temp_min", 0)),
                        nozzle_temp_max=_safe_int(_safe_getattr_obj(tray, "nozzle_temp_max", 0)),
                        bed_temp=_safe_str(_safe_getattr_obj(tray, "bed_temp", "")),
                        bed_temp_type=_safe_str(_safe_getattr_obj(tray, "bed_temp_type", "")),
                        tray_uuid=_safe_str(_safe_getattr_obj(tray, "tray_uuid", "")),
                    ))
                    trays.append({
                        "tray_id": tray_idx,
                        "color": color,
                        "material": _safe_getattr_obj(tray, "tray_type", "") or "Unknown",
                        "nozzle_temp_min": _safe_int(_safe_getattr_obj(tray, "nozzle_temp_min", 0)),
                        "nozzle_temp_max": _safe_int(_safe_getattr_obj(tray, "nozzle_temp_max", 0)),
                        "tray_id_name": _safe_str(_safe_getattr_obj(tray, "tray_id_name", "")),
                        "tray_sub_brands": _safe_str(_safe_getattr_obj(tray, "tray_sub_brands", "")),
                        "tray_weight": _safe_str(_safe_getattr_obj(tray, "tray_weight", "")),
                        "tray_diameter": _safe_str(_safe_getattr_obj(tray, "tray_diameter", "")),
                        "bed_temp": _safe_str(_safe_getattr_obj(tray, "bed_temp", "")),
                        "bed_temp_type": _safe_str(_safe_getattr_obj(tray, "bed_temp_type", "")),
                        "tray_uuid": _safe_str(_safe_getattr_obj(tray, "tray_uuid", "")),
                        "remaining": remaining,
                    })
                raw_data.append({
                    "ams_id": ams_id,
                    "humidity": ams.humidity,
                    "temperature": ams.temperature,
                    "trays": trays,
                })

            with self._lock:
                self.printer.ams_units = ams_units
            self._cached_ams_data = raw_data
        except Exception:
            pass

    def _get_raw_ams(self) -> list:
        try:
            dump = self._api.mqtt_client.dump()
            if not isinstance(dump, dict):
                return []
            print_data = dump.get("print")
            if not isinstance(print_data, dict):
                return []
            ams_data = print_data.get("ams")
            if not isinstance(ams_data, dict):
                return []
            result = ams_data.get("ams", [])
            return result if isinstance(result, list) else []
        except Exception:
            return []

    # ──────────────────── camera ────────────────────

    def _start_camera(self):
        try:
            self._api.camera_start()
        except Exception:
            pass

    def _stop_camera(self):
        try:
            self._api.camera_stop()
        except Exception:
            pass

    def get_camera_frame(self) -> bytes | None:
        try:
            if self._api.camera_client and self._api.camera_client.last_frame:
                return bytes(self._api.camera_client.last_frame)
        except Exception:
            pass
        return None

    def get_camera_url(self) -> str:
        """Return RTSP URL. bambulabs_api handles port mapping internally (322 for cloud).
        For direct LAN access, use printer.video_port (default 6000)."""
        return f"rtsp://{self.printer.ip_address}:{self.printer.video_port}/streaming/live/1"

    # ──────────────────── commands ────────────────────

    def pause_print(self):
        self._api.pause_print()

    def resume_print(self):
        self._api.resume_print()

    def stop_print(self):
        self._api.stop_print()

    def load_filament(self, ams_id: int = None, tray_id: int = None):
        if ams_id is not None and tray_id is not None:
            self._api.mqtt_client._PrinterMQTTClient__publish_command({
                "print": {
                    "command": "ams_change_filament",
                    "target": 255, "curr_temp": 215, "tar_temp": 215,
                    "ams_id": ams_id, "tray_id": tray_id,
                }
            })
        else:
            self._api.load_filament_spool()

    def unload_filament(self):
        self._api.unload_filament_spool()

    def set_ams_tray_color(self, ams_id: int, tray_id: int, color: str) -> bool:
        """Set the color of an AMS tray via MQTT command."""
        try:
            c = color.lstrip('#')
            if len(c) == 6:
                c = c + 'FF'
            color_hex = f"#{c.upper()}"

            self._api.mqtt_client._PrinterMQTTClient__publish_command({
                "print": {
                    "command": "ams_tray_color",
                    "ams_id": ams_id,
                    "tray_id": tray_id,
                    "color": color_hex,
                    "sequence_id": "1",
                }
            })

            # Update cached data
            for ams in self._cached_ams_data:
                if ams.get("ams_id") == ams_id:
                    for tray in ams.get("trays", []):
                        if tray.get("tray_id") == tray_id:
                            tray["color"] = color_hex
                    break

            tray_id_combined = int(f"{ams_id}{tray_id}")
            for unit in self.printer.ams_units:
                if unit.tray_id == tray_id_combined:
                    unit.color = color_hex
                    break

            logger.info(f"{self.printer.name}: set AMS {ams_id} tray {tray_id} color to {color_hex}")
            return True
        except Exception as e:
            logger.error(f"{self.printer.name}: set AMS color failed ({e})")
            return False

    def set_led(self, mode: str = "on"):
        if mode == "on":
            self._api.turn_light_on()
        else:
            self._api.turn_light_off()

    def set_nozzle_temp(self, temp: float):
        self._api.set_nozzle_temperature(int(temp))

    def set_bed_temp(self, temp: float):
        self._api.set_bed_temperature(int(temp))

    def send_gcode(self, gcode: str):
        self._api.mqtt_client.send_gcode(gcode)

    def home_axes(self):
        self._api.home_printer()

    def move_axis(self, axis: str, distance: float, speed: int = 3000):
        if axis.upper() == "Z":
            self._api.move_z_axis(distance)
        else:
            self.send_gcode(f"G91\nG1 {axis}{distance} F{speed}\nG90")

    def set_fan_speed(self, speed: int):
        self._api.set_part_fan_speed(int(speed))

    def set_aux_fan_speed(self, speed: int):
        self._api.set_aux_fan_speed(int(speed))

    def set_chamber_fan_speed(self, speed: int):
        self._api.set_chamber_fan_speed(int(speed))

    def set_print_speed(self, level: int):
        self._api.set_print_speed(int(level))

    # ──────────────────── ams data ────────────────────

    def get_ams_data(self) -> list[dict]:
        # Respect AMS cache TTL to avoid excessive queries
        now = time.time()
        if now - self._last_ams_query_time < self.AMS_CACHE_TTL and self._cached_ams_data:
            return self._cached_ams_data
        try:
            hub = self._api.ams_hub()
            if hub is None or not hub.ams_hub:
                return self._cached_ams_data
            result = []
            for ams_id, ams in hub.ams_hub.items():
                trays = []
                for tray_idx, tray in ams.filament_trays.items():
                    trays.append({
                        "tray_id": tray_idx,
                        "color": _normalize_color(_safe_getattr_obj(tray, "tray_color", "")),
                        "material": _safe_getattr_obj(tray, "tray_type", "") or "Unknown",
                        "nozzle_temp_min": _safe_int(_safe_getattr_obj(tray, "nozzle_temp_min", 0)),
                        "nozzle_temp_max": _safe_int(_safe_getattr_obj(tray, "nozzle_temp_max", 0)),
                        "tray_id_name": _safe_str(_safe_getattr_obj(tray, "tray_id_name", "")),
                        "tray_sub_brands": _safe_str(_safe_getattr_obj(tray, "tray_sub_brands", "")),
                        "tray_weight": _safe_str(_safe_getattr_obj(tray, "tray_weight", "")),
                        "tray_diameter": _safe_str(_safe_getattr_obj(tray, "tray_diameter", "")),
                        "bed_temp": _safe_str(_safe_getattr_obj(tray, "bed_temp", "")),
                        "bed_temp_type": _safe_str(_safe_getattr_obj(tray, "bed_temp_type", "")),
                        "tray_uuid": _safe_str(_safe_getattr_obj(tray, "tray_uuid", "")),
                    })
                result.append({
                    "ams_id": ams_id,
                    "humidity": _safe_float(ams.humidity),
                    "temperature": _safe_float(ams.temperature),
                    "trays": trays,
                })
            self._cached_ams_data = result
            return result
        except Exception:
            return self._cached_ams_data

    def load_cached_ams(self, data: list[dict]):
        self._cached_ams_data = data or []
        if data:
            ams_units = []
            for ams in data:
                for tray in ams.get("trays", []):
                    ams_units.append(AMSStatus(
                        tray_id=int(f"{ams['ams_id']}{tray['tray_id']}"),
                        color=tray.get("color", "#CCCCCC"),
                        material=_normalize_material(tray.get("material", "Unknown")),
                        temperature=_safe_float(ams.get("temperature", 0)),
                        humidity=_safe_float(ams.get("humidity", 0)),
                        remaining=_safe_int(tray.get("remaining", 100)),
                        tray_id_name=tray.get("tray_id_name", ""),
                        tray_sub_brands=tray.get("tray_sub_brands", ""),
                        tray_weight=tray.get("tray_weight", ""),
                        tray_diameter=tray.get("tray_diameter", ""),
                        nozzle_temp_min=_safe_int(tray.get("nozzle_temp_min", 0)),
                        nozzle_temp_max=_safe_int(tray.get("nozzle_temp_max", 0)),
                        bed_temp=tray.get("bed_temp", ""),
                        bed_temp_type=tray.get("bed_temp_type", ""),
                        tray_uuid=tray.get("tray_uuid", ""),
                    ))
            self.printer.ams_units = ams_units

    # ──────────────────── print file ────────────────────

    def start_print_file(self, filename: str, plate_number: int = 1,
                         use_ams: bool = True,
                         ams_mapping: list[int] = None,
                         flow_calibration: bool = True) -> bool:
        try:
            if ams_mapping is None or len(ams_mapping) == 0:
                ams_mapping = [0]

            if not self._api.mqtt_client_ready():
                logger.error(f"{self.printer.name}: MQTT not ready, cannot start print")
                return False

            is_gcode = (
                filename.lower().endswith(".gcode")
                and not filename.lower().endswith(".3mf")
            )

            if is_gcode:
                result = self._start_print_gcode(
                    filename, use_ams=use_ams,
                    ams_mapping=ams_mapping,
                    flow_calibration=flow_calibration,
                )
            else:
                result = self._api.start_print(
                    filename, plate_number,
                    use_ams=use_ams, ams_mapping=ams_mapping,
                    flow_calibration=flow_calibration,
                )

            logger.info(f"{self.printer.name}: start print {'OK' if result else 'FAIL'} "
                        f"file={filename} plate={plate_number}")
            return bool(result)
        except Exception as e:
            logger.error(f"{self.printer.name}: start print failed ({e})")
            return False

    def _start_print_gcode(self, filename: str, use_ams: bool = True,
                           ams_mapping: list[int] = None,
                           flow_calibration: bool = True) -> bool:
        if ams_mapping is None:
            ams_mapping = [0]
        payload = {
            "print": {
                "sequence_id": "20000",
                "command": "project_file",
                "param": filename,
                "url": f"ftp:///{filename}",
                "file": filename,
                "subtask_name": filename,
                "profile_id": "",
                "project_id": "",
                "use_ams": use_ams,
                "ams_mapping": list(ams_mapping),
                "bed_leveling": True,
                "flow_cali": flow_calibration,
                "vibration_cali": True,
                "bed_type": "textured_plate",
                "layer_inspect": False,
                "task_id": "",
                "use_ext_spool": bool(not use_ams),
                "calibration": False,
                "timelapse": False,
                "xcam_mqtt_protocol": "1",
                "xcam_mqtt_protocol_ver": "1",
                "version": 1,
            }
        }
        return self._api.mqtt_client._PrinterMQTTClient__publish_command(payload)

    # ──────────────────── files ────────────────────

    def upload_file(self, local_path: str, remote_name: str = None,
                    progress_callback: Callable = None) -> bool:
        try:
            from pathlib import Path
            remote_name = remote_name or Path(local_path).name
            ftp = self._api.ftp_client
            if hasattr(ftp, 'ftps'):
                ftp.ftps.timeout = 300
            with open(local_path, "rb") as f:
                self._api.upload_file(f, remote_name)
            if progress_callback:
                progress_callback(100)
            logger.info(f"{self.printer.name}: uploaded {remote_name}")
            return True
        except Exception as e:
            logger.error(f"{self.printer.name}: upload failed ({e})")
            return False

    def list_files(self) -> list[str]:
        try:
            ftp = self._api.ftp_client
            if not ftp:
                return []
            result = ftp.list_directory()
            lines = result[1] if isinstance(result, tuple) and len(result) == 2 else (
                result if isinstance(result, list) else []
            )
            return [
                line.split()[-1] for line in lines
                if isinstance(line, str) and line.split()[-1].endswith(
                    (".3mf", ".gcode", ".gcode.3mf")
                )
            ]
        except Exception:
            return []

    def delete_file(self, filename: str) -> bool:
        try:
            self._api.delete_file(filename)
            logger.info(f"{self.printer.name}: deleted {filename}")
            return True
        except Exception as e:
            logger.error(f"{self.printer.name}: delete failed ({e})")
            return False

    # ──────────────────── diagnostics ────────────────────

    def test_latency(self) -> dict:
        try:
            ip = self.printer.ip_address
            if not ip:
                return {"success": False, "message": "打印机无 IP 地址"}

            result = subprocess.run(
                ["ping", "-n", "1", "-w", "2000", ip],
                capture_output=True, text=True, timeout=3,
            )
            match = re.search(r"time[=<]\s*(\d+)\s*ms", result.stdout, re.IGNORECASE)
            latency = int(match.group(1)) if match else 0

            if result.returncode != 0:
                return {"success": False, "message": f"Ping 超时"}
            return {
                "success": True,
                "printer_response_ms": latency,
                "message": f"Ping 延迟: {latency}ms",
            }
        except subprocess.TimeoutExpired:
            return {"success": False, "message": "Ping 超时 (3s)"}
        except Exception as e:
            return {"success": False, "message": f"延迟测试失败: {e}"}

    def get_hms_error(self) -> dict:
        """Get HMS error codes from the printer's MQTT data, enriched with hms_codes.json."""
        hms_codes = []
        try:
            if self._api.mqtt_client_ready():
                hms_codes = _parse_hms_all(self._api.mqtt_client)
        except Exception:
            pass

        if not hms_codes:
            hms_codes = self._cached_hms or []

        self._cached_hms = hms_codes
        active = hms_codes[0] if hms_codes else None

        return {
            "printer_name": self.printer.name,
            "hms_code": active["code"] if active else 0,
            "hms_codes": hms_codes,
            "wiki_url": active["wiki_url"] if active else "",
            "wiki_home": "https://wiki.bambulab.com/zh/hms/home",
            "has_error": len(hms_codes) > 0,
        }


# ──────────────────── module-level helpers ────────────────────

def _safe_float(val) -> float:
    try:
        return round(float(val), 1)
    except (TypeError, ValueError):
        return 0.0


def _safe_int(val) -> int:
    try:
        return int(val)
    except (TypeError, ValueError):
        return 0


def _safe_str(val) -> str:
    try:
        return str(val) if val else ""
    except (TypeError, ValueError):
        return ""


def _safe_time(val) -> int:
    """Convert time value to int seconds. API returns seconds."""
    if val is None:
        return 0
    if isinstance(val, str) and val.lower() == "unknown":
        return 0
    try:
        return int(val)
    except (TypeError, ValueError):
        return 0


def _safe_getattr(obj, method_name: str, default=0):
    try:
        method = getattr(obj, method_name, None)
        if method is None:
            return default
        return _safe_int(method())
    except Exception:
        return default


def _safe_getattr_obj(obj, attr_name: str, default=""):
    """Safely get an attribute from an object, returning default if missing or None."""
    try:
        val = getattr(obj, attr_name, None)
        if val is None:
            return default
        return val
    except Exception:
        return default


def _normalize_color(color: str) -> str:
    if not color:
        return "#CCCCCC"
    if not color.startswith("#"):
        return f"#{color}"
    return color


def _normalize_material(material: str) -> str:
    if not material:
        return "Unknown"
    return material.split("_")[-1] if "_" in material else material


def _parse_hms(mqtt_client) -> dict | None:
    """Parse the first active HMS code from the MQTT data. Returns None if no HMS."""
    all_codes = _parse_hms_all(mqtt_client)
    return all_codes[0] if all_codes else None


def _parse_hms_all(mqtt_client) -> list[dict]:
    """Parse all active HMS codes from the MQTT data, enriched with descriptions from hms_codes.json."""
    try:
        dump = mqtt_client.dump()
        hms_list = dump.get("print", {}).get("hms", [])
        if not hms_list:
            return []
        result = []
        for h in hms_list:
            code = h.get("code", 0)
            if not code:
                continue
            code_int = int(code)
            code_str = _code_int_to_str(code_int)
            entry = _HMS_LOOKUP.get(code_str, {})
            result.append({
                "code": code_int,
                "code_str": code_str,
                "level": h.get("level", 0),
                "attr": h.get("attr", 0),
                "description": entry.get("description", ""),
                "printers": entry.get("printers", []),
                "wiki_url": entry.get("wiki_url", f"https://wiki.bambulab.com/zh/hms/{code}"),
            })
        return result
    except Exception:
        return []


def _code_int_to_str(code_int: int) -> str:
    """Convert MQTT integer HMS code (e.g. 216172782153728003) to dash-separated hex string (e.g. '0300-0100-0001-0003')."""
    hex_str = format(code_int, "016X")
    return f"{hex_str[0:4]}-{hex_str[4:8]}-{hex_str[8:12]}-{hex_str[12:16]}"


def _load_hms_lookup() -> dict[str, dict]:
    """Load hms_codes.json and build lookup dict keyed by code string without dashes."""
    json_path = os.path.join(os.path.dirname(__file__), "hms_codes.json")
    try:
        with open(json_path, encoding="utf-8") as f:
            data = json.load(f)
    except Exception:
        logger.warning("Failed to load hms_codes.json, HMS descriptions will be empty")
        return {}
    lookup = {}
    for entry in data:
        code = entry.get("hms_code", "")
        if not code:
            continue
        lookup[code] = {
            "description": entry.get("description", ""),
            "printers": entry.get("printers", []),
            "wiki_url": entry.get("wiki_url", ""),
        }
    return lookup


_HMS_LOOKUP = _load_hms_lookup()