import glob
import json
import os
import shutil
import subprocess

USER_HOME = os.path.expanduser("~")
DEFAULT_KUBE_CONTEXT = "colima-homelab-k3s"
DEFAULT_NAMESPACE = "media"
KUBE_CONTEXT = os.environ.get("MEDIA_KUBE_CONTEXT", DEFAULT_KUBE_CONTEXT)
NAMESPACE = os.environ.get("MEDIA_NAMESPACE", DEFAULT_NAMESPACE)
STALL_SECONDS = int(os.environ.get("DOWNLOAD_STALL_SECONDS", "1800"))
STATE_PATH = os.environ.get(
    "DOWNLOAD_HEALTH_STATE_PATH",
    os.path.join(USER_HOME, ".local/share/homelab/media-download-health/state.json"),
)
PROGRESS_BYTES = 1024 * 1024
ARR_APPS = {
    "radarr": (7878, "includeUnknownMovieItems"),
    "sonarr": (8989, "includeUnknownSeriesItems"),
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


def pod_json(kubectl, app, command):
    result = subprocess.run(
        [
            kubectl,
            "--context",
            KUBE_CONTEXT,
            "--namespace",
            NAMESPACE,
            "exec",
            f"deployment/{app}",
            "-c",
            app,
            "--",
            *command,
        ],
        check=True,
        capture_output=True,
        text=True,
        timeout=30,
    )
    return json.loads(result.stdout)


def qb_torrents(kubectl=None):
    return pod_json(
        kubectl or find_kubectl(),
        "qbittorrent",
        [
            "curl",
            "--fail",
            "--silent",
            "--show-error",
            "--connect-timeout",
            "5",
            "--max-time",
            "20",
            "http://127.0.0.1:8080/api/v2/torrents/info",
        ],
    )


def arr_queue(app, kubectl=None):
    port, unknown_flag = ARR_APPS[app]
    script = r'''set -eu
api_key="$(sed -n 's|.*<ApiKey>\([^<]*\)</ApiKey>.*|\1|p' /config/config.xml | head -n 1)"
test -n "$api_key"
exec curl --fail --silent --show-error --connect-timeout 5 --max-time 20 \
  -H "X-Api-Key: $api_key" \
  "http://127.0.0.1:$1/api/v3/queue?pageSize=10000&$2=true"
'''
    response = pod_json(
        kubectl or find_kubectl(),
        app,
        ["sh", "-c", script, "media-status", str(port), unknown_flag],
    )
    return response.get("records", [])


def load_state():
    try:
        with open(STATE_PATH, encoding="utf-8") as handle:
            return json.load(handle)
    except (FileNotFoundError, json.JSONDecodeError):
        return {}
