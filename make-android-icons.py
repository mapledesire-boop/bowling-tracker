#!/usr/bin/env python3
"""make-android-icons.py — 把 PWA 圖示轉成 Android mipmap 資源

Android 需要前景圖 + 背景色的 adaptive icon，所以：
  - ic_launcher_foreground.png：PWA 圖示縮到安全區（中央 66%）
  - ic_launcher_background：純色背景
另外給舊版 launcher（Android 7 以下）一個完整方形 PNG。
"""
import zlib, struct, os, math, sys

SRC_DIR = 'icons'
ANDROID = 'android/app/src/main/res'

def read_png(path):
    """只支援本專案 make-icons.py 產生的 PNG（RGBA, 8-bit, non-interlaced）"""
    d = open(path, 'rb').read()
    assert d[:8] == b'\x89PNG\r\n\x1a\n', 'not png'
    pos = 8
    w = h = None
    idat = b''
    while pos < len(d):
        ln = struct.unpack('>I', d[pos:pos+4])[0]
        tag = d[pos+4:pos+8]
        data = d[pos+8:pos+8+ln]
        if tag == b'IHDR':
            w, h, bd, ct, comp, filt, inter = struct.unpack('>IIBBBBB', data)
            assert bd == 8 and ct == 6 and inter == 0, f'unsupported png {bd} {ct} {inter}'
        elif tag == b'IDAT':
            idat += data
        pos += 12 + ln
    raw = zlib.decompress(idat)
    rows = []
    stride = w * 4
    prev = bytearray(stride)
    p = 0
    for y in range(h):
        ft = raw[p]; p += 1
        line = bytearray(raw[p:p+stride]); p += stride
        if ft == 1:
            for i in range(4, stride):
                line[i] = (line[i] + line[i-4]) & 255
        elif ft == 2:
            for i in range(stride):
                line[i] = (line[i] + prev[i]) & 255
        elif ft == 3:
            for i in range(stride):
                a = line[i-4] if i >= 4 else 0
                line[i] = (line[i] + ((a + prev[i]) >> 1)) & 255
        elif ft == 4:
            for i in range(stride):
                a = line[i-4] if i >= 4 else 0
                b = prev[i]
                c = prev[i-4] if i >= 4 else 0
                pp = a + b - c
                pa, pb, pc = abs(pp-a), abs(pp-b), abs(pp-c)
                pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                line[i] = (line[i] + pr) & 255
        rows.append(bytes(line))
        prev = line
    return w, h, rows

def write_png(path, w, h, rows):
    raw = b''.join(b'\x00' + r for r in rows)
    def chunk(tag, data):
        c = struct.pack('>I', len(data)) + tag + data
        return c + struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff)
    out = (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0))
           + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b''))
    os.makedirs(os.path.dirname(path), exist_ok=True)
    open(path, 'wb').write(out)

def resize(w, h, rows, nw, nh):
    out = []
    for y in range(nh):
        sy = int(y * h / nh)
        row = bytearray()
        for x in range(nw):
            sx = int(x * w / nw)
            o = sx * 4
            row += rows[sy][o:o+4]
        out.append(bytes(row))
    return out

def crop_center_scale(w, h, rows, frac):
    """取中央 frac 比例的區域（adaptive icon 的安全區）"""
    cw = int(w * frac); ch = int(h * frac)
    ox = (w - cw) // 2; oy = (h - ch) // 2
    out = []
    for y in range(ch):
        row = bytearray()
        for x in range(cw):
            o = (ox + x) * 4
            row += rows[oy + y][o:o+4]
        out.append(bytes(row))
    return cw, ch, out

DENSITIES = {
    'mdpi': 48, 'hdpi': 72, 'xhdpi': 96, 'xxhdpi': 144, 'xxxhdpi': 192,
}

def main():
    sw, sh, srows = read_png(os.path.join(SRC_DIR, 'icon-512.png'))
    # adaptive icon 前景：中央 66%（Android 標準安全區約 66/108）
    fw, fh, frows = crop_center_scale(sw, sh, srows, 0.66)

    for dens, size in DENSITIES.items():
        d = os.path.join(ANDROID, f'mipmap-{dens}')
        # 前景（adaptive icon 用 108dp 畫布，實際前景只佔中央）
        fg_size = int(size * 108 / 48)
        fg = resize(fw, fh, frows, fg_size, fg_size)
        write_png(os.path.join(d, 'ic_launcher_foreground.png'), fg_size, fg_size, fg)
        # 完整方形（舊版 launcher）
        sq = resize(sw, sh, srows, size, size)
        write_png(os.path.join(d, 'ic_launcher.png'), size, size, sq)
        write_png(os.path.join(d, 'ic_launcher_round.png'), size, size, sq)
        print(d, size)

if __name__ == '__main__':
    main()
