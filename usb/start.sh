#!/bin/sh
# What the screen shows: Portal Monitor and nothing else.
xset s off -dpms 2>/dev/null
for control in Master Speaker Headphone PCM Capture; do amixer -q sset "$control" 80% unmute 2>/dev/null; done
exec /opt/portal-monitor/portal-monitor --usb --no-sandbox --ignore-gpu-blocklist --enable-unsafe-webgpu --enable-features=Vulkan
