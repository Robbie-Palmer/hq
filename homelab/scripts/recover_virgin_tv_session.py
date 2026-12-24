# /// script
# requires-python = ">=3.12,<3.14"
# dependencies = [
#   "fire==0.7.1",
#   "playwright==1.62.0",
#   "pydantic==2.13.5",
# ]
# ///

from __future__ import annotations

import base64
import json
import os
import re
import stat
import subprocess
import sys
import time
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import fire
from playwright.sync_api import (
    BrowserContext,
    Error,
    Locator,
    Page,
    Playwright,
    sync_playwright,
)
from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator

TV_GO_URL = "https://virgintvgo.virginmedia.com/en/home"
REFRESH_TOKEN_KEY = "flutter._WEB_SECURE_STORAGE_refreshToken"
ANONYMOUS_SESSION_KEY = "flutter.isAnonymous"
DEFAULT_BROWSER_PROFILE = Path.home() / ".local/share/hq/virgin-tv-browser-profile"
SECRET_ENVIRONMENT_KEYS = (
    "VIRGIN_TV_USERNAME",
    "VIRGIN_TV_PASSWORD",
    "VIRGIN_TV_TOTP",
)


class RecoverySettings(BaseModel):
    model_config = ConfigDict(extra="forbid")

    username: str = Field(min_length=1)
    password: SecretStr
    totp: SecretStr | None = None
    headless: bool = False
    timeout_seconds: int = Field(default=180, ge=30, le=600)
    browser_executable: Path | None = None
    browser_profile_dir: Path = DEFAULT_BROWSER_PROFILE

    @field_validator("username")
    @classmethod
    def validate_username(cls, value: str) -> str:
        return validate_single_line(value, "VIRGIN_TV_USERNAME")

    @field_validator("password", "totp")
    @classmethod
    def validate_secret(cls, value: SecretStr | None, info: Any) -> SecretStr | None:
        if value is None:
            return None
        secret = validate_single_line(value.get_secret_value(), info.field_name.upper())
        if not secret:
            raise ValueError(f"{info.field_name.upper()} must not be empty")
        if info.field_name == "totp" and not re.fullmatch(r"[0-9]{6,8}", secret):
            raise ValueError("VIRGIN_TV_TOTP must be a six-to-eight digit code")
        return value

    @classmethod
    def from_environment(cls, environment: Mapping[str, str]) -> RecoverySettings:
        executable = environment.get("VIRGIN_TV_BROWSER_EXECUTABLE") or None
        return cls.model_validate(
            {
                "username": environment.get("VIRGIN_TV_USERNAME", ""),
                "password": environment.get("VIRGIN_TV_PASSWORD", ""),
                "totp": environment.get("VIRGIN_TV_TOTP") or None,
                "headless": environment.get("VIRGIN_TV_BROWSER_HEADLESS", "false"),
                "timeout_seconds": environment.get(
                    "VIRGIN_TV_LOGIN_TIMEOUT_SECONDS", "180"
                ),
                "browser_executable": executable,
                "browser_profile_dir": environment.get(
                    "VIRGIN_TV_BROWSER_PROFILE_DIR", str(DEFAULT_BROWSER_PROFILE)
                ),
            }
        )


def validate_single_line(value: str, name: str) -> str:
    if "\n" in value or "\r" in value:
        raise ValueError(f"{name} must fit on one line")
    return value


def ordinary_browser_candidates() -> list[Path]:
    return [
        Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
        Path("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"),
        Path("/Applications/Brave Browser.app/Contents/MacOS/Brave Browser"),
        Path("/Applications/Chromium.app/Contents/MacOS/Chromium"),
        Path("/usr/bin/google-chrome"),
        Path("/usr/bin/microsoft-edge"),
        Path("/usr/bin/brave-browser"),
        Path("/usr/bin/chromium"),
    ]


