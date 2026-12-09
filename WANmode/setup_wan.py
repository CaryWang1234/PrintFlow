"""
XplorePrint - WAN Deployment Helper
Configures the system for remote access via WAN.

Usage:
    python setup_wan.py                  # Enable WAN mode (interactive)
    python setup_wan.py --disable        # Disable WAN mode
    python setup_wan.py --status         # Check current status
    python setup_wan.py --create-user    # Create additional user
"""

import os
import sys
import json
import hashlib
import secrets
import argparse

DATA_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")
USERS_PATH = os.path.join(DATA_DIR, "users.json")
WAN_FLAG = os.path.join(DATA_DIR, "wan_mode")


def _prompt_password(prompt: str) -> str:
    """Prompt for password, falling back to plain input if getpass fails."""
    try:
        import getpass
        return getpass.getpass(prompt)
    except Exception:
        print("[!] Hidden input unavailable, password will be visible.")
        return input(prompt)


def load_users():
    if not os.path.exists(USERS_PATH):
        return {}
    with open(USERS_PATH, "r", encoding="utf-8") as f:
        return json.load(f)


def save_users(users):
    os.makedirs(DATA_DIR, exist_ok=True)
    with open(USERS_PATH, "w", encoding="utf-8") as f:
        json.dump(users, f, ensure_ascii=False, indent=2)


def hash_password(password, salt=None):
    if not salt:
        salt = secrets.token_hex(16)
    pw_hash = hashlib.sha256((password + salt).encode()).hexdigest()
    return pw_hash, salt


def create_user(username, password, role="user"):
    users = load_users()
    if username in users:
        print(f"[!] User '{username}' already exists. Use --create-user to manage.")
        return False
    if not username or not password:
        print("[!] Username and password are required.")
        return False
    if len(password) < 4:
        print("[!] Password must be at least 4 characters.")
        return False
    pw_hash, salt = hash_password(password)
    users[username] = {
        "password_hash": pw_hash,
        "salt": salt,
        "role": role,
    }
    save_users(users)
    print(f"[OK] User '{username}' created (role={role})")
    return True


def enable_wan_mode():
    os.makedirs(DATA_DIR, exist_ok=True)
    with open(WAN_FLAG, "w") as f:
        f.write("1")
    print("[OK] WAN mode ENABLED")
    print("     Authentication is now required for all API routes.")


def disable_wan_mode():
    if os.path.exists(WAN_FLAG):
        os.remove(WAN_FLAG)
    print("[OK] WAN mode DISABLED")
    print("     Authentication is bypassed (LAN mode).")


def check_status():
    wan_enabled = os.path.exists(WAN_FLAG)
    users = load_users()
    print(f"WAN mode:    {'ENABLED' if wan_enabled else 'DISABLED'}")
    print(f"Users:       {len(users)} configured")
    for name, info in users.items():
        print(f"  - {name} (role={info.get('role', 'user')})")
    print()
    if not wan_enabled:
        print("To enable WAN mode:")
        print("  python setup_wan.py")
    if not users:
        print("No users configured! Create one:")
        print("  python setup_wan.py --create-user")
    print()
    print("Deployment checklist:")
    print("  [1] Create admin user:     python setup_wan.py --create-user")
    print("  [2] Enable WAN mode:       python setup_wan.py")
    print("  [3] Set SECRET_KEY env:    set SECRET_KEY=<random-64-char-hex>")
    print("  [4] Configure Caddy:       Edit Caddyfile with your domain/IP")
    print("  [5] Start Caddy:           caddy run --config Caddyfile")
    print("  [6] Configure router:      Port forward 443 -> this machine")
    print("  [7] Test remote access:    Visit your domain/IP from external network")


def interactive_setup():
    print("=" * 50)
    print("  XplorePrint WAN Mode Setup")
    print("=" * 50)
    print()

    users = load_users()
    if not users:
        print("No users found. Let's create an admin account first.")
        print()
        username = input("Admin username: ").strip()
        if not username:
            print("[!] Username cannot be empty.")
            return
        password = _prompt_password("Admin password (min 4 chars): ")
        if not password or len(password) < 4:
            print("[!] Password must be at least 4 characters.")
            return
        confirm = _prompt_password("Confirm password: ")
        if password != confirm:
            print("[!] Passwords do not match.")
            return
        create_user(username, password, role="admin")
        print()

    enable_wan_mode()
    print()
    print("Next steps:")
    print("  1. Set a strong SECRET_KEY environment variable")
    print("  2. Configure and start Caddy reverse proxy")
    print("  3. Set up port forwarding on your router")
    print()
    print("Run 'python setup_wan.py --status' for full checklist.")


def main():
    parser = argparse.ArgumentParser(description="XplorePrint WAN Deployment Helper")
    parser.add_argument("--disable", action="store_true", help="Disable WAN mode")
    parser.add_argument("--status", action="store_true", help="Check current status")
    parser.add_argument("--create-user", action="store_true", help="Create a new user")
    args = parser.parse_args()

    if args.status:
        check_status()
    elif args.disable:
        disable_wan_mode()
    elif args.create_user:
        username = input("Username: ").strip()
        password = _prompt_password("Password: ")
        role = input("Role (admin/user) [user]: ").strip() or "user"
        create_user(username, password, role)
    else:
        interactive_setup()


if __name__ == "__main__":
    main()
