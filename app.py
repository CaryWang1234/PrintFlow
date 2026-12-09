"""
XplorePrint - Main Application
FRC Team 11019 Xplore
3D Printer Management Software for Bambu Lab Printers
"""

import logging
import logging.handlers
import os
import re
import sys
import json
import hashlib
import secrets
import shutil
import time
import functools
from datetime import datetime, timedelta
from flask import Flask, render_template, request, jsonify, Response, send_file, session, redirect, url_for, g
from flask_socketio import SocketIO, disconnect

from printermanager.printermanager import PrinterManager
from printermanager.g3d_manager import g3d_manager
from printermanager.knowledge_base import knowledge_base_manager

# ==================== 彩色日志配置 ====================

LOG_DIR = os.path.join(os.path.dirname(__file__), "data", "logs")
os.makedirs(LOG_DIR, exist_ok=True)

LOG_COLORS = {
    "DEBUG": "\033[90m",
    "INFO": "\033[92m",
    "WARNING": "\033[93m",
    "ERROR": "\033[91m",
    "CRITICAL": "\033[41m\033[97m",
}
RESET = "\033[0m"
TIMESTAMP_COLOR = "\033[96m"
NAME_COLOR = "\033[94m"
MSG_COLOR = "\033[37m"


class ColoredFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        level_color = LOG_COLORS.get(record.levelname, "")
        record.colored_levelname = f"{level_color}{record.levelname:<8}{RESET}"
        record.colored_timestamp = f"{TIMESTAMP_COLOR}{self.formatTime(record, self.datefmt)}{RESET}"
        record.colored_name = f"{NAME_COLOR}{record.name}{RESET}"
        record.colored_msg = f"{MSG_COLOR}{record.getMessage()}{RESET}"
        if record.exc_info and record.exc_info[0]:
            record.colored_exc = f"\033[91m{self.formatException(record.exc_info)}{RESET}"
        else:
            record.colored_exc = ""
        return f"{record.colored_timestamp} [{record.colored_levelname}] {record.colored_name}: {record.colored_msg}"


# 控制台 handler（彩色）
console_handler = logging.StreamHandler(sys.stdout)
console_handler.setLevel(logging.DEBUG)
console_handler.setFormatter(ColoredFormatter(
    "%(colored_timestamp)s [%(colored_levelname)s] %(colored_name)s: %(colored_msg)s"
))


class _WindowsSafeRotatingFileHandler(logging.handlers.RotatingFileHandler):
    """RotatingFileHandler that works on Windows without file-locking errors.

    Standard RotatingFileHandler uses os.rename() which fails on Windows
    when another thread/process holds the file open (e.g. Werkzeug HTTP
    request logging). This implementation uses shutil.copy() + os.remove()
    instead, and gracefully handles PermissionError during rollover.
    """

    def doRollover(self):
        if self.stream:
            self.stream.close()
            self.stream = None
        if self.backupCount > 0:
            for i in range(self.backupCount - 1, 0, -1):
                sfn = self.rotation_filename("%s.%d" % (self.baseFilename, i))
                dfn = self.rotation_filename("%s.%d" % (self.baseFilename, i + 1))
                if os.path.exists(sfn):
                    if os.path.exists(dfn):
                        try:
                            os.remove(dfn)
                        except OSError:
                            pass
                    try:
                        shutil.copy(sfn, dfn)
                        os.remove(sfn)
                    except OSError:
                        pass
            dfn = self.rotation_filename(self.baseFilename + ".1")
            if os.path.exists(dfn):
                try:
                    os.remove(dfn)
                except OSError:
                    pass
            try:
                shutil.copy(self.baseFilename, dfn)
            except OSError:
                pass
        try:
            self.mode = "w"
            self.stream = self._open()
        except OSError:
            pass


# 文件 handler（无颜色，带轮转，Windows 安全）
file_handler = _WindowsSafeRotatingFileHandler(
    os.path.join(LOG_DIR, "xploreprint.log"),
    maxBytes=5 * 1024 * 1024,
    backupCount=5,
    encoding="utf-8",
)
file_handler.setLevel(logging.DEBUG)
file_handler.setFormatter(logging.Formatter(
    "%(asctime)s [%(levelname)-8s] %(name)s: %(message)s"
))

# 应用根 logger
root_logger = logging.getLogger()
root_logger.setLevel(logging.DEBUG)
root_logger.handlers.clear()
root_logger.addHandler(console_handler)
root_logger.addHandler(file_handler)

logger = logging.getLogger(__name__)

# 抑制第三方库的冗余 DEBUG 日志
logging.getLogger("bambulabs_api").setLevel(logging.WARNING)
logging.getLogger("paho").setLevel(logging.WARNING)

app = Flask(__name__, template_folder="web/templates", static_folder="web/static")

# Secret key: use env var in production, fallback to random per-session key
app.config["SECRET_KEY"] = os.environ.get("SECRET_KEY", secrets.token_hex(32))
app.config["TEMPLATES_AUTO_RELOAD"] = True

# WAN mode: enable authentication when exposed to the internet
# Set WAN_MODE=1 environment variable or create data/wan_mode flag file
WAN_MODE = os.environ.get("WAN_MODE", "") == "1" or os.path.exists(
    os.path.join(os.path.dirname(__file__), "data", "wan_mode")
)

# 管理员密钥 — 仅存储加盐哈希值，源码泄露也无法还原明文
# 空哈希表示未设置，需先运行 flask set-admin-key
_ADMIN_SALT = "XplorePrint_G3D_2026_SecureSalt"
_ADMIN_KEY_HASH = ""

def _hash_admin_key(key: str) -> str:
    return hashlib.sha256((key + _ADMIN_SALT).encode()).hexdigest()

def verify_admin_key(key: str) -> bool:
    return _hash_admin_key(key) == _ADMIN_KEY_HASH


def _theme_store_path() -> str:
    return os.path.join(os.path.dirname(__file__), "data", "theme_preferences.json")


def _load_theme_store() -> dict:
    path = _theme_store_path()
    if not os.path.exists(path):
        return {}
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


def _save_theme_store(data: dict):
    path = _theme_store_path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)


# ==================== User Authentication ====================

_USERS_PATH = os.path.join(os.path.dirname(__file__), "data", "users.json")

def _load_users() -> dict:
    if not os.path.exists(_USERS_PATH):
        return {}
    try:
        with open(_USERS_PATH, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}

def _save_users(users: dict):
    os.makedirs(os.path.dirname(_USERS_PATH), exist_ok=True)
    with open(_USERS_PATH, "w", encoding="utf-8") as f:
        json.dump(users, f, ensure_ascii=False, indent=2)

def _hash_password(password: str, salt: str = None) -> tuple:
    """Returns (hash, salt)"""
    if not salt:
        salt = secrets.token_hex(16)
    pw_hash = hashlib.sha256((password + salt).encode()).hexdigest()
    return pw_hash, salt

def _verify_password(password: str, pw_hash: str, salt: str) -> bool:
    computed, _ = _hash_password(password, salt)
    return computed == pw_hash

def _create_user(username: str, password: str, role: str = "user") -> dict:
    users = _load_users()
    if username in users:
        return {"success": False, "message": "User already exists"}
    if not username or not password:
        return {"success": False, "message": "Username and password required"}
    if len(password) < 4:
        return {"success": False, "message": "Password must be at least 4 characters"}
    pw_hash, salt = _hash_password(password)
    users[username] = {
        "password_hash": pw_hash,
        "salt": salt,
        "role": role,
        "created": str(datetime.now()),
    }
    _save_users(users)
    logger.info(f"User created: {username} (role={role})")
    return {"success": True, "message": f"User '{username}' created"}

def _authenticate_user(username: str, password: str) -> bool:
    users = _load_users()
    user = users.get(username)
    if not user:
        return False
    return _verify_password(password, user["password_hash"], user["salt"])

def login_required(f):
    """Decorator to require authentication when WAN_MODE is enabled."""
    @functools.wraps(f)
    def decorated(*args, **kwargs):
        if not WAN_MODE:
            return f(*args, **kwargs)
        if not session.get("authenticated"):
            if request.is_json or request.path.startswith("/api/"):
                return jsonify({"success": False, "message": "Authentication required"}), 401
            return redirect(url_for("login_page"))
        return f(*args, **kwargs)
    return decorated


@app.route("/login")
def login_page():
    if not WAN_MODE:
        return redirect("/")
    if session.get("authenticated"):
        return redirect("/")
    return render_template("login.html"), 200


@app.route("/api/auth/login", methods=["POST"])
def api_login():
    data = request.json or {}
    username = data.get("username", "")
    password = data.get("password", "")
    if _authenticate_user(username, password):
        session["authenticated"] = True
        session["username"] = username
        session.permanent = True
        logger.info(f"User logged in: {username} from {request.remote_addr}")
        return jsonify({"success": True, "username": username})
    return jsonify({"success": False, "message": "Invalid username or password"}), 401


@app.route("/api/auth/logout", methods=["POST"])
def api_logout():
    username = session.get("username", "unknown")
    session.clear()
    logger.info(f"User logged out: {username}")
    return jsonify({"success": True})


@app.route("/api/auth/status", methods=["GET"])
def api_auth_status():
    if not WAN_MODE:
        return jsonify({"wan_mode": False, "authenticated": True})
    return jsonify({
        "wan_mode": True,
        "authenticated": bool(session.get("authenticated")),
        "username": session.get("username"),
    })


@app.route("/api/auth/setup", methods=["POST"])
def api_auth_setup():
    """Create initial admin user. Only works when no users exist."""
    users = _load_users()
    if users:
        return jsonify({"success": False, "message": "Users already configured. Use admin panel to manage users."}), 400
    data = request.json or {}
    username = data.get("username", "")
    password = data.get("password", "")
    result = _create_user(username, password, role="admin")
    if result["success"]:
        session["authenticated"] = True
        session["username"] = username
    return jsonify(result)


@app.route("/api/theme", methods=["GET"])
def get_theme():
    ip = request.remote_addr or "unknown"
    store = _load_theme_store()
    theme = store.get(ip, "auto")
    return jsonify({"success": True, "ip": ip, "theme": theme})


