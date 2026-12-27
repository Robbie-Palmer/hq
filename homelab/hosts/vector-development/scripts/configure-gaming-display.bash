gsettings set org.gnome.desktop.session idle-delay 0
gsettings set org.gnome.desktop.screensaver lock-enabled false
gsettings set org.gnome.desktop.screensaver lock-delay 0
gsettings set \
  org.gnome.desktop.notifications.application:/org/gnome/desktop/notifications/application/steam/ \
  show-banners false

state=
for _ in $(seq 1 20); do
  if state=$(
    gdbus call \
      --session \
      --dest org.gnome.Mutter.DisplayConfig \
      --object-path /org/gnome/Mutter/DisplayConfig \
      --method org.gnome.Mutter.DisplayConfig.GetCurrentState 2>/dev/null
  ); then
    break
  fi
  sleep 1
done

if [[ -z ${state} ]]; then
  echo "GNOME display configuration did not become available" >&2
  exit 1
fi

if [[ ${state} != *"('HDMI-3', 'SNY', 'SONY TV', '0x01010101')"* ]]; then
  echo "Sony TV is not connected; keeping GNOME's automatic display layout"
  exit 0
fi

serial=$(sed -n 's/^(uint32 \([0-9][0-9]*\),.*/\1/p' <<<"${state}")
if [[ -z ${serial} ]]; then
  echo "Could not read the GNOME monitor configuration serial" >&2
  exit 1
fi

gdbus call \
  --session \
  --dest org.gnome.Mutter.DisplayConfig \
  --object-path /org/gnome/Mutter/DisplayConfig \
  --method org.gnome.Mutter.DisplayConfig.ApplyMonitorsConfig \
  "${serial}" \
  1 \
  '[(0, 0, 1.0, 0, true, [("HDMI-3", "1920x1080@60.000", {})])]' \
  '{}'

tv_audio_sink=
for _ in $(seq 1 20); do
  tv_audio_sink=$(
    wpctl status -n 2>/dev/null |
      sed -n 's/.*[[:space:]]\([0-9][0-9]*\)\. alsa_output\.pci-0000_01_00\.1\.hdmi-stereo .*/\1/p' |
      head -n 1
  )
  if [[ -n ${tv_audio_sink} ]]; then
    break
  fi
  sleep 1
done

if [[ -z ${tv_audio_sink} ]]; then
  echo "Sony TV audio output did not become available" >&2
  exit 1
fi

wpctl set-default "${tv_audio_sink}"
