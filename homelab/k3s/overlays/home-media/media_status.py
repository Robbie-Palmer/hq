#!/usr/bin/env python3
import time

from media_api import (
    PROGRESS_BYTES,
    SLOW_DOWNLOAD_BYTES,
    STALL_SECONDS,
    STALLED_DOWNLOAD_STATES,
    arr_queue,
    connect,
    load_state,
    qb_torrents,
)

ACTIVE_DOWNLOAD_STATES = {"downloading", "forcedDL"}
SEEDING_STATES = {"uploading", "stalledUP", "forcedUP", "queuedUP"}
QUEUED_DOWNLOAD_STATES = {"queuedDL", "queued"}
FAILED_DOWNLOAD_STATES = {"error", "missingFiles"}
STALLED_DISPLAY_STATES = {"stalledDL", "metaDL", "forcedMetaDL"}
BUCKET_NAMES = ("downloading", "queued", "stalled", "failed", "seeding", "other")


def human_bytes(value):
    if value is None or value < 0:
        return "?"
    units = ("", "K", "M", "G", "T")
    amount = float(value)
    index = 0
    while amount >= 1024 and index < len(units) - 1:
        amount /= 1024
        index += 1
    return f"{amount:.1f}{units[index]}"


def human_speed(value):
    return f"{human_bytes(value)}/s"


def human_duration(seconds):
    if seconds is None or seconds < 0 or seconds >= 8640000:
        return "?"
    seconds = int(seconds)
    if seconds < 60:
        return f"{seconds}s"
    if seconds < 3600:
        return f"{seconds // 60}m"
    return f"{seconds // 3600}h{(seconds % 3600) // 60:02d}m"


def bucket(state):
    if state in ACTIVE_DOWNLOAD_STATES:
        return "downloading"
    if state in QUEUED_DOWNLOAD_STATES:
        return "queued"
    if state in SEEDING_STATES:
        return "seeding"
    if state in STALLED_DISPLAY_STATES:
        return "stalled"
    if state in FAILED_DOWNLOAD_STATES:
        return "failed"
    return "other"


def attention(torrent, previous, now):
    progress = torrent.get("progress", 0)
    state = torrent.get("state")
    if state == "error":
        return "qB error"
    if state == "missingFiles":
        return "missing files"
    if progress >= 1 or state not in STALLED_DOWNLOAD_STATES:
        return None
    if previous is not None:
        elapsed = now - previous.get("last_progress", now)
        delta = torrent.get("downloaded", 0) - previous.get("downloaded", 0)
        peers = torrent.get("num_seeds", 0) + torrent.get("num_leechs", 0)
        slow = torrent.get("dlspeed", 0) < SLOW_DOWNLOAD_BYTES
        if elapsed >= STALL_SECONDS and delta < PROGRESS_BYTES and (peers == 0 or slow):
            return f"no progress {human_duration(elapsed)}"
    if state in STALLED_DISPLAY_STATES:
        return "qB stalled"
    return None


def print_torrent(torrent, note=None):
    progress = torrent.get("progress", 0) * 100
    size = human_bytes(torrent.get("size", -1))
    down = human_speed(torrent.get("dlspeed", 0))
    seeds = torrent.get("num_seeds", 0)
    eta = human_duration(torrent.get("eta", -1))
    name = torrent.get("name", "")[:62]
    if note:
        print(f"  [{note}] {name} ({progress:.0f}%)")
    else:
        print(f"  {progress:5.1f}% {size:>5} {down:>9} {seeds:>4}s  eta {eta:>6}  {name}")


def fetch_pipeline():
    with connect() as services:
        torrents = qb_torrents()
        radarr = arr_queue(
            services["radarr"].url,
            services["radarr"].key,
            "radarr",
            services["radarr"].opener,
        )
        sonarr = arr_queue(
            services["sonarr"].url,
            services["sonarr"].key,
            "sonarr",
            services["sonarr"].opener,
        )
    return torrents, radarr, sonarr