@app.route("/api/theme", methods=["POST"])
def set_theme():
    data = request.json or {}
    theme = data.get("theme", "")
    if theme not in ("light", "dark", "auto"):
        return jsonify({"success": False, "message": "Invalid theme value, options: light, dark, auto", "message_key": "api.theme.invalid"}), 400
    ip = request.remote_addr or "unknown"
    store = _load_theme_store()
    store[ip] = theme
    _save_theme_store(store)
    logger.info(f"Theme set: {ip} → {theme}")
    return jsonify({"success": True, "ip": ip, "theme": theme})

@app.cli.command("set-admin-key")
def set_admin_key():
    """设置或修改管理员密钥 — 用法: flask set-admin-key"""
    import getpass
    print("=" * 50)
    print("  Set G3D Administrator Key")
    print("=" * 50)
    key = getpass.getpass("Please enter the new key: ")
    if not key.strip():
        print("Key cannot be empty")
        return
    confirm = getpass.getpass("Please enter the new key again: ")
    if key != confirm:
        print("The two inputs do not match")
        return
    new_hash = _hash_admin_key(key)
    app_path = os.path.abspath(__file__)
    with open(app_path, "r", encoding="utf-8") as f:
        content = f.read()
    old = '_ADMIN_KEY_HASH = "' + _ADMIN_KEY_HASH + '"'
    new = '_ADMIN_KEY_HASH = "' + new_hash + '"'
    if old not in content:
        print("Hash value configuration line not found, please modify _ADMIN_KEY_HASH manually")
        print(f"   New hash value: {new_hash}")  
        return
    content = content.replace(old, new)
    with open(app_path, "w", encoding="utf-8") as f:
        f.write(content)
    print(f"Administrator key updated successfully")
    print(f"   New hash value: {new_hash}")

socketio = SocketIO(app, cors_allowed_origins="*", async_mode="threading")

# Session lifetime
app.config["PERMANENT_SESSION_LIFETIME"] = timedelta(hours=24)

STORAGE_DIR = os.path.join(os.path.dirname(__file__), "data", "storage")
os.makedirs(STORAGE_DIR, exist_ok=True)

DATA_DIR = os.path.join(os.path.dirname(__file__), "data")


def _storage_path(filename: str) -> str:
    """Return sanitized absolute path for a file in STORAGE_DIR."""
    return os.path.join(STORAGE_DIR, os.path.basename(filename))


def _print_params(data: dict) -> dict:
    """Extract common print parameters from request JSON."""
    return {
        "plate_number": data.get("plate_number", 1),
        "use_ams": data.get("use_ams", True),
        "ams_mapping": data.get("ams_mapping"),
        "flow_calibration": data.get("flow_calibration", True),
    }


manager = PrinterManager()


def on_printer_update(data):
    # data is list[dict] from PrinterManager._notify()
    if isinstance(data, list):
        for p in data:
            logger.debug(f"Printer update: {p.get('serial_number', '?')} - status={p.get('status', '?')}")
        socketio.emit("printer_update", data)
    else:
        logger.debug(f"Printer update: {data.get('serial_number', '?')} - status={data.get('status', '?')}")
        socketio.emit("printer_update", data)


manager.register_callback(on_printer_update)


# ==================== HTTP 请求日志中间件 ====================

# 高频轮询端点（降级为 DEBUG 级别，避免日志噪音）
_POLL_ENDPOINTS = {"/api/stats", "/api/diagnostics/ping", "/api/admin/logs/tail", "/api/logs/view"}


@app.before_request
def _log_request_start():
    g._req_start = time.perf_counter()


@app.after_request
def _log_request_end(response):
    start = getattr(g, "_req_start", None)
    elapsed_ms = round((time.perf_counter() - start) * 1000, 1) if start else 0
    path = request.path
    method = request.method
    status = response.status_code
    ip = request.remote_addr

    # 高频轮询端点用 DEBUG，其余用 INFO
    if path in _POLL_ENDPOINTS or path.startswith("/socket.io/"):
        logger.debug(f"{method} {path} → {status} ({elapsed_ms}ms) [{ip}]")
    else:
        logger.info(f"{method} {path} → {status} ({elapsed_ms}ms) [{ip}]")
    return response


@app.errorhandler(404)
def _handle_404(e):
    logger.warning(f"404 Not Found: {request.method} {request.path}")
    return jsonify({"success": False, "message": "Resource not found"}), 404


@app.errorhandler(500)
def _handle_500(e):
    logger.error(f"500 Internal Error: {request.method} {request.path} - {e}", exc_info=True)
    return jsonify({"success": False, "message": "Internal server error"}), 500


@app.route("/")
@login_required
def index():
    return render_template("index.html", team_name="Xplore", team_number="11019")


# ==================== 打印机 API ====================

@app.route("/api/printers", methods=["GET"])
@login_required
def get_printers():
    return jsonify(manager.get_all_printer_data())


@app.route("/api/printers", methods=["POST"])
@login_required
def add_printer():
    data = request.json
    try:
        printer = manager.add_printer(
            name=data["name"],
            ip_address=data["ip_address"],
            access_code=data["access_code"],
            serial_number=data["serial_number"],
            model=data.get("model", "Unknown"),
            force_raw_mode=bool(data.get("force_raw_mode", False)),
        )
        logger.info(f"Printer added: {data['name']} ({data['ip_address']})")
        return jsonify({"status": "ok", "printer": manager._printer_to_dict(printer)})
    except Exception as e:
        logger.warning(f"Failed to add printer {data.get('name', '?')}: {e}")
        return jsonify({"status": "error", "message": str(e)}), 400


@app.route("/api/printers/<printer_id>", methods=["DELETE"])
@login_required
def remove_printer(printer_id):
    manager.remove_printer(printer_id)
    logger.info(f"Printer removed: {printer_id}")
    return jsonify({"status": "ok"})


@app.route("/api/printers/<printer_id>/connect", methods=["POST"])
@login_required
def connect_printer(printer_id):
    logger.info(f"Connecting printer: {printer_id}")
    manager.connect_printer(printer_id)
    return jsonify({"status": "ok"})


@app.route("/api/printers/<printer_id>/disconnect", methods=["POST"])
@login_required
def disconnect_printer(printer_id):
    logger.info(f"Disconnecting printer: {printer_id}")
    manager.disconnect_printer(printer_id)
    return jsonify({"status": "ok"})


@app.route("/api/printers/<printer_id>/command", methods=["POST"])
@login_required
def send_command(printer_id):
    data = request.json
    command = data.get("command")
    logger.info(f"Sending command to {printer_id}: {command}")
    manager.send_command(printer_id, command, **data.get("params", {}))
    return jsonify({"status": "ok"})


@app.route("/api/printers/<printer_id>/temperature", methods=["GET"])
def get_temperature_history(printer_id):
    limit = request.args.get("limit", 100, type=int)
    return jsonify(manager.get_temperature_history(printer_id, limit))


@app.route("/api/printers/<printer_id>/ams", methods=["GET"])
def get_ams_data(printer_id):
    return jsonify(manager.get_ams_data(printer_id))


@app.route("/api/connect_all", methods=["POST"])
@login_required
def connect_all():
    logger.info("Connecting all printers")
    manager.connect_all()
    return jsonify({"status": "ok"})


@app.route("/api/disconnect_all", methods=["POST"])
@login_required
def disconnect_all():
    logger.info("Disconnecting all printers")
    manager.disconnect_all()
    return jsonify({"status": "ok"})


@app.route("/api/printers/<printer_id>/files", methods=["GET"])
def list_printer_files(printer_id):
    return jsonify(manager.list_printer_files(printer_id))


@app.route("/api/printers/<printer_id>/files/<filename>", methods=["DELETE"])
def delete_printer_file(printer_id, filename):
    return jsonify(manager.delete_printer_file(printer_id, filename))


# ==================== 服务器模型文件存储 API ====================

@app.route("/api/storage/files", methods=["GET"])
@login_required
def list_storage_files():
    files = []
    for fname in os.listdir(STORAGE_DIR):
        fpath = os.path.join(STORAGE_DIR, fname)
        if os.path.isfile(fpath):
            stat = os.stat(fpath)
            ext = os.path.splitext(fname)[1].lower()
            files.append({
                "name": fname,
                "size": stat.st_size,
                "size_mb": round(stat.st_size / 1024 / 1024, 2),
                "modified": stat.st_mtime,
                "ext": ext,
            })
    files.sort(key=lambda x: x["modified"], reverse=True)
    return jsonify(files)


@app.route("/api/storage/upload", methods=["POST"])
@login_required
def upload_to_storage():
    if "file" not in request.files:
        return jsonify({"success": False, "message": "No file selected", "message_key": "api.storage.no_file"}), 400
    file = request.files["file"]
    if not file.filename:
        return jsonify({"success": False, "message": "File name is empty", "message_key": "api.storage.empty_name"}), 400
    safe_name = os.path.basename(file.filename)
    save_path = os.path.join(STORAGE_DIR, safe_name)
    file.save(save_path)
    logger.info(f"Saved to storage: {safe_name} ({os.path.getsize(save_path)} bytes)")
    return jsonify({"success": True, "filename": safe_name, "message": "File saved to server", "message_key": "api.storage.saved"})


@app.route("/api/storage/files/<filename>", methods=["DELETE"])
def delete_storage_file(filename):
    fpath = _storage_path(filename)
    if os.path.exists(fpath):
        os.remove(fpath)
        logger.info(f"Storage file deleted: {filename}")
        return jsonify({"success": True, "message": "Deleted", "message_key": "api.storage.deleted"})
    return jsonify({"success": False, "message": "File not found", "message_key": "api.storage.not_found"}), 404


@app.route("/api/storage/send-to-printer", methods=["POST"])
def send_to_printer():
    data = request.json
    filename = data.get("filename", "")
    printer_id = data.get("printer_id", "")
    if not filename or not printer_id:
        return jsonify({"success": False, "message": "Missing parameters", "message_key": "api.storage.missing_params"}), 400
    fpath = _storage_path(filename)
    if not os.path.exists(fpath):
        return jsonify({"success": False, "message": "Server file not found", "message_key": "api.storage.server_not_found"}), 404
    logger.info(f"Sending file {filename} to printer {printer_id}")
    result = manager.upload_to_printer(printer_id, fpath, filename)
    return jsonify(result)