def browser_candidates(home: Path) -> list[Path]:
    candidates = ordinary_browser_candidates()
    candidates.extend(
        sorted(
            (home / "Library/Caches/ms-playwright").glob(
                "chromium-*/chrome-mac*/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"
            ),
            reverse=True,
        )
    )
    candidates.extend(
        sorted(
            (home / ".cache/ms-playwright").glob("chromium-*/chrome-linux*/chrome"),
            reverse=True,
        )
    )
    return candidates


def is_testing_browser(executable: Path) -> bool:
    normalized = str(executable).lower()
    return "google chrome for testing" in normalized or "ms-playwright" in normalized


def resolve_browser_executable(explicit: Path | None, home: Path) -> Path | None:
    if explicit is not None:
        if not explicit.is_file() or not os.access(explicit, os.X_OK):
            raise ValueError("VIRGIN_TV_BROWSER_EXECUTABLE is not executable")
        return explicit
    return next(
        (
            candidate
            for candidate in browser_candidates(home)
            if candidate.is_file() and os.access(candidate, os.X_OK)
        ),
        None,
    )


def resolve_trust_browser_executable(explicit: Path | None) -> Path | None:
    if explicit is not None:
        executable = resolve_browser_executable(explicit, Path.home())
        if executable is not None and is_testing_browser(executable):
            raise ValueError(
                "VIRGIN_TV_BROWSER_EXECUTABLE must be an ordinary browser, "
                "not a Playwright testing browser"
            )
        return executable
    return next(
        (
            candidate
            for candidate in ordinary_browser_candidates()
            if candidate.is_file() and os.access(candidate, os.X_OK)
        ),
        None,
    )


def prepare_browser_profile(profile_dir: Path, home: Path) -> Path:
    expanded = profile_dir.expanduser()
    if expanded.is_symlink():
        raise ValueError("VIRGIN_TV_BROWSER_PROFILE_DIR must not be a symlink")

    resolved = expanded.resolve(strict=False)
    if resolved in {Path("/"), home.resolve()}:
        raise ValueError("VIRGIN_TV_BROWSER_PROFILE_DIR must be a dedicated directory")

    if resolved.exists():
        if not resolved.is_dir():
            raise ValueError("VIRGIN_TV_BROWSER_PROFILE_DIR must be a directory")
        mode = stat.S_IMODE(resolved.stat().st_mode)
        if mode & 0o077:
            raise ValueError("VIRGIN_TV_BROWSER_PROFILE_DIR must have mode 0700")
        if not os.access(resolved, os.W_OK | os.X_OK):
            raise ValueError("VIRGIN_TV_BROWSER_PROFILE_DIR must be writable")
        return resolved

    resolved.mkdir(mode=0o700, parents=True)
    return resolved


def visible_locator(page: Page, selectors: Sequence[str]) -> Locator | None:
    for selector in selectors:
        candidates = page.locator(selector)
        for index in range(min(candidates.count(), 10)):
            candidate = candidates.nth(index)
            if candidate.is_visible():
                return candidate
    return None


def click_button(page: Page, pattern: re.Pattern[str]) -> bool:
    candidates = page.get_by_role("button", name=pattern)
    for index in range(min(candidates.count(), 10)):
        candidate = candidates.nth(index)
        if candidate.is_visible() and candidate.is_enabled():
            try:
                candidate.click(timeout=2_000)
                return True
            except Error:
                continue
    return False


def click_text(page: Page, text: str) -> bool:
    candidates = page.get_by_text(text, exact=True)
    for index in range(min(candidates.count(), 10)):
        candidate = candidates.nth(index)
        if candidate.is_visible() and candidate.is_enabled():
            try:
                candidate.click(timeout=2_000)
                return True
            except Error:
                continue
    return False


def enable_flutter_accessibility(page: Page) -> None:
    placeholders = page.get_by_role("button", name="Enable accessibility")
    if placeholders.count():
        placeholders.first.evaluate("element => element.click()")


def allowed_credential_page(
    page: Page,
    allowed_hosts: set[str],
    *,
    allow_insecure_hosts: set[str] | None = None,
) -> bool:
    parsed = urlsplit(page.url)
    hostname = (parsed.hostname or "").lower()
    allowed_host = hostname in allowed_hosts or any(
        hostname.endswith(f".{allowed_host}") for allowed_host in allowed_hosts
    )
    return allowed_host and (
        parsed.scheme == "https" or hostname in (allow_insecure_hosts or set())
    )