def summarize_torrents(torrents, state, now):
    buckets = dict.fromkeys(BUCKET_NAMES, 0)
    download_speed = 0
    upload_speed = 0
    flagged = []
    for torrent in torrents:
        buckets[bucket(torrent.get("state"))] += 1
        upload_speed += torrent.get("upspeed", 0)
        if torrent.get("state") in ACTIVE_DOWNLOAD_STATES | STALLED_DISPLAY_STATES:
            download_speed += torrent.get("dlspeed", 0)
        note = attention(torrent, state.get(str(torrent.get("hash", "")).lower()), now)
        if note:
            flagged.append((torrent, note))
    return buckets, download_speed, upload_speed, flagged


def print_summary(buckets, download_speed, upload_speed, radarr, sonarr):
    print(f"Media pipeline — {time.strftime('%F %T')}")
    print(
        f"  qB: {buckets['downloading']} downloading | {buckets['queued']} queued | "
        f"{buckets['stalled']} stalled | {buckets['failed']} failed | "
        f"{buckets['seeding']} seeding | {buckets['other']} other | "
        f"down {human_speed(download_speed)} | up {human_speed(upload_speed)}"
    )
    for app, records in (("Radarr", radarr), ("Sonarr", sonarr)):
        statuses = {}
        for record in records:
            status = record.get("status", "unknown")
            statuses[status] = statuses.get(status, 0) + 1
        detail = ", ".join(f"{count} {name}" for name, count in sorted(statuses.items()))
        print(f"  {app}: {len(records)} in queue{f' ({detail})' if detail else ''}")
    print()


def print_attention(flagged):
    if not flagged:
        return
    print("Needs attention")
    for torrent, note in flagged:
        print_torrent(torrent, note)
    print()


def print_downloads(torrents):
    active = [torrent for torrent in torrents if torrent.get("state") in ACTIVE_DOWNLOAD_STATES]
    active.sort(key=lambda item: item.get("dlspeed", 0), reverse=True)
    print(f"Downloading ({len(active)})")
    for torrent in active[:15]:
        print_torrent(torrent)
    if len(active) > 15:
        print(f"  ... and {len(active) - 15} more")
    print()


def print_queued(torrents):
    queued = [torrent for torrent in torrents if torrent.get("state") in QUEUED_DOWNLOAD_STATES]
    print(f"Queued ({len(queued)})")
    for torrent in queued[:8]:
        print(f"  {torrent.get('name', '')[:76]}")
    if len(queued) > 8:
        print(f"  ... and {len(queued) - 8} more")


def print_arr_issues(radarr, sonarr):
    arr_items = []
    for app, records in (("Radarr", radarr), ("Sonarr", sonarr)):
        for record in records:
            if arr_needs_attention(record):
                arr_items.append((app, record))
    if not arr_items:
        return
    print()
    print("Arr items outside normal download/queue states")
    for app, record in arr_items[:12]:
        diagnostics = arr_diagnostics(record)
        detail = f" — {' | '.join(diagnostics)}" if diagnostics else ""
        print(f"  {app}: [{record.get('status')}] {record.get('title', '')[:65]}{detail}")


def arr_diagnostics(record):
    diagnostics = []
    if record.get("errorMessage"):
        diagnostics.append(record["errorMessage"])
    for status in record.get("statusMessages") or []:
        title = status.get("title")
        messages = status.get("messages") or []
        message = "; ".join(messages)
        if title and message:
            diagnostics.append(f"{title}: {message}")
        elif title or message:
            diagnostics.append(title or message)
    return diagnostics


def arr_needs_attention(record):
    if record.get("status", "unknown") not in {"downloading", "queued"}:
        return True
    if arr_diagnostics(record):
        return True
    return record.get("trackedDownloadStatus") in {"warning", "error"}


def main():
    torrents, radarr, sonarr = fetch_pipeline()
    buckets, download_speed, upload_speed, flagged = summarize_torrents(
        torrents,
        load_state(),
        int(time.time()),
    )

    print_summary(buckets, download_speed, upload_speed, radarr, sonarr)
    print_attention(flagged)
    print_downloads(torrents)
    print_queued(torrents)
    print_arr_issues(radarr, sonarr)


if __name__ == "__main__":
    main()