@app.route("/api/storage/print", methods=["POST"])
def start_print_from_storage():
    data = request.json
    filename = data.get("filename", "")
    printer_id = data.get("printer_id", "")
    if not filename or not printer_id:
        return jsonify({"success": False, "message": "Missing parameters", "message_key": "api.storage.missing_params"}), 400
    fpath = _storage_path(filename)
    if not os.path.exists(fpath):
        return jsonify({"success": False, "message": "Server file not found", "message_key": "api.storage.server_not_found"}), 404
    logger.info(f"Starting print from storage: {filename} on {printer_id}")
    upload_result = manager.upload_to_printer(printer_id, fpath, filename)
    if not upload_result.get("success"):
        return jsonify({"success": False, "message": "Upload to printer failed: " + upload_result.get("message", "Unknown error"), "message_key": "api.storage.upload_failed"})
    return jsonify(manager.start_print(printer_id, filename, **_print_params(data)))


# ==================== 日志导出 API ====================

@app.route("/api/logs/download", methods=["GET"])
def download_logs():
    log_path = os.path.join(LOG_DIR, "xploreprint.log")
    if not os.path.exists(log_path):
        return jsonify({"success": False, "message": "Log file not found", "message_key": "api.logs.not_found"}), 404
    return send_file(log_path, as_attachment=True, download_name="xploreprint.log", mimetype="text/plain")


@app.route("/api/logs/view", methods=["GET"])
def view_logs():
    lines = request.args.get("lines", 200, type=int)
    log_path = os.path.join(LOG_DIR, "xploreprint.log")
    if not os.path.exists(log_path):
        return jsonify({"success": False, "message": "Log file not found", "message_key": "api.logs.not_found"}), 404
    file_size = os.path.getsize(log_path)
    with open(log_path, "r", encoding="utf-8", errors="replace") as f:
        content = f.read()
    all_lines = content.strip().split("\n")
    recent = all_lines[-lines:] if len(all_lines) > lines else all_lines
    return jsonify({
        "success": True,
        "total_lines": len(all_lines),
        "lines": recent,
        "file_size": file_size,
        "file_size_kb": round(file_size / 1024, 1),
    })


@app.route("/api/logs/clear", methods=["POST"])
def clear_logs():
    try:
        # 清空主日志文件
        log_path = os.path.join(LOG_DIR, "xploreprint.log")
        if os.path.exists(log_path):
            with open(log_path, "w", encoding="utf-8") as f:
                f.write("")
        
        # 删除备份日志文件
        for i in range(1, 6):
            backup_path = os.path.join(LOG_DIR, f"xploreprint.log.{i}")
            if os.path.exists(backup_path):
                os.remove(backup_path)
        
        logger.info("All log files cleared by user request")
        return jsonify({
            "success": True,
            "message": "日志已清除",
        })
    except Exception as e:
        logger.error(f"Failed to clear logs: {e}")
        return jsonify({
            "success": False,
            "message": f"清除失败: {str(e)}"
        }), 500


@app.route("/api/team-info", methods=["GET"])
def team_info():
    md_path = os.path.join(os.path.dirname(__file__), "TEAM.md")
    if not os.path.exists(md_path):
        return jsonify({"success": False, "message": "TEAM.md not found", "message_key": "api.team.not_found"}), 404
    with open(md_path, "r", encoding="utf-8") as f:
        raw = f.read()
    html = _markdown_to_html(raw)
    return jsonify({"success": True, "html": html, "raw": raw})


@app.route("/api/team-info", methods=["PUT"])
def team_info_update():
    data = request.json or {}
    if not verify_admin_key(data.get("admin_key", "")):
        return jsonify({"success": False, "message": "Admin key required", "message_key": "api.auth.admin_key_required"}), 403
    md_path = os.path.join(os.path.dirname(__file__), "TEAM.md")
    with open(md_path, "w", encoding="utf-8") as f:
        f.write(data.get("content", ""))
    return jsonify({"success": True, "message": "Team info updated", "message_key": "api.team.updated"})


def _markdown_to_html(md: str) -> str:
    lines = md.split("\n")
    result = []
    i = 0
    in_list = False
    while i < len(lines):
        line = lines[i]
        if line.strip() == "---":
            result.append('<hr class="md-hr">')
            i += 1
            continue
        if line.startswith("### "):
            if in_list:
                result.append("</ul>")
                in_list = False
            result.append(f'<h3 class="md-h3">{_inline_md(line[4:])}</h3>')
            i += 1
            continue
        if line.startswith("## "):
            if in_list:
                result.append("</ul>")
                in_list = False
            result.append(f'<h2 class="md-h2">{_inline_md(line[3:])}</h2>')
            i += 1
            continue
        if line.startswith("# "):
            if in_list:
                result.append("</ul>")
                in_list = False
            result.append(f'<h1 class="md-h1">{_inline_md(line[2:])}</h1>')
            i += 1
            continue
        if line.startswith("- ") or line.startswith("* "):
            if not in_list:
                result.append('<ul class="md-ul">')
                in_list = True
            result.append(f'<li class="md-li">{_inline_md(line[2:])}</li>')
            i += 1
            continue
        if line.strip() == "":
            if in_list:
                result.append("</ul>")
                in_list = False
            i += 1
            continue
        if in_list:
            result.append("</ul>")
            in_list = False
        if line.strip():
            result.append(f'<p class="md-p">{_inline_md(line)}</p>')
        i += 1
    if in_list:
        result.append("</ul>")
    return "\n".join(result)


def _inline_md(text: str) -> str:
    text = re.sub(r'\*\*(.+?)\*\*', r'<strong>\1</strong>', text)
    text = re.sub(r'\*(.+?)\*', r'<em>\1</em>', text)
    text = re.sub(r'\[([^\]]+)\]\(([^)]+)\)', r'<a href="\2" target="_blank" class="md-link">\1</a>', text)
    return text


@app.route("/api/printers/<printer_id>/upload", methods=["POST"])
def upload_to_printer(printer_id):
    if "file" not in request.files:
        return jsonify({"success": False, "message": "No file selected", "message_key": "api.storage.no_file"}), 400
    file = request.files["file"]
    if file.filename == "":
        return jsonify({"success": False, "message": "No file selected", "message_key": "api.storage.no_file"}), 400

    import tempfile
    logger.info(f"Uploading {file.filename} to printer {printer_id}")
    with tempfile.NamedTemporaryFile(delete=False, suffix=os.path.splitext(file.filename)[1]) as tmp:
        file.save(tmp.name)
        result = manager.upload_to_printer(printer_id, tmp.name, file.filename)
    os.unlink(tmp.name)
    logger.info(f"Upload to printer result: {result.get('success', False)}")
    return jsonify(result)


@app.route("/api/printers/<printer_id>/print", methods=["POST"])
def start_print(printer_id):
    data = request.json
    filename = data.get("filename", "")
    if not filename:
        return jsonify({"success": False, "message": "No filename specified", "message_key": "api.storage.no_filename"}), 400
    logger.info(f"Starting print: {filename} on {printer_id}")
    return jsonify(manager.start_print(printer_id, filename, **_print_params(data)))


@app.route("/api/printers/<printer_id>/camera", methods=["GET"])
def get_camera_url(printer_id):
    url = manager.get_camera_url(printer_id)
    return jsonify({"url": url})


@app.route("/api/printers/<printer_id>/video")
def video_stream(printer_id):
    return _snapshot_response(printer_id)


@app.route("/api/printers/<printer_id>/snapshot")
def video_snapshot(printer_id):
    return _snapshot_response(printer_id)


@app.route("/api/inspect/predict", methods=["POST"])
def inspect_predict():
    if "image" not in request.files:
        return jsonify({"success": False, "message": "No image uploaded", "message_key": "api.inspect.no_image"}), 400
    img_file = request.files["image"]
    img_data = img_file.read()
    try:
        import requests as _requests
        resp = _requests.post(
            "http://localhost:5001/predict",
            files={"image": (img_file.filename or "snapshot.jpg", img_data, img_file.content_type or "image/jpeg")},
            timeout=10
        )
        if resp.status_code != 200:
            return jsonify({"success": False, "message": f"Inspection service error: {resp.status_code}", "message_key": "api.inspect.service_error"}), 502
        result = resp.json()
        result["success"] = True
        return jsonify(result)
    except _requests.exceptions.ConnectionError:
        return jsonify({"success": False, "message": "Inspection service not running (localhost:5001)", "message_key": "api.inspect.not_running"}), 503
    except Exception as e:
        logger.error(f"Inspect predict failed: {e}")
        return jsonify({"success": False, "message": f"Inspection request failed: {str(e)}", "message_key": "api.inspect.request_failed"}), 500


@app.route("/api/inspect/latency", methods=["GET"])
def inspect_latency():
    import time
    try:
        import requests as _requests
        t0 = time.perf_counter()
        resp = _requests.get("http://localhost:5001/ping", timeout=5)
        t1 = time.perf_counter()
        rtt_ms = round((t1 - t0) * 1000, 1)
        if resp.status_code == 200:
            data = resp.json()
            return jsonify({
                "success": True,
                "rtt_ms": rtt_ms,
                "message": data.get("message", "pong"),
                "timestamp": data.get("timestamp")
            })
        return jsonify({"success": False, "rtt_ms": rtt_ms, "message": f"CV service error: {resp.status_code}", "message_key": "api.cv.service_error"}), 502
    except _requests.exceptions.ConnectionError:
        return jsonify({"success": False, "rtt_ms": None, "message": "CV inspection service not running", "message_key": "api.cv.not_running"}), 503
    except Exception as e:
        return jsonify({"success": False, "rtt_ms": None, "message": str(e)}), 500


