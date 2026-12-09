"""
XplorePrint - Printer Manager
FRC Team 11019 Xplore

Manages multiple Bambu Lab 3D printers, handling connections,
status updates, print job tracking, queue, history, and filament inventory.
"""

import json
import os
import csv
import io
import logging
import threading
import time
import uuid
from collections import deque
from datetime import datetime
from typing import Optional

from .models import (
    Printer, PrinterStatus, PrinterModel, PrintJob,
    QueueItem, QueueStatus, PrintHistory, FilamentStock, TemperatureRecord,
    Robot, RobotSubsystem, PartTemplate, PartStatus, Competition
)
from .bambu_client import BambuClient

logger = logging.getLogger(__name__)

CONFIG_PATH = os.path.join(os.path.dirname(os.path.dirname(__file__)), "config.json")
DATA_DIR = os.path.join(os.path.dirname(os.path.dirname(__file__)), "data")
MAX_TEMP_HISTORY = 200


# Command dispatch table for send_command
_COMMANDS = {
    "pause":           lambda c, **kw: c.pause_print(),
    "resume":          lambda c, **kw: c.resume_print(),
    "stop":            lambda c, **kw: c.stop_print(),
    "led_on":          lambda c, **kw: c.set_led("on"),
    "led_off":         lambda c, **kw: c.set_led("off"),
    "home":            lambda c, **kw: c.home_axes(),
    "set_nozzle_temp": lambda c, **kw: c.set_nozzle_temp(kw.get("temp", 200)),
    "set_bed_temp":    lambda c, **kw: c.set_bed_temp(kw.get("temp", 60)),
    "set_fan":         lambda c, **kw: c.set_fan_speed(kw.get("speed", 128)),
    "set_speed":       lambda c, **kw: c.set_print_speed(kw.get("level", 2)),
    "move_x":          lambda c, **kw: c.move_axis("X", kw.get("distance", 10)),
    "move_y":          lambda c, **kw: c.move_axis("Y", kw.get("distance", 10)),
    "move_z":          lambda c, **kw: c.move_axis("Z", kw.get("distance", 10)),
    "set_aux_fan":     lambda c, **kw: c.set_aux_fan_speed(kw.get("speed", 128)),
    "set_chamber_fan": lambda c, **kw: c.set_chamber_fan_speed(kw.get("speed", 128)),
    "send_gcode":      lambda c, **kw: c.send_gcode(kw.get("gcode", "")),
    "load_filament":   lambda c, **kw: c.load_filament(ams_id=kw.get("ams_id"), tray_id=kw.get("tray_id")),
    "unload_filament": lambda c, **kw: c.unload_filament(),
}


