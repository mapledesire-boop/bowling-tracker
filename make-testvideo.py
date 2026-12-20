#!/usr/bin/env python3
"""make-testvideo.py — 產生一段合成「投球」影片，用來端對端驗證量測引擎。
   背景：木紋球道 + 箭頭；前景：一顆亮球由左往右移動並帶紋理旋轉。
"""
import zlib, struct, math, os, sys

W, H = 640, 480
FPS = 30
NFRAMES = 90

def png(w, h, pix):
    raw = b''
    for row in pix:
        raw += b'\x00' + bytes(v for px in row for v in px)
    def chunk(tag, data):
        return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff)
    # color type 2 = truecolor RGB（與下方每像素 3 bytes 一致；
    # 若寫 6 (RGBA) 但資料只有 3 bytes，解碼器會讀到錯位的垃圾值）
    return (b'\x89PNG\r\n\x1a\n'
            + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(raw, 6)) + chunk(b'IEND', b''))

OUT = 'frames'
os.makedirs(OUT, exist_ok=True)

# 靜態背景（球道木紋 + 箭頭）
bg = []
for y in range(H):
    row = []
    for x in range(W):
        v = 110 + 28 * math.sin(x / 17.0) + 8 * math.sin(y / 5.0)
        r = int(v * 0.82); g = int(v * 0.72); b = int(v * 0.60)
        # 邊界的 gutter（深色）
        if x < 40 or x > W - 40:
            r, g, b = 38, 40, 48
        row.append((r, g, b))
    bg.append(row)

# 箭頭（靜態，讓畫面有可辨識特徵）
for ax in [160, 240, 320, 400, 480]:
    ay = 150 + abs(ax - 320) * 0.18
    for y in range(int(ay) - 7, int(ay) + 7):
        for x in range(int(ax) - 3, int(ax) + 4):
            if 0 <= y < H and 0 <= x < W:
                if abs(x - ax) * 1.6 + abs(y - ay) * 2.4 < 7:
                    bg[y][x] = (225, 225, 220)

# 球與它自己的紋理座標（在球旋轉時跟著轉 → 供 estimateRotation 追蹤）
HOLE_PAT = [(-5, -3), (5, -4), (0, 5)]   # 球心相對座標（像素）
HOLE_R = 2.6

for f in range(NFRAMES):
    t = f / FPS
    # 球：由左往右、由遠往近（y 變大 = 靠近鏡頭）
    speed_px_per_frame = 7.0
    bx = 90 + f * speed_px_per_frame
    by = 200 + f * 1.9
    # 旋轉：每秒 4 圈 = 24 deg/frame
    ang = math.radians(f * 12.0)

    pix = [list(r) for r in bg]
    # 畫球
    R = 18
    for y in range(int(by - R - 2), int(by + R + 2)):
        for x in range(int(bx - R - 2), int(bx + R + 2)):
            if 0 <= y < H and 0 <= x < W:
                d = math.hypot(x - bx, y - by)
                if d <= R:
                    sh = math.sqrt(max(0, 1 - (d / R) ** 2))
                    r = int(40 + 90 * sh); g = int(60 + 120 * sh); b = int(120 + 130 * sh)
                    pix[y][x] = (r, g, b)
    # 畫指孔（跟著球旋轉 → 紋理會轉，estimateRotation 才量得到）
    for hx, hy in HOLE_PAT:
        rx = hx * math.cos(ang) - hy * math.sin(ang)
        ry = hx * math.sin(ang) + hy * math.cos(ang)
        hx2, hy2 = bx + rx, by + ry
        for y in range(int(hy2 - HOLE_R - 1), int(hy2 + HOLE_R + 2)):
            for x in range(int(hx2 - HOLE_R - 1), int(hx2 + HOLE_R + 2)):
                if 0 <= y < H and 0 <= x < W:
                    if math.hypot(x - hx2, y - hy2) <= HOLE_R:
                        pix[y][x] = (14, 18, 30)
    with open(f'{OUT}/f{f:04d}.png', 'wb') as fh:
        fh.write(png(W, H, pix))

print(f'✅ 產生 {NFRAMES} 幀 ({W}x{H} @ {FPS}fps) → {OUT}/')
print(f'   球速：{speed_px_per_frame * FPS} px/s，旋轉 12 deg/frame = {12*FPS} deg/s = {12*FPS/360*60:.0f} rpm')