@app.route("/api/inspect/health", methods=["GET"])
def inspect_health():
    try:
        import requests as _requests
        resp = _requests.get("http://localhost:5001/ping", timeout=5)
        if resp.status_code != 200:
            return jsonify({"success": False, "status": "error", "message": f"CV service error: {resp.status_code}", "message_key": "api.cv.service_error"}), 502
        data = resp.json()
        data["success"] = True
        return jsonify(data)
    except _requests.exceptions.ConnectionError:
        return jsonify({"success": False, "status": "offline", "message": "CV inspection service not running", "message_key": "api.cv.not_running"}), 503
    except Exception as e:
        logger.error(f"CV health check failed: {e}")
        return jsonify({"success": False, "status": "error", "message": str(e)}), 500


def _snapshot_response(printer_id):
    client = manager._clients.get(printer_id)
    if not client:
        return "Printer not connected", 404

    frame = client.get_camera_frame()
    if frame:
        return Response(
            frame,
            mimetype='image/jpeg',
            headers={'Cache-Control': 'no-cache, no-store, must-revalidate'}
        )
    return Response(status=502)


@app.route("/api/stats", methods=["GET"])
@login_required
def get_stats():
    return jsonify(manager.get_stats())


@app.route("/api/messages", methods=["GET"])
@login_required
def get_messages():
    return jsonify(manager.get_messages())


# ==================== 打印队列 API ====================

@app.route("/api/queue", methods=["GET"])
@login_required
def get_queue():
    printer_id = request.args.get("printer_id")
    return jsonify(manager.get_queue(printer_id))


@app.route("/api/queue", methods=["POST"])
@login_required
def add_to_queue():
    data = request.json
    try:
        item = manager.add_to_queue(
            printer_id=data["printer_id"],
            file_name=data["file_name"],
            material=data.get("material", "PLA"),
            color=data.get("color", "#3B82F6"),
            estimated_time=data.get("estimated_time", 0),
            priority=data.get("priority", 0),
            notes=data.get("notes", ""),
            robot_id=data.get("robot_id", ""),
            subsystem=data.get("subsystem", ""),
            assigned_to=data.get("assigned_to", ""),
            part_status=data.get("part_status", "needed"),
        )
        return jsonify({"status": "ok", "item": {
            "id": item.id,
            "printer_id": item.printer_id,
            "file_name": item.file_name,
            "material": item.material,
            "priority": item.priority,
            "status": item.status.value,
        }})
    except Exception as e:
        logger.warning(f"Failed to add queue item: {e}")
        return jsonify({"status": "error", "message": str(e)}), 400


@app.route("/api/queue/<queue_id>", methods=["DELETE"])
def remove_from_queue(queue_id):
    logger.debug(f"Removing queue item: {queue_id}")
    manager.remove_from_queue(queue_id)
    return jsonify({"status": "ok"})


@app.route("/api/queue/<queue_id>", methods=["PUT"])
def update_queue_item(queue_id):
    data = request.json
    manager.update_queue_item(queue_id, **data)
    return jsonify({"status": "ok"})


@app.route("/api/queue/clear", methods=["POST"])
def clear_queue():
    printer_id = request.args.get("printer_id")
    logger.info(f"Clearing queue (printer={printer_id or 'all'})")
    manager.clear_queue(printer_id)
    return jsonify({"status": "ok"})


@app.route("/api/queue/sort", methods=["POST"])
def sort_queue():
    data = request.json or {}
    mode = data.get("mode", "default")
    result = manager.sort_queue(mode)
    return jsonify({"status": "ok", "queue": result})


@app.route("/api/queue/reorder", methods=["POST"])
def reorder_queue():
    data = request.json or {}
    ordered_ids = data.get("ordered_ids", [])
    result = manager.reorder_queue(ordered_ids)
    return jsonify({"status": "ok", "queue": result})


# ==================== 智能调度 API ====================

@app.route("/api/schedule/preview", methods=["GET"])
def schedule_preview():
    weights = {}
    for key in ('priority', 'time', 'printer', 'subsystem', 'robot', 'assigned'):
        val = request.args.get(key, type=int)
        if val is not None:
            weights[key] = val
    preview = manager.auto_schedule_preview(weights if weights else None)
    return jsonify(preview)


@app.route("/api/schedule/apply", methods=["POST"])
def schedule_apply():
    data = request.get_json(silent=True) or {}
    weights = data.get('weights', None)
    queue = manager.apply_auto_schedule(weights)
    return jsonify({"status": "ok", "queue": queue})


@app.route("/api/schedule/start", methods=["POST"])
def schedule_start():
    result = manager.start_next_jobs()
    return jsonify(result)


# ==================== 队列文件上传 ====================

@app.route("/api/queue/upload", methods=["POST"])
def upload_queue_file():
    if "file" not in request.files:
        return jsonify({"success": False, "message": "No file selected", "message_key": "api.storage.no_file"}), 400
    file = request.files["file"]
    if file.filename == "":
        return jsonify({"success": False, "message": "No file selected", "message_key": "api.storage.no_file"}), 400

    import uuid as _uuid
    queue_dir = os.path.join(os.path.dirname(__file__), "data", "queue_files")
    os.makedirs(queue_dir, exist_ok=True)
    safe_name = f"{_uuid.uuid4().hex}_{file.filename}"
    save_path = os.path.join(queue_dir, safe_name)
    file.save(save_path)

    material = request.form.get("material", "PLA")
    analysis = None
    fname_lower = file.filename.lower()
    if fname_lower.endswith(".gcode") or fname_lower.endswith(".gcode.3mf"):
        try:
            from printermanager.gcode_parser import quick_analyze
            logger.info(f"Parsing G-code: {file.filename} ({save_path})")
            analysis = quick_analyze(save_path, material)
            logger.info(f"G-code parsed: {analysis}")
        except Exception as e:
            logger.error(f"G-code parse failed for {file.filename}: {e}", exc_info=True)
            analysis = {"error": str(e)}

    return jsonify({
        "success": True,
        "path": save_path,
        "filename": file.filename,
        "analysis": analysis,
    })


# ==================== G-code 解析 ====================

@app.route("/api/gcode/analyze", methods=["POST"])
def analyze_gcode():
    from printermanager.gcode_parser import quick_analyze
    data = request.json or {}
    file_path = data.get("path", "")
    material = data.get("material", "PLA")
    if not file_path:
        return jsonify({"success": False, "message": "No file path provided", "message_key": "api.storage.no_filepath"}), 400
    if not os.path.exists(file_path):
        return jsonify({"success": False, "message": "File not found", "message_key": "api.storage.not_found"}), 404
    try:
        result = quick_analyze(file_path, material)
        return jsonify({"success": True, "analysis": result})
    except Exception as e:
        return jsonify({"success": False, "message": str(e)}), 500


# ==================== 诊断 API ====================

@app.route("/api/diagnostics/ping", methods=["GET"])
def server_ping():
    return jsonify({"status": "ok", "timestamp": time.time(), "message": "pong"})


@app.route("/api/diagnostics/printer-latency", methods=["POST"])
def printer_latency():
    data = request.json or {}
    printer_id = data.get("printer_id", "")
    if not printer_id:
        return jsonify({"success": False, "message": "No printer specified", "message_key": "api.printer.no_printer"}), 400
    t0 = time.time()
    result = manager.test_printer_latency(printer_id)
    elapsed = round((time.time() - t0) * 1000, 1)
    return jsonify({
        "success": result.get("success", False),
        "latency_ms": elapsed,
        "printer_response_ms": result.get("printer_response_ms"),
        "message": result.get("message", ""),
    })


@app.route("/api/printer/<printer_id>/hms", methods=["GET"])
def printer_hms_error(printer_id):
    result = manager.get_hms_error(printer_id)
    return jsonify(result)


# ==================== 打印历史 API ====================

@app.route("/api/history", methods=["GET"])
@login_required
def get_history():
    limit = request.args.get("limit", 50, type=int)
    return jsonify(manager.get_history(limit))


@app.route("/api/history/stats", methods=["GET"])
def get_history_stats():
    return jsonify(manager.get_history_stats())


@app.route("/api/history/export", methods=["GET"])
def export_history():
    csv_data = manager.export_history_csv()
    return Response(
        csv_data,
        mimetype="text/csv",
        headers={"Content-Disposition": "attachment;filename=xploreprint_history.csv"}
    )


@app.route("/api/history/clear", methods=["POST"])
def clear_history():
    manager.clear_history()
    logger.info("Print history cleared")
    return jsonify({"status": "ok"})


# ==================== 耗材预设 API ====================

@app.route("/api/filament-presets", methods=["GET"])
def get_filament_presets():
    presets_path = os.path.join(os.path.dirname(__file__), "data", "bambu_presets.json")
    if not os.path.exists(presets_path):
        return jsonify([])
    with open(presets_path, "r", encoding="utf-8") as f:
        presets = json.load(f)
    return jsonify(presets)


# ==================== 耗材库存 API ====================

@app.route("/api/filaments", methods=["GET"])
@login_required
def get_filaments():
    return jsonify(manager.get_filaments())


@app.route("/api/filaments", methods=["POST"])
@login_required
def add_filament():
    data = request.json
    try:
        filament = manager.add_filament(
            material=data.get("material", "PLA"),
            brand=data.get("brand", ""),
            color=data.get("color", "#3B82F6"),
            color_name=data.get("color_name", ""),
            total_weight=data.get("total_weight", 1000),
            price=data.get("price", 0),
            spool_weight=data.get("spool_weight", 0),
            purchase_date=data.get("purchase_date", ""),
            notes=data.get("notes", ""),
        )
        return jsonify({"status": "ok", "id": filament.id})
    except Exception as e:
        logger.warning(f"Failed to add filament: {e}")
        return jsonify({"status": "error", "message": str(e)}), 400


@app.route("/api/filaments/<filament_id>", methods=["DELETE"])
def remove_filament(filament_id):
    manager.remove_filament(filament_id)
    logger.info(f"Filament removed: {filament_id}")
    return jsonify({"status": "ok"})


@app.route("/api/filaments/<filament_id>", methods=["PUT"])
def update_filament(filament_id):
    data = request.json
    manager.update_filament(filament_id, **data)
    return jsonify({"status": "ok"})


@app.route("/api/filaments/<filament_id>/use", methods=["POST"])
def use_filament(filament_id):
    data = request.json
    amount = data.get("amount", 0)
    manager.use_filament(filament_id, amount)
    return jsonify({"status": "ok"})


