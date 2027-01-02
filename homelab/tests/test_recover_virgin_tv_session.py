from __future__ import annotations

import base64
import json
import os
import re
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest
from playwright.sync_api import sync_playwright
from pydantic import ValidationError
from recover_virgin_tv_session import (
    RecoverySettings,
    account_protection_blocked,
    allowed_credential_page,
    close_restored_pages,
    decode_stored_refresh_token,
    install_token_and_restart,
    launch_browser_context,
    open_profile_for_trust,
    prepare_browser_profile,
    profile_is_authenticated,
    read_refresh_token,
    recover_refresh_token,
    resolve_browser_executable,
    resolve_trust_browser_executable,
    safe_page_origin,
    validate_refresh_token,
)

TEST_TOKEN = "header.payload.signature-with-enough-characters-for-validation"
ROTATED_TEST_TOKEN = f"{TEST_TOKEN}.rotated"


def stored_token(refresh_token: str) -> str:
    payload = (
        base64.urlsafe_b64encode(json.dumps({"refreshToken": refresh_token}).encode())
        .decode()
        .rstrip("=")
    )
    return f"header.{payload}.signature"


STORED_TEST_TOKEN = stored_token(TEST_TOKEN)
ROTATED_STORED_TEST_TOKEN = stored_token(ROTATED_TEST_TOKEN)


class LoginHandler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        if self.path.startswith("/favicon.ico"):
            payload = b"refresh-token probe"
            self.send_response(200)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return

        body = f"""<!doctype html>
<html>
  <body>
    <div role="button" aria-label="Enable accessibility" id="accessibility"></div>
    <button id="skip" hidden>Skip Sign in</button>
    <button id="entry" hidden>Sign in</button>
    <button id="continue-without-signing-in">No I'll continue</button>
    <button id="password-method" hidden>Use your password</button>
    <form id="login" hidden>
      <label>Email <input type="email" autocomplete="username"></label>
      <div id="password-step" hidden>
        <label>Password <input type="password" autocomplete="current-password"></label>
      </div>
      <div id="otp-step" hidden>
        <label>Code <input autocomplete="one-time-code"></label>
      </div>
      <button type="submit" id="submit">Continue</button>
    </form>
    <script>
      const form = document.querySelector('#login');
      const accessibility = document.querySelector('#accessibility');
      const skip = document.querySelector('#skip');
      const entry = document.querySelector('#entry');
      const passwordMethod = document.querySelector('#password-method');
      const passwordStep = document.querySelector('#password-step');
      const otpStep = document.querySelector('#otp-step');
      const button = document.querySelector('#submit');
      const existingRefreshToken = localStorage.getItem(
        'flutter._WEB_SECURE_STORAGE_refreshToken'
      );
      let step = 'username';
      button.textContent = '🔒 Next';
      if (existingRefreshToken) {{
        localStorage.setItem(
          'flutter._WEB_SECURE_STORAGE_refreshToken',
          JSON.stringify('{ROTATED_STORED_TEST_TOKEN}')
        );
        accessibility.remove();
      }} else {{
        accessibility.addEventListener('click', () => {{
          accessibility.remove();
          skip.hidden = false;
          entry.hidden = false;
        }});
      }}
      entry.addEventListener('click', () => {{
        skip.hidden = true;
        entry.hidden = true;
        form.hidden = false;
      }});
      passwordMethod.addEventListener('click', () => {{
        passwordMethod.hidden = true;
        form.hidden = false;
        passwordStep.hidden = false;
        button.disabled = true;
        button.textContent = '🔒 Submit';
        setTimeout(() => {{ button.disabled = false; }}, 100);
        step = 'password';
      }});
      form.addEventListener('submit', event => {{
        event.preventDefault();
        if (step === 'username') {{
          if (form.dataset.usernameSubmitted === 'true') {{
            throw new Error('username submitted more than once');
          }}
          form.dataset.usernameSubmitted = 'true';
          form.hidden = true;
          passwordMethod.hidden = false;
          return;
        }}
        if (step === 'password' &&
            document.querySelector('input[type=email]').value === 'viewer@example.com' &&
            document.querySelector('input[type=password]').value === 'correct horse') {{
          passwordStep.hidden = true;
          otpStep.hidden = false;
          button.disabled = true;
          button.textContent = '🔒 Verify';
          setTimeout(() => {{ button.disabled = false; }}, 100);
          step = 'otp';
          return;
        }}
        if (step === 'otp' &&
            document.querySelector('input[autocomplete=one-time-code]').value === '123456') {{
          localStorage.setItem(
            'flutter._WEB_SECURE_STORAGE_refreshToken',
            JSON.stringify('{STORED_TEST_TOKEN}')
          );
        }}
      }});
    </script>
  </body>
</html>"""
        payload = body.encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, _format: str, *_args: object) -> None:
        return


