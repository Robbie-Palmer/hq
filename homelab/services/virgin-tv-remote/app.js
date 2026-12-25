const elements = {
  connection: document.querySelector("#connection"),
  deviceName: document.querySelector("#device-name"),
  deviceSelect: document.querySelector("#device-select"),
  artworkFrame: document.querySelector("#artwork-frame"),
  artwork: document.querySelector("#artwork"),
  artworkCaption: document.querySelector("#artwork-caption"),
  playbackState: document.querySelector("#playback-state"),
  channel: document.querySelector("#channel"),
  programme: document.querySelector("#programme"),
  episode: document.querySelector("#episode"),
  playbackProgress: document.querySelector("#playback-progress"),
  progressTrack: document.querySelector("#progress-track"),
  programmeTime: document.querySelector("#programme-time"),
  positionTime: document.querySelector("#position-time"),
  boxState: document.querySelector("#box-state"),
  boxModel: document.querySelector("#box-model"),
  updated: document.querySelector("#updated"),
  watchLink: document.querySelector("#watch-link"),
  watchNote: document.querySelector("#watch-note"),
  message: document.querySelector("#message"),
  channelForm: document.querySelector("#channel-form"),
  channelInput: document.querySelector("#channel-input"),
  channels: document.querySelector("#channels"),
  scheduleTimezone: document.querySelector("#schedule-timezone"),
  scheduleEmpty: document.querySelector("#schedule-empty"),
  scheduleList: document.querySelector("#schedule-list"),
  scheduleRecentSection: document.querySelector("#schedule-recent-section"),
  scheduleRecent: document.querySelector("#schedule-recent"),
};

let deviceId = null;
let channelSignature = "";
let latestData = null;
let failedArtwork = null;
let artworkDeviceId = null;
const artworkRefreshMilliseconds = 30_000;

function readableState(value) {
  return (value || "unknown").toLowerCase().replaceAll("_", " ");
}

function setEnabled(enabled) {
  document.querySelectorAll("button, input").forEach((element) => {
    element.disabled = !enabled;
  });
}

function showMessage(text, isError = false) {
  elements.message.textContent = text;
  elements.message.classList.toggle("error", isError);
}