@app.route("/api/filaments/<filament_id>/checkout", methods=["POST"])
def checkout_filament(filament_id):
    data = request.json
    person = data.get("person", "").strip()
    amount = data.get("amount", 0)
    if not person or amount <= 0:
        return jsonify({"status": "error", "message": "Person and positive amount required"}), 400
    txn = manager.checkout_filament(filament_id, person, amount,
                                     data.get("notes", ""), data.get("competition_id", ""))
    if txn:
        return jsonify({"status": "ok", "transaction": txn})
    return jsonify({"status": "error", "message": "Filament not found"}), 404


@app.route("/api/filaments/<filament_id>/return", methods=["POST"])
def return_filament(filament_id):
    data = request.json
    person = data.get("person", "").strip()
    amount = data.get("amount", 0)
    if not person or amount <= 0:
        return jsonify({"status": "error", "message": "Person and positive amount required"}), 400
    txn = manager.return_filament(filament_id, person, amount, data.get("notes", ""))
    if txn:
        return jsonify({"status": "ok", "transaction": txn})
    return jsonify({"status": "error", "message": "Filament not found"}), 404


@app.route("/api/filaments/transactions", methods=["GET"])
@login_required
def get_filament_transactions():
    filament_id = request.args.get("filament_id")
    limit = request.args.get("limit", 100, type=int)
    return jsonify(manager.get_transactions(filament_id, limit))


@app.route("/api/filaments/alerts", methods=["GET"])
@login_required
def get_filament_alerts():
    return jsonify(manager.get_low_stock_alerts())


# ==================== AMS - 耗材库同步 API ====================

@app.route("/api/printers/<printer_id>/ams/sync", methods=["POST"])
def sync_ams_to_filaments(printer_id):
    return jsonify(manager.sync_ams_to_filaments(printer_id))


@app.route("/api/printers/<printer_id>/ams/<int:tray_id>/link", methods=["POST"])
def link_ams_to_filament(printer_id, tray_id):
    data = request.json
    filament_id = data.get("filament_id", "")
    if not filament_id:
        return jsonify({"success": False, "message": "No filament ID specified", "message_key": "api.filament.no_filament"}), 400
    return jsonify(manager.link_ams_to_filament(printer_id, tray_id, filament_id))


@app.route("/api/printers/<printer_id>/ams/<int:tray_id>/link", methods=["DELETE"])
def unlink_ams_filament(printer_id, tray_id):
    return jsonify(manager.unlink_ams_filament(printer_id, tray_id))


@app.route("/api/printers/<printer_id>/ams/links", methods=["GET"])
def get_ams_filament_links(printer_id):
    return jsonify(manager.get_ams_filament_links(printer_id))


@app.route("/api/printers/<printer_id>/ams/deduct", methods=["POST"])
def deduct_ams_filament(printer_id):
    data = request.json
    grams = data.get("grams", 0)
    return jsonify(manager.deduct_filament_usage(printer_id, grams))


@app.route("/api/printers/<printer_id>/ams/color", methods=["POST"])
@login_required
def set_ams_tray_color(printer_id):
    data = request.json
    ams_id = data.get("ams_id", 0)
    tray_id = data.get("tray_id", 0)
    color = data.get("color", "#CCCCCC")
    return jsonify(manager.set_ams_tray_color(printer_id, ams_id, tray_id, color))


# ==================== FRC 机器人管理 API ====================

@app.route("/api/robots", methods=["GET"])
@login_required
def get_robots():
    return jsonify(manager.get_robots())


@app.route("/api/robots", methods=["POST"])
@login_required
def add_robot():
    data = request.json
    try:
        robot = manager.add_robot(
            name=data["name"],
            year=data.get("year", "2026"),
            type=data.get("type", "competition"),
            notes=data.get("notes", ""),
        )
        return jsonify({"status": "ok", "id": robot.id})
    except Exception as e:
        logger.warning(f"Failed to add robot: {e}")
        return jsonify({"status": "error", "message": str(e)}), 400


@app.route("/api/robots/<robot_id>", methods=["DELETE"])
def remove_robot(robot_id):
    manager.remove_robot(robot_id)
    logger.info(f"Robot removed: {robot_id}")
    return jsonify({"status": "ok"})


# ==================== FRC 零件库 API ====================

@app.route("/api/parts/library", methods=["GET"])
@login_required
def get_parts_library():
    category = request.args.get("category")
    return jsonify(manager.get_parts_library(category))


@app.route("/api/parts/categories", methods=["GET"])
def get_parts_categories():
    return jsonify(manager.get_parts_categories())


@app.route("/api/parts/library", methods=["POST"])
def add_part_template():
    data = request.json
    if not data.get("name"):
        return jsonify({"status": "error", "message": "Part name cannot be empty", "message_key": "api.part.name_empty"}), 400
    result = manager.add_part_template(data)
    return jsonify({"status": "ok", "part": result})


@app.route("/api/parts/library/<part_id>", methods=["PUT"])
def update_part_template(part_id):
    data = request.json
    result = manager.update_part_template(part_id, data)
    if result is None:
        return jsonify({"status": "error", "message": "Part not found", "message_key": "api.part.not_found"}), 404
    return jsonify({"status": "ok", "part": result})


@app.route("/api/parts/library/<part_id>", methods=["DELETE"])
def delete_part_template(part_id):
    if manager.delete_part_template(part_id):
        return jsonify({"status": "ok"})
    return jsonify({"status": "error", "message": "Part not found", "message_key": "api.part.not_found"}), 404


@app.route("/api/parts/library/<part_id>/files", methods=["POST"])
def upload_part_file(part_id):
    if "file" not in request.files:
        return jsonify({"status": "error", "message": "No file selected", "message_key": "api.storage.no_file"}), 400
    file = request.files["file"]
    if not file.filename:
        return jsonify({"status": "error", "message": "File name is empty", "message_key": "api.storage.empty_name"}), 400
    ext = os.path.splitext(file.filename)[1].lower()
    if ext not in (".gcode", ".3mf"):
        return jsonify({"status": "error", "message": "Only .gcode and .3mf files are supported", "message_key": "api.part.invalid_file_type"}), 400
    part_dir = os.path.join(DATA_DIR, "parts_files", part_id)
    os.makedirs(part_dir, exist_ok=True)
    safe_name = f"{int(time.time()*1000)}_{file.filename}"
    save_path = os.path.join(part_dir, safe_name)
    file.save(save_path)
    printer_model = request.form.get("printer_model", "").strip()
    version = request.form.get("version", "").strip()
    result = manager.upload_part_file(part_id, file.filename, save_path, printer_model, version)
    if result is None:
        os.remove(save_path)
        return jsonify({"status": "error", "message": "Part not found", "message_key": "api.part.not_found"}), 404
    return jsonify({"status": "ok", "part_file": result})


@app.route("/api/parts/library/<part_id>/files/<path:filepath>", methods=["DELETE"])
def delete_part_file(part_id, filepath):
    full_path = os.path.join(DATA_DIR, "parts_files", part_id, filepath)
    if manager.delete_part_file(part_id, full_path):
        if os.path.exists(full_path):
            os.remove(full_path)
        return jsonify({"status": "ok"})
    return jsonify({"status": "error", "message": "File does not exist"}), 404


@app.route("/api/parts/files/<part_id>/<path:filename>", methods=["GET"])
def download_part_file(part_id, filename):
    filepath = os.path.join(DATA_DIR, "parts_files", part_id, filename)
    if not os.path.exists(filepath):
        return jsonify({"status": "error", "message": "File does not exist"}), 404
    return send_file(filepath, as_attachment=True, download_name=os.path.basename(filename))


# ==================== 零件状态看板 API ====================

@app.route("/api/parts/board", methods=["GET"])
def get_parts_board():
    robot_id = request.args.get("robot_id")
    return jsonify(manager.get_parts_board(robot_id))


@app.route("/api/parts/<queue_id>/status", methods=["PUT"])
def update_part_status(queue_id):
    data = request.json
    manager.update_part_status(queue_id, data.get("part_status", "needed"))
    return jsonify({"status": "ok"})


# ==================== 比赛管理 API ====================

@app.route("/api/competitions", methods=["GET"])
@login_required
def get_competitions():
    return jsonify(manager.get_competitions())


@app.route("/api/competitions", methods=["POST"])
def add_competition():
    data = request.json
    try:
        comp = manager.add_competition(
            name=data["name"],
            start_date=data.get("start_date", ""),
            end_date=data.get("end_date", ""),
            location=data.get("location", ""),
            notes=data.get("notes", ""),
        )
        return jsonify({"status": "ok", "id": comp.id})
    except Exception as e:
        logger.warning(f"Failed to add competition: {e}")
        return jsonify({"status": "error", "message": str(e)}), 400


@app.route("/api/competitions/<comp_id>", methods=["DELETE"])
def remove_competition(comp_id):
    manager.remove_competition(comp_id)
    logger.info(f"Competition removed: {comp_id}")
    return jsonify({"status": "ok"})


@app.route("/api/competitions/<comp_id>", methods=["GET"])
@login_required
def get_competition_detail(comp_id):
    detail = manager.get_competition_detail(comp_id)
    if not detail:
        return jsonify({"status": "error", "message": "Not found"}), 404
    return jsonify(detail)


@app.route("/api/competitions/<comp_id>", methods=["PUT"])
def update_competition(comp_id):
    data = request.json
    if manager.update_competition(comp_id, data):
        return jsonify({"status": "ok"})
    return jsonify({"status": "error", "message": "Not found"}), 404


@app.route("/api/competitions/<comp_id>/tasks", methods=["POST"])
def add_competition_task(comp_id):
    data = request.json
    task = manager.add_competition_task(comp_id, data)
    if task:
        return jsonify({"status": "ok", "task": task})
    return jsonify({"status": "error", "message": "Not found"}), 404


@app.route("/api/competitions/<comp_id>/tasks/<task_id>", methods=["PUT"])
def update_competition_task(comp_id, task_id):
    data = request.json
    if manager.update_competition_task(comp_id, task_id, data):
        return jsonify({"status": "ok"})
    return jsonify({"status": "error", "message": "Not found"}), 404


@app.route("/api/competitions/<comp_id>/tasks/<task_id>", methods=["DELETE"])
def remove_competition_task(comp_id, task_id):
    manager.remove_competition_task(comp_id, task_id)
    return jsonify({"status": "ok"})


@app.route("/api/competitions/<comp_id>/assignments", methods=["POST"])
def add_team_assignment(comp_id):
    data = request.json
    assignment = manager.add_team_assignment(comp_id, data)
    if assignment:
        return jsonify({"status": "ok", "assignment": assignment})
    return jsonify({"status": "error", "message": "Not found"}), 404


@app.route("/api/competitions/<comp_id>/assignments/<assignment_id>", methods=["DELETE"])
def remove_team_assignment(comp_id, assignment_id):
    manager.remove_team_assignment(comp_id, assignment_id)
    return jsonify({"status": "ok"})


@app.route("/api/competitions/<comp_id>/timeline", methods=["POST"])
def add_timeline_event(comp_id):
    data = request.json
    event = manager.add_timeline_event(comp_id, data)
    if event:
        return jsonify({"status": "ok", "event": event})
    return jsonify({"status": "error", "message": "Not found"}), 404


@app.route("/api/competitions/<comp_id>/timeline/<event_id>", methods=["DELETE"])
def remove_timeline_event(comp_id, event_id):
    manager.remove_timeline_event(comp_id, event_id)
    return jsonify({"status": "ok"})


@app.route("/api/competitions/<comp_id>/record", methods=["PUT"])
def update_competition_record(comp_id):
    data = request.json
    if manager.update_competition_record(comp_id, data):
        return jsonify({"status": "ok"})
    return jsonify({"status": "error", "message": "Not found"}), 404


# ==================== TBA (The Blue Alliance) API ====================

def _load_tba_api_key() -> str:
    config_path = os.path.join(os.path.dirname(__file__), "config.json")
    if os.path.exists(config_path):
        with open(config_path, "r", encoding="utf-8") as f:
            config = json.load(f)
        return config.get("tba_api_key", "")
    return ""


def _save_tba_api_key(api_key: str):
    config_path = os.path.join(os.path.dirname(__file__), "config.json")
    config = {}
    if os.path.exists(config_path):
        with open(config_path, "r", encoding="utf-8") as f:
            config = json.load(f)
    config["tba_api_key"] = api_key
    with open(config_path, "w", encoding="utf-8") as f:
        json.dump(config, f, indent=2, ensure_ascii=False)


@app.route("/api/tba/config", methods=["GET"])
@login_required
def get_tba_config():
    key = _load_tba_api_key()
    return jsonify({"has_key": bool(key), "key_preview": (key[:4] + "...") if len(key) > 4 else ""})


@app.route("/api/tba/config", methods=["POST"])
def save_tba_config():
    data = request.json
    api_key = data.get("api_key", "").strip()
    _save_tba_api_key(api_key)
    logger.info(f"TBA API key {'set' if api_key else 'cleared'}")
    return jsonify({"status": "ok", "has_key": bool(api_key)})


@app.route("/api/tba/events", methods=["GET"])
@login_required
def get_tba_events():
    from printermanager.tba_client import TBAClient
    year = request.args.get("year", str(datetime.now().year))
    try:
        year = int(year)
    except ValueError:
        return jsonify({"status": "error", "message": "Invalid year"}), 400
    api_key = _load_tba_api_key()
    if not api_key:
        return jsonify({"status": "error", "message": "TBA API key not configured"}), 400
    try:
        client = TBAClient(api_key)
        events = client.get_team_events(year)
        # Get list of already-imported event keys
        existing_comps = manager.get_competitions()
        imported_keys = set()
        for comp in existing_comps:
            notes = comp.get("notes", "")
            if notes.startswith("tba:"):
                imported_keys.add(notes[4:])
        # Mark already-imported events
        result = []
        for ev in events:
            ev["already_imported"] = ev.get("key", "") in imported_keys
            result.append(ev)
        return jsonify(result)
    except ValueError as e:
        return jsonify({"status": "error", "message": str(e)}), 401
    except ConnectionError as e:
        return jsonify({"status": "error", "message": str(e)}), 502
    except Exception as e:
        logger.error(f"TBA events fetch failed: {e}")
        return jsonify({"status": "error", "message": str(e)}), 500


@app.route("/api/tba/import", methods=["POST"])
def import_tba_event():
    from printermanager.tba_client import TBAClient
    data = request.json
    event_key = data.get("event_key", "").strip()
    if not event_key:
        return jsonify({"status": "error", "message": "event_key required"}), 400
    api_key = _load_tba_api_key()
    if not api_key:
        return jsonify({"status": "error", "message": "TBA API key not configured"}), 400
    try:
        client = TBAClient(api_key)
        event_info = client.get_event_info(event_key)
        if not event_info:
            return jsonify({"status": "error", "message": "Event not found on TBA"}), 404
        comp = manager.import_competition_from_tba(event_info)
        if comp is None:
            return jsonify({"status": "error", "message": "Event already imported"}), 409
        logger.info(f"TBA event imported: {event_key}")
        return jsonify({"status": "ok", "competition": comp})
    except ValueError as e:
        return jsonify({"status": "error", "message": str(e)}), 401
    except ConnectionError as e:
        return jsonify({"status": "error", "message": str(e)}), 502
    except Exception as e:
        logger.error(f"TBA import failed: {e}")
        return jsonify({"status": "error", "message": str(e)}), 500


@app.route("/api/competitions/<comp_id>/tba/sync", methods=["POST"])
@login_required
def sync_tba_competition_data(comp_id):
    """Sync competition data from TBA (W-L-T record, rankings, awards)."""
    from printermanager.tba_client import TBAClient
    # Find the competition
    comp = manager._find_competition(comp_id)
    if not comp:
        return jsonify({"status": "error", "message": "Competition not found"}), 404
    # Extract TBA event key from notes
    notes = comp.get("notes", "") if isinstance(comp, dict) else getattr(comp, "notes", "")
    if not notes.startswith("tba:"):
        return jsonify({"status": "error", "message_key": "tba.not_linked"}), 400
    event_key = notes[4:]
    api_key = _load_tba_api_key()
    if not api_key:
        return jsonify({"status": "error", "message_key": "tba.key_required"}), 400
    try:
        client = TBAClient(api_key)
        # Fetch all data in parallel-like fashion
        status = client.get_team_event_status(event_key)
        rankings = client.get_event_rankings(event_key)
        awards = client.get_event_awards(event_key)
        
        # Build updated record
        record = comp.get("record", {}) if isinstance(comp, dict) else getattr(comp, "record", {})
        if not record:
            record = {}
        
        # Update wins/losses/ties from qualification record
        if status and status.get("qual_record"):
            qr = status["qual_record"]
            record["wins"] = qr.get("wins", 0)
            record["losses"] = qr.get("losses", 0)
            record["ties"] = qr.get("ties", 0)
            record["qual_rank"] = qr.get("rank", 0)
            record["ccwm"] = qr.get("ccwm", 0)
        
        # Update playoff record
        if status and status.get("playoff_record"):
            pr = status["playoff_record"]
            record["playoff_wins"] = pr.get("wins", 0)
            record["playoff_losses"] = pr.get("losses", 0)
            record["playoff_ties"] = pr.get("ties", 0)
            record["playoff_status"] = pr.get("status", "")
            record["playoff_level"] = pr.get("level", "")
        
        # Update ranking info
        if rankings and rankings.get("team_ranking"):
            tr = rankings["team_ranking"]
            record["ranking"] = f"#{tr['rank']}/{rankings['total_teams']}"
            record["total_teams"] = rankings["total_teams"]
            record["matches_played"] = tr.get("matches_played", 0)
            record["dq"] = tr.get("dq", 0)
        
        # Update awards
        if status and status.get("awards"):
            award_names = [a["name"] for a in status["awards"] if a.get("name")]
            if award_names:
                record["awards"] = "; ".join(award_names)
        
        # Update alliance info
        if status and status.get("alliance"):
            alliance = status["alliance"]
            record["alliance_number"] = alliance.get("number", 0)
            record["alliance_pick"] = alliance.get("pick", 0)
        
        # Mark sync timestamp
        record["tba_synced_at"] = datetime.now().isoformat()
        
        # Save the updated record
        if isinstance(comp, dict):
            comp["record"] = record
            manager._save_competitions()
        else:
            comp.record = record
            manager._save_competitions()
        manager._notify()
        
        logger.info(f"TBA data synced for competition {comp_id} (event: {event_key})")
        return jsonify({
            "status": "ok",
            "record": record,
            "event_key": event_key,
        })
    except ValueError as e:
        return jsonify({"status": "error", "message": str(e)}), 401
    except ConnectionError as e:
        return jsonify({"status": "error", "message": str(e)}), 502
    except Exception as e:
        logger.error(f"TBA sync failed: {e}")
        return jsonify({"status": "error", "message": str(e)}), 500


# ==================== 赛场工具 API ====================

@app.route("/api/competition/drives", methods=["GET"])
def get_drives():
    import subprocess
    try:
        result = subprocess.run(
            [
                "powershell", "-NoProfile", "-Command",
                "Get-WmiObject Win32_LogicalDisk -Filter 'DriveType=2' | "
                "Select-Object DeviceID, VolumeName, "
                "@{N='FreeSpaceGB';E={[math]::Round($_.FreeSpace/1GB,1)}}, "
                "@{N='SizeGB';E={[math]::Round($_.Size/1GB,1)}} | "
                "ConvertTo-Json"
            ],
            capture_output=True, text=True, timeout=10
        )
        if result.returncode != 0:
            return jsonify({"success": False, "message": "Drive detection failed", "drives": []})
        raw = result.stdout.strip()
        if not raw:
            drives = []
        else:
            parsed = json.loads(raw)
            drives = [parsed] if isinstance(parsed, dict) else parsed
        return jsonify({"success": True, "drives": drives})
    except Exception as e:
        logger.error(f"Failed to detect drives: {e}")
        return jsonify({"success": False, "message": str(e), "drives": []})


