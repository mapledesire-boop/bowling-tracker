#!/usr/bin/env bash
# make-testvideo.sh — 產生瀏覽器端 e2e 測試用的 WebM 影片
#
# 為什麼需要 WebM 而不是 MP4：
#   這台機器的 headless Chromium 沒有 H.264 編解碼器，
#   上傳 .mp4 會解碼成全黑畫面（畫面能載入但每幀 avg=0.2）。
#   WebM/VP9 則完全正常，而手機上 MediaRecorder 預設也是錄成 WebM，
#   所以用它反而更貼近真實使用情境。
#
# 用法：
#   ./make-testvideo.sh          # 需要 ffmpeg
#
# 產生的檔案請勿 commit（.gitignore 已排除 test-video.*）。

set -euo pipefail
cd "$(dirname "$0")"

if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "需要 ffmpeg 才能產生測試影片" >&2
  exit 1
fi

echo "產生影格…"
python3 make-testvideo.py

echo "編碼成 WebM…"
ffmpeg -y -framerate 30 -i frames/f%04d.png \
  -c:v libvpx-vp9 -pix_fmt yuv420p test-video.webm >/dev/null 2>&1

echo "完成：test-video.webm ($(wc -c <test-video.webm) bytes)"