def safe_page_origin(page: Page) -> str:
    parsed = urlsplit(page.url)
    hostname = parsed.hostname or "unknown-host"
    port = f":{parsed.port}" if parsed.port is not None else ""
    return f"{parsed.scheme or 'unknown'}://{hostname}{port}"


def account_protection_blocked(page: Page) -> bool:
    messages = page.get_by_text(
        re.compile(r"sorry, we can(?:not|'t) sign you in just now", re.IGNORECASE)
    )
    return any(
        messages.nth(index).is_visible() for index in range(min(messages.count(), 10))
    )


def read_refresh_token(pages: Sequence[Page], origin: str) -> str | None:
    for page in reversed(pages):
        parsed = urlsplit(page.url)
        if f"{parsed.scheme}://{parsed.netloc}" != origin:
            continue
        try:
            token = page.evaluate("key => localStorage.getItem(key)", REFRESH_TOKEN_KEY)
        except Error:
            continue
        if isinstance(token, str) and token.strip():
            return decode_stored_refresh_token(token)
    return None


def decode_stored_refresh_token(value: str) -> str:
    token = value.strip()
    if token.startswith('"') and token.endswith('"'):
        try:
            decoded = json.loads(token)
        except json.JSONDecodeError:
            return token
        if isinstance(decoded, str):
            token = decoded.strip()

    parts = token.split(".")
    if len(parts) == 3:
        try:
            payload = json.loads(
                base64.urlsafe_b64decode(parts[1] + "=" * (-len(parts[1]) % 4))
            )
        except (ValueError, json.JSONDecodeError):
            return token
        nested = payload.get("refreshToken") if isinstance(payload, dict) else None
        if isinstance(nested, str) and nested.strip():
            return nested.strip()
    return token


def profile_is_authenticated(page: Page, origin: str) -> bool:
    parsed = urlsplit(page.url)
    if f"{parsed.scheme}://{parsed.netloc}" != origin:
        return False
    try:
        value = page.evaluate("key => localStorage.getItem(key)", ANONYMOUS_SESSION_KEY)
    except Error:
        return False
    if not isinstance(value, str):
        return False
    try:
        return json.loads(value) is False
    except json.JSONDecodeError:
        return value.strip().lower() == "false"


def validate_refresh_token(token: str) -> str:
    if len(token) < 32 or any(character.isspace() for character in token):
        raise ValueError("Virgin TV Go returned an invalid refresh token")
    return token


def close_restored_pages(context: BrowserContext, active_page: Page) -> None:
    for page in tuple(context.pages):
        if page is not active_page:
            page.close()


