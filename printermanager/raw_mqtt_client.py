"""
XplorePrint - Raw MQTT Client (paho-mqtt direct, no bambulabs_api)
FRC Team 11019 Xplore

Uses "raw dict filtering" to parse MQTT push data directly from the printer's
JSON reports. No dependency on bambulabs_api's model definitions.

LAN mode ports (default):
- MQTT:  port 8883 (TLS, username="bblp", password=access_code)
- FTPS:  port 990 / data ports 50000-50100 (FTP_TLS with PROT P)
- Video: port 6000 (RTSP TCP)

Topics:
- Subscribe: device/{serial}/report  (printer pushes JSON status)
- Publish:   device/{serial}/request  (send commands)

Optimizations:
- Event-driven: _on_message processes data immediately, no fixed polling
- Camera: ffmpeg frame capture from RTSP stream
- FTPS: connection caching with auto-reconnect
"""

import ftplib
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
from pathlib import Path
from typing import Optional, Callable

import paho.mqtt.client as mqtt

from .models import Printer, PrinterStatus, AMSStatus
from .bambu_client import (
    _safe_float, _safe_int, _safe_str, _safe_time,
    _normalize_color, _normalize_material,
    _parse_hms, _parse_hms_all, _HMS_LOOKUP, _code_int_to_str,
)

logger = logging.getLogger(__name__)


# ==================== Camera Capture (ffmpeg) ====================

class _CameraCapture:
    """Captures frames from an RTSP stream using ffmpeg subprocess.

    Runs a background thread that periodically grabs a single JPEG frame
    from the RTSP stream. Thread-safe access via get_frame().
    """

    def __init__(self, rtsp_url: str, interval: float = 5.0):
        self._rtsp_url = rtsp_url
        self._interval = interval
        self._frame: Optional[bytes] = None
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._ffmpeg_available = self._check_ffmpeg()

    @staticmethod
    def _check_ffmpeg() -> bool:
        """Check if ffmpeg is available on the system."""
        try:
            result = subprocess.run(
                ["ffmpeg", "-version"],
                capture_output=True, timeout=5,
            )
            return result.returncode == 0
        except (FileNotFoundError, subprocess.TimeoutExpired, OSError):
            return False

    def start(self):
        if not self._ffmpeg_available:
            logger.warning("ffmpeg not found, camera frame capture disabled")
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()
        logger.info(f"Camera capture started: {self._rtsp_url}")

    def stop(self):
        self._stop.set()
        if self._thread and self._thread.is_alive():
            self._thread.join(timeout=3)
        self._thread = None
        with self._lock:
            self._frame = None

    def _run(self):
        while not self._stop.is_set():
            try:
                frame = self._grab_frame()
                if frame:
                    with self._lock:
                        self._frame = frame
            except Exception as e:
                logger.debug(f"Camera capture error: {e}")
            self._stop.wait(self._interval)

    def _grab_frame(self) -> Optional[bytes]:
        """Grab a single JPEG frame from the RTSP stream using ffmpeg."""
        try:
            result = subprocess.run(
                [
                    "ffmpeg",
                    "-rtsp_transport", "tcp",
                    "-i", self._rtsp_url,
                    "-frames:v", "1",
                    "-f", "image2pipe",
                    "-vcodec", "mjpeg",
                    "-loglevel", "quiet",
                    "pipe:1",
                ],
                capture_output=True,
                timeout=10,
            )
            if result.returncode == 0 and result.stdout:
                return result.stdout
        except subprocess.TimeoutExpired:
            pass
        except Exception as e:
            logger.debug(f"ffmpeg grab failed: {e}")
        return None

    def get_frame(self) -> Optional[bytes]:
        with self._lock:
            return self._frame

    @property
    def is_running(self) -> bool:
        return self._thread is not None and self._thread.is_alive()


# ==================== RawMqttClient ====================

