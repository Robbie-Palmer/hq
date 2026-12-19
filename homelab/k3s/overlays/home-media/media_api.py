import glob
import json
import os
import re
import shutil
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
from contextlib import contextmanager
from http.cookiejar import CookieJar

USER_HOME = os.path.expanduser("~")
MEDIA_DIR = os.environ.get(
    "MEDIA_DATA_PATH",
    os.path.join(USER_HOME, ".local/share/homelab/k3s/media"),
)
KUBE_CONTEXT = os.environ.get("MEDIA_KUBE_CONTEXT", "colima-homelab-k3s")
NAMESPACE = os.environ.get("MEDIA_NAMESPACE", "media")
STALL_SECONDS = int(os.environ.get("DOWNLOAD_STALL_SECONDS", "1800"))
STATE_PATH = os.environ.get(
    "DOWNLOAD_HEALTH_STATE_PATH",
    os.path.join(USER_HOME, ".local/share/homelab/media-download-health/state.json"),
)
PROGRESS_BYTES = 1024 * 1024
FORWARDS = {
    "qb": (int(os.environ.get("QBITTORRENT_LOCAL_PORT", "8080")), "svc/qbittorrent", 8080),
    "radarr": (int(os.environ.get("RADARR_LOCAL_PORT", "7878")), "svc/radarr", 7878),
    "sonarr": (int(os.environ.get("SONARR_LOCAL_PORT", "8989")), "svc/sonarr", 8989),
}
STALLED_DOWNLOAD_STATES = {"stalledDL", "metaDL", "downloading"}
SLOW_DOWNLOAD_BYTES = 64 * 1024


def fail(message):
    raise SystemExit(message)


def find_kubectl():
    binary = shutil.which("kubectl")
    if binary:
        return binary
    candidates = sorted(
        glob.glob(
            os.path.join(
                USER_HOME,
                ".local/share/mise/installs/aqua-kubernetes-kubernetes-kubectl/*/kubectl",
            )
        )
    )
    if candidates:
        return candidates[-1]
    fail("kubectl not found")


def env_value(key):
    explicit = os.environ.get(key)
    if explicit:
        return explicit
    path = os.path.join(MEDIA_DIR, ".env")
    with open(path, encoding="utf-8") as handle:
        match = re.search(rf"^{re.escape(key)}=(.*)$", handle.read(), re.MULTILINE)
    if not match:
        fail(f"{key} missing from {path}")
    return match.group(1).strip().strip("'\"")


def api_key(app):
    path = os.path.join(MEDIA_DIR, app, "config.xml")
    with open(path, encoding="utf-8") as handle:
        match = re.search(r"<ApiKey>([^<]+)</ApiKey>", handle.read())
    if not match:
        fail(f"ApiKey missing from {path}")
    return match.group(1)


def url_is_reachable(url):
    try:
        with urllib.request.urlopen(url, timeout=2):
            return True
    except urllib.error.HTTPError:
        return True
    except (OSError, urllib.error.URLError):
        return False


class PortForward:
    def __init__(self, kubectl, name, local_port, service, remote_port):
        self.name = name
        self.url = f"http://127.0.0.1:{local_port}"
        self.process = subprocess.Popen(
            [
                kubectl,
                "--context",
                KUBE_CONTEXT,
                "--namespace",
                NAMESPACE,
                "port-forward",
                service,
                f"{local_port}:{remote_port}",
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

    @classmethod
    def attach(cls, url):
        instance = cls.__new__(cls)
        instance.name = "existing"
        instance.url = url
        instance.process = None
        return instance

    def wait_until_ready(self):
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            if self.process.poll() is not None:
                fail(f"port-forward for {self.name} exited")
            try:
                with urllib.request.urlopen(self.url, timeout=2):
                    return
            except urllib.error.HTTPError:
                return
            except (OSError, urllib.error.URLError):
                time.sleep(0.5)
        fail(f"port-forward for {self.name} did not become ready")

    def close(self):
        if self.process is not None and self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.process.kill()


class Service:
    def __init__(self, forward, key=None, opener=None):
        self.url = forward.url
        self.key = key
        self.opener = opener
        self.forward = forward


@contextmanager
def connect():
    kubectl = find_kubectl()
    forwards = {}
    try:
        for name, (port, service, remote_port) in FORWARDS.items():
            url = f"http://127.0.0.1:{port}"
            if url_is_reachable(url):
                forwards[name] = PortForward.attach(url)
                continue
            forward = PortForward(kubectl, name, port, service, remote_port)
            forward.wait_until_ready()
            forwards[name] = forward
        services = {
            "qb": Service(forwards["qb"], opener=qb_opener(forwards["qb"].url)),
            "radarr": Service(forwards["radarr"], key=api_key("radarr")),
            "sonarr": Service(forwards["sonarr"], key=api_key("sonarr")),
        }
        yield services
    finally:
        for forward in forwards.values():
            forward.close()


def json_request(url, opener=urllib.request, method="GET", payload=None, headers=None):
    body = None
    request_headers = dict(headers or {})
    if payload is not None:
        body = urllib.parse.urlencode(payload).encode()
        request_headers["Content-Type"] = "application/x-www-form-urlencoded"
    request = urllib.request.Request(url, data=body, method=method, headers=request_headers)
    open_request = opener.open if hasattr(opener, "open") else urllib.request.urlopen
    with open_request(request, timeout=20) as response:
        raw = response.read()
    return json.loads(raw) if raw else None


def qb_opener(base):
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(CookieJar()))
    payload = urllib.parse.urlencode(
        {"username": "admin", "password": env_value("QBITTORRENT_PASSWORD")}
    ).encode()
    request = urllib.request.Request(f"{base}/api/v2/auth/login", data=payload)
    with opener.open(request, timeout=20) as response:
        result = response.read().strip()
        if response.status not in (200, 204) or result not in (b"Ok.", b""):
            fail(f"qBittorrent login failed with status {response.status}")
    return opener


def arr_queue(base, key):
    url = f"{base}/api/v3/queue?pageSize=10000"
    records = json_request(url, headers={"X-Api-Key": key})
    return records.get("records", [])


def load_state():
    try:
        with open(STATE_PATH, encoding="utf-8") as handle:
            return json.load(handle)
    except (FileNotFoundError, json.JSONDecodeError):
        return {}
