import glob
import json
import os
import re
import select
import shutil
import subprocess
import time
import urllib.parse
import urllib.request
from contextlib import ExitStack, contextmanager

USER_HOME = os.path.expanduser("~")
DEFAULT_MEDIA_DIR = os.path.join(USER_HOME, ".local/share/homelab/k3s/media")
DEFAULT_KUBE_CONTEXT = "colima-homelab-k3s"
DEFAULT_NAMESPACE = "media"
DEFAULT_KUBECONFIG = os.path.join(USER_HOME, ".kube/config")
MEDIA_DIR = os.environ.get(
    "MEDIA_DATA_PATH",
    DEFAULT_MEDIA_DIR,
)
KUBE_CONTEXT = os.environ.get("MEDIA_KUBE_CONTEXT", DEFAULT_KUBE_CONTEXT)
NAMESPACE = os.environ.get("MEDIA_NAMESPACE", DEFAULT_NAMESPACE)
STALL_SECONDS = int(os.environ.get("DOWNLOAD_STALL_SECONDS", "1800"))
STATE_PATH = os.environ.get(
    "DOWNLOAD_HEALTH_STATE_PATH",
    os.path.join(USER_HOME, ".local/share/homelab/media-download-health/state.json"),
)
PROGRESS_BYTES = 1024 * 1024
FORWARDS = {
    "radarr": ("svc/radarr", 7878),
    "sonarr": ("svc/sonarr", 8989),
}
STALLED_DOWNLOAD_STATES = {
    "stalledDL",
    "metaDL",
    "forcedMetaDL",
    "downloading",
    "forcedDL",
}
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


def api_key(app):
    path = os.path.join(MEDIA_DIR, app, "config.xml")
    with open(path, encoding="utf-8") as handle:
        match = re.search(r"<ApiKey>([^<]+)</ApiKey>", handle.read())
    if not match:
        fail(f"ApiKey missing from {path}")
    return match.group(1)


class PortForward:
    def __init__(self, kubectl, name, service, remote_port):
        self.name = name
        self.url = None
        self.output = []
        self.process = subprocess.Popen(
            [
                kubectl,
                "--context",
                KUBE_CONTEXT,
                "--namespace",
                NAMESPACE,
                "port-forward",
                "--address",
                "127.0.0.1",
                service,
                f":{remote_port}",
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1,
        )

    def wait_until_ready(self):
        deadline = time.monotonic() + 20
        if self.process.stdout is None:
            fail(f"port-forward for {self.name} has no output stream")
        while time.monotonic() < deadline:
            if self.process.poll() is not None:
                remaining = self.process.stdout.read()
                detail = "".join(self.output) + remaining
                fail(f"port-forward for {self.name} exited: {detail.strip()}")
            readable, _, _ = select.select([self.process.stdout], [], [], 0.5)
            if not readable:
                continue
            line = self.process.stdout.readline()
            if not line:
                continue
            self.output.append(line)
            match = re.search(r"Forwarding from 127\.0\.0\.1:(\d+)", line)
            if match:
                self.url = f"http://127.0.0.1:{match.group(1)}"
                return
        fail(f"port-forward for {self.name} did not become ready")

    def close(self):
        if self.process.poll() is None:
            self.process.terminate()
            try:
                self.process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait(timeout=5)
        if self.process.stdout is not None:
            self.process.stdout.close()


class Service:
    def __init__(self, forward, key=None, opener=None):
        self.url = forward.url
        self.key = key
        self.opener = opener
        self.forward = forward


def validate_destination_credentials():
    kubeconfig = os.environ.get("KUBECONFIG", DEFAULT_KUBECONFIG)
    destination_overridden = (
        os.path.realpath(kubeconfig) != os.path.realpath(DEFAULT_KUBECONFIG)
        or KUBE_CONTEXT != DEFAULT_KUBE_CONTEXT
        or NAMESPACE != DEFAULT_NAMESPACE
    )
    if destination_overridden and "MEDIA_DATA_PATH" not in os.environ:
        fail(
            "MEDIA_DATA_PATH must be set explicitly when overriding the media "
            "kubeconfig, context, or namespace"
        )


@contextmanager
def connect():
    validate_destination_credentials()
    kubectl = find_kubectl()
    with ExitStack() as stack:
        forwards = {}
        for name, (service, remote_port) in FORWARDS.items():
            forward = PortForward(kubectl, name, service, remote_port)
            forwards[name] = forward
            stack.callback(forward.close)
            forward.wait_until_ready()
        services = {
            "radarr": Service(
                forwards["radarr"],
                key=api_key("radarr"),
                opener=direct_opener(),
            ),
            "sonarr": Service(
                forwards["sonarr"],
                key=api_key("sonarr"),
                opener=direct_opener(),
            ),
        }
        yield services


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


def direct_opener(*handlers):
    return urllib.request.build_opener(urllib.request.ProxyHandler({}), *handlers)


def qb_torrents(kubectl=None):
    command = [
        kubectl or find_kubectl(),
        "--context",
        KUBE_CONTEXT,
        "--namespace",
        NAMESPACE,
        "exec",
        "deployment/qbittorrent",
        "-c",
        "qbittorrent",
        "--",
        "curl",
        "--fail",
        "--silent",
        "--show-error",
        "--connect-timeout",
        "5",
        "--max-time",
        "20",
        "http://127.0.0.1:8080/api/v2/torrents/info",
    ]
    result = subprocess.run(
        command,
        check=True,
        capture_output=True,
        text=True,
        timeout=30,
    )
    return json.loads(result.stdout)


def arr_queue(base, key, app, opener):
    unknown_flag = {
        "radarr": "includeUnknownMovieItems",
        "sonarr": "includeUnknownSeriesItems",
    }[app]
    query = urllib.parse.urlencode({"pageSize": 10000, unknown_flag: "true"})
    records = json_request(
        f"{base}/api/v3/queue?{query}",
        opener=opener,
        headers={"X-Api-Key": key},
    )
    return records.get("records", [])


def load_state():
    try:
        with open(STATE_PATH, encoding="utf-8") as handle:
            return json.load(handle)
    except (FileNotFoundError, json.JSONDecodeError):
        return {}