class RawMqttClient:
    """Direct paho-mqtt client for Bambu Lab printers.

    Implements the same public interface as BambuClient so PrinterManager
    can use either interchangeably.

    Optimizations:
    - Event-driven: MQTT push triggers immediate state update
    - Camera: ffmpeg frame capture from RTSP (LAN port 6000)
    - FTPS: connection caching with auto-reconnect
    """

    POLL_BUSY = 1.0
    POLL_IDLE = 3.0
    RECONNECT_BASE = 1.0
    RECONNECT_MAX = 60.0
    CONNECT_TIMEOUT = 15.0
    MAX_CONSECUTIVE_ERRORS = 5
    HEARTBEAT_TIMEOUT = 30.0  # seconds without data → check connection

    STATE_MAP = {
        "IDLE": PrinterStatus.IDLE,
        "PREPARE": PrinterStatus.PRINTING,
        "RUNNING": PrinterStatus.PRINTING,
        "PAUSE": PrinterStatus.PAUSED,
        "FINISH": PrinterStatus.FINISHING,
        "FAILED": PrinterStatus.ERROR,
    }

    def __init__(self, printer: Printer):
        self.printer = printer
        self._lock = threading.Lock()
        self._connected = False
        self._callbacks: list[Callable] = []
        self._thread: Optional[threading.Thread] = None
        self._stop = threading.Event()
        self._error_count = 0
        self._reconnect_delay = self.RECONNECT_BASE
        self._cached_ams_data: list[dict] = []
        self._cached_hms: list[dict] = []

        # MQTT data store — latest report payload
        self._data: dict = {}
        self._mqtt: Optional[mqtt.Client] = None

        # Event-driven: signal when new data arrives
        self._data_event = threading.Event()
        self._last_data_time: float = 0.0

        # Camera capture
        self._camera: Optional[_CameraCapture] = None

        # FTPS connection cache
        self._ftps: Optional[ftplib.FTP_TLS] = None
        self._ftps_lock = threading.Lock()
        self._ftps_last_use: float = 0.0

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
        if self._mqtt:
            try:
                self._mqtt.disconnect()
            except Exception:
                pass
        self._stop_camera()
        self._close_ftps()
        self.printer.status = PrinterStatus.OFFLINE

    @property
    def is_connected(self) -> bool:
        return self._connected

    # ──────────────────── main run loop (event-driven) ────────────────────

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

                # Wait for new MQTT data (event-driven) with heartbeat timeout
                got_data = self._data_event.wait(timeout=self.HEARTBEAT_TIMEOUT)
                if got_data:
                    self._data_event.clear()
                    self._update_state()
                    self._error_count = 0
                else:
                    # Heartbeat timeout: no data for HEARTBEAT_TIMEOUT seconds
                    if self._last_data_time > 0:
                        elapsed = time.time() - self._last_data_time
                        if elapsed > self.HEARTBEAT_TIMEOUT:
                            logger.debug(
                                f"{self.printer.name}: heartbeat timeout "
                                f"({elapsed:.0f}s since last data)"
                            )
                            # Still update state from cached data
                            self._update_state()

            except Exception as e:
                self._handle_error(e)

    def _do_connect(self):
        try:
            if not self._pre_check():
                return

            logger.info(f"Connecting (raw) to {self.printer.name} ({self.printer.ip_address})...")

            # Create MQTT client
            self._mqtt = mqtt.Client(
                client_id=f"xploreprint_{self.printer.serial_number}",
                protocol=mqtt.MQTTv311,
            )
            self._mqtt.username_pw_set("bblp", password=self.printer.access_code)
            self._mqtt.tls_set(
                cert_reqs=ssl.CERT_NONE,
                tls_version=ssl.PROTOCOL_TLS_CLIENT,
            )
            self._mqtt.on_message = self._on_message
            self._mqtt.on_connect = self._on_connect
            self._mqtt.on_disconnect = self._on_disconnect

            self._mqtt.connect(self.printer.ip_address, self.printer.mqtt_port, 60)
            self._mqtt.loop_start()

            # Wait for data to arrive
            deadline = time.time() + self.CONNECT_TIMEOUT
            while not self._data and time.time() < deadline:
                if self._stop.is_set():
                    return
                time.sleep(0.3)

            if not self._data:
                logger.warning(f"{self.printer.name}: no MQTT data received within timeout")
                try:
                    self._mqtt.disconnect()
                except Exception:
                    pass
                return

            with self._lock:
                self._connected = True

            self.printer.status = PrinterStatus.ONLINE
            self._start_camera()
            logger.info(
                f"{self.printer.name}: raw MQTT connected "
                f"(model={self.printer.model.value}, serial={self.printer.serial_number})"
            )

        except ssl.SSLError as e:
            logger.warning(f"{self.printer.name}: SSL handshake failed ({e}). Will retry...")
            self._connected = False
        except (socket.timeout, TimeoutError, ConnectionError) as e:
            logger.warning(f"{self.printer.name}: raw connect failed - {e}")
            self._connected = False
        except Exception as e:
            logger.warning(f"{self.printer.name}: raw connect failed ({e})")
            self._connected = False

    def _pre_check(self) -> bool:
        """Quick TCP check on MQTT port."""
        ip = self.printer.ip_address
        port = self.printer.mqtt_port
        try:
            sock = socket.create_connection((ip, port), timeout=3.0)
            sock.close()
            return True
        except (socket.timeout, TimeoutError, ConnectionRefusedError, OSError) as e:
            logger.debug(f"{self.printer.name}: pre-check failed ({ip}:{port} - {e})")
            return False

    def _on_connect(self, client, userdata, flags, rc):
        if rc == 0:
            topic = f"device/{self.printer.serial_number}/report"
            client.subscribe(topic)
            logger.debug(f"{self.printer.name}: subscribed to {topic}")
        else:
            logger.warning(f"{self.printer.name}: MQTT connect rc={rc}")

    def _on_disconnect(self, client, userdata, rc):
        if rc != 0:
            logger.warning(f"{self.printer.name}: MQTT unexpected disconnect (rc={rc})")
            with self._lock:
                self._connected = False

    def _on_message(self, client, userdata, msg):
        """Process incoming MQTT messages immediately (event-driven)."""
        try:
            payload = json.loads(msg.payload)
            if not isinstance(payload, dict):
                return
            # Merge top-level keys; "print" key is the main data source
            for key in ("print", "info", "upgrade", "system"):
                if key in payload:
                    if key not in self._data:
                        self._data[key] = {}
                    if isinstance(payload[key], dict):
                        self._data[key].update(payload[key])
            self._last_data_time = time.time()
            # Signal the run loop to process the new data
            self._data_event.set()
        except (json.JSONDecodeError, UnicodeDecodeError):
            pass

    def _handle_error(self, e: Exception):
        self._error_count += 1
        if self._error_count == 1:
            logger.warning(f"{self.printer.name}: raw poll error ({e})")

        if self._error_count >= self.MAX_CONSECUTIVE_ERRORS:
            logger.error(
                f"{self.printer.name}: {self._error_count} consecutive errors, "
                f"disconnecting (reconnect in {self._reconnect_delay:.0f}s)"
            )
            with self._lock:
                self._connected = False
            self.printer.status = PrinterStatus.OFFLINE
            if self._mqtt:
                try:
                    self._mqtt.disconnect()
                except Exception:
                    pass
            self._reconnect_delay = min(self._reconnect_delay * 2, self.RECONNECT_MAX)

    def _is_busy(self) -> bool:
        return self.printer.status in (
            PrinterStatus.PRINTING, PrinterStatus.PAUSED, PrinterStatus.FINISHING,
        )

    # ──────────────────── state update ────────────────────

    def _update_state(self):
        if not self._data:
            return

        try:
            pd = self._data.get("print", {})
            if not isinstance(pd, dict):
                return

            with self._lock:
                # Status
                gcode_state = pd.get("gcode_state", "")
                self.printer.status = self.STATE_MAP.get(gcode_state, PrinterStatus.IDLE)

                # HMS errors
                if gcode_state == "FAILED":
                    hms_list = pd.get("hms", [])
                    if hms_list and isinstance(hms_list, list) and len(hms_list) > 0:
                        code = hms_list[0].get("code", 0)
                        self.printer.error_message = f"HMS {code}"
                    else:
                        self.printer.error_message = "Print failed"
                else:
                    self.printer.error_message = ""

                hms = self._parse_hms_from_data()
                if hms:
                    self.printer.hms_code = hms["code"]
                    if hms.get("description"):
                        self.printer.error_message = self.printer.error_message or hms["description"]
                else:
                    self.printer.hms_code = 0

                # Temperatures
                self.printer.nozzle_temp = _safe_float(pd.get("nozzle_temper"))
                self.printer.target_nozzle_temp = _safe_float(pd.get("nozzle_target_temper"))
                self.printer.bed_temp = _safe_float(pd.get("bed_temper"))
                self.printer.target_bed_temp = _safe_float(pd.get("bed_target_temper"))
                self.printer.chamber_temp = _safe_float(pd.get("chamber_temper"))

                # Progress
                self.printer.print_progress = _safe_float(pd.get("mc_percent"))
                self.printer.print_time_remaining = _safe_int(pd.get("mc_remaining_time")) * 60

                # File / layers
                self.printer.current_file = _safe_str(
                    pd.get("subtask_name") or pd.get("print_type") or ""
                )
                self.printer.layer_num = _safe_int(pd.get("layer_num"))
                self.printer.total_layers = _safe_int(pd.get("total_layer_num"))

                # Speed / fan
                self.printer.speed_level = _safe_int(pd.get("spd_lvl"))
                self.printer.fan_speed = _safe_int(pd.get("cooling_fan_speed"))
                self.printer.wifi_signal = _safe_int(pd.get("wifi_signal"))

                self.printer.last_updated = datetime.now()

            self._update_ams()

            for cb in self._callbacks:
                cb(self.printer)

        except Exception as e:
            if self._error_count == 0:
                logger.warning(
                    f"{self.printer.name}: raw poll error ({e})\n{traceback.format_exc()}"
                )

    def _update_ams(self):
        """Parse AMS data from raw MQTT dict."""
        try:
            pd = self._data.get("print", {})
            if not isinstance(pd, dict):
                return
            ams_data = pd.get("ams")
            if not isinstance(ams_data, dict):
                return
            ams_list = ams_data.get("ams", [])
            if not isinstance(ams_list, list):
                return

            ams_units = []
            raw_data = []

            for ams_entry in ams_list:
                ams_id = _safe_int(ams_entry.get("id", 0))
                humidity = _safe_float(ams_entry.get("humidity", 0))
                temperature = _safe_float(ams_entry.get("temp", 0))
                trays_raw = ams_entry.get("tray", [])
                if not isinstance(trays_raw, list):
                    trays_raw = []

                trays = []
                for tray_idx, tray in enumerate(trays_raw):
                    color = _normalize_color(tray.get("color", ""))
                    material = _normalize_material(tray.get("tray_type", ""))
                    remaining = _safe_int(tray.get("remain", 100))

                    ams_units.append(AMSStatus(
                        tray_id=int(f"{ams_id}{tray_idx}"),
                        color=color,
                        material=material,
                        temperature=temperature,
                        humidity=humidity,
                        remaining=remaining,
                    ))
                    trays.append({
                        "tray_id": tray_idx,
                        "color": color,
                        "material": material or "Unknown",
                        "remaining": remaining,
                    })

                raw_data.append({
                    "ams_id": ams_id,
                    "humidity": humidity,
                    "temperature": temperature,
                    "trays": trays,
                })

            with self._lock:
                self.printer.ams_units = ams_units
            self._cached_ams_data = raw_data
        except Exception:
            pass

    def _parse_hms_from_data(self) -> dict | None:
        """Parse first active HMS from cached data."""
        try:
            pd = self._data.get("print", {})
            if not isinstance(pd, dict):
                return None
            hms_list = pd.get("hms", [])
            if not hms_list or not isinstance(hms_list, list):
                return None
            for h in hms_list:
                code = h.get("code", 0)
                if not code:
                    continue
                code_int = int(code)
                code_str = _code_int_to_str(code_int)
                entry = _HMS_LOOKUP.get(code_str, {})
                return {
                    "code": code_int,
                    "code_str": code_str,
                    "level": h.get("level", 0),
                    "attr": h.get("attr", 0),
                    "description": entry.get("description", ""),
                    "wiki_url": entry.get("wiki_url", f"https://wiki.bambulab.com/zh/hms/{code}"),
                }
        except Exception:
            pass
        return None

    # ──────────────────── command publishing ────────────────────

    def _publish_command(self, payload: dict):
        """Publish a JSON command to the printer's request topic."""
        if not self._mqtt:
            raise ConnectionError("MQTT not connected")
        topic = f"device/{self.printer.serial_number}/request"
        self._mqtt.publish(topic, json.dumps(payload))

    # ──────────────────── commands ────────────────────

    def pause_print(self):
        self._publish_command({"print": {"command": "pause"}})

    def resume_print(self):
        self._publish_command({"print": {"command": "resume"}})

    def stop_print(self):
        self._publish_command({"print": {"command": "stop"}})

    def send_gcode(self, gcode: str):
        self._publish_command({
            "print": {"command": "gcode_line", "param": gcode, "sequence_id": "1"}
        })

    def home_axes(self):
        self.send_gcode("G28\nG90")

    def move_axis(self, axis: str, distance: float, speed: int = 3000):
        if axis.upper() == "Z":
            self.send_gcode(f"G91\nG1 Z{distance} F{speed}\nG90")
        else:
            self.send_gcode(f"G91\nG1 {axis}{distance} F{speed}\nG90")

    def set_nozzle_temp(self, temp: float):
        self.send_gcode(f"M104 S{int(temp)}")

    def set_bed_temp(self, temp: float):
        self.send_gcode(f"M140 S{int(temp)}")

    def set_fan_speed(self, speed: int):
        self.send_gcode(f"M106 P1 S{int(speed)}")

    def set_aux_fan_speed(self, speed: int):
        self.send_gcode(f"M106 P2 S{int(speed)}")

    def set_chamber_fan_speed(self, speed: int):
        self.send_gcode(f"M106 P3 S{int(speed)}")

    def set_print_speed(self, level: int):
        self._publish_command({
            "print": {"command": "print_speed", "param": int(level), "sequence_id": "1"}
        })

    def set_led(self, mode: str = "on"):
        led_mode = "on" if mode == "on" else "off"
        self._publish_command({
            "system": {
                "command": "ledctrl",
                "led_node": "chamber_light",
                "led_mode": led_mode,
            }
        })

    def load_filament(self, ams_id: int = None, tray_id: int = None):
        if ams_id is not None and tray_id is not None:
            self._publish_command({
                "print": {
                    "command": "ams_change_filament",
                    "target": 255, "curr_temp": 215, "tar_temp": 215,
                    "ams_id": ams_id, "tray_id": tray_id,
                    "sequence_id": "1",
                }
            })
        else:
            self._publish_command({
                "print": {"command": "ams_change_filament", "sequence_id": "1"}
            })

    def unload_filament(self):
        self._publish_command({
            "print": {"command": "ams_unload_filament", "sequence_id": "1"}
        })

    def set_ams_tray_color(self, ams_id: int, tray_id: int, color: str) -> bool:
        """Set the color of an AMS tray via MQTT command.

        Args:
            ams_id: AMS unit ID (0, 1, 2, ...)
            tray_id: Tray index within the AMS unit (0-3)
            color: Hex color string like '#FF0000FF' or '#FF0000'
        """
        try:
            # Normalize color: ensure 8-char hex with alpha
            c = color.lstrip('#')
            if len(c) == 6:
                c = c + 'FF'
            color_hex = f"#{c.upper()}"

            self._publish_command({
                "print": {
                    "command": "ams_tray_color",
                    "ams_id": ams_id,
                    "tray_id": tray_id,
                    "color": color_hex,
                    "sequence_id": "1",
                }
            })

            # Update cached data immediately
            for ams in self._cached_ams_data:
                if ams.get("ams_id") == ams_id:
                    for tray in ams.get("trays", []):
                        if tray.get("tray_id") == tray_id:
                            tray["color"] = color_hex
                    break

            # Update printer model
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

    # ──────────────────── camera ────────────────────

    def _start_camera(self):
        """Start ffmpeg-based frame capture from RTSP stream."""
        self._stop_camera()
        rtsp_url = self.get_camera_url()
        self._camera = _CameraCapture(rtsp_url, interval=5.0)
        self._camera.start()

    def _stop_camera(self):
        if self._camera:
            self._camera.stop()
            self._camera = None

    def get_camera_url(self) -> str:
        """Return RTSP URL using configured video port (LAN default: 6000)."""
        return f"rtsp://{self.printer.ip_address}:{self.printer.video_port}/streaming/live/1"

    def get_camera_frame(self) -> bytes | None:
        """Return the latest captured camera frame (JPEG bytes), or None."""
        if self._camera:
            return self._camera.get_frame()
        return None

    # ──────────────────── print file ────────────────────

    def start_print_file(self, filename: str, plate_number: int = 1,
                         use_ams: bool = True,
                         ams_mapping: list[int] = None,
                         flow_calibration: bool = True) -> bool:
        try:
            if ams_mapping is None or len(ams_mapping) == 0:
                ams_mapping = [0]

            # .3mf files are ZIP archives; `param` must point to the internal
            # plate gcode path (e.g. "Metadata/plate_1.gcode"), NOT the filename.
            # Plain .gcode files use the filename directly as `param`.
            is_3mf = filename.lower().endswith(".3mf")
            if is_3mf:
                param = f"Metadata/plate_{int(plate_number)}.gcode"
            else:
                param = filename

            payload = {
                "print": {
                    "sequence_id": "10000000",
                    "command": "project_file",
                    "param": param,
                    "file": filename,
                    "bed_leveling": True,
                    "bed_type": "textured_plate",
                    "flow_cali": flow_calibration,
                    "vibration_cali": True,
                    "url": f"ftp:///{filename}",
                    "layer_inspect": False,
                    "use_ams": use_ams,
                    "ams_mapping": list(ams_mapping),
                }
            }
            self._publish_command(payload)
            logger.info(f"{self.printer.name}: raw start print OK file={filename} param={param}")
            return True
        except Exception as e:
            logger.error(f"{self.printer.name}: raw start print failed ({e})")
            return False

    # ──────────────────── FTPS file transfer (with connection caching) ────────────────────

    def _get_ftps(self) -> ftplib.FTP_TLS:
        """Get or create a cached FTPS connection. Auto-reconnects if stale."""
        with self._ftps_lock:
            # Check if cached connection is still alive
            if self._ftps is not None:
                try:
                    self._ftps.voidcmd("NOOP")
                    self._ftps_last_use = time.time()
                    return self._ftps
                except Exception:
                    # Connection is dead, close and recreate
                    self._close_ftps_unlocked()

            # Create new connection
            ftps = ftplib.FTP_TLS()
            ftps.connect(self.printer.ip_address, self.printer.ftp_port, timeout=30)
            ftps.login("bblp", self.printer.access_code)
            ftps.prot_p()  # Switch to encrypted data channel
            self._ftps = ftps
            self._ftps_last_use = time.time()
            return ftps

    def _close_ftps(self):
        with self._ftps_lock:
            self._close_ftps_unlocked()

    def _close_ftps_unlocked(self):
        if self._ftps:
            try:
                self._ftps.quit()
            except Exception:
                pass
            self._ftps = None

    def _with_ftps_retry(self, operation: Callable[[ftplib.FTP_TLS], any]) -> any:
        """Execute an FTPS operation with automatic retry on connection failure."""
        try:
            ftps = self._get_ftps()
            return operation(ftps)
        except Exception:
            # Connection failed, close and retry once
            self._close_ftps()
            ftps = self._get_ftps()
            return operation(ftps)

    def upload_file(self, local_path: str, remote_name: str = None,
                    progress_callback: Callable = None) -> bool:
        try:
            remote_name = remote_name or Path(local_path).name

            def _do_upload(ftps: ftplib.FTP_TLS) -> bool:
                try:
                    ftps.cwd("sd:")
                except ftplib.error_perm:
                    pass

                file_size = os.path.getsize(local_path)
                sent_bytes = [0]

                def _progress_callback(data):
                    sent_bytes[0] += len(data)
                    if progress_callback and file_size > 0:
                        pct = int(sent_bytes[0] / file_size * 100)
                        progress_callback(min(pct, 100))

                with open(local_path, "rb") as f:
                    ftps.storbinary(f"STOR {remote_name}", f, callback=_progress_callback)

                if progress_callback:
                    progress_callback(100)
                return True

            self._with_ftps_retry(_do_upload)
            logger.info(f"{self.printer.name}: raw uploaded {remote_name}")
            return True
        except Exception as e:
            logger.error(f"{self.printer.name}: raw upload failed ({e})")
            return False

    def list_files(self) -> list[str]:
        try:
            def _do_list(ftps: ftplib.FTP_TLS) -> list[str]:
                try:
                    ftps.cwd("sd:")
                except ftplib.error_perm:
                    pass
                lines = ftps.nlst()
                return [
                    line for line in lines
                    if isinstance(line, str) and line.lower().endswith(
                        (".3mf", ".gcode", ".gcode.3mf")
                    )
                ]

            return self._with_ftps_retry(_do_list)
        except Exception:
            return []

    def delete_file(self, filename: str) -> bool:
        try:
            def _do_delete(ftps: ftplib.FTP_TLS) -> bool:
                try:
                    ftps.cwd("sd:")
                except ftplib.error_perm:
                    pass
                ftps.delete(filename)
                return True

            self._with_ftps_retry(_do_delete)
            logger.info(f"{self.printer.name}: raw deleted {filename}")
            return True
        except Exception as e:
            logger.error(f"{self.printer.name}: raw delete failed ({e})")
            return False

    # ──────────────────── AMS data ────────────────────

    def get_ams_data(self) -> list[dict]:
        return self._cached_ams_data or []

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
                        temperature=ams.get("temperature", 0),
                        remaining=100,
                    ))
            self.printer.ams_units = ams_units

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
        hms = self._parse_hms_from_data()
        hms_codes = []
        if hms:
            hms_codes = [hms]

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