class PrinterManager:
    """Central manager for all 3D printers."""

    def __init__(self):
        self._printers: dict[str, Printer] = {}
        self._clients: dict[str, BambuClient] = {}
        self._jobs: list[PrintJob] = []
        self._queue: list[QueueItem] = []
        self._history: list[PrintHistory] = []
        self._filaments: list[FilamentStock] = []
        self._transactions: list = []
        self._temp_history: dict[str, deque[TemperatureRecord]] = {}
        self._robots: list[Robot] = []
        self._competitions: list[Competition] = []
        self._lock = threading.Lock()
        self._callbacks: list = []
        self._prev_status: dict[str, PrinterStatus] = {}
        self._ams_cache: dict[str, list[dict]] = {}
        self._ams_cache_file = os.path.join(DATA_DIR, "ams_cache.json")
        self._last_ams_save: dict[str, float] = {}
        self._ams_print_start_state: dict[str, dict[int, float]] = {}
        self._load_ams_cache()

        os.makedirs(DATA_DIR, exist_ok=True)
        self._load_config()
        self._load_history()
        self._load_queue()
        self._load_filaments()
        self._load_transactions()
        self._load_robots()
        self._load_competitions()
        self._init_frc_parts_library()

    @staticmethod
    def _parse_model(model_str: str) -> PrinterModel:
        try:
            return PrinterModel(model_str)
        except ValueError:
            return PrinterModel.UNKNOWN

    def _load_config(self):
        if os.path.exists(CONFIG_PATH):
            try:
                with open(CONFIG_PATH, "r", encoding="utf-8") as f:
                    config = json.load(f)
                for pdata in config.get("printers", []):
                    printer = Printer(
                        id=pdata["id"],
                        name=pdata["name"],
                        model=self._parse_model(pdata.get("model", "Unknown")),
                        ip_address=pdata.get("ip_address", ""),
                        access_code=pdata.get("access_code", ""),
                        serial_number=pdata.get("serial_number", ""),
                        force_raw_mode=pdata.get("force_raw_mode", False),
                        mqtt_port=pdata.get("mqtt_port", 8883),
                        ftp_port=pdata.get("ftp_port", 990),
                        video_port=pdata.get("video_port", 6000),
                    )
                    self._printers[printer.id] = printer
                    self._temp_history[printer.id] = deque(maxlen=MAX_TEMP_HISTORY)
                    self._prev_status[printer.id] = PrinterStatus.OFFLINE
                logger.info(f"Loaded {len(self._printers)} printers from config")
            except Exception as e:
                logger.error(f"Failed to load config: {e}")

    def _save_config(self):
        config = {}
        if os.path.exists(CONFIG_PATH):
            try:
                with open(CONFIG_PATH, "r", encoding="utf-8") as f:
                    config = json.load(f)
            except Exception:
                config = {}
        config["printers"] = [
            {
                "id": p.id,
                "name": p.name,
                "model": p.model.value,
                "ip_address": p.ip_address,
                "access_code": p.access_code,
                "serial_number": p.serial_number,
                "force_raw_mode": p.force_raw_mode,
                "mqtt_port": p.mqtt_port,
                "ftp_port": p.ftp_port,
                "video_port": p.video_port,
            }
            for p in self._printers.values()
        ]
        with open(CONFIG_PATH, "w", encoding="utf-8") as f:
            json.dump(config, f, indent=2, ensure_ascii=False)

    @staticmethod
    def _parse_datetime(val):
        if isinstance(val, datetime):
            return val
        if isinstance(val, (int, float)):
            return datetime.fromtimestamp(val)
        try:
            return datetime.fromisoformat(str(val))
        except (ValueError, TypeError):
            try:
                return datetime.fromtimestamp(float(val))
            except (ValueError, TypeError):
                return datetime.now()

    @staticmethod
    def _fmt_datetime(val):
        if isinstance(val, datetime):
            return val.isoformat()
        return str(val)

    def _load_history(self):
        path = os.path.join(DATA_DIR, "history.json")
        if os.path.exists(path):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    data = json.load(f)
                for item in data:
                    self._history.append(PrintHistory(
                        id=item["id"],
                        printer_name=item["printer_name"],
                        printer_model=item["printer_model"],
                        file_name=item["file_name"],
                        material=item.get("material", "Unknown"),
                        started_at=self._parse_datetime(item["started_at"]),
                        completed_at=self._parse_datetime(item["completed_at"]),
                        duration=item.get("duration", 0),
                        success=item.get("success", True),
                        layer_count=item.get("layer_count", 0),
                        material_used_grams=item.get("material_used_grams", 0),
                        failure_reason=item.get("failure_reason", ""),
                    ))
            except Exception as e:
                logger.error(f"Failed to load history: {e}")

    def _save_history(self):
        path = os.path.join(DATA_DIR, "history.json")
        data = []
        for h in self._history:
            data.append({
                "id": h.id,
                "printer_name": h.printer_name,
                "printer_model": h.printer_model,
                "file_name": h.file_name,
                "material": h.material,
                "started_at": self._fmt_datetime(h.started_at),
                "completed_at": self._fmt_datetime(h.completed_at),
                "duration": h.duration,
                "success": h.success,
                "layer_count": h.layer_count,
                "material_used_grams": h.material_used_grams,
                "failure_reason": h.failure_reason,
            })
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2, ensure_ascii=False)

    def _load_queue(self):
        path = os.path.join(DATA_DIR, "queue.json")
        if os.path.exists(path):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    data = json.load(f)
                for item in data:
                    self._queue.append(QueueItem(
                        id=item["id"],
                        printer_id=item["printer_id"],
                        file_name=item["file_name"],
                        material=item.get("material", "PLA"),
                        color=item.get("color", "#3B82F6"),
                        estimated_time=item.get("estimated_time", 0),
                        priority=item.get("priority", 0),
                        status=QueueStatus(item.get("status", "waiting")),
                        created_at=datetime.fromisoformat(item["created_at"]),
                        notes=item.get("notes", ""),
                        robot_id=item.get("robot_id", ""),
                        subsystem=item.get("subsystem", ""),
                        assigned_to=item.get("assigned_to", ""),
                        part_status=item.get("part_status", "needed"),
                    ))
            except Exception as e:
                logger.error(f"Failed to load queue: {e}")

    def _save_queue(self):
        path = os.path.join(DATA_DIR, "queue.json")
        data = []
        for q in self._queue:
            data.append({
                "id": q.id,
                "printer_id": q.printer_id,
                "file_name": q.file_name,
                "material": q.material,
                "color": q.color,
                "estimated_time": q.estimated_time,
                "priority": q.priority,
                "status": q.status.value,
                "created_at": q.created_at.isoformat(),
                "notes": q.notes,
                "robot_id": getattr(q, 'robot_id', ''),
                "subsystem": getattr(q, 'subsystem', ''),
                "assigned_to": getattr(q, 'assigned_to', ''),
                "part_status": getattr(q, 'part_status', 'needed'),
            })
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2, ensure_ascii=False)

    def _load_filaments(self):
        path = os.path.join(DATA_DIR, "filaments.json")
        if os.path.exists(path):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    data = json.load(f)
                for item in data:
                    self._filaments.append(FilamentStock(
                        id=item["id"],
                        material=item.get("material", "PLA"),
                        brand=item.get("brand", ""),
                        color=item.get("color", "#3B82F6"),
                        color_name=item.get("color_name", ""),
                        total_weight=item.get("total_weight", 1000),
                        remaining_weight=item.get("remaining_weight", 1000),
                        price=item.get("price", 0),
                        spool_weight=item.get("spool_weight", 0),
                        purchase_date=item.get("purchase_date", ""),
                        notes=item.get("notes", ""),
                        low_stock_threshold=item.get("low_stock_threshold", 200),
                        batch_number=item.get("batch_number", ""),
                        opened_date=item.get("opened_date", ""),
                    ))
            except Exception as e:
                logger.error(f"Failed to load filaments: {e}")

    def _save_filaments(self):
        path = os.path.join(DATA_DIR, "filaments.json")
        data = []
        for f in self._filaments:
            data.append({
                "id": f.id,
                "material": f.material,
                "brand": f.brand,
                "color": f.color,
                "color_name": f.color_name,
                "total_weight": f.total_weight,
                "remaining_weight": f.remaining_weight,
                "price": f.price,
                "spool_weight": f.spool_weight,
                "purchase_date": f.purchase_date,
                "notes": f.notes,
                "low_stock_threshold": f.low_stock_threshold,
                "batch_number": f.batch_number,
                "opened_date": f.opened_date,
            })
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2, ensure_ascii=False)

    def _load_transactions(self):
        path = os.path.join(DATA_DIR, "transactions.json")
        if os.path.exists(path):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    data = json.load(f)
                self._transactions = data
            except Exception as e:
                logger.error(f"Failed to load transactions: {e}")

    def _save_transactions(self):
        path = os.path.join(DATA_DIR, "transactions.json")
        with open(path, "w", encoding="utf-8") as f:
            json.dump(self._transactions, f, indent=2, ensure_ascii=False)

    def register_callback(self, callback):
        self._callbacks.append(callback)

    def _notify(self):
        data = self.get_all_printer_data()
        for cb in self._callbacks:
            cb(data)

    def add_printer(
        self,
        name: str,
        ip_address: str,
        access_code: str,
        serial_number: str,
        model: str = "Unknown",
        force_raw_mode: bool = False,
        mqtt_port: int = 8883,
        ftp_port: int = 990,
        video_port: int = 6000,
    ) -> Printer:
        printer_id = f"printer_{len(self._printers) + 1}_{serial_number[-4:]}"
        printer = Printer(
            id=printer_id,
            name=name,
            model=self._parse_model(model),
            ip_address=ip_address,
            access_code=access_code,
            serial_number=serial_number,
            force_raw_mode=force_raw_mode,
            mqtt_port=mqtt_port,
            ftp_port=ftp_port,
            video_port=video_port,
        )
        self._printers[printer.id] = printer
        self._temp_history[printer.id] = deque(maxlen=MAX_TEMP_HISTORY)
        self._prev_status[printer.id] = PrinterStatus.OFFLINE
        self._save_config()
        logger.info(f"Printer registered: {printer.name} ({printer.id}) at {printer.ip_address}")
        self._notify()
        return printer

    def remove_printer(self, printer_id: str):
        self.disconnect_printer(printer_id)
        name = self._printers.get(printer_id, Printer(id="", name="Unknown")).name
        self._printers.pop(printer_id, None)
        self._temp_history.pop(printer_id, None)
        self._prev_status.pop(printer_id, None)
        self._save_config()
        logger.info(f"Printer unregistered: {name} ({printer_id})")
        self._notify()

    def connect_printer(self, printer_id: str):
        printer = self._printers.get(printer_id)
        if not printer:
            logger.warning(f"Cannot connect printer {printer_id}: not found")
            return
        logger.info(f"Connecting to {printer.name} ({printer.ip_address})...")
        if printer_id in self._clients:
            self._clients[printer_id].disconnect()

        if printer.force_raw_mode:
            from .raw_mqtt_client import RawMqttClient
            client = RawMqttClient(printer)
            logger.info(f"{printer.name}: using RawMqttClient (force_raw_mode)")
        else:
            client = BambuClient(printer)

        client.register_callback(lambda p: self._on_printer_update(p))
        if printer_id in self._ams_cache:
            client.load_cached_ams(self._ams_cache[printer_id])
        client.connect()
        self._clients[printer_id] = client

    def _on_printer_update(self, printer: Printer):
        if printer.id in self._temp_history:
            self._temp_history[printer.id].append(TemperatureRecord(
                timestamp=datetime.now(),
                nozzle_temp=printer.nozzle_temp,
                bed_temp=printer.bed_temp,
                chamber_temp=printer.chamber_temp,
            ))

        prev = self._prev_status.get(printer.id)
        new_status = printer.status
        if prev != new_status:
            logger.info(f"Printer {printer.name} status: {prev.value if prev else 'unknown'} → {new_status.value}")
            if new_status == PrinterStatus.PRINTING:
                self._save_ams_start_state(printer)
            if new_status == PrinterStatus.FINISHING and prev == PrinterStatus.PRINTING:
                self._record_print_completion(printer, success=True)
            elif new_status == PrinterStatus.ERROR and prev == PrinterStatus.PRINTING:
                self._record_print_completion(printer, success=False)
            self._prev_status[printer.id] = new_status

        self._save_ams_periodic(printer)

        self._notify()

    def _save_ams_periodic(self, printer: Printer):
        now = time.time()
        last = self._last_ams_save.get(printer.id, 0)
        if now - last < 10:
            return
        if printer.ams_units:
            client = self._clients.get(printer.id)
            if client and client._cached_ams_data:
                self._ams_cache[printer.id] = client._cached_ams_data
                self._last_ams_save[printer.id] = now
                self._save_ams_cache()

    def _save_ams_start_state(self, printer: Printer):
        if printer.ams_units:
            self._ams_print_start_state[printer.id] = {
                tray.tray_id: tray.remaining
                for tray in printer.ams_units
                if tray.material and tray.material != "Unknown"
            }
            logger.info(
                f"Saved AMS start state for {printer.name}: "
                f"{self._ams_print_start_state[printer.id]}"
            )

    def _record_print_completion(self, printer: Printer, success: bool):
        if not printer.current_file:
            return
        material = "Unknown"
        if printer.ams_units:
            material = printer.ams_units[0].material

        material_used_grams = 0.0
        if success:
            material_used_grams = self._calc_ams_consumption(printer)

        history = PrintHistory(
            id=str(uuid.uuid4())[:8],
            printer_name=printer.name,
            printer_model=printer.model.value,
            file_name=printer.current_file,
            material=material,
            started_at=printer.last_updated,
            completed_at=datetime.now(),
            duration=printer.print_time_elapsed,
            success=success,
            layer_count=printer.total_layers,
            material_used_grams=round(material_used_grams, 1),
            failure_reason=printer.error_message if not success else "",
        )
        self._history.insert(0, history)
        self._save_history()
        logger.info(f"Print {'completed' if success else 'FAILED'}: {printer.current_file} on {printer.name} "
                    f"(duration={printer.print_time_elapsed:.0f}s, material={material_used_grams:.1f}g)")

        self._update_queue_completion(printer.id)

    def _calc_ams_consumption(self, printer: Printer) -> float:
        start_state = self._ams_print_start_state.pop(printer.id, {})
        if not start_state or not printer.ams_units:
            return 0.0

        total_grams = 0.0
        for tray in printer.ams_units:
            if not tray.linked_filament_id:
                continue
            tray_id = tray.tray_id
            if tray_id not in start_state:
                continue
            start_pct = start_state[tray_id]
            end_pct = tray.remaining
            if start_pct <= 0:
                continue
            pct_used = max(0, start_pct - end_pct)
            if pct_used <= 0:
                continue

            filament = None
            for f in self._filaments:
                if f.id == tray.linked_filament_id:
                    filament = f
                    break
            if not filament:
                continue

            total_weight = filament.total_weight - filament.spool_weight
            grams_used = (pct_used / 100.0) * total_weight
            filament.remaining_weight = max(0, filament.remaining_weight - grams_used)
            total_grams += grams_used
            logger.info(
                f"AMS consumption: tray={tray_id} material={tray.material} "
                f"start={start_pct}% end={end_pct}% used={pct_used:.1f}% "
                f"grams={grams_used:.1f}g remaining={filament.remaining_weight:.1f}g"
            )

        if total_grams > 0:
            self._save_filaments()
            self._notify()

        return total_grams

    def _update_queue_completion(self, printer_id: str):
        for item in self._queue:
            if item.printer_id == printer_id and item.status == QueueStatus.PRINTING:
                item.status = QueueStatus.COMPLETED
                self._save_queue()
                break

    def disconnect_printer(self, printer_id: str):
        client = self._clients.pop(printer_id, None)
        if client:
            name = self._printers.get(printer_id, Printer(id="", name="Unknown")).name
            logger.info(f"Disconnecting {name} ({printer_id})")
            client.disconnect()

    def connect_all(self):
        for pid in self._printers:
            self.connect_printer(pid)

    def disconnect_all(self):
        for pid in list(self._clients.keys()):
            self.disconnect_printer(pid)

    def get_printer(self, printer_id: str) -> Optional[Printer]:
        return self._printers.get(printer_id)

    def get_all_printers(self) -> list[Printer]:
        return list(self._printers.values())

    def get_all_printer_data(self) -> list[dict]:
        return [self._printer_to_dict(p) for p in self._printers.values()]

    def _printer_to_dict(self, printer: Printer) -> dict:
        return {
            "id": printer.id,
            "name": printer.name,
            "model": printer.model.value,
            "ip_address": printer.ip_address,
            "serial_number": printer.serial_number,
            "status": printer.status.value,
            "nozzle_temp": printer.nozzle_temp,
            "target_nozzle_temp": printer.target_nozzle_temp,
            "bed_temp": printer.bed_temp,
            "target_bed_temp": printer.target_bed_temp,
            "chamber_temp": printer.chamber_temp,
            "print_progress": printer.print_progress,
            "layer_num": printer.layer_num,
            "total_layers": printer.total_layers,
            "print_time_remaining": printer.print_time_remaining,
            "print_time_elapsed": printer.print_time_elapsed,
            "ams_units": [
                {
                    "tray_id": a.tray_id,
                    "color": a.color,
                    "material": a.material,
                    "temperature": a.temperature,
                    "humidity": a.humidity,
                    "remaining": a.remaining,
                    "linked_filament_id": a.linked_filament_id,
                    "tray_id_name": a.tray_id_name,
                    "tray_sub_brands": a.tray_sub_brands,
                    "tray_weight": a.tray_weight,
                    "tray_diameter": a.tray_diameter,
                    "nozzle_temp_min": a.nozzle_temp_min,
                    "nozzle_temp_max": a.nozzle_temp_max,
                    "bed_temp": a.bed_temp,
                    "bed_temp_type": a.bed_temp_type,
                    "tray_uuid": a.tray_uuid,
                }
                for a in printer.ams_units
            ],
            "current_file": printer.current_file,
            "subtask_name": printer.subtask_name,
            "error_message": printer.error_message,
            "hms_code": printer.hms_code,
            "wifi_signal": printer.wifi_signal,
            "fan_speed": printer.fan_speed,
            "aux_fan_speed": printer.aux_fan_speed,
            "fan_gear": printer.fan_gear,
            "speed_level": printer.speed_level,
            "print_speed": printer.print_speed,
            "nozzle_diameter": printer.nozzle_diameter,
            "nozzle_type": printer.nozzle_type,
            "light_state": printer.light_state,
            "print_type": printer.print_type,
            "force_raw_mode": printer.force_raw_mode,
            "mqtt_port": printer.mqtt_port,
            "ftp_port": printer.ftp_port,
            "video_port": printer.video_port,
        }

    def send_command(self, printer_id: str, command: str, **kwargs):
        client = self._clients.get(printer_id)
        if not client:
            logger.warning(f"Cannot send command '{command}' to {printer_id}: not connected")
            return
        logger.debug(f"Sending command '{command}' to {printer_id}")
        handler = _COMMANDS.get(command)
        if handler:
            handler(client, **kwargs)
        else:
            logger.warning(f"Unknown command: {command}")

    def get_ams_data(self, printer_id: str) -> list[dict]:
        client = self._clients.get(printer_id)
        if not client:
            return []
        return client.get_ams_data()

    def set_ams_tray_color(self, printer_id: str, ams_id: int, tray_id: int, color: str) -> dict:
        """Set the color of an AMS tray on a printer."""
        client = self._clients.get(printer_id)
        if not client:
            return {"success": False, "message": "Printer not connected"}
        ok = client.set_ams_tray_color(ams_id, tray_id, color)
        if ok:
            self._save_ams_cache()
            return {"success": True, "message": "AMS color updated"}
        return {"success": False, "message": "Failed to set AMS color"}

    def upload_to_printer(self, printer_id: str, local_path: str,
                          remote_name: str = None,
                          progress_callback=None) -> dict:
        client = self._clients.get(printer_id)
        if not client:
            return {"success": False, "message": "Printer not connected"}
        logger.info(f"Uploading {remote_name} to {printer_id}")
        ok = client.upload_file(local_path, remote_name, progress_callback)
        logger.info(f"Upload {'OK' if ok else 'FAILED'}: {remote_name} -> {printer_id}")
        return {"success": ok, "message": "Upload successfully" if ok else "Upload failed"}

    def list_printer_files(self, printer_id: str) -> list[str]:
        client = self._clients.get(printer_id)
        if not client:
            return []
        return client.list_files()

    def delete_printer_file(self, printer_id: str, filename: str) -> dict:
        client = self._clients.get(printer_id)
        if not client:
            return {"success": False, "message": "Printer not connected"}
        ok = client.delete_file(filename)
        return {"success": ok, "message": "Delete success" if ok else "Delete failed"}

    def test_printer_latency(self, printer_id: str) -> dict:
        client = self._clients.get(printer_id)
        if not client:
            return {"success": False, "message": "Printer not connected"}
        return client.test_latency()

    def get_hms_error(self, printer_id: str) -> dict:
        """Get HMS error code and wiki lookup URL for a printer."""
        client = self._clients.get(printer_id)
        if not client:
            return {
                "printer_name": self._printers.get(printer_id, Printer(id="", name="Unknown")).name,
                "hms_code": 0,
                "wiki_url": "",
                "wiki_home": "https://wiki.bambulab.com/zh/hms/home",
                "has_error": False,
            }
        return client.get_hms_error()

    def start_print(self, printer_id: str, filename: str, plate_number: int = 1,
                    use_ams: bool = True, ams_mapping: list[int] = None,
                    flow_calibration: bool = True) -> dict:
        client = self._clients.get(printer_id)
        if not client:
            return {"success": False, "message": "Printer not connected"}
        if not client._connected:
            return {"success": False, "message": "Printer not online, please check connection"}
        printer = client.printer
        if printer and printer.status == PrinterStatus.PRINTING:
            return {"success": False, "message": "Printer is printing, please stop the current task first"}
        if printer and printer.status == PrinterStatus.PAUSED:
            return {"success": False, "message": "Printer is paused, please resume or stop the current task first"}
        try:
            logger.info(f"Starting print: {filename} on {printer.name if printer else printer_id} "
                        f"(plate={plate_number}, ams={use_ams})")
            ok = client.start_print_file(
                filename, plate_number=plate_number,
                use_ams=use_ams, ams_mapping=ams_mapping,
                flow_calibration=flow_calibration,
            )
            if ok:
                return {"success": True, "message": f"Started print: {filename}"}
            return {"success": False, "message": "Printer did not respond to print command, please check if printer is online"}
        except Exception as e:
            logger.error(f"Start print error: {e}")
            return {"success": False, "message": f"Print command failed: {str(e)}"}

    def get_camera_url(self, printer_id: str) -> str:
        client = self._clients.get(printer_id)
        if not client:
            return ""
        return client.get_camera_url()

    def get_stats(self) -> dict:
        printers = self._printers.values()
        total = len(printers)
        online = sum(1 for p in printers if p.status != PrinterStatus.OFFLINE)
        printing = sum(1 for p in printers if p.status == PrinterStatus.PRINTING)
        idle = sum(1 for p in printers if p.status == PrinterStatus.IDLE)
        error = sum(1 for p in printers if p.status == PrinterStatus.ERROR)
        return {
            "total": total,
            "online": online,
            "printing": printing,
            "idle": idle,
            "error": error,
            "offline": total - online,
        }

    def get_messages(self) -> list[dict]:
        """Aggregate important messages from printers, queue, and filaments."""
        messages = []

        # 1. Printer errors
        for p in self._printers.values():
            if p.status == PrinterStatus.ERROR:
                messages.append({
                    "type": "error",
                    "title": f"{p.name}: Printer Error",
                    "detail": p.error_message or "Printer is in error state",
                    "printer_id": p.id,
                    "time": p.last_updated.isoformat() if p.last_updated else "",
                })
            elif p.hms_code:
                messages.append({
                    "type": "warning",
                    "title": f"{p.name}: HMS Warning",
                    "detail": f"HMS Code: {p.hms_code}",
                    "printer_id": p.id,
                    "time": p.last_updated.isoformat() if p.last_updated else "",
                })

        # 2. High priority queue items (priority >= 8)
        for q in self._queue:
            if q.status == QueueStatus.WAITING and q.priority >= 8:
                printer_name = ""
                for p in self._printers.values():
                    if p.id == q.printer_id:
                        printer_name = p.name
                        break
                messages.append({
                    "type": "info",
                    "title": f"High Priority Task: {q.file_name}",
                    "detail": f"Priority: {q.priority}, Printer: {printer_name or 'Unassigned'}",
                    "printer_id": q.printer_id,
                    "time": q.created_at.isoformat() if hasattr(q, 'created_at') and q.created_at else "",
                })

        # 3. Low filament warnings (remaining < 20%)
        for f in self._filaments:
            usable = f.total_weight - f.spool_weight
            if usable > 0:
                remaining_pct = (f.remaining_weight / usable) * 100
                if remaining_pct < 20:
                    msg_type = "critical" if remaining_pct < 10 else "warning"
                    messages.append({
                        "type": msg_type,
                        "title": f"Low Filament: {f.material} {f.color_name}",
                        "detail": f"Remaining: {f.remaining_weight:.0f}g ({remaining_pct:.0f}%)",
                        "printer_id": "",
                        "time": "",
                    })

        # Sort by type priority: critical > error > warning > info > announcement
        type_order = {"critical": 0, "error": 1, "warning": 2, "info": 3, "announcement": 4, "reminder": 5}
        messages.sort(key=lambda m: type_order.get(m["type"], 99))

        return messages

    # ==================== 打印队列 ====================

    def add_to_queue(self, printer_id: str, file_name: str, material: str = "PLA",
                     color: str = "#3B82F6", estimated_time: int = 0,
                     priority: int = 0, notes: str = "",
                     robot_id: str = "", subsystem: str = "",
                     assigned_to: str = "", part_status: str = "needed") -> QueueItem:
        item = QueueItem(
            id=str(uuid.uuid4())[:8],
            printer_id=printer_id,
            file_name=file_name,
            material=material,
            color=color,
            estimated_time=estimated_time,
            priority=priority,
            notes=notes,
            robot_id=robot_id,
            subsystem=subsystem,
            assigned_to=assigned_to,
            part_status=part_status,
        )
        self._queue.append(item)
        self._sort_queue()
        self._save_queue()
        logger.debug(f"Queue item added: {file_name} for {printer_id} (priority={priority})")
        self._notify()
        return item

    def remove_from_queue(self, queue_id: str):
        removed = next((q for q in self._queue if q.id == queue_id), None)
        self._queue = [q for q in self._queue if q.id != queue_id]
        self._save_queue()
        if removed:
            logger.debug(f"Queue item removed: {removed.file_name} ({queue_id})")
        self._notify()

    def update_queue_item(self, queue_id: str, **kwargs):
        for item in self._queue:
            if item.id == queue_id:
                for key, value in kwargs.items():
                    if hasattr(item, key):
                        setattr(item, key, value)
                self._sort_queue()
                self._save_queue()
                self._notify()
                return

    def _sort_queue(self):
        self._queue.sort(key=lambda x: (-x.priority, x.created_at))

    def sort_queue(self, mode: str = "default"):
        """Sort the print queue.
        
        Args:
            mode: "default" (priority then time), "smart" (subsystem grouping, 
                  then priority, then time), "manual" (keep current order)
        """
        if mode == "smart":
            subsystem_order = {
                "Drivetrain": 0, "Intake": 1, "Shooter": 2,
                "Climber": 3, "Elevator": 4, "Arm": 5,
                "Bumper": 6, "Electronics": 7, "Pneumatics": 8,
                "Structure": 9, "Other": 10, "": 11,
            }
            self._queue.sort(key=lambda x: (
                subsystem_order.get(getattr(x, 'subsystem', '') or '', 11),
                -x.priority,
                x.created_at,
            ))
        else:
            self._queue.sort(key=lambda x: (-x.priority, x.created_at))
        self._save_queue()
        self._notify()
        return self.get_queue()

    def reorder_queue(self, ordered_ids: list[str]):
        """Manually reorder the queue by providing a list of queue item IDs in desired order."""
        id_to_item = {q.id: q for q in self._queue}
        new_queue = []
        for qid in ordered_ids:
            if qid in id_to_item:
                new_queue.append(id_to_item.pop(qid))
        for remaining in id_to_item.values():
            new_queue.append(remaining)
        self._queue = new_queue
        self._save_queue()
        self._notify()
        return self.get_queue()

    def calculate_scores(self, weights: dict = None) -> list[dict]:
        """Calculate intelligent scheduling scores for all queue items with custom weights.

        Args:
            weights: dict with keys: priority, time, printer, subsystem, robot, assigned
                each value is percentage weight (0-100), sum should be ~100.

        Scoring dimensions:
          - Priority:  priority * 10 → 0..100 (higher priority → higher score)
          - Time Efficiency:  shorter print → higher score (0..100)
          - Printer Availability:  idle printer → higher score (0..100)
          - Subsystem Continuity:  same subsystem as current print → bonus (0..100)
          - Robot Priority:  if matches printer's current robot → bonus (0..100)
          - Assigned to Same Person:  same assigned person → bonus (0..100)

        Returns a list of scored items with breakdown.
        """
        default_weights = {
            'priority': 40,
            'time': 25,
            'printer': 20,
            'subsystem': 15,
            'robot': 0,
            'assigned': 0,
        }
        if not weights:
            weights = default_weights
        else:
            for k in default_weights:
                weights.setdefault(k, default_weights[k])

        waiting = [q for q in self._queue if q.status == QueueStatus.WAITING]
        if not waiting:
            return []

        max_time = max((q.estimated_time for q in waiting), default=1) or 1
        results = []
        dimensions = []

        if weights.get('priority', 0) > 0:
            dimensions.append({'key': 'priority', 'label': 'Priority', 'weight': weights['priority']})
        if weights.get('time', 0) > 0:
            dimensions.append({'key': 'time', 'label': 'Time', 'weight': weights['time']})
        if weights.get('printer', 0) > 0:
            dimensions.append({'key': 'printer', 'label': 'Printer', 'weight': weights['printer']})
        if weights.get('subsystem', 0) > 0:
            dimensions.append({'key': 'subsystem', 'label': 'Subsystem', 'weight': weights['subsystem']})
        if weights.get('robot', 0) > 0:
            dimensions.append({'key': 'robot', 'label': 'Robot', 'weight': weights['robot']})
        if weights.get('assigned', 0) > 0:
            dimensions.append({'key': 'assigned', 'label': 'Assigned', 'weight': weights['assigned']})

        total_weight = sum(w['weight'] for w in dimensions) or 100

        for item in waiting:
            printer = self._printers.get(item.printer_id)
            scores = {}

            # Priority score: priority * 10 → 0..100
            scores['priority'] = min(item.priority * 10, 100)

            # Time score: shorter print → higher score → 0..100
            scores['time'] = 100 * max(0, 1 - item.estimated_time / max(2 * max_time, 1))
            scores['time'] = round(scores['time'], 1)

            # Printer status score
            scores['printer'] = 0
            if printer:
                if printer.status == PrinterStatus.IDLE:
                    scores['printer'] = 100
                elif printer.status == PrinterStatus.PRINTING:
                    remaining = printer.print_time_remaining
                    if remaining > 0 and remaining < 1800:
                        scores['printer'] = 60
                    elif remaining >= 1800:
                        scores['printer'] = 20
                    else:
                        scores['printer'] = 30
                elif printer.status == PrinterStatus.PAUSED:
                    scores['printer'] = 10
                elif printer.status == PrinterStatus.FINISHING:
                    scores['printer'] = 80
                elif printer.status == PrinterStatus.ERROR:
                    scores['printer'] = 5
                elif printer.status == PrinterStatus.ONLINE:
                    scores['printer'] = 50
                else:
                    scores['printer'] = 0

            # Subsystem continuity score
            scores['subsystem'] = 0
            if printer and printer.current_file and item.subsystem and weights.get('subsystem', 0) > 0:
                printing_items = [
                    q for q in self._queue
                    if q.printer_id == item.printer_id and q.status == QueueStatus.PRINTING
                ]
                for pi in printing_items:
                    if getattr(pi, 'subsystem', '') == item.subsystem:
                        scores['subsystem'] = 100
                        break

            # Robot priority score
            scores['robot'] = 0
            if printer and item.robot_id and weights.get('robot', 0) > 0:
                # Check if this printer already has a printing job from the same robot
                printing_items = [
                    q for q in self._queue
                    if q.printer_id == item.printer_id and q.status == QueueStatus.PRINTING
                ]
                for pi in printing_items:
                    if getattr(pi, 'robot_id', '') == item.robot_id:
                        scores['robot'] = 100
                        break

            # Assigned to same person score
            scores['assigned'] = 0
            if printer and item.assigned_to and weights.get('assigned', 0) > 0:
                printing_items = [
                    q for q in self._queue
                    if q.printer_id == item.printer_id and q.status == QueueStatus.PRINTING
                ]
                for pi in printing_items:
                    if getattr(pi, 'assigned_to', '') == item.assigned_to:
                        scores['assigned'] = 100
                        break

            # Total weighted score (normalize to 0..100)
            total = 0.0
            for dim in dimensions:
                total += scores[dim['key']] * (dim['weight'] / 100.0)
            # Normalize to 0..100 based on total weight
            total = round(total * (100.0 / total_weight), 1)

            printer_name = printer.name if printer else "Unknown"
            printer_status = printer.status.value if printer else "offline"

            result_item = {
                "id": item.id,
                "printer_id": item.printer_id,
                "printer_name": printer_name,
                "printer_status": printer_status,
                "file_name": item.file_name,
                "material": item.material,
                "estimated_time": item.estimated_time,
                "priority": item.priority,
                "subsystem": getattr(item, 'subsystem', ''),
                "robot_id": getattr(item, 'robot_id', ''),
                "assigned_to": getattr(item, 'assigned_to', ''),
                "score_total": total,
                "score_priority": scores['priority'],
                "score_time": scores['time'],
                "score_printer": scores['printer'],
                "score_subsystem": scores['subsystem'],
            }
            if weights.get('robot', 0) > 0:
                result_item['score_robot'] = scores['robot']
            if weights.get('assigned', 0) > 0:
                result_item['score_assigned'] = scores['assigned']

            results.append(result_item)

        results.sort(key=lambda x: -x["score_total"])
        return results, dimensions

    def auto_schedule_preview(self, weights: dict = None) -> dict:
        """Preview the auto-scheduled queue with scores.

        Args:
            weights: dict with keys: priority, time, printer, subsystem, robot, assigned

        Returns:
            dict with "scored_items" (sorted by score), "plan" (per-printer plan),
            and "dimensions" (active scoring dimensions).
        """
        scored, dimensions = self.calculate_scores(weights)

        plan = {}
        for item in scored:
            pid = item["printer_id"]
            if pid not in plan:
                plan[pid] = {
                    "printer_id": pid,
                    "printer_name": item["printer_name"],
                    "printer_status": item["printer_status"],
                    "items": [],
                }
            plan[pid]["items"].append(item)

        return {
            "scored_items": scored,
            "plan": list(plan.values()),
            "total_jobs": len(scored),
            "dimensions": dimensions,
        }

    def apply_auto_schedule(self, weights: dict = None) -> list[dict]:
        """Apply the auto-scheduled order to the queue.

        Args:
            weights: dict with keys: priority, time, printer, subsystem, robot, assigned
        """
        scored, _ = self.calculate_scores(weights)
        scored_ids = {item["id"] for item in scored}
        id_to_item = {q.id: q for q in self._queue}

        new_queue = []
        for item in scored:
            if item["id"] in id_to_item:
                new_queue.append(id_to_item.pop(item["id"]))

        for remaining in id_to_item.values():
            if remaining.status == QueueStatus.WAITING:
                new_queue.append(remaining)
            else:
                new_queue.insert(0, remaining)

        self._queue = new_queue
        self._save_queue()
        self._notify()
        return self.get_queue()

    def start_next_jobs(self) -> dict:
        """Start the next job on each idle printer that has a waiting queue item.

        Returns:
            dict with started jobs and any errors.
        """
        results = {"started": [], "skipped": [], "errors": []}

        for pid, printer in self._printers.items():
            if printer.status != PrinterStatus.IDLE:
                results["skipped"].append({
                    "printer_id": pid,
                    "printer_name": printer.name,
                    "reason": f"Printer status: {printer.status.value}",
                })
                continue

            next_job = next(
                (q for q in self._queue
                 if q.printer_id == pid and q.status == QueueStatus.WAITING),
                None,
            )
            if not next_job:
                results["skipped"].append({
                    "printer_id": pid,
                    "printer_name": printer.name,
                    "reason": "No waiting tasks",
                })
                continue

            client = self._clients.get(pid)
            if not client:
                results["errors"].append({
                    "printer_id": pid,
                    "file": next_job.file_name,
                    "reason": "Printer not connected",
                })
                continue

            try:
                ok = client.start_print_file(next_job.file_name)
                if ok:
                    next_job.status = QueueStatus.PRINTING
                    logger.info(f"Auto-started print: {next_job.file_name} on {printer.name}")
                    results["started"].append({
                        "printer_id": pid,
                        "printer_name": printer.name,
                        "file": next_job.file_name,
                        "queue_id": next_job.id,
                    })
                else:
                    results["errors"].append({
                        "printer_id": pid,
                        "file": next_job.file_name,
                        "reason": "Start failed",
                    })
            except Exception as e:
                results["errors"].append({
                    "printer_id": pid,
                    "file": next_job.file_name,
                    "reason": str(e),
                })

        self._save_queue()
        self._notify()
        return results

    def get_queue(self, printer_id: str = None) -> list[dict]:
        items = self._queue
        if printer_id:
            items = [q for q in items if q.printer_id == printer_id]
        return [
            {
                "id": q.id,
                "printer_id": q.printer_id,
                "printer_name": self._printers.get(q.printer_id, Printer(id="", name="Unknown")).name,
                "file_name": q.file_name,
                "material": q.material,
                "color": q.color,
                "estimated_time": q.estimated_time,
                "priority": q.priority,
                "status": q.status.value,
                "created_at": q.created_at.isoformat(),
                "notes": q.notes,
                "robot_id": getattr(q, 'robot_id', ''),
                "subsystem": getattr(q, 'subsystem', ''),
                "assigned_to": getattr(q, 'assigned_to', ''),
                "part_status": getattr(q, 'part_status', 'needed'),
            }
            for q in items
        ]

    def clear_queue(self, printer_id: str = None):
        if printer_id:
            count = sum(1 for q in self._queue if q.printer_id == printer_id)
            self._queue = [q for q in self._queue if q.printer_id != printer_id]
            logger.info(f"Queue cleared for printer {printer_id} ({count} items)")
        else:
            count = len(self._queue)
            self._queue = []
            logger.info(f"Queue cleared (all {count} items)")
        self._save_queue()
        self._notify()

    # ==================== 打印历史 ====================

    def get_history(self, limit: int = 50) -> list[dict]:
        return [
            {
                "id": h.id,
                "printer_name": h.printer_name,
                "printer_model": h.printer_model,
                "file_name": h.file_name,
                "material": h.material,
                "started_at": self._fmt_datetime(h.started_at),
                "completed_at": self._fmt_datetime(h.completed_at),
                "duration": h.duration,
                "success": h.success,
                "layer_count": h.layer_count,
                "material_used_grams": h.material_used_grams,
                "failure_reason": h.failure_reason,
            }
            for h in self._history[:limit]
        ]

    def get_history_stats(self) -> dict:
        total = len(self._history)
        success_count = sum(1 for h in self._history if h.success)
        fail_count = total - success_count
        total_time = sum(h.duration for h in self._history)
        success_rate = (success_count / total * 100) if total > 0 else 0
        return {
            "total": total,
            "success": success_count,
            "failed": fail_count,
            "total_time": total_time,
            "success_rate": round(success_rate, 1),
        }

    def export_history_csv(self) -> str:
        output = io.StringIO()
        writer = csv.writer(output)
        writer.writerow(["ID", "Printer", "Model", "File Name", "Material", "Started At",
                          "Completed At", "Duration (s)", "Success", "Layer Count", "Material Used (g)", "Failure Reason"])
        for h in self._history:
            writer.writerow([
                h.id, h.printer_name, h.printer_model, h.file_name,
                h.material, self._fmt_datetime(h.started_at), self._fmt_datetime(h.completed_at),
                h.duration, "Yes" if h.success else "No",
                h.layer_count, h.failure_reason,
            ])
        return output.getvalue()

    def clear_history(self):
        self._history = []
        self._save_history()

    # ==================== 耗材库存 ====================

    def add_filament(self, material: str, brand: str, color: str,
                     color_name: str, total_weight: float, price: float = 0,
                     spool_weight: float = 0, purchase_date: str = "",
                     notes: str = "") -> FilamentStock:
        filament = FilamentStock(
            id=str(uuid.uuid4())[:8],
            material=material,
            brand=brand,
            color=color,
            color_name=color_name,
            total_weight=total_weight,
            remaining_weight=total_weight - spool_weight,
            price=price,
            spool_weight=spool_weight,
            purchase_date=purchase_date,
            notes=notes,
        )
        self._filaments.append(filament)
        self._save_filaments()
        self._notify()
        return filament

    def update_filament(self, filament_id: str, **kwargs):
        for f in self._filaments:
            if f.id == filament_id:
                for key, value in kwargs.items():
                    if hasattr(f, key):
                        setattr(f, key, value)
                self._save_filaments()
                self._notify()
                return

    def remove_filament(self, filament_id: str):
        self._filaments = [f for f in self._filaments if f.id != filament_id]
        self._save_filaments()
        self._notify()

    def use_filament(self, filament_id: str, amount: float):
        for f in self._filaments:
            if f.id == filament_id:
                f.remaining_weight = max(0, f.remaining_weight - amount)
                self._save_filaments()
                # Record transaction
                self._transactions.append({
                    "id": str(uuid.uuid4())[:8],
                    "filament_id": filament_id,
                    "type": "print",
                    "person": "System",
                    "amount": -amount,
                    "timestamp": datetime.now().isoformat(timespec="seconds"),
                    "notes": "Auto-deducted by print",
                    "competition_id": "",
                })
                self._save_transactions()
                self._notify()
                return

    def get_filaments(self) -> list[dict]:
        result = []
        for f in self._filaments:
            usable = max(f.total_weight - f.spool_weight, 1)
            usage_pct = round((1 - f.remaining_weight / usable) * 100, 1)
            is_low = f.remaining_weight < f.low_stock_threshold
            days = self._calc_days_remaining(f.id, f.remaining_weight)
            result.append({
                "id": f.id,
                "material": f.material,
                "brand": f.brand,
                "color": f.color,
                "color_name": f.color_name,
                "total_weight": f.total_weight,
                "remaining_weight": f.remaining_weight,
                "usage_percent": usage_pct,
                "price": f.price,
                "spool_weight": f.spool_weight,
                "purchase_date": f.purchase_date,
                "notes": f.notes,
                "low_stock_threshold": f.low_stock_threshold,
                "batch_number": f.batch_number,
                "opened_date": f.opened_date,
                "is_low_stock": is_low,
                "days_remaining": days,
            })
        return result

    # ── Filament Transactions & Alerts ──

    def checkout_filament(self, filament_id: str, person: str, amount: float,
                          notes: str = "", competition_id: str = "") -> dict | None:
        """Manual checkout: deduct filament."""
        for f in self._filaments:
            if f.id == filament_id:
                f.remaining_weight = max(0, f.remaining_weight - amount)
                self._save_filaments()
                txn = {
                    "id": str(uuid.uuid4())[:8],
                    "filament_id": filament_id,
                    "type": "checkout",
                    "person": person,
                    "amount": -amount,
                    "timestamp": datetime.now().isoformat(timespec="seconds"),
                    "notes": notes,
                    "competition_id": competition_id,
                }
                self._transactions.append(txn)
                self._save_transactions()
                self._notify()
                return txn
        return None

    def return_filament(self, filament_id: str, person: str, amount: float,
                        notes: str = "") -> dict | None:
        """Return filament: add back weight."""
        for f in self._filaments:
            if f.id == filament_id:
                usable = f.total_weight - f.spool_weight
                f.remaining_weight = min(usable, f.remaining_weight + amount)
                self._save_filaments()
                txn = {
                    "id": str(uuid.uuid4())[:8],
                    "filament_id": filament_id,
                    "type": "return",
                    "person": person,
                    "amount": amount,
                    "timestamp": datetime.now().isoformat(timespec="seconds"),
                    "notes": notes,
                    "competition_id": "",
                }
                self._transactions.append(txn)
                self._save_transactions()
                self._notify()
                return txn
        return None

    def get_transactions(self, filament_id: str = None, limit: int = 100) -> list[dict]:
        txns = self._transactions
        if filament_id:
            txns = [t for t in txns if t.get("filament_id") == filament_id]
        # Return most recent first
        return list(reversed(txns[-limit:]))

    def get_low_stock_alerts(self) -> list[dict]:
        alerts = []
        for f in self._filaments:
            if f.remaining_weight < f.low_stock_threshold:
                days = self._calc_days_remaining(f.id, f.remaining_weight)
                daily_rate = self._calc_daily_usage_rate(f.id)
                # Purchase suggestion: how much to buy to reach 2000g
                deficit = max(0, 2000 - f.remaining_weight)
                rolls_needed = max(1, int(deficit / 1000) + (1 if deficit % 1000 > 0 else 0)) if deficit > 0 else 0
                alerts.append({
                    "id": f.id,
                    "material": f.material,
                    "brand": f.brand,
                    "color": f.color,
                    "color_name": f.color_name,
                    "remaining_weight": f.remaining_weight,
                    "low_stock_threshold": f.low_stock_threshold,
                    "days_remaining": days,
                    "daily_usage_rate": round(daily_rate, 1),
                    "purchase_suggestion": rolls_needed,
                })
        return alerts

    def _calc_daily_usage_rate(self, filament_id: str) -> float:
        """Calculate average daily usage in grams from transaction history."""
        txns = [t for t in self._transactions
                if t.get("filament_id") == filament_id and t.get("amount", 0) < 0]
        if len(txns) < 2:
            return 0.0
        # Parse timestamps
        dates = []
        for t in txns:
            try:
                dt = datetime.fromisoformat(t["timestamp"])
                dates.append(dt)
            except (ValueError, KeyError):
                continue
        if len(dates) < 2:
            return 0.0
        dates.sort()
        span_days = max((dates[-1] - dates[0]).total_seconds() / 86400, 1)
        total_used = sum(abs(t.get("amount", 0)) for t in txns)
        return total_used / span_days

    def _calc_days_remaining(self, filament_id: str, remaining: float) -> int | None:
        """Predict how many days the remaining filament will last."""
        rate = self._calc_daily_usage_rate(filament_id)
        if rate <= 0:
            return None
        return max(1, int(remaining / rate))

    # ==================== AMS - 耗材库同步 ====================

    def find_matching_filament(self, material: str, color: str, brand: str = "") -> Optional[FilamentStock]:
        material_lower = material.lower().strip()
        color_lower = color.lower().strip()
        brand_lower = brand.lower().strip()
        for f in self._filaments:
            f_material = f.material.lower().strip()
            f_color = (f.color_name or "").lower().strip()
            f_brand = f.brand.lower().strip()
            if f_material == material_lower and f_color == color_lower:
                if brand_lower and f_brand and f_brand == brand_lower:
                    return f
                if not brand_lower or not f_brand:
                    return f
        return None

    def sync_ams_to_filaments(self, printer_id: str) -> dict:
        client = self._clients.get(printer_id)
        if not client:
            return {"success": False, "message": "Printer not connected"}
        printer = client.printer
        if not printer or not printer.ams_units:
            return {"success": False, "message": "No AMS data", "linked": [], "auto_created": []}

        linked = []
        auto_created = []
        for ams_tray in printer.ams_units:
            if not ams_tray.material or ams_tray.material == "Unknown":
                continue
            if ams_tray.remaining <= 0:
                continue

            existing = self.find_matching_filament(
                ams_tray.material, ams_tray.color, ""
            )
            if existing:
                ams_tray.linked_filament_id = existing.id
                linked.append({
                    "tray_id": ams_tray.tray_id,
                    "material": ams_tray.material,
                    "color": ams_tray.color,
                    "filament_id": existing.id,
                    "filament_name": f"{existing.material} {existing.color_name}",
                    "action": "linked",
                })
            else:
                new_filament = FilamentStock(
                    id=str(uuid.uuid4())[:8],
                    material=ams_tray.material,
                    brand="",
                    color=ams_tray.color,
                    color_name=ams_tray.material,
                    total_weight=1000,
                    remaining_weight=1000,
                    spool_weight=0,
                    notes=f"自动从 AMS 槽位 {ams_tray.tray_id} 同步",
                )
                self._filaments.append(new_filament)
                ams_tray.linked_filament_id = new_filament.id
                auto_created.append({
                    "tray_id": ams_tray.tray_id,
                    "material": ams_tray.material,
                    "color": ams_tray.color,
                    "filament_id": new_filament.id,
                    "filament_name": f"{new_filament.material} {new_filament.color_name}",
                    "action": "auto_created",
                })

        if linked or auto_created:
            self._save_filaments()
            self._notify()

        return {
            "success": True,
            "message": f"Linked {len(linked)} items, auto created {len(auto_created)} items",
            "linked": linked,
            "auto_created": auto_created,
        }

    def link_ams_to_filament(self, printer_id: str, tray_id: int, filament_id: str) -> dict:
        client = self._clients.get(printer_id)
        if not client:
            return {"success": False, "message": "Printer not connected"}
        printer = client.printer
        if not printer or not printer.ams_units:
            return {"success": False, "message": "No AMS data"}

        filament = None
        for f in self._filaments:
            if f.id == filament_id:
                filament = f
                break
        if not filament:
            return {"success": False, "message": "Filament does not exist"}

        for ams_tray in printer.ams_units:
            if ams_tray.tray_id == tray_id:
                ams_tray.linked_filament_id = filament_id
                self._notify()
                return {
                    "success": True,
                    "message": f"Linked AMS tray {tray_id} to filament {filament.material} {filament.color_name}",
                }

        return {"success": False, "message": f"AMS tray {tray_id} not found"}

    def unlink_ams_filament(self, printer_id: str, tray_id: int) -> dict:
        client = self._clients.get(printer_id)
        if not client:
            return {"success": False, "message": "Printer not connected"}
        printer = client.printer
        if not printer or not printer.ams_units:
            return {"success": False, "message": "No AMS data"}

        for ams_tray in printer.ams_units:
            if ams_tray.tray_id == tray_id:
                old_id = ams_tray.linked_filament_id
                ams_tray.linked_filament_id = ""
                self._notify()
                return {
                    "success": True,
                    "message": f"Unlinked AMS tray {tray_id} from filament",
                    "previous_filament_id": old_id,
                }

        return {"success": False, "message": f"AMS tray {tray_id} not found"}

    def deduct_filament_usage(self, printer_id: str, grams_used: float) -> dict:
        client = self._clients.get(printer_id)
        if not client:
            return {"success": False, "message": "Printer not connected"}
        printer = client.printer
        if not printer or not printer.ams_units:
            return {"success": False, "message": "No AMS data"}

        deducted = []
        for ams_tray in printer.ams_units:
            if not ams_tray.linked_filament_id:
                continue
            filament = None
            for f in self._filaments:
                if f.id == ams_tray.linked_filament_id:
                    filament = f
                    break
            if not filament:
                continue
            filament.remaining_weight = max(0, filament.remaining_weight - grams_used)
            deducted.append({
                "tray_id": ams_tray.tray_id,
                "filament_id": filament.id,
                "filament_name": f"{filament.material} {filament.color_name}",
                "before": filament.remaining_weight + grams_used,
                "after": filament.remaining_weight,
                "deducted": grams_used,
            })

        if deducted:
            self._save_filaments()
            self._notify()

        return {
            "success": True,
            "deducted": deducted,
            "message": f"Deducted {grams_used:.1f}g from {len(deducted)} filament(s)",
        }

    def get_ams_filament_links(self, printer_id: str) -> list[dict]:
        client = self._clients.get(printer_id)
        if not client:
            return []
        printer = client.printer
        if not printer or not printer.ams_units:
            return []
        result = []
        for ams_tray in printer.ams_units:
            entry = {
                "tray_id": ams_tray.tray_id,
                "material": ams_tray.material,
                "color": ams_tray.color,
                "remaining": ams_tray.remaining,
                "linked_filament_id": ams_tray.linked_filament_id,
                "linked_filament_name": "",
            }
            if ams_tray.linked_filament_id:
                for f in self._filaments:
                    if f.id == ams_tray.linked_filament_id:
                        entry["linked_filament_name"] = f"{f.material} {f.color_name} ({f.remaining_weight:.0f}g)"
                        break
            result.append(entry)
        return result

    # ==================== 温度历史 ====================

    def get_temperature_history(self, printer_id: str, limit: int = 100) -> list[dict]:
        records = self._temp_history.get(printer_id, deque())
        items = list(records)[-limit:]
        return [
            {
                "timestamp": r.timestamp.isoformat(),
                "nozzle_temp": r.nozzle_temp,
                "bed_temp": r.bed_temp,
                "chamber_temp": r.chamber_temp,
            }
            for r in items
        ]

    # ==================== FRC 机器人管理 ====================

    def _load_robots(self):
        path = os.path.join(DATA_DIR, "robots.json")
        if os.path.exists(path):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    data = json.load(f)
                for item in data:
                    self._robots.append(Robot(
                        id=item["id"],
                        name=item["name"],
                        year=item.get("year", "2026"),
                        type=item.get("type", "competition"),
                        notes=item.get("notes", ""),
                    ))
            except Exception as e:
                logger.error(f"Failed to load robots: {e}")

    def _save_robots(self):
        path = os.path.join(DATA_DIR, "robots.json")
        data = [{"id": r.id, "name": r.name, "year": r.year, "type": r.type, "notes": r.notes} for r in self._robots]
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2, ensure_ascii=False)

    def add_robot(self, name: str, year: str = "2026", type: str = "competition", notes: str = "") -> Robot:
        robot = Robot(id=str(uuid.uuid4())[:8], name=name, year=year, type=type, notes=notes)
        self._robots.append(robot)
        self._save_robots()
        self._notify()
        return robot

    def remove_robot(self, robot_id: str):
        self._robots = [r for r in self._robots if r.id != robot_id]
        self._save_robots()
        self._notify()

    def get_robots(self) -> list[dict]:
        return [
            {"id": r.id, "name": r.name, "year": r.year, "type": r.type, "notes": r.notes}
            for r in self._robots
        ]

    # ==================== FRC 零件库 ====================

    def _init_frc_parts_library(self):
        path = os.path.join(DATA_DIR, "parts_library.json")
        if os.path.exists(path):
            self._load_parts_library()
        else:
            self._parts_library: list[PartTemplate] = []
            self._save_parts_library()

    def _save_ams_cache(self):
        try:
            with open(self._ams_cache_file, "w", encoding="utf-8") as f:
                json.dump(self._ams_cache, f, ensure_ascii=False, indent=2)
        except Exception as e:
            logger.warning(f"Failed to save AMS cache: {e}")

    def _load_ams_cache(self):
        if os.path.exists(self._ams_cache_file):
            try:
                with open(self._ams_cache_file, "r", encoding="utf-8") as f:
                    self._ams_cache = json.load(f)
            except Exception as e:
                logger.warning(f"Failed to load AMS cache: {e}")
                self._ams_cache = {}

    def _load_parts_library(self):
        path = os.path.join(DATA_DIR, "parts_library.json")
        if os.path.exists(path):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    data = json.load(f)
                self._parts_library: list[PartTemplate] = []
                for item in data:
                    files = []
                    for fdata in item.get("files", []):
                        files.append(PartFile(
                            filename=fdata.get("filename", ""),
                            path=fdata.get("path", ""),
                            printer_model=fdata.get("printer_model", ""),
                            version=fdata.get("version", ""),
                            upload_date=fdata.get("upload_date", ""),
                        ))
                    self._parts_library.append(PartTemplate(
                        id=item["id"],
                        name=item["name"],
                        category=item.get("category", ""),
                        description=item.get("description", ""),
                        recommended_material=item.get("recommended_material", "PLA"),
                        estimated_time=item.get("estimated_time", 0),
                        filament_grams=item.get("filament_grams", 0),
                        infill=item.get("infill", "20%"),
                        wall_loops=item.get("wall_loops", 3),
                        notes=item.get("notes", ""),
                        files=files,
                    ))
            except Exception as e:
                logger.error(f"Failed to load parts library: {e}")
                self._parts_library: list[PartTemplate] = []

    def _save_parts_library(self, parts: list[PartTemplate] = None):
        if parts is not None:
            self._parts_library = parts
        path = os.path.join(DATA_DIR, "parts_library.json")
        data = [{
            "id": p.id, "name": p.name, "category": p.category,
            "description": p.description, "recommended_material": p.recommended_material,
            "estimated_time": p.estimated_time, "filament_grams": p.filament_grams,
            "infill": p.infill, "wall_loops": p.wall_loops, "notes": p.notes,
            "files": [{
                "filename": f.filename, "path": f.path,
                "printer_model": f.printer_model, "version": f.version,
                "upload_date": f.upload_date,
            } for f in p.files],
        } for p in self._parts_library]
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2, ensure_ascii=False)

    def get_parts_library(self, category: str = None) -> list[dict]:
        parts = self._parts_library
        if category:
            parts = [p for p in parts if p.category == category]
        return [{
            "id": p.id, "name": p.name, "category": p.category,
            "description": p.description, "recommended_material": p.recommended_material,
            "estimated_time": p.estimated_time, "filament_grams": p.filament_grams,
            "infill": p.infill, "wall_loops": p.wall_loops, "notes": p.notes,
            "files": [{
                "filename": f.filename, "path": f.path,
                "printer_model": f.printer_model, "version": f.version,
                "upload_date": f.upload_date,
            } for f in p.files],
        } for p in parts]

    def get_parts_categories(self) -> list[str]:
        cats = set()
        for p in self._parts_library:
            cats.add(p.category)
        return sorted(cats)

    def add_part_template(self, data: dict) -> dict:
        part = PartTemplate(
            id=data.get("id", str(uuid.uuid4())[:8]),
            name=data["name"],
            category=data.get("category", ""),
            description=data.get("description", ""),
            recommended_material=data.get("recommended_material", "PLA"),
            estimated_time=data.get("estimated_time", 0),
            filament_grams=data.get("filament_grams", 0),
            infill=data.get("infill", "20%"),
            wall_loops=data.get("wall_loops", 3),
            notes=data.get("notes", ""),
        )
        self._parts_library.append(part)
        self._save_parts_library()
        self._notify()
        return {
            "id": part.id, "name": part.name, "category": part.category,
            "description": part.description, "recommended_material": part.recommended_material,
            "estimated_time": part.estimated_time, "filament_grams": part.filament_grams,
            "infill": part.infill, "wall_loops": part.wall_loops, "notes": part.notes,
        }

    def update_part_template(self, part_id: str, data: dict) -> dict | None:
        for i, p in enumerate(self._parts_library):
            if p.id == part_id:
                p.name = data.get("name", p.name)
                p.category = data.get("category", p.category)
                p.description = data.get("description", p.description)
                p.recommended_material = data.get("recommended_material", p.recommended_material)
                p.estimated_time = data.get("estimated_time", p.estimated_time)
                p.filament_grams = data.get("filament_grams", p.filament_grams)
                p.infill = data.get("infill", p.infill)
                p.wall_loops = data.get("wall_loops", p.wall_loops)
                p.notes = data.get("notes", p.notes)
                self._save_parts_library()
                self._notify()
                return {
                    "id": p.id, "name": p.name, "category": p.category,
                    "description": p.description, "recommended_material": p.recommended_material,
                    "estimated_time": p.estimated_time, "filament_grams": p.filament_grams,
                    "infill": p.infill, "wall_loops": p.wall_loops, "notes": p.notes,
                }
        return None

    def delete_part_template(self, part_id: str) -> bool:
        for i, p in enumerate(self._parts_library):
            if p.id == part_id:
                self._parts_library.pop(i)
                self._save_parts_library()
                self._notify()
                return True
        return False

    def upload_part_file(self, part_id: str, filename: str, filepath: str,
                         printer_model: str = "", version: str = "") -> dict | None:
        for p in self._parts_library:
            if p.id == part_id:
                part_file = PartFile(
                    filename=filename,
                    path=filepath,
                    printer_model=printer_model,
                    version=version,
                    upload_date=datetime.now().strftime("%Y-%m-%d %H:%M"),
                )
                p.files.append(part_file)
                self._save_parts_library()
                self._notify()
                return {
                    "filename": part_file.filename, "path": part_file.path,
                    "printer_model": part_file.printer_model, "version": part_file.version,
                    "upload_date": part_file.upload_date,
                }
        return None

    def delete_part_file(self, part_id: str, filepath: str) -> bool:
        for p in self._parts_library:
            if p.id == part_id:
                for i, f in enumerate(p.files):
                    if f.path == filepath:
                        p.files.pop(i)
                        self._save_parts_library()
                        self._notify()
                        return True
        return False

    # ==================== 零件状态看板 ====================

    def get_parts_board(self, robot_id: str = None) -> list[dict]:
        items = self._queue
        if robot_id:
            items = [q for q in items if getattr(q, 'robot_id', '') == robot_id]
        return [
            {
                "id": q.id,
                "part_name": q.file_name,
                "printer_id": q.printer_id,
                "printer_name": self._printers.get(q.printer_id, Printer(id="", name="Unknown")).name,
                "robot_id": getattr(q, 'robot_id', ''),
                "robot_name": self._get_robot_name(getattr(q, 'robot_id', '')),
                "subsystem": getattr(q, 'subsystem', ''),
                "assigned_to": getattr(q, 'assigned_to', ''),
                "part_status": getattr(q, 'part_status', 'needed'),
                "material": q.material,
                "priority": q.priority,
                "created_at": q.created_at.isoformat(),
                "notes": q.notes,
            }
            for q in items
        ]

    def _get_robot_name(self, robot_id: str) -> str:
        for r in self._robots:
            if r.id == robot_id:
                return r.name
        return ""

    def update_part_status(self, queue_id: str, part_status: str):
        for item in self._queue:
            if item.id == queue_id:
                if not hasattr(item, 'part_status'):
                    item.part_status = 'needed'
                item.part_status = part_status
                self._save_queue()
                self._notify()
                return

    # ==================== 比赛管理 ====================

    def _load_competitions(self):
        path = os.path.join(DATA_DIR, "competitions.json")
        if os.path.exists(path):
            try:
                with open(path, "r", encoding="utf-8") as f:
                    data = json.load(f)
                for item in data:
                    self._competitions.append(Competition(
                        id=item["id"],
                        name=item["name"],
                        start_date=item.get("start_date", ""),
                        end_date=item.get("end_date", ""),
                        location=item.get("location", ""),
                        notes=item.get("notes", ""),
                        tasks=item.get("tasks", []),
                        assignments=item.get("assignments", []),
                        timeline=item.get("timeline", []),
                        record=item.get("record", {}),
                        robot_ids=item.get("robot_ids", []),
                    ))
            except Exception as e:
                logger.error(f"Failed to load competitions: {e}")

    def _save_competitions(self):
        path = os.path.join(DATA_DIR, "competitions.json")
        data = [{
            "id": c.id, "name": c.name, "start_date": c.start_date,
            "end_date": c.end_date, "location": c.location, "notes": c.notes,
            "tasks": c.tasks, "assignments": c.assignments,
            "timeline": c.timeline, "record": c.record,
            "robot_ids": c.robot_ids,
        } for c in self._competitions]
        with open(path, "w", encoding="utf-8") as f:
            json.dump(data, f, indent=2, ensure_ascii=False)

    def add_competition(self, name: str, start_date: str = "", end_date: str = "",
                        location: str = "", notes: str = "") -> Competition:
        comp = Competition(
            id=str(uuid.uuid4())[:8], name=name, start_date=start_date,
            end_date=end_date, location=location, notes=notes,
        )
        self._competitions.append(comp)
        self._competitions.sort(key=lambda c: c.start_date or "9999")
        self._save_competitions()
        self._notify()
        return comp

    def update_competition(self, comp_id: str, data: dict) -> bool:
        for c in self._competitions:
            if c.id == comp_id:
                for key in ("name", "start_date", "end_date", "location", "notes"):
                    if key in data:
                        setattr(c, key, data[key])
                if "robot_ids" in data:
                    c.robot_ids = data["robot_ids"]
                self._competitions.sort(key=lambda c: c.start_date or "9999")
                self._save_competitions()
                self._notify()
                return True
        return False

    def remove_competition(self, comp_id: str):
        self._competitions = [c for c in self._competitions if c.id != comp_id]
        self._save_competitions()
        self._notify()

    def get_competitions(self) -> list[dict]:
        result = []
        for c in self._competitions:
            done = sum(1 for t in c.tasks if t.get("status") == "done")
            total = len(c.tasks)
            result.append({
                "id": c.id, "name": c.name, "start_date": c.start_date,
                "end_date": c.end_date, "location": c.location, "notes": c.notes,
                "days_until": self._days_until(c.start_date, c.end_date),
                "task_done": done, "task_total": total,
                "robot_ids": c.robot_ids,
            })
        return result

    def get_competition_detail(self, comp_id: str) -> dict | None:
        for c in self._competitions:
            if c.id == comp_id:
                done = sum(1 for t in c.tasks if t.get("status") == "done")
                return {
                    "id": c.id, "name": c.name, "start_date": c.start_date,
                    "end_date": c.end_date, "location": c.location, "notes": c.notes,
                    "days_until": self._days_until(c.start_date, c.end_date),
                    "tasks": c.tasks, "assignments": c.assignments,
                    "timeline": c.timeline, "record": c.record,
                    "robot_ids": c.robot_ids,
                    "task_done": done, "task_total": len(c.tasks),
                }
        return None

    def _find_competition(self, comp_id: str) -> Competition | None:
        for c in self._competitions:
            if c.id == comp_id:
                return c
        return None

    # ── Competition Tasks ──

    def add_competition_task(self, comp_id: str, task_data: dict) -> dict | None:
        comp = self._find_competition(comp_id)
        if not comp:
            return None
        task = {
            "id": str(uuid.uuid4())[:8],
            "name": task_data.get("name", ""),
            "file_name": task_data.get("file_name", ""),
            "part_name": task_data.get("part_name", ""),
            "subsystem": task_data.get("subsystem", ""),
            "priority": task_data.get("priority", 0),
            "status": "needed",
            "estimated_time": task_data.get("estimated_time", 0),
            "notes": task_data.get("notes", ""),
        }
        comp.tasks.append(task)
        self._save_competitions()
        self._notify()
        return task

    def update_competition_task(self, comp_id: str, task_id: str, data: dict) -> bool:
        comp = self._find_competition(comp_id)
        if not comp:
            return False
        for t in comp.tasks:
            if t["id"] == task_id:
                for key in ("name", "file_name", "part_name", "subsystem", "priority", "status", "estimated_time", "notes"):
                    if key in data:
                        t[key] = data[key]
                self._save_competitions()
                self._notify()
                return True
        return False

    def remove_competition_task(self, comp_id: str, task_id: str) -> bool:
        comp = self._find_competition(comp_id)
        if not comp:
            return False
        comp.tasks = [t for t in comp.tasks if t["id"] != task_id]
        self._save_competitions()
        self._notify()
        return True

    # ── Team Assignments ──

    def add_team_assignment(self, comp_id: str, data: dict) -> dict | None:
        comp = self._find_competition(comp_id)
        if not comp:
            return None
        assignment = {
            "id": str(uuid.uuid4())[:8],
            "member_name": data.get("member_name", ""),
            "role": data.get("role", ""),
            "notes": data.get("notes", ""),
        }
        comp.assignments.append(assignment)
        self._save_competitions()
        self._notify()
        return assignment

    def remove_team_assignment(self, comp_id: str, assignment_id: str) -> bool:
        comp = self._find_competition(comp_id)
        if not comp:
            return False
        comp.assignments = [a for a in comp.assignments if a["id"] != assignment_id]
        self._save_competitions()
        self._notify()
        return True

    # ── Timeline Events ──

    def add_timeline_event(self, comp_id: str, data: dict) -> dict | None:
        comp = self._find_competition(comp_id)
        if not comp:
            return None
        event = {
            "id": str(uuid.uuid4())[:8],
            "date": data.get("date", ""),
            "title": data.get("title", ""),
            "description": data.get("description", ""),
            "event_type": data.get("event_type", "prep"),
        }
        comp.timeline.append(event)
        comp.timeline.sort(key=lambda e: e.get("date", ""))
        self._save_competitions()
        self._notify()
        return event

    def remove_timeline_event(self, comp_id: str, event_id: str) -> bool:
        comp = self._find_competition(comp_id)
        if not comp:
            return False
        comp.timeline = [e for e in comp.timeline if e["id"] != event_id]
        self._save_competitions()
        self._notify()
        return True

    # ── Competition Record ──

    def update_competition_record(self, comp_id: str, data: dict) -> bool:
        comp = self._find_competition(comp_id)
        if not comp:
            return False
        comp.record = {
            "summary": data.get("summary", ""),
            "ranking": data.get("ranking", ""),
            "wins": data.get("wins", 0),
            "losses": data.get("losses", 0),
            "awards": data.get("awards", ""),
            "photos": data.get("photos", []),
        }
        self._save_competitions()
        self._notify()
        return True

    def _days_until(self, start_date: str, end_date: str = None) -> int | None:
        """Calculate competition day status.
        
        Returns:
            positive: days until competition starts
            0: competition is in progress (between start and end date)
            negative: days since competition ended
            None: no valid date
        """
        if not start_date:
            return None
        try:
            from datetime import date
            today = date.today()
            start = datetime.strptime(start_date, "%Y-%m-%d").date()
            # If end_date exists, use it for the "ended" check
            if end_date:
                end = datetime.strptime(end_date, "%Y-%m-%d").date()
            else:
                end = start  # single-day event
            if today < start:
                return (start - today).days
            elif today <= end:
                return 0  # in progress
            else:
                return (end - today).days  # negative = ended
        except ValueError:
            return None

    # ── TBA Import ──

    def import_competition_from_tba(self, event_data: dict) -> dict | None:
        """Import a competition from TBA event data.
        
        Returns the new competition dict, or None if already imported.
        """
        event_key = event_data.get("key", "")
        if not event_key:
            return None
        # Check for duplicate: notes field stores "tba:<event_key>"
        tba_marker = f"tba:{event_key}"
        for c in self._competitions:
            if c.notes == tba_marker:
                return None  # Already imported
        # Build location from city/state/country
        city = event_data.get("city", "")
        state_prov = event_data.get("state_prov", "")
        country = event_data.get("country", "")
        location_parts = [p for p in [city, state_prov, country] if p]
        location = ", ".join(location_parts)
        # Use short_name if available, otherwise full name
        name = event_data.get("short_name") or event_data.get("name", event_key)
        comp = Competition(
            id=str(uuid.uuid4())[:8],
            name=name,
            start_date=event_data.get("start_date", ""),
            end_date=event_data.get("end_date", ""),
            location=location,
            notes=tba_marker,
        )
        self._competitions.append(comp)
        self._competitions.sort(key=lambda c: c.start_date or "9999")
        self._save_competitions()
        self._notify()
        return {
            "id": comp.id, "name": comp.name,
            "start_date": comp.start_date, "end_date": comp.end_date,
            "location": comp.location, "notes": comp.notes,
        }