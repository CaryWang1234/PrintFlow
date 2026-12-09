"""
XplorePrint - 3D Printer Data Models
FRC Team 11019 Xplore
"""

from dataclasses import dataclass, field
from enum import Enum
from datetime import datetime
from typing import Optional


class PrinterStatus(Enum):
    ONLINE = "online"
    OFFLINE = "offline"
    PRINTING = "printing"
    PAUSED = "paused"
    ERROR = "error"
    IDLE = "idle"
    FINISHING = "finishing"


class PrinterModel(Enum):
    X1C = "X1 Carbon"
    X1 = "X1"
    P1S = "P1S"
    P1S_COMBO = "P1S Combo"
    P1P = "P1P"
    P2S = "P2S"
    A1 = "A1"
    A1_MINI = "A1 Mini"
    H2D = "H2D"
    H2S = "H2S"
    H2C = "H2C"
    X2D = "X2D"
    A2L = "A2L"
    UNKNOWN = "Unknown"


class QueueStatus(Enum):
    WAITING = "waiting"
    PRINTING = "printing"
    COMPLETED = "completed"
    CANCELLED = "cancelled"


class MaterialType(Enum):
    PLA = "PLA"
    PETG = "PETG"
    ABS = "ABS"
    ASA = "ASA"
    TPU = "TPU"
    PC = "PC"
    PA = "PA"
    PVA = "PVA"
    OTHER = "Other"


class PartStatus(Enum):
    NEEDED = "needed"
    PRINTING = "printing"
    DONE = "done"
    INSTALLED = "installed"


class RobotSubsystem(Enum):
    DRIVETRAIN = "Drivetrain"
    INTAKE = "Intake"
    SHOOTER = "Shooter"
    CLIMBER = "Climber"
    ELEVATOR = "Elevator"
    ARM = "Arm"
    BUMPER = "Bumper"
    ELECTRONICS = "Electronics"
    PNEUMATICS = "Pneumatics"
    STRUCTURE = "Structure"
    OTHER = "Other"


@dataclass
class AMSStatus:
    tray_id: int = 0
    color: str = "#CCCCCC"
    material: str = "Unknown"
    temperature: float = 0.0
    humidity: float = 0.0
    remaining: float = 0.0
    linked_filament_id: str = ""
    # Extended FilamentTray metadata
    tray_id_name: str = ""
    tray_sub_brands: str = ""
    tray_weight: str = ""
    tray_diameter: str = ""
    nozzle_temp_min: int = 0
    nozzle_temp_max: int = 0
    bed_temp: str = ""
    bed_temp_type: str = ""
    tray_uuid: str = ""


@dataclass
class Printer:
    id: str
    name: str
    model: PrinterModel = PrinterModel.UNKNOWN
    ip_address: str = ""
    access_code: str = ""
    serial_number: str = ""
    force_raw_mode: bool = False
    # LAN mode default ports (configurable via config.json)
    mqtt_port: int = 8883
    ftp_port: int = 990
    video_port: int = 6000
    status: PrinterStatus = PrinterStatus.OFFLINE
    nozzle_temp: float = 0.0
    target_nozzle_temp: float = 0.0
    bed_temp: float = 0.0
    target_bed_temp: float = 0.0
    chamber_temp: float = 0.0
    print_progress: float = 0.0
    layer_num: int = 0
    total_layers: int = 0
    print_time_remaining: int = 0
    print_time_elapsed: int = 0
    ams_units: list[AMSStatus] = field(default_factory=list)
    current_file: str = ""
    last_updated: datetime = field(default_factory=datetime.now)
    error_message: str = ""
    hms_code: int = 0
    wifi_signal: int = 0
    fan_speed: int = 0
    aux_fan_speed: int = 0
    fan_gear: int = 0
    speed_level: int = 0
    print_speed: int = 100
    nozzle_diameter: float = 0.4
    nozzle_type: str = ""
    light_state: str = ""
    print_type: str = ""
    subtask_name: str = ""


@dataclass
class PrintJob:
    id: str
    printer_id: str
    file_name: str
    started_at: datetime
    completed_at: Optional[datetime] = None
    status: str = "pending"
    material_used: float = 0.0
    print_time: int = 0
    success: bool = False