@app.route("/api/competition/export", methods=["POST"])
def export_to_sd():
    data = request.json
    drive = data.get("drive", "")
    filenames = data.get("filenames", [])
    target_path = data.get("target_path", "").strip().strip("\\").strip("/")

    if not drive:
        return jsonify({"success": False, "message": "Did not select a target drive"}), 400
    if not filenames:
        return jsonify({"success": False, "message": "No files selected"}), 400
    if not os.path.exists(drive):
        return jsonify({"success": False, "message": f"Drive {drive} does not exist"}), 404

    if target_path:
        export_dir = os.path.join(drive, target_path)
    else:
        export_dir = drive.rstrip("\\") + "\\"
    os.makedirs(export_dir, exist_ok=True)

    copied = []
    failed = []
    total_size = 0

    for fname in filenames:
        src = _storage_path(fname)
        dst = os.path.join(export_dir, os.path.basename(fname))
        if not os.path.exists(src):
            failed.append({"name": fname, "reason": "Source file does not exist"})
            continue
        try:
            shutil.copy2(src, dst)
            fsize = os.path.getsize(dst)
            total_size += fsize
            copied.append({"name": fname, "size_mb": round(fsize / 1024 / 1024, 2)})
            logger.info(f"Exported {fname} to {drive}")
        except Exception as e:
            failed.append({"name": fname, "reason": str(e)})
            logger.error(f"Export failed: {fname} -> {drive}: {e}")

    return jsonify({
        "success": True,
        "export_dir": export_dir,
        "copied": copied,
        "failed": failed,
        "total_size_mb": round(total_size / 1024 / 1024, 2),
        "message": f"Export completed: {len(copied)} successful, {len(failed)} failed",
    })


@app.route("/api/competition/health", methods=["GET"])
def competition_health_check():
    results = []
    printers = manager.get_all_printer_data()
    for p in printers:
        issues = []
        if p.get("status") == "offline":
            issues.append("Printer is offline")
        if p.get("hms_code", 0) != 0:
            issues.append(f"HMS error: {p.get('hms_code')}")
        if p.get("status") == "error":
            issues.append("Printer is in error state")
        results.append({
            "name": p.get("name", "Unknown"),
            "status": p.get("status", "offline"),
            "healthy": len(issues) == 0,
            "issues": issues,
            "nozzle_temp": p.get("nozzle_temp", 0),
            "bed_temp": p.get("bed_temp", 0),
            "print_progress": p.get("print_progress", 0),
        })

    storage_files = len(os.listdir(STORAGE_DIR)) if os.path.exists(STORAGE_DIR) else 0
    return jsonify({
        "success": True,
        "printers": results,
        "storage_files": storage_files,
        "total_printers": len(results),
        "healthy_printers": sum(1 for r in results if r["healthy"]),
    })


# ==================== G3D - Git for 3D Prints API ====================

@app.route("/api/g3d/projects", methods=["GET"])
@login_required
def g3d_list_projects():
    return jsonify(g3d_manager.get_projects())


@app.route("/api/g3d/projects", methods=["POST"])
def g3d_create_project():
    data = request.json
    if not data or not data.get("name"):
        return jsonify({"success": False, "message": "project name should not be empty"}), 400
    project = g3d_manager.create_project(
        name=data["name"],
        description=data.get("description", ""),
    )
    logger.info(f"G3D project created: {data['name']} (id={project.get('id', '?')})")
    return jsonify({"success": True, "project": project})


@app.route("/api/g3d/projects/<project_id>", methods=["GET"])
def g3d_get_project(project_id):
    project = g3d_manager.get_project(project_id)
    if not project:
        return jsonify({"success": False, "message": "project does not exist"}), 404
    return jsonify(project)


@app.route("/api/g3d/projects/<project_id>", methods=["PUT"])
def g3d_update_project(project_id):
    data = request.json
    project = g3d_manager.update_project(
        project_id,
        name=data.get("name"),
        description=data.get("description"),
    )
    if not project:
        return jsonify({"success": False, "message": "project does not exist"}), 404
    return jsonify({"success": True, "project": project})


@app.route("/api/g3d/projects/<project_id>", methods=["DELETE"])
def g3d_delete_project(project_id):
    data = request.json or {}
    if not verify_admin_key(data.get("admin_key", "")):
        return jsonify({"success": False, "message": "Admin key incorrect"}), 403
    ok = g3d_manager.delete_project(project_id)
    if not ok:
        return jsonify({"success": False, "message": "project does not exist"}), 404
    logger.info(f"G3D project deleted: {project_id}")
    return jsonify({"success": True, "message": "project deleted"})


@app.route("/api/g3d/projects/<project_id>/upload", methods=["POST"])
def g3d_upload_file(project_id):
    if "file" not in request.files:
        return jsonify({"success": False, "message": "file should not be empty"}), 400
    file = request.files["file"]
    if not file.filename:
        return jsonify({"success": False, "message": "file name should not be empty"}), 400
    result = g3d_manager.upload_file(project_id, file, file.filename)
    logger.info(f"G3D file uploaded to project {project_id}: {file.filename}")
    return jsonify(result)


@app.route("/api/g3d/projects/<project_id>/commits", methods=["GET"])
def g3d_get_commits(project_id):
    return jsonify(g3d_manager.get_commits(project_id))


@app.route("/api/g3d/projects/<project_id>/commits", methods=["POST"])
def g3d_create_commit(project_id):
    data = request.json
    if not data or not data.get("message"):
        return jsonify({"success": False, "message": "commit message should not be empty"}), 400
    result = g3d_manager.commit(
        project_id,
        message=data["message"],
        author=data.get("author", ""),
    )
    logger.info(f"G3D commit created in {project_id}: {data['message']}")
    return jsonify(result)


@app.route("/api/g3d/projects/<project_id>/commits/<commit_id>", methods=["DELETE"])
def g3d_delete_commit(project_id, commit_id):
    data = request.json or {}
    if not verify_admin_key(data.get("admin_key", "")):
        return jsonify({"success": False, "message": "Admin key incorrect"}), 403
    result = g3d_manager.delete_commit(project_id, commit_id)
    return jsonify(result)


@app.route("/api/g3d/projects/<project_id>/commits/<commit_id>/files", methods=["GET"])
def g3d_get_commit_files(project_id, commit_id):
    return jsonify(g3d_manager.get_commit_files(project_id, commit_id))


@app.route("/api/g3d/projects/<project_id>/download/<path:filename>")
def g3d_download_file(project_id, filename):
    commit_id = request.args.get("commit_id")
    fpath = g3d_manager.download_file(project_id, filename, commit_id)
    if not fpath:
        return jsonify({"success": False, "message": "file does not exist"}), 404
    return send_file(fpath, as_attachment=True, download_name=os.path.basename(filename))


@app.route("/api/g3d/projects/<project_id>/staging", methods=["GET"])
def g3d_get_staging(project_id):
    return jsonify(g3d_manager.get_staging_files(project_id))


@app.route("/api/g3d/projects/<project_id>/staging", methods=["DELETE"])
def g3d_clear_staging(project_id):
    return jsonify(g3d_manager.clear_staging(project_id))


@app.route("/api/g3d/projects/<project_id>/staging/<path:filename>", methods=["DELETE"])
def g3d_remove_staging_file(project_id, filename):
    return jsonify(g3d_manager.remove_staging_file(project_id, filename))


@app.route("/api/g3d/projects/<project_id>/files/<path:filename>", methods=["DELETE"])
def g3d_delete_file(project_id, filename):
    data = request.json or {}
    if not verify_admin_key(data.get("admin_key", "")):
        return jsonify({"success": False, "message": "Admin key incorrect"}), 403
    return jsonify(g3d_manager.delete_file(project_id, filename))


@app.route("/api/g3d/projects/<project_id>/readme", methods=["PUT"])
def g3d_update_readme(project_id):
    data = request.json
    if data is None:
        return jsonify({"success": False, "message": "request body should not be empty"}), 400
    return jsonify(g3d_manager.update_readme(project_id, data.get("readme", "")))


@app.route("/api/g3d/projects/<project_id>/visibility", methods=["PUT"])
def g3d_update_visibility(project_id):
    data = request.json
    if not data or not data.get("visibility"):
        return jsonify({"success": False, "message": "visibility should not be empty"}), 400
    return jsonify(g3d_manager.update_visibility(project_id, data["visibility"]))


@app.route("/api/g3d/projects/<project_id>/tags", methods=["PUT"])
def g3d_update_tags(project_id):
    data = request.json
    if not data or "tags" not in data:
        return jsonify({"success": False, "message": "tags should not be empty"}), 400
    return jsonify(g3d_manager.update_tags(project_id, data["tags"]))


@app.route("/api/g3d/projects/<project_id>/assembly", methods=["GET"])
def g3d_get_assemblies(project_id):
    assemblies = g3d_manager._get_assemblies(project_id)
    return jsonify(assemblies)


@app.route("/api/g3d/projects/<project_id>/assembly", methods=["POST"])
def g3d_add_assembly(project_id):
    data = request.json
    if not data:
        return jsonify({"success": False, "message": "request body should not be empty"}), 400
    return jsonify(g3d_manager.add_assembly(project_id, data))


@app.route("/api/g3d/projects/<project_id>/assembly/<assembly_id>", methods=["PUT"])
def g3d_update_assembly(project_id, assembly_id):
    data = request.json
    if not data:
        return jsonify({"success": False, "message": "request body should not be empty"}), 400
    return jsonify(g3d_manager.update_assembly(project_id, assembly_id, data))


@app.route("/api/g3d/projects/<project_id>/assembly/<assembly_id>", methods=["DELETE"])
def g3d_delete_assembly(project_id, assembly_id):
    return jsonify(g3d_manager.delete_assembly(project_id, assembly_id))


@app.route("/api/g3d/projects/<project_id>/fork", methods=["POST"])
def g3d_fork_project(project_id):
    data = request.json or {}
    new_name = data.get("name", "").strip() or None
    result = g3d_manager.fork_project(project_id, new_name)
    if not result.get("success"):
        return jsonify(result), 400
    logger.info(f"G3D project forked: {project_id} -> {new_name or 'auto-name'}")
    return jsonify(result)


