#!/usr/bin/env python3
"""make-icons.py — 產生 PWA 圖示（純 stdlib 手寫 PNG 編碼，環境無 PIL）"""
import zlib, struct, os, math

def png(width, height, pixels):
    """pixels: list of rows, each row list of (r,g,b,a)"""
    raw = b''
    for row in pixels:
        raw += b'\x00' + bytes(v for px in row for v in px)
    def chunk(tag, data):
        c = struct.pack('>I', len(data)) + tag + data
        return c + struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff)
    ihdr = struct.pack('>IIBBBBB', width, height, 8, 6, 0, 0, 0)
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', ihdr)
            + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b''))

def blend(bg, fg, a):
    """bg/fg 為 (r,g,b)；回傳 (r,g,b)"""
    return tuple(int(bg[i] * (1 - a) + fg[i] * a) for i in range(3))

def blend_px(bg4, fg, a):
    """bg4 為 (r,g,b,a)；回傳 (r,g,b,a) 保持 alpha"""
    r, g, b, al = bg4
    nr, ng, nb = blend((r, g, b), fg, a)
    return (nr, ng, nb, al)

def make_icon(size, maskable=False):
    px = [[(0,0,0,0)] * size for _ in range(size)]
    cx = cy = size / 2
    # maskable：安全區縮到中央 80%，留給系統裁切
    scale = 0.62 if maskable else 0.86
    r_ball = size * scale * 0.42
    # 球道漸層底
    for y in range(size):
        for x in range(size):
            t = y / size
            bg = (int(16 + 22 * t), int(28 + 40 * t), int(52 + 60 * t), 255)
            px[y][x] = bg
    # 球道板線
    lane_w = size * scale
    lane_x0 = (size - lane_w) / 2
    for b in range(40):
        bx = lane_x0 + (b / 39) * lane_w
        a = 0.10 if b % 5 else 0.24
        for y in range(size):
            for x in range(int(bx) - 1, int(bx) + 1):
                if 0 <= x < size:
                    px[y][x] = blend_px(px[y][x], (255, 255, 255), a)
    # 箭頭（V 形）
    for i, frac in enumerate([0.25, 0.375, 0.5, 0.625, 0.75]):
        ay = size * 0.30 + abs(frac - 0.5) * size * 0.16
        ax = lane_x0 + frac * lane_w
        arrow = (1 - min(1, abs(frac - 0.5) * 4)) * 140
        for dy in range(-size // 22, size // 22):
            for dx in range(-size // 22, size // 22):
                if abs(dx) * 1.1 + abs(dy) * 2.2 < size // 30:
                    xx, yy = int(ax + dx), int(ay + dy)
                    if 0 <= xx < size and 0 <= yy < size:
                        px[yy][xx] = blend_px(px[yy][xx], (255,255,255), arrow / 255)
    # 球（帶光澤與指孔）
    ball_r = r_ball
    for y in range(size):
        for x in range(size):
            d = math.hypot(x - cx, y - cy)
            if d <= ball_r:
                t = d / ball_r
                # 深藍紫 → 亮藍漸層
                sh = math.sqrt(max(0, 1 - t * t))
                r = int(28 + 60 * sh * (1 - t * 0.4))
                g = int(40 + 110 * sh)
                b = int(90 + 160 * sh)
                if t > 0.93:
                    r, g, b = int(r*0.55), int(g*0.55), int(b*0.6)
                px[y][x] = (r, g, b, 255)
    # 高光（放在左上，避开指孔）
    for y in range(size):
        for x in range(size):
            d = math.hypot(x - cx + ball_r * 0.52, y - cy + ball_r * 0.54)
            if d <= ball_r * 0.20:
                px[y][x] = blend_px(px[y][x], (255,255,255), 0.60)
    # 三個指孔
    for hx, hy, hr in [(-0.26, -0.16, 0.085), (0.20, -0.22, 0.075), (0.04, 0.16, 0.065)]:
        hcx, hcy = cx + hx * ball_r, cy + hy * ball_r
        for y in range(size):
            for x in range(size):
                d = math.hypot(x - hcx, y - hcy)
                if d <= hr * ball_r:
                    px[y][x] = (12, 16, 28, 255)
                elif d <= hr * ball_r * 1.18:
                    px[y][x] = blend_px(px[y][x], (255,255,255), 0.18)
    return png(size, size, px)

os.makedirs('icons', exist_ok=True)
targets = [('icons/icon-192.png', 192, False),
           ('icons/icon-512.png', 512, False),
           ('icons/icon-maskable-512.png', 512, True),
           ('icons/icon-180.png', 180, False),
           ('icons/favicon.png', 64, False)]
for path, size, mask in targets:
    data = make_icon(size, mask)
    with open(path, 'wb') as f:
        f.write(data)
    print(f'  ✅ {path} ({size}x{size}, {len(data)} bytes)')