@dataclass
class QueueItem:
    id: str
    printer_id: str
    file_name: str
    material: str = "PLA"
    color: str = "#3B82F6"
    estimated_time: int = 0
    priority: int = 0
    status: QueueStatus = QueueStatus.WAITING
    created_at: datetime = field(default_factory=datetime.now)
    notes: str = ""
    robot_id: str = ""
    subsystem: str = ""
    assigned_to: str = ""
    part_status: str = "needed"


@dataclass
class PrintHistory:
    id: str
    printer_name: str
    printer_model: str
    file_name: str
    material: str
    started_at: datetime
    completed_at: datetime
    duration: int = 0
    success: bool = True
    layer_count: int = 0
    material_used_grams: float = 0.0
    failure_reason: str = ""


@dataclass
class FilamentStock:
    id: str
    material: str = "PLA"
    brand: str = ""
    color: str = "#3B82F6"
    color_name: str = ""
    total_weight: float = 1000.0
    remaining_weight: float = 1000.0
    price: float = 0.0
    spool_weight: float = 0.0
    purchase_date: str = ""
    notes: str = ""
    low_stock_threshold: float = 200.0
    batch_number: str = ""
    opened_date: str = ""


@dataclass
class FilamentTransaction:
    id: str
    filament_id: str
    type: str              # checkout / return / print
    person: str = ""
    amount: float = 0      # negative = consumed/checked-out, positive = returned
    timestamp: str = ""
    notes: str = ""
    competition_id: str = ""


@dataclass
class TemperatureRecord:
    timestamp: datetime = field(default_factory=datetime.now)
    nozzle_temp: float = 0.0
    bed_temp: float = 0.0
    chamber_temp: float = 0.0


@dataclass
class Robot:
    id: str
    name: str
    year: str = "2026"
    type: str = "competition"
    notes: str = ""


@dataclass
class PartFile:
    filename: str
    path: str = ""
    printer_model: str = ""
    version: str = ""
    upload_date: str = ""

@dataclass
class PartTemplate:
    id: str
    name: str
    category: str = ""
    description: str = ""
    recommended_material: str = "PLA"
    estimated_time: int = 0
    filament_grams: int = 0
    infill: str = "20%"
    wall_loops: int = 3
    notes: str = ""
    files: list[PartFile] = field(default_factory=list)


@dataclass
class CompetitionTask:
    id: str
    name: str
    file_name: str = ""
    part_name: str = ""
    subsystem: str = ""
    priority: int = 0           # 0=normal, 1=high, 2=urgent
    status: str = "needed"      # needed / printing / done
    estimated_time: int = 0     # minutes
    notes: str = ""


@dataclass
class TeamAssignment:
    id: str
    member_name: str
    role: str = ""              # driver / operator / strategist / mechanic / pit_crew / coach / lead
    notes: str = ""


@dataclass
class TimelineEvent:
    id: str
    date: str                   # YYYY-MM-DD
    title: str
    description: str = ""
    event_type: str = "prep"    # prep / match / post / milestone


@dataclass
class CompetitionRecord:
    summary: str = ""
    ranking: str = ""
    wins: int = 0
    losses: int = 0
    awards: str = ""
    photos: list = field(default_factory=list)


@dataclass
class Competition:
    id: str
    name: str
    start_date: str = ""
    end_date: str = ""
    location: str = ""
    notes: str = ""
    tasks: list[dict] = field(default_factory=list)
    assignments: list[dict] = field(default_factory=list)
    timeline: list[dict] = field(default_factory=list)
    record: dict = field(default_factory=dict)
    robot_ids: list[str] = field(default_factory=list)


# ==================== G3D - Git for 3D Prints ====================

@dataclass
class G3DProject:
    id: str
    name: str
    description: str = ""
    created_at: str = ""
    updated_at: str = ""
    default_branch: str = "main"
    file_count: int = 0
    commit_count: int = 0
    visibility: str = "public"
    tags: list = None
    readme: str = ""
    forked_from: str = ""  # 父项目 ID，如果是 fork 出来的


@dataclass
class G3DCommit:
    id: str
    project_id: str
    message: str
    author: str = ""
    timestamp: str = ""
    file_count: int = 0


@dataclass
class G3DAssemblyInfo:
    assembly_name: str = ""
    part_count: int = 0
    parts: list = None
    notes: str = ""