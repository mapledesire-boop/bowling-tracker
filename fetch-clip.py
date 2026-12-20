#!/usr/bin/env python3
"""fetch-clip.py — 從 Google Drive / Google Cloud Storage 抓取影片到本機。

用法:
  python3 fetch-clip.py "<分享網址或 gs:// URI>"
  python3 fetch-clip.py "https://drive.google.com/file/d/<ID>/view?usp=sharing"
  python3 fetch-clip.py "https://drive.google.com/uc?export=download&id=<ID>"
  python3 fetch-clip.py "https://storage.googleapis.com/<bucket>/<object>"
  python3 fetch-clip.py "gs://<bucket>/<object>"

輸出: /tmp/bowling-real/<檔名>  並印出 ffprobe 摘要
"""
import os
import re
import sys
import json
import urllib.request
import urllib.parse
import urllib.error

OUT_DIR = "/tmp/bowling-real"
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36"

# 不要走 NO_PROXY（Google 端點需要正常經 proxy）
for v in ("NO_PROXY", "no_proxy"):
    os.environ.pop(v, None)

OPENER = urllib.request.build_opener()


def _req(url, headers=None, timeout=180):
    h = {"User-Agent": UA}
    if headers:
        h.update(headers)
    return urllib.request.Request(url, headers=h)


def _download(url, dest, headers=None, timeout=1800):
    print(f"  GET {url[:150]}", flush=True)
    r = OPENER.open(_req(url, headers), timeout=timeout)
    code = r.getcode()
    ctype = r.headers.get("Content-Type", "")
    clen = r.headers.get("Content-Length")
    print(f"  → {code} {ctype} {clen}", flush=True)
    if code == 200 and ("text/html" in ctype or "application/xml" in ctype):
        body = r.read(2000).decode("utf-8", "replace")
        raise RuntimeError(f"回傳 HTML/XML 而非影片：\n{body[:600]}")
    total = int(clen) if clen else 0
    got = 0
    with open(dest, "wb") as f:
        while True:
            chunk = r.read(1 << 20)
            if not chunk:
                break
            f.write(chunk)
            got += len(chunk)
            if total:
                print(f"\r  {got*100//total}% ({got//1048576}MB/{total//1048576}MB)", end="", flush=True)
    print(f"\n  → 儲存 {got} bytes → {dest}", flush=True)
    return got


def _drive_confirm_page(url):
    """Drive 對大檔會回一個確認頁，需要解析表單。"""
    r = OPENER.open(_req(url), timeout=60)
    html = r.read().decode("utf-8", "replace")
    if "download-form" not in html and 'action="https://drive.usercontent.google.com/download"' not in html:
        return None
    m = re.search(r'<form[^>]*action="([^"]+)"[^>]*>(.*?)</form>', html, re.S)
    if not m:
        return None
    action = m.group(1).replace("&amp;", "&")
    fields = dict(re.findall(r'name="([^"]+)"\s+value="([^"]*)"', m.group(2)))
    return action, fields


def fetch_drive(file_id, dest):
    """Drive 公開檔案下載（含大檔確認頁處理）。"""
    # 1) 先試直接下載端點
    direct = f"https://drive.usercontent.google.com/download?id={file_id}&export=download&confirm=t"
    try:
        n = _download(direct, dest)
        if n > 10000:
            return dest
    except Exception as e:
        msg = str(e)
        if "Quota exceeded" in msg:
            raise RuntimeError(
                "Google Drive 回報「Quota exceeded」——這個檔案今天已被下載太多次。\n"
                "解法：用 Cloud Storage（gs:// 或 storage.googleapis.com 網址）分享，或等 24 小時。"
            )
        print(f"  直接下載失敗：{msg[:300]}", flush=True)

    # 2) 走分享頁，抓確認表單
    page = f"https://drive.google.com/file/d/{file_id}/view"
    try:
        r = OPENER.open(_req(page), timeout=60)
        html = r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"分享頁 {e.code}：{file_id} 可能不存在或未設為「知道連結的任何人」")

    if "not exist" in html or "doesn't exist" in html:
        raise RuntimeError(f"Drive 回報檔案不存在：{file_id}")
    if "Quota exceeded" in html:
        raise RuntimeError(
            "Google Drive 回報「Quota exceeded」——這個檔案今天已被下載太多次。\n"
            "解法：用 Cloud Storage（gs:// 或 storage.googleapis.com 網址）分享，或等 24 小時。"
        )
    if "Sign in" in html and "downloadUrl" not in html:
        raise RuntimeError(
            f"這個檔案需要登入 Google 帳號才能下載。\n"
            f"請把共用權限改成「知道連結的任何人」(Anyone with the link) → 檢視者。\n"
            f"目前設定下我無法取得內容。"
        )

    conf = _drive_confirm_page(page)
    if conf:
        action, fields = conf
        fields["id"] = file_id
        fields["export"] = "download"
        fields["confirm"] = "t"
        q = urllib.parse.urlencode(fields)
        n = _download(f"{action}?{q}", dest)
        if n > 10000:
            return dest
    raise RuntimeError("無法從 Drive 取得影片")


def fetch_gcs(bucket, obj, dest):
    obj = obj.lstrip("/")
    url = f"https://storage.googleapis.com/{bucket}/{urllib.parse.quote(obj)}"
    n = _download(url, dest)
    if n < 10000:
        raise RuntimeError(f"GCS 物件太小（{n} bytes），可能下載到的是錯誤頁")
    return dest


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(1)
    raw = sys.argv[1].strip().strip("'\"")

    os.makedirs(OUT_DIR, exist_ok=True)

    # gs://
    if raw.startswith("gs://"):
        rest = raw[5:]
        bucket, _, obj = rest.partition("/")
        ext = os.path.splitext(obj)[1] or ".mp4"
        dest = os.path.join(OUT_DIR, f"clip_{abs(hash(raw))%10000}{ext}")
        fetch_gcs(bucket, obj, dest)
    # Drive
    elif "drive.google.com" in raw or "drive.usercontent.google.com" in raw:
        m = re.search(r"/d/([A-Za-z0-9_-]{10,})", raw)
        if m:
            fid = m.group(1)
        else:
            q = urllib.parse.parse_qs(urllib.parse.urlparse(raw).query)
            fid = (q.get("id") or [None])[0]
        if not fid:
            print("看不出來 Drive 檔案 ID，請確認網址格式", file=sys.stderr)
            sys.exit(2)
        ext = ".mp4"
        dest = os.path.join(OUT_DIR, f"clip_{fid[:12]}{ext}")
        fetch_drive(fid, dest)
    # storage.googleapis.com
    elif "storage.googleapis.com" in raw:
        p = urllib.parse.urlparse(raw)
        parts = p.path.lstrip("/").split("/", 1)
        if len(parts) != 2:
            print("GCS 網址格式不對", file=sys.stderr)
            sys.exit(2)
        bucket, obj = parts
        ext = os.path.splitext(obj)[1] or ".mp4"
        dest = os.path.join(OUT_DIR, f"clip_{abs(hash(raw))%10000}{ext}")
        fetch_gcs(bucket, obj, dest)
    else:
        print(f"不支援的網址類型：{raw}", file=sys.stderr)
        sys.exit(2)

    print("\n=== ffprobe ===", flush=True)
    os.system(
        f'ffprobe -v error -show_entries format=duration,size,format_name -show_entries stream=codec_name,width,height,r_frame_rate,nb_frames -of json "{dest}"'
    )
    print(f"\n檔案：{dest}")


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        print(f"\n✗ 失敗：{e}", file=sys.stderr)
        sys.exit(1)