def recover_refresh_token(
    context: BrowserContext,
    settings: RecoverySettings,
    *,
    tv_url: str = TV_GO_URL,
    allowed_hosts: set[str] | None = None,
    allow_insecure_hosts: set[str] | None = None,
) -> str:
    target = urlsplit(tv_url)
    origin = f"{target.scheme}://{target.netloc}"
    page = context.new_page()
    close_restored_pages(context, page)
    page.goto(f"{origin}/favicon.ico", wait_until="commit", timeout=60_000)
    page.wait_for_timeout(250)
    initial_token = read_refresh_token([page], origin)
    if initial_token is not None and profile_is_authenticated(page, origin):
        return validate_refresh_token(initial_token)
    page.goto(tv_url, wait_until="domcontentloaded", timeout=60_000)
    page.wait_for_timeout(3_000)

    credential_hosts = allowed_hosts or {
        "virginmedia.com",
        "virginmediao2.co.uk",
    }
    deadline = time.monotonic() + settings.timeout_seconds
    clicked_entry = False
    submitted_username = False
    username_format_valid: bool | None = None
    username_action_clicked = False
    password_method_seen = False
    password_method_clicked = False
    password_seen = False
    password_filled = False
    submitted_password = False
    submitted_totp = False
    captcha_present = False
    last_origin = safe_page_origin(page)

    while time.monotonic() < deadline:
        token = read_refresh_token(context.pages, origin)
        if token is not None and token != initial_token:
            return validate_refresh_token(token)

        active_page = context.pages[-1]
        last_origin = safe_page_origin(active_page)
        if not allowed_credential_page(
            active_page,
            credential_hosts,
            allow_insecure_hosts=allow_insecure_hosts,
        ):
            active_page.wait_for_timeout(250)
            continue

        enable_flutter_accessibility(active_page)
        if account_protection_blocked(active_page):
            raise RuntimeError(
                "Virgin account protection blocked this browser profile; "
                "wait before retrying from the same headed profile"
            )
        click_button(
            active_page,
            re.compile(
                r"^\s*(accept all(?: cookies)?|accept cookies)\s*$",
                re.IGNORECASE,
            ),
        )

        username = visible_locator(
            active_page,
            (
                'input[autocomplete="username"]',
                'input[type="email"]',
                'input[name*="user" i]',
                'input[id*="user" i]',
                'input[name*="email" i]',
                'input[id*="email" i]',
            ),
        )
        password = visible_locator(
            active_page,
            (
                'input[autocomplete="current-password"]',
                'input[type="password"]',
            ),
        )
        otp = visible_locator(
            active_page,
            (
                'input[autocomplete="one-time-code"]',
                'input[name*="otp" i]',
                'input[id*="otp" i]',
                'input[name*="code" i]',
            ),
        )
        captcha_present = (
            visible_locator(
                active_page,
                (
                    'iframe[src*="captcha" i]',
                    '[id*="captcha" i]',
                    '[class*="captcha" i]',
                ),
            )
            is not None
        )
        password_method = active_page.get_by_text("Use your password", exact=True)
        password_method_seen = password_method_seen or any(
            password_method.nth(index).is_visible()
            for index in range(min(password_method.count(), 10))
        )
        password_seen = password_seen or password is not None

        if username is not None and not submitted_username:
            username.fill(settings.username)
            username.press("Tab")
            username_format_valid = bool(
                username.evaluate("element => element.checkValidity()")
            )
            submitted_username = True
        elif (
            submitted_username
            and username_action_clicked
            and password is None
            and not password_method_clicked
        ):
            password_method_clicked = click_text(active_page, "Use your password")
        elif password is not None and not password_filled:
            password.fill(settings.password.get_secret_value())
            password.press("Tab")
            password_filled = True
        elif password is not None and not submitted_password:
            submitted_password = click_button(
                active_page,
                re.compile(
                    r"^[^\w]*(sign in|log in|continue|next|submit)\s*$",
                    re.IGNORECASE,
                ),
            )
        elif (
            submitted_username
            and not username_action_clicked
            and not submitted_password
        ):
            username_action_clicked = click_button(
                active_page,
                re.compile(r"^[^\w]*(continue|next)\s*$", re.IGNORECASE),
            )
        elif otp is not None and not submitted_totp and settings.totp is not None:
            otp.fill(settings.totp.get_secret_value())
            submitted_totp = click_button(
                active_page,
                re.compile(r"^[^\w]*(verify|continue|submit)\s*$", re.IGNORECASE),
            )
        elif not clicked_entry and username is None:
            clicked_entry = click_button(
                active_page,
                re.compile(r"^\s*(sign in|log in)\s*$", re.IGNORECASE),
            )

        active_page.wait_for_timeout(250)

    raise TimeoutError(
        "Virgin TV Go did not complete sign-in before the timeout; "
        f"stopped at {last_origin} "
        f"(entry_clicked={clicked_entry}, "
        f"username_submitted={submitted_username}, "
        f"username_format_valid={username_format_valid}, "
        f"username_action_clicked={username_action_clicked}, "
        f"password_method_seen={password_method_seen}, "
        f"password_method_clicked={password_method_clicked}, "
        f"password_seen={password_seen}, "
        f"password_filled={password_filled}, "
        f"password_submitted={submitted_password}, "
        f"totp_submitted={submitted_totp}, "
        f"captcha_present={captcha_present}); "
        "retry with a headed browser to handle any verification prompt"
    )