@app.route("/api/g3d/projects/<source_id>/diff/<target_id>", methods=["GET"])
def g3d_get_diff(source_id, target_id):
    diff = g3d_manager.get_diff(source_id, target_id)
    return jsonify(diff)


@app.route("/api/g3d/projects/<target_id>/merge", methods=["POST"])
def g3d_merge_project(target_id):
    data = request.json
    if not data or not data.get("source_id"):
        return jsonify({"success": False, "message": "missing source_id"}), 400
    if not data.get("message"):
        return jsonify({"success": False, "message": "merge message should not be empty"}), 400
    result = g3d_manager.merge_project(
        source_id=data["source_id"],
        target_id=target_id,
        message=data["message"],
        author=data.get("author", ""),
    )
    if not result.get("success"):
        return jsonify(result), 400
    logger.info(f"G3D merge: {data['source_id']} -> {target_id}")
    return jsonify(result)


@socketio.on("connect")
def handle_connect(auth=None):
    if WAN_MODE and not session.get("authenticated"):
        logger.warning(f"WebSocket connection rejected (unauthenticated) from {request.remote_addr}")
        disconnect()
        return False
    logger.debug(f"WebSocket client connected from {request.remote_addr}")
    socketio.emit("printer_update", manager.get_all_printer_data())




# ==================== 管理员 CLI API ====================

@app.route("/api/admin/verify", methods=["POST"])
def admin_verify_key():
    data = request.json or {}
    key = data.get("key", "")
    if verify_admin_key(key):
        return jsonify({"success": True, "message": "key verification successful"})
    return jsonify({"success": False, "message": "invalid key"}), 403


@app.route("/api/admin/passwd", methods=["POST"])
def admin_change_password():
    data = request.json or {}
    old_key = data.get("old_key", "")
    new_key = data.get("new_key", "")

    if not verify_admin_key(old_key):
        return jsonify({"success": False, "message": "current key is incorrect"}), 403
    if not new_key.strip():
        return jsonify({"success": False, "message": "new key should not be empty"}), 400
    if len(new_key) < 4:
        return jsonify({"success": False, "message": "new key should be at least 4 characters long"}), 400

    new_hash = _hash_admin_key(new_key)
    app_path = os.path.abspath(__file__)
    with open(app_path, "r", encoding="utf-8") as f:
        content2 = f.read()
    pattern = r'_ADMIN_KEY_HASH\s*=\s*"[a-f0-9]*"'
    match = re.search(pattern, content2)
    if not match:
        return jsonify({"success": False, "message": "unable to find hash value configuration line"}), 500

    old_line = match.group(0)
    new_line = f'_ADMIN_KEY_HASH = "{new_hash}"'
    content2 = content2.replace(old_line, new_line)
    with open(app_path, "w", encoding="utf-8") as f:
        f.write(content2)

    global _ADMIN_KEY_HASH
    _ADMIN_KEY_HASH = new_hash
    logger.info("管理员密钥已通过 CLI 更新")
    return jsonify({"success": True, "message": "admin key updated successfully"})


@app.route("/api/admin/status", methods=["GET"])
@login_required
def admin_status():
    import platform
    log_path = os.path.join(LOG_DIR, "xploreprint.log")
    log_size_kb = round(os.path.getsize(log_path) / 1024, 1) if os.path.exists(log_path) else 0
    return jsonify({
        "hostname": platform.node(),
        "os": f"{platform.system()} {platform.release()}",
        "python": f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}",
        "log_dir": LOG_DIR,
        "log_size_kb": log_size_kb,
    })


@app.route("/api/admin/config", methods=["GET"])
@login_required
def admin_config():
    config_path = os.path.join(os.path.dirname(__file__), "config.json")
    printers = []
    if os.path.exists(config_path):
        with open(config_path, "r", encoding="utf-8") as f:
            config = json.load(f)
        printers = config.get("printers", [])
    return jsonify({
        "printer_count": len(printers),
        "printers": printers,
        "data_dir": os.path.join(os.path.dirname(__file__), "data"),
        "log_dir": LOG_DIR,
        "main_port": os.environ.get("PORT", "5000"),
    })


@app.route("/api/admin/disk", methods=["GET"])
def admin_disk():
    import shutil
    data_path = os.path.join(os.path.dirname(__file__), "data")
    total, used, free = shutil.disk_usage(data_path)

    log_dir_size = 0
    log_path = os.path.join(LOG_DIR, "xploreprint.log")
    if os.path.exists(log_path):
        log_dir_size = os.path.getsize(log_path)
    for fname in os.listdir(LOG_DIR):
        fpath = os.path.join(LOG_DIR, fname)
        if os.path.isfile(fpath):
            log_dir_size += os.path.getsize(fpath)

    return jsonify({
        "data_path": data_path,
        "total": total,
        "used": used,
        "free": free,
        "log_dir_size": log_dir_size,
    })


@app.route("/api/admin/datadir", methods=["GET"])
def admin_datadir():
    data_path = os.path.join(os.path.dirname(__file__), "data")
    entries = []
    for fname in sorted(os.listdir(data_path)):
        fpath = os.path.join(data_path, fname)
        if os.path.isfile(fpath):
            entries.append({
                "name": fname,
                "type": "file",
                "size": os.path.getsize(fpath),
            })
        elif os.path.isdir(fpath):
            total_size = 0
            for root, dirs, files in os.walk(fpath):
                for ff in files:
                    fp = os.path.join(root, ff)
                    if os.path.isfile(fp):
                        total_size += os.path.getsize(fp)
            entries.append({
                "name": fname + "/",
                "type": "dir",
                "size": total_size,
            })
    return jsonify({"entries": entries})


@app.route("/api/admin/logs/tail", methods=["GET"])
def admin_logs_tail():
    offset = request.args.get("offset", 0, type=int)
    log_path = os.path.join(LOG_DIR, "xploreprint.log")
    if not os.path.exists(log_path):
        return jsonify({"file_size": 0, "new_lines": [], "error": "log file does not exist"}), 404

    file_size = os.path.getsize(log_path)
    new_lines = []
    if offset < file_size:
        with open(log_path, "r", encoding="utf-8", errors="replace") as f:
            f.seek(offset)
            new_data = f.read(file_size - offset)
        new_lines = [l for l in new_data.split("\n") if l.strip()]
    elif offset > file_size:
        offset = 0

    return jsonify({"file_size": file_size, "new_lines": new_lines})

# ==================== HMS 图书馆 API ====================

@app.route("/api/hms-library", methods=["GET"])
def get_hms_library():
    """Return all HMS codes from hms_codes.json, with optional search filter."""
    json_path = os.path.join(os.path.dirname(__file__), "printermanager", "hms_codes.json")
    if not os.path.exists(json_path):
        return jsonify({"success": False, "message": "HMS database not found"}), 404

    try:
        with open(json_path, encoding="utf-8") as f:
            data = json.load(f)
    except Exception as e:
        return jsonify({"success": False, "message": f"load failed: {e}"}), 500

    search = request.args.get("search", "").strip().lower()
    if search:
        data = [
            entry for entry in data
            if search in entry.get("hms_code", "").lower()
            or search in entry.get("description", "").lower()
            or any(search in p.lower() for p in entry.get("printers", []))
        ]

    count = len(data)
    return jsonify({"success": True, "total": count, "codes": data})

# ==================== Knowledge Base API ====================

@app.route("/api/knowledge/status", methods=["GET"])
@login_required
def kb_status():
    return jsonify(knowledge_base_manager.get_status())

@app.route("/api/knowledge/files", methods=["GET"])
@login_required
def kb_list_files():
    files = knowledge_base_manager.list_files()
    return jsonify({"success": True, "files": files})

@app.route("/api/knowledge/upload", methods=["POST"])
@login_required
def kb_upload():
    if "file" not in request.files:
        return jsonify({"success": False, "message": "No file provided"}), 400
    f = request.files["file"]
    if not f.filename:
        return jsonify({"success": False, "message": "Empty filename"}), 400
    result = knowledge_base_manager.add_file(f, f.filename)
    status_code = 200 if result["success"] else 400
    return jsonify(result), status_code

@app.route("/api/knowledge/file/<filename>", methods=["DELETE"])
@login_required
def kb_delete_file(filename):
    result = knowledge_base_manager.remove_file(filename)
    return jsonify(result)

@app.route("/api/knowledge/query", methods=["POST"])
@login_required
def kb_query():
    data = request.json or {}
    query_text = data.get("query", "").strip()
    top_k = data.get("top_k", 5)
    result = knowledge_base_manager.query(query_text, top_k)
    return jsonify(result)

@app.route("/api/knowledge/indexing", methods=["GET"])
@login_required
def kb_indexing_status():
    try:
        tasks = knowledge_base_manager.get_indexing_status()
        return jsonify({"success": True, "tasks": tasks})
    except Exception as e:
        logger.error(f"KB indexing status error: {e}")
        return jsonify({"success": True, "tasks": []})

@app.route("/api/knowledge/export", methods=["GET"])
@login_required
def kb_export():
    logger.info("KB export requested")
    try:
        result = knowledge_base_manager.export_knowledge_base()
        if not result.get("success"):
            logger.warning(f"KB export failed: {result.get('message')}")
            return jsonify(result), 400
        from flask import Response
        import json as json_mod
        content = json_mod.dumps(result["data"], ensure_ascii=False, indent=2)
        logger.info(f"KB export success, size={len(content)} bytes")
        return Response(
            content,
            mimetype="application/json",
            headers={"Content-Disposition": "attachment; filename=knowledge_base_export.json"}
        )
    except Exception as e:
        logger.error(f"KB export error: {e}")
        return jsonify({"success": False, "message": str(e)}), 500

if __name__ == "__main__":
    port = int(os.environ.get("PORT", 5000))
    debug_mode = os.environ.get("DEBUG", "0") == "1"
    logger.info(f"XplorePrint starting on port {port}")
    logger.info(f"WAN mode: {'ENABLED' if WAN_MODE else 'disabled'}")
    logger.debug("Debug logging enabled - verbose output active")
    logger.info(f"Log file: {os.path.join(LOG_DIR, 'xploreprint.log')}")
    socketio.run(app, host="0.0.0.0", port=port, debug=debug_mode)