function finiteNumber(value) {
  if (value === null || value === undefined) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function formatClock(epochSeconds) {
  const value = finiteNumber(epochSeconds);
  if (value === null) return "";
  return new Date(value * 1000).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatDuration(totalSeconds) {
  const value = finiteNumber(totalSeconds);
  if (value === null) return "";
  const seconds = Math.max(0, Math.round(value));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainder = seconds % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`
    : `${minutes}:${String(remainder).padStart(2, "0")}`;
}

function currentPosition(device) {
  let position = finiteNumber(device.position);
  const duration = finiteNumber(device.duration);
  const lastUpdate = finiteNumber(device.last_position_update);
  const speed = finiteNumber(device.speed);
  if (position === null || duration === null || duration <= 0) return null;
  if (!device.paused && lastUpdate !== null && speed !== null && speed > 0) {
    position += Math.max(0, Date.now() / 1000 - lastUpdate) * speed;
  }
  return Math.min(duration, Math.max(0, position));
}

function playbackLabel(device) {
  if (device.paused) return "PAUSED";
  switch ((device.source_type || "").toLowerCase()) {
    case "linear": return "NOW";
    case "reviewbuffer": return "BEHIND LIVE";
    case "replay": return "WATCHING FROM START";
    case "ndvr": return "RECORDING";
    case "vod": return "ON DEMAND";
    default: return device.app || "";
  }
}

function renderArtwork(device) {
  const sourceUrl = device.artwork_url;
  if (!sourceUrl) {
    artworkDeviceId = null;
    elements.artworkFrame.hidden = true;
    return;
  }
  artworkDeviceId = device.id;
  const isProgrammeArtwork = device.artwork_kind === "programme";
  const separator = sourceUrl.includes("?") ? "&" : "?";
  const refresh = Math.floor(Date.now() / artworkRefreshMilliseconds);
  const url = isProgrammeArtwork
    ? sourceUrl
    : `${sourceUrl}${separator}refresh=${refresh}`;
  if (failedArtwork === url) {
    elements.artworkFrame.hidden = true;
    return;
  }
  elements.artworkFrame.hidden = false;
  const currentUrl = elements.artwork.getAttribute("src");
  if (currentUrl !== url) {
    elements.artwork.src = url;
    elements.artwork.alt = isProgrammeArtwork
      ? `Artwork for ${device.programme || "the current programme"}`
      : `Live preview of ${device.channel_name || "the current channel"}`;
  }
  elements.artworkCaption.textContent = isProgrammeArtwork
    ? "Programme artwork"
    : "Channel preview";
}

function renderPlayback(device) {
  const label = playbackLabel(device);
  elements.playbackState.hidden = !label;
  elements.playbackState.textContent = label;

  const duration = finiteNumber(device.duration);
  const position = currentPosition(device);
  if (duration === null || duration <= 0 || position === null) {
    elements.playbackProgress.hidden = true;
    return;
  }

  const percentage = Math.min(100, Math.max(0, position / duration * 100));
  elements.playbackProgress.hidden = false;
  elements.progressTrack.value = percentage;

  const start = formatClock(device.start_time);
  const end = formatClock(device.end_time);
  elements.programmeTime.textContent = start && end ? `${start} to ${end}` : "";
  elements.positionTime.textContent = `${formatDuration(position)} / ${formatDuration(duration)}`;
}

function dayLabel(days) {
  const labels = {
    mon: "Mon",
    tue: "Tue",
    wed: "Wed",
    thu: "Thu",
    fri: "Fri",
    sat: "Sat",
    sun: "Sun",
  };
  const weekdays = ["mon", "tue", "wed", "thu", "fri"];
  const weekend = ["sat", "sun"];
  if (weekdays.every((day) => days.includes(day)) && days.length === 5) return "Weekdays";
  if (weekend.every((day) => days.includes(day)) && days.length === 2) return "Weekends";
  if (Object.keys(labels).every((day) => days.includes(day))) return "Every day";
  return days.map((day) => labels[day] || day).join(", ");
}

function scheduleStatusLabel(status) {
  return {
    confirmed: "confirmed",
    already_on_channel: "already on channel",
    accepted_unconfirmed: "sent, not confirmed",
    skipped_box_not_running: "skipped, box was not running",
    failed: "failed",
    accepted: "sent",
    checking: "checking",
    interrupted_unknown: "interrupted, outcome unknown",
  }[status] || readableState(status);
}

function renderSchedule(schedule) {
  const entries = schedule?.entries || [];
  elements.scheduleTimezone.textContent = schedule?.timezone || "Europe/London";
  elements.scheduleEmpty.hidden = entries.length > 0;
  elements.scheduleList.replaceChildren(
    ...entries.map((entry) => {
      const item = document.createElement("li");
      const details = document.createElement("div");
      const title = document.createElement("strong");
      const timing = document.createElement("span");
      const next = document.createElement("span");
      title.textContent = entry.programme;
      timing.textContent = `${dayLabel(entry.days)}, channel ${entry.channel_number}`;
      if (!entry.enabled) {
        next.textContent = "Disabled";
      } else if (entry.next_run) {
        next.textContent = `Next ${new Date(entry.next_run).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}`;
      } else {
        next.textContent = schedule.guide_error
          ? "TV guide unavailable"
          : "No upcoming guide match";
      }
      details.append(title, timing);
      item.append(details, next);
      item.classList.toggle("disabled", !entry.enabled);
      return item;
    }),
  );

  const recent = schedule?.recent?.[0];
  elements.scheduleRecentSection.hidden = !recent;
  if (recent) {
    const when = new Date(recent.attempted_at).toLocaleString([], {
      dateStyle: "medium",
      timeStyle: "short",
    });
    elements.scheduleRecent.textContent = `${recent.programme}, channel ${recent.channel_number}, ${scheduleStatusLabel(recent.status)} at ${when}`;
  }
}

function renderDeviceSelect(devices) {
  elements.deviceSelect.hidden = devices.length < 2;
  elements.deviceSelect.replaceChildren(
    ...devices.map((candidate) => {
      const option = document.createElement("option");
      option.value = candidate.id;
      option.textContent = candidate.name;
      option.selected = candidate.id === deviceId;
      return option;
    }),
  );
}

function renderWatchLink(device) {
  if (device.tv_go_url) {
    const channelLabel = device.channel_name || `channel ${device.channel_number}`;
    elements.watchLink.href = device.tv_go_url;
    elements.watchLink.textContent = `Watch ${channelLabel} alongside`;
    elements.watchNote.textContent = "TV Go opens a separate live stream in a new tab.";
    return;
  }
  elements.watchLink.href = "https://virgintvgo.virginmedia.com/en/epg/initial";
  elements.watchLink.textContent = "Open TV Go";
  elements.watchNote.textContent = "The box has not reported a live channel, so TV Go will open at its guide.";
}

function renderChannels(channels) {
  const signature = JSON.stringify(channels);
  if (signature === channelSignature) return;
  elements.channels.replaceChildren(
    ...channels.map((channel) => {
      const option = document.createElement("option");
      option.value = channel.number;
      option.label = channel.name;
      return option;
    }),
  );
  channelSignature = signature;
}

function renderDevice(device) {
  elements.deviceName.textContent = device.name;
  renderArtwork(device);
  elements.channel.textContent = device.channel_number
    ? `${device.channel_number} · ${device.channel_name || "TV"}`
    : device.channel_name || device.app || "No channel reported";
  const programme = device.programme || device.episode;
  elements.programme.textContent = programme || "No programme information";
  elements.episode.hidden = !device.episode || device.episode === programme;
  elements.episode.textContent = device.episode || "";
  renderPlayback(device);
  elements.boxState.textContent = readableState(device.state);
  const platform = device.platform_type === "HORIZON" ? "Virgin TV 360" : device.platform_type;
  elements.boxModel.textContent = `${device.manufacturer} ${device.model} · ${platform}`;
  elements.updated.textContent = device.updated_at
    ? `Updated ${new Date(device.updated_at).toLocaleTimeString()}`
    : "Waiting for live status";
  renderWatchLink(device);
}

function render(data) {
  latestData = data;
  if (!deviceId || !data.devices.some((device) => device.id === deviceId)) {
    deviceId = data.devices[0]?.id || null;
  }
  const device = data.devices.find((candidate) => candidate.id === deviceId);
  deviceId = device?.id || null;
  elements.connection.textContent = data.connected ? "Connected" : "Connecting…";
  elements.connection.className = `badge ${data.connected ? "connected" : "waiting"}`;
  setEnabled(Boolean(data.connected && device));
  renderSchedule(data.schedule);
  renderChannels(data.channels);

  if (!device) {
    elements.deviceName.textContent = data.error || "Looking for the box";
    return;
  }
  renderDeviceSelect(data.devices);
  renderDevice(device);
}

async function refresh() {
  try {
    const response = await fetch("/api/state", { cache: "no-store" });
    if (!response.ok) throw new Error("Status request failed");
    render(await response.json());
  } catch (_error) {
    // A transient status failure is reflected in the connection badge and retried.
    elements.connection.textContent = "Unavailable";
    elements.connection.className = "badge error";
    setEnabled(false);
  }
}

async function send(action, extra = {}) {
  if (!deviceId) return;
  showMessage("Sending…");
  try {
    const response = await fetch(`/api/devices/${encodeURIComponent(deviceId)}/commands`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Virgin-TV-Control": "1",
      },
      body: JSON.stringify({ action, ...extra }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Command failed");
    showMessage(`Command accepted at ${new Date(result.accepted_at).toLocaleTimeString()}`);
    window.setTimeout(() => void refresh(), 750);
  } catch (error) {
    showMessage(error.message, true);
  }
}

document.querySelectorAll("[data-action]").forEach((button) => {
  button.addEventListener("click", () => void send(button.dataset.action));
});

elements.channelForm.addEventListener("submit", (event) => {
  event.preventDefault();
  void send("set_channel", { channel_number: elements.channelInput.value });
});

elements.deviceSelect.addEventListener("change", () => {
  deviceId = elements.deviceSelect.value;
  if (latestData) render(latestData);
});

elements.artwork.addEventListener("load", () => {
  if (artworkDeviceId !== deviceId) {
    elements.artworkFrame.hidden = true;
    return;
  }
  failedArtwork = null;
  elements.artworkFrame.hidden = false;
});

elements.artwork.addEventListener("error", () => {
  failedArtwork = elements.artwork.getAttribute("src");
  elements.artworkFrame.hidden = true;
});

setEnabled(false);
void refresh();
window.setInterval(() => void refresh(), 2500);
window.setInterval(() => {
  const device = latestData?.devices.find((candidate) => candidate.id === deviceId);
  if (device) renderPlayback(device);
}, 1000);