def install_token_and_restart(
    token: str,
    homelab_root: Path,
    *,
    environment: Mapping[str, str],
    runner: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run,
) -> None:
    clean_environment = dict(environment)
    for key in SECRET_ENVIRONMENT_KEYS:
        clean_environment.pop(key, None)

    runner(
        [str(homelab_root / "scripts/install-home-virgin-tv-secret.sh")],
        input=f"{token}\n",
        text=True,
        check=True,
        env=clean_environment,
    )
    runner(
        [str(homelab_root / "scripts/home-virgin-tv.sh"), "restart"],
        text=True,
        check=True,
        env=clean_environment,
    )


def launch_browser_context(
    playwright: Playwright, settings: RecoverySettings
) -> BrowserContext:
    executable = resolve_browser_executable(settings.browser_executable, Path.home())
    profile_dir = prepare_browser_profile(settings.browser_profile_dir, Path.home())
    try:
        launch_options: dict[str, Any] = {
            "headless": settings.headless,
        }
        if executable is not None:
            launch_options["executable_path"] = str(executable)
        return playwright.chromium.launch_persistent_context(
            user_data_dir=str(profile_dir),
            **launch_options,
        )
    except Error as error:
        raise RuntimeError(
            "Chromium is unavailable; run "
            "`mise //homelab:virgin-tv-session-browser-install` first"
        ) from error


def open_profile_for_trust(
    environment: Mapping[str, str],
    *,
    runner: Callable[..., subprocess.CompletedProcess[str]] = subprocess.run,
) -> None:
    executable = resolve_trust_browser_executable(
        Path(environment["VIRGIN_TV_BROWSER_EXECUTABLE"])
        if environment.get("VIRGIN_TV_BROWSER_EXECUTABLE")
        else None,
    )
    if executable is None:
        raise RuntimeError(
            "An ordinary Chrome, Edge, Brave, or Chromium browser is required "
            "for profile trust; Playwright's Chrome for Testing is not suitable"
        )

    profile_dir = prepare_browser_profile(
        Path(
            environment.get(
                "VIRGIN_TV_BROWSER_PROFILE_DIR", str(DEFAULT_BROWSER_PROFILE)
            )
        ),
        Path.home(),
    )
    clean_environment = dict(environment)
    for key in SECRET_ENVIRONMENT_KEYS:
        clean_environment.pop(key, None)

    runner(
        [
            str(executable),
            f"--user-data-dir={profile_dir}",
            "--no-first-run",
            "--no-default-browser-check",
            TV_GO_URL,
        ],
        check=True,
        env=clean_environment,
    )


def trust_profile() -> None:
    print(
        "Sign in to Virgin TV Go manually in the dedicated browser, then close "
        "that browser window."
    )
    open_profile_for_trust(os.environ)


def recover() -> None:
    settings = RecoverySettings.from_environment(os.environ)
    for key in SECRET_ENVIRONMENT_KEYS:
        os.environ.pop(key, None)

    print("Signing in to Virgin TV Go with the dedicated browser profile...")
    with sync_playwright() as playwright:
        context = launch_browser_context(playwright, settings)
        try:
            token = recover_refresh_token(context, settings)
        finally:
            context.close()

    print("Virgin TV Go issued a refresh token; installing it without printing it...")
    homelab_root = Path(__file__).resolve().parent.parent
    install_token_and_restart(token, homelab_root, environment=os.environ)
    print("Virgin TV session recovery completed and the controller is ready.")


def install_browser() -> None:
    subprocess.run(
        [sys.executable, "-m", "playwright", "install", "chromium"], check=True
    )


if __name__ == "__main__":
    fire.Fire(
        {
            "recover": recover,
            "install-browser": install_browser,
            "trust-profile": trust_profile,
        }
    )