@pytest.fixture
def login_server() -> str:
    server = ThreadingHTTPServer(("127.0.0.1", 0), LoginHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    host, port = server.server_address
    try:
        yield f"http://{host}:{port}/"
    finally:
        server.shutdown()
        thread.join()
        server.server_close()


def test_settings_load_secrets_without_revealing_them() -> None:
    settings = RecoverySettings.from_environment(
        {
            "VIRGIN_TV_USERNAME": "viewer@example.com",
            "VIRGIN_TV_PASSWORD": "correct horse",
            "VIRGIN_TV_TOTP": "123456",
            "VIRGIN_TV_BROWSER_HEADLESS": "true",
            "VIRGIN_TV_LOGIN_TIMEOUT_SECONDS": "60",
            "VIRGIN_TV_BROWSER_PROFILE_DIR": "/tmp/virgin-tv-test-profile",
        }
    )

    assert settings.headless is True
    assert settings.timeout_seconds == 60
    assert settings.browser_profile_dir == Path("/tmp/virgin-tv-test-profile")
    assert settings.password.get_secret_value() == "correct horse"
    assert settings.totp is not None
    assert settings.totp.get_secret_value() == "123456"
    assert "correct horse" not in repr(settings)


@pytest.mark.parametrize(
    "environment",
    [
        {"VIRGIN_TV_USERNAME": "", "VIRGIN_TV_PASSWORD": "password"},
        {"VIRGIN_TV_USERNAME": "viewer", "VIRGIN_TV_PASSWORD": ""},
        {"VIRGIN_TV_USERNAME": "viewer\nname", "VIRGIN_TV_PASSWORD": "password"},
        {"VIRGIN_TV_USERNAME": "viewer", "VIRGIN_TV_PASSWORD": "pass\nword"},
        {
            "VIRGIN_TV_USERNAME": "viewer",
            "VIRGIN_TV_PASSWORD": "password",
            "VIRGIN_TV_TOTP": "not-a-code",
        },
        {
            "VIRGIN_TV_USERNAME": "viewer",
            "VIRGIN_TV_PASSWORD": "password",
            "VIRGIN_TV_TOTP": "\u0661\u0662\u0663\u0664\u0665\u0666",
        },
    ],
)
def test_settings_reject_invalid_credentials(
    environment: dict[str, str],
) -> None:
    with pytest.raises(ValidationError):
        RecoverySettings.from_environment(environment)


def test_explicit_browser_must_be_executable(tmp_path: Path) -> None:
    browser = tmp_path / "browser"
    browser.write_text("not executable", encoding="utf-8")

    with pytest.raises(ValueError, match="not executable"):
        resolve_browser_executable(browser, tmp_path)

    browser.chmod(0o700)
    assert resolve_browser_executable(browser, tmp_path) == browser


def test_trust_profile_rejects_playwright_testing_browser(tmp_path: Path) -> None:
    browser = (
        tmp_path
        / "ms-playwright"
        / "chromium-1234"
        / "Google Chrome for Testing.app"
        / "Contents"
        / "MacOS"
        / "Google Chrome for Testing"
    )
    browser.parent.mkdir(parents=True)
    browser.write_text("browser", encoding="utf-8")
    browser.chmod(0o700)

    with pytest.raises(ValueError, match="ordinary browser"):
        resolve_trust_browser_executable(browser)


def test_browser_profile_is_private_and_dedicated(tmp_path: Path) -> None:
    home = tmp_path / "home"
    home.mkdir()
    profile = home / "virgin-tv-profile"

    assert prepare_browser_profile(profile, home) == profile
    assert profile.stat().st_mode & 0o077 == 0
    assert prepare_browser_profile(profile, home) == profile

    shared_profile = home / "shared-profile"
    shared_profile.mkdir(mode=0o755)
    with pytest.raises(ValueError, match="mode 0700"):
        prepare_browser_profile(shared_profile, home)

    with pytest.raises(ValueError, match="dedicated directory"):
        prepare_browser_profile(home, home)

    symlink = home / "profile-link"
    symlink.symlink_to(profile, target_is_directory=True)
    with pytest.raises(ValueError, match="must not be a symlink"):
        prepare_browser_profile(symlink, home)


def test_trust_profile_uses_normal_browser_without_credentials(tmp_path: Path) -> None:
    browser = tmp_path / "browser"
    browser.write_text("browser", encoding="utf-8")
    browser.chmod(0o700)
    profile = tmp_path / "trusted-profile"
    calls: list[tuple[list[str], dict[str, Any]]] = []

    def runner(command: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
        calls.append((command, kwargs))
        return subprocess.CompletedProcess(command, 0)

    open_profile_for_trust(
        {
            "PATH": os.environ["PATH"],
            "VIRGIN_TV_BROWSER_EXECUTABLE": str(browser),
            "VIRGIN_TV_BROWSER_PROFILE_DIR": str(profile),
            "VIRGIN_TV_USERNAME": "viewer@example.com",
            "VIRGIN_TV_PASSWORD": "correct horse",
            "VIRGIN_TV_TOTP": "123456",
        },
        runner=runner,
    )

    assert calls == [
        (
            [
                str(browser),
                f"--user-data-dir={profile}",
                "--no-first-run",
                "--no-default-browser-check",
                "https://virgintvgo.virginmedia.com/en/home",
            ],
            {
                "check": True,
                "env": {
                    "PATH": os.environ["PATH"],
                    "VIRGIN_TV_BROWSER_EXECUTABLE": str(browser),
                    "VIRGIN_TV_BROWSER_PROFILE_DIR": str(profile),
                },
            },
        )
    ]
    assert profile.stat().st_mode & 0o077 == 0


def test_account_protection_screen_is_detected() -> None:
    class FakeLocator:
        def count(self) -> int:
            return 1

        def nth(self, _index: int) -> FakeLocator:
            return self

        def is_visible(self) -> bool:
            return True

    class FakePage:
        def get_by_text(self, pattern: re.Pattern[str]) -> FakeLocator:
            assert pattern.search("Sorry, we can't sign you in just now")
            return FakeLocator()

    assert account_protection_blocked(FakePage()) is True  # type: ignore[arg-type]


def test_refresh_token_decoding_preserves_the_full_signed_token() -> None:
    assert (
        decode_stored_refresh_token(json.dumps(STORED_TEST_TOKEN)) == STORED_TEST_TOKEN
    )
    assert decode_stored_refresh_token(STORED_TEST_TOKEN) == STORED_TEST_TOKEN
    assert decode_stored_refresh_token(TEST_TOKEN) == TEST_TOKEN


def test_refresh_token_validation_rejects_short_or_multiline_values() -> None:
    assert validate_refresh_token(TEST_TOKEN) == TEST_TOKEN
    with pytest.raises(ValueError, match="invalid refresh token"):
        validate_refresh_token("short")
    with pytest.raises(ValueError, match="invalid refresh token"):
        validate_refresh_token(f"{TEST_TOKEN}\nother")


def test_authenticated_profile_requires_tv_origin_and_non_anonymous_flag() -> None:
    class FakePage:
        def __init__(self, url: str, value: str) -> None:
            self.url = url
            self.value = value

        def evaluate(self, _expression: str, _key: str) -> str:
            return self.value

    origin = "https://virgintvgo.virginmedia.com"
    assert profile_is_authenticated(FakePage(f"{origin}/en/home", "false"), origin)  # type: ignore[arg-type]
    assert not profile_is_authenticated(FakePage(f"{origin}/en/home", "true"), origin)  # type: ignore[arg-type]
    assert not profile_is_authenticated(
        FakePage("https://example.com", "false"), origin
    )  # type: ignore[arg-type]


def test_recovery_closes_restored_pages() -> None:
    class FakePage:
        def __init__(self) -> None:
            self.closed = False

        def close(self) -> None:
            self.closed = True

    active = FakePage()
    restored = FakePage()

    class FakeContext:
        def __init__(self) -> None:
            self.pages = [restored, active]

    close_restored_pages(FakeContext(), active)  # type: ignore[arg-type]

    assert restored.closed is True
    assert active.closed is False


def test_credentials_and_storage_are_restricted_to_expected_origins() -> None:
    class FakePage:
        def __init__(self, url: str, token: str | None = None) -> None:
            self.url = url
            self.token = token

        def evaluate(self, _expression: str, _key: str) -> str | None:
            return self.token

    identity_page = FakePage("https://signin.virginmedia.com/login")
    combined_identity_page = FakePage(
        "https://oauth.virginmediao2.co.uk/as/authorization.oauth2"
    )
    insecure_identity_page = FakePage("http://signin.virginmedia.com/login")
    local_page = FakePage("http://127.0.0.1/login")
    malicious_page = FakePage("https://virginmedia.com.example.test/login", TEST_TOKEN)
    tv_page = FakePage("https://virgintvgo.virginmedia.com/en/home", TEST_TOKEN)

    assert allowed_credential_page(identity_page, {"virginmedia.com"}) is True  # type: ignore[arg-type]
    assert (
        allowed_credential_page(  # type: ignore[arg-type]
            combined_identity_page,
            {"virginmedia.com", "virginmediao2.co.uk"},
        )
        is True
    )
    assert (
        allowed_credential_page(insecure_identity_page, {"virginmedia.com"})  # type: ignore[arg-type]
        is False
    )
    assert (
        allowed_credential_page(  # type: ignore[arg-type]
            local_page,
            {"127.0.0.1"},
            allow_insecure_hosts={"127.0.0.1"},
        )
        is True
    )
    assert allowed_credential_page(malicious_page, {"virginmedia.com"}) is False  # type: ignore[arg-type]
    assert (
        read_refresh_token(  # type: ignore[arg-type]
            [malicious_page, tv_page], "https://virgintvgo.virginmedia.com"
        )
        == TEST_TOKEN
    )
    assert (
        safe_page_origin(  # type: ignore[arg-type]
            FakePage("https://viewer:secret@example.test:8443/login?token=hidden")
        )
        == "https://example.test:8443"
    )


def test_install_uses_stdin_and_removes_account_credentials(tmp_path: Path) -> None:
    calls: list[tuple[list[str], dict[str, Any]]] = []

    def runner(command: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
        calls.append((command, kwargs))
        return subprocess.CompletedProcess(command, 0)

    install_token_and_restart(
        TEST_TOKEN,
        tmp_path,
        environment={
            "PATH": os.environ["PATH"],
            "VIRGIN_TV_USERNAME": "viewer@example.com",
            "VIRGIN_TV_PASSWORD": "correct horse",
            "VIRGIN_TV_TOTP": "123456",
        },
        runner=runner,
    )

    assert calls[0][0] == [str(tmp_path / "scripts/install-home-virgin-tv-secret.sh")]
    assert calls[0][1]["input"] == f"{TEST_TOKEN}\n"
    assert calls[1][0] == [str(tmp_path / "scripts/home-virgin-tv.sh"), "restart"]
    for _, arguments in calls:
        assert arguments["check"] is True
        assert arguments["env"] == {"PATH": os.environ["PATH"]}


def test_browser_flow_signs_in_and_reuses_profile(
    login_server: str, tmp_path: Path
) -> None:
    settings = RecoverySettings(
        username="viewer@example.com",
        password="correct horse",
        totp="123456",
        headless=True,
        timeout_seconds=30,
        browser_profile_dir=tmp_path / "browser-profile",
    )
    with sync_playwright() as playwright:
        try:
            context = launch_browser_context(playwright, settings)
        except RuntimeError:
            if os.environ.get("VIRGIN_TV_REQUIRE_BROWSER_TEST") == "1":
                raise
            pytest.skip(
                "No Chromium executable is available for the browser integration test"
            )
        try:
            token = recover_refresh_token(
                context,
                settings,
                tv_url=login_server,
                allowed_hosts={"127.0.0.1"},
                allow_insecure_hosts={"127.0.0.1"},
            )
        finally:
            context.close()

        context = launch_browser_context(playwright, settings)
        try:
            seed_page = context.new_page()
            seed_page.goto(f"{login_server}favicon.ico")
            seed_page.evaluate(
                "([key, value]) => localStorage.setItem(key, JSON.stringify(value))",
                ["flutter._WEB_SECURE_STORAGE_refreshToken", STORED_TEST_TOKEN],
            )
            seed_page.close()
            persisted_token = recover_refresh_token(
                context,
                settings,
                tv_url=login_server,
                allowed_hosts={"127.0.0.1"},
                allow_insecure_hosts={"127.0.0.1"},
            )
        finally:
            context.close()

        context = launch_browser_context(playwright, settings)
        try:
            seed_page = context.new_page()
            seed_page.goto(f"{login_server}favicon.ico")
            seed_page.evaluate(
                """([key, value]) => {
                    localStorage.setItem(key, JSON.stringify(value));
                    localStorage.setItem('flutter.isAnonymous', 'false');
                }""",
                ["flutter._WEB_SECURE_STORAGE_refreshToken", STORED_TEST_TOKEN],
            )
            seed_page.close()
            authenticated_token = recover_refresh_token(
                context,
                settings,
                tv_url=login_server,
                allowed_hosts={"127.0.0.1"},
                allow_insecure_hosts={"127.0.0.1"},
            )
        finally:
            context.close()

    assert token == STORED_TEST_TOKEN
    assert persisted_token == ROTATED_STORED_TEST_TOKEN
    assert authenticated_token == STORED_TEST_TOKEN
