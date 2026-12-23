# /// script
# requires-python = ">=3.12,<3.14"
# dependencies = [
#   "fire==0.7.1",
#   "playwright==1.62.0",
#   "pydantic==2.13.5",
# ]
# ///

from __future__ import annotations

import os
import re
import subprocess
import sys
import time
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import fire
from playwright.sync_api import (
    Browser,
    Error,
    Locator,
    Page,
    Playwright,
    sync_playwright,
)
from pydantic import BaseModel, ConfigDict, Field, SecretStr, field_validator

TV_GO_URL = "https://virgintvgo.virginmedia.com/en/home"
REFRESH_TOKEN_KEY = "flutter._WEB_SECURE_STORAGE_refreshToken"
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
            }
        )


def validate_single_line(value: str, name: str) -> str:
    if "\n" in value or "\r" in value:
        raise ValueError(f"{name} must fit on one line")
    return value


def browser_candidates(home: Path) -> list[Path]:
    candidates = [
        Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
        Path("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"),
        Path("/usr/bin/google-chrome"),
        Path("/usr/bin/chromium"),
    ]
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
            candidate.click()
            return True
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


def read_refresh_token(pages: Sequence[Page], origin: str) -> str | None:
    for page in pages:
        parsed = urlsplit(page.url)
        if f"{parsed.scheme}://{parsed.netloc}" != origin:
            continue
        try:
            token = page.evaluate("key => localStorage.getItem(key)", REFRESH_TOKEN_KEY)
        except Error:
            continue
        if isinstance(token, str) and token.strip():
            return token.strip()
    return None


def validate_refresh_token(token: str) -> str:
    if len(token) < 32 or any(character.isspace() for character in token):
        raise ValueError("Virgin TV Go returned an invalid refresh token")
    return token


def recover_refresh_token(
    browser: Browser,
    settings: RecoverySettings,
    *,
    tv_url: str = TV_GO_URL,
    allowed_hosts: set[str] | None = None,
    allow_insecure_hosts: set[str] | None = None,
) -> str:
    context = browser.new_context()
    page = context.new_page()
    page.goto(tv_url, wait_until="domcontentloaded", timeout=60_000)

    target = urlsplit(tv_url)
    origin = f"{target.scheme}://{target.netloc}"
    credential_hosts = allowed_hosts or {"virginmedia.com"}
    deadline = time.monotonic() + settings.timeout_seconds
    clicked_entry = False
    submitted_username = False
    submitted_password = False
    submitted_totp = False

    try:
        while time.monotonic() < deadline:
            token = read_refresh_token(context.pages, origin)
            if token is not None:
                return validate_refresh_token(token)

            active_page = context.pages[-1]
            if not allowed_credential_page(
                active_page,
                credential_hosts,
                allow_insecure_hosts=allow_insecure_hosts,
            ):
                active_page.wait_for_timeout(250)
                continue

            enable_flutter_accessibility(active_page)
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

            if username is not None and not submitted_username:
                username.fill(settings.username)
                submitted_username = True
            if password is not None and not submitted_password:
                password.fill(settings.password.get_secret_value())
                submitted_password = click_button(
                    active_page,
                    re.compile(
                        r"^\s*(sign in|log in|continue|next)\s*$", re.IGNORECASE
                    ),
                )
            elif submitted_username and not submitted_password:
                click_button(
                    active_page,
                    re.compile(r"^\s*(continue|next|sign in)\s*$", re.IGNORECASE),
                )
            elif otp is not None and not submitted_totp and settings.totp is not None:
                otp.fill(settings.totp.get_secret_value())
                submitted_totp = True
                click_button(
                    active_page,
                    re.compile(r"^\s*(verify|continue|submit)\s*$", re.IGNORECASE),
                )
            elif not clicked_entry and username is None:
                clicked_entry = click_button(
                    active_page,
                    re.compile(r"^\s*(sign in|log in)\s*$", re.IGNORECASE),
                )

            active_page.wait_for_timeout(250)
    finally:
        context.close()

    raise TimeoutError(
        "Virgin TV Go did not complete sign-in before the timeout; "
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


def launch_browser(playwright: Playwright, settings: RecoverySettings) -> Browser:
    executable = resolve_browser_executable(settings.browser_executable, Path.home())
    try:
        if executable is None:
            return playwright.chromium.launch(headless=settings.headless)
        return playwright.chromium.launch(
            headless=settings.headless,
            executable_path=str(executable),
        )
    except Error as error:
        raise RuntimeError(
            "Chromium is unavailable; run "
            "`mise //homelab:virgin-tv-session-browser-install` first"
        ) from error


def recover() -> None:
    settings = RecoverySettings.from_environment(os.environ)
    for key in SECRET_ENVIRONMENT_KEYS:
        os.environ.pop(key, None)

    print("Signing in to Virgin TV Go in an isolated browser session...")
    with sync_playwright() as playwright:
        browser = launch_browser(playwright, settings)
        try:
            token = recover_refresh_token(browser, settings)
        finally:
            browser.close()

    print("Virgin TV Go issued a refresh token; installing it without printing it...")
    homelab_root = Path(__file__).resolve().parent.parent
    install_token_and_restart(token, homelab_root, environment=os.environ)
    print("Virgin TV session recovery completed and the controller is ready.")


def install_browser() -> None:
    subprocess.run(
        [sys.executable, "-m", "playwright", "install", "chromium"], check=True
    )


if __name__ == "__main__":
    fire.Fire({"recover": recover, "install-browser": install_browser})
