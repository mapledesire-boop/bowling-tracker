#!/usr/bin/env python3
"""Push local HEAD to GitHub main via REST API (git push with the token returns HTTP 401).

Usage: GITHUB_TOKEN=xxx python3 scripts/push_gh.py [branch]

1. fetch remote HEAD tree recursively (1 API call)
2. diff against local `git ls-tree -r HEAD`
3. upload only changed/new blobs
4. create tree with base_tree=remote tree + changed entries
5. create commit + update ref
"""
import base64, json, os, subprocess, sys, time, urllib.request, urllib.error

REPO = "mapledesire-boop/bowling-tracker"
BRANCH = sys.argv[1] if len(sys.argv) > 1 else "main"
import pathlib
LOCAL = str(pathlib.Path(__file__).resolve().parent.parent)
TOKEN = os.environ["GITHUB_TOKEN"]
API = f"https://api.github.com/repos/{REPO}"

def api(method, path, data=None, allow404=False):
    url = path if path.startswith("http") else API + path
    body = None
    headers = {
        "Authorization": f"Bearer {TOKEN}",
        "Accept": "application/vnd.github+json",
        "User-Agent": "openclaw-push",
    }
    if data is not None:
        body = json.dumps(data).encode()
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=body, headers=headers, method=method)
    for attempt in range(6):
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                t = r.read()
                return json.loads(t) if t else {}
        except urllib.error.HTTPError as e:
            detail = e.read()[:400].decode("utf-8", "replace")
            if allow404 and e.code == 404:
                return None
            # 429/403 secondary rate limit → 退避重試
            if e.code in (403, 429) and attempt < 5:
                wait = 20 * (attempt + 1)
                print(f"HTTP {e.code}（速率限制），{wait}s 後重試 …", file=sys.stderr, flush=True)
                time.sleep(wait)
                continue
            print("HTTP", e.code, detail, file=sys.stderr)
            raise
        except urllib.error.URLError as e:
            if attempt < 5:
                wait = 15 * (attempt + 1)
                print(f"網路錯誤 {e}，{wait}s 後重試 …", file=sys.stderr, flush=True)
                time.sleep(wait)
                continue
            raise

def git(*args):
    return subprocess.run(["git", "-C", LOCAL, *args],
                          capture_output=True, text=True, check=True).stdout

def main():
    ref = api("GET", f"/git/ref/heads/{BRANCH}")
    remote = ref["object"]["sha"]
    local = git("rev-parse", "HEAD").strip()
    print("remote:", remote, "local:", local, flush=True)
    if remote == local:
        print("already up to date"); return

    rcommit = api("GET", f"/git/commits/{remote}")
    base_tree_sha = rcommit["tree"]["sha"]
    rtree = api("GET", f"/git/trees/{base_tree_sha}?recursive=1")
    remote_map = {e["path"]: e["sha"] for e in rtree["tree"] if e["type"] == "blob"}

    local_map = {}
    modes = {}
    for line in git("ls-tree", "-r", "HEAD").strip().splitlines():
        meta, path = line.split("\t", 1)
        mode, typ, sha = meta.split()
        local_map[path] = sha
        modes[path] = mode

    changed = [p for p in local_map if remote_map.get(p) != local_map[p]]
    deleted = [p for p in remote_map if p not in local_map]
    print(f"changed: {len(changed)}, deleted: {len(deleted)}", flush=True)

    # 檔案內容完全相同 → 不用建 tree（GitHub 會回 422 Invalid tree info）
    if not changed and not deleted:
        print("內容與遠端相同，跳過 push")
        print("tree match:", base_tree_sha == git("rev-parse", "HEAD^{tree}").strip())
        return

    entries = []
    # 用 inline content 直接建 tree：一次 API 呼叫就完成，不用先傳 500+ 個 blob
    # （逐一 POST /git/blobs 會觸發 GitHub secondary rate limit）。
    inline_count = 0
    for p in changed:
        content = open(os.path.join(LOCAL, p), "rb").read()
        entry = {"path": p, "mode": modes[p], "type": "blob"}
        try:
            entry["content"] = content.decode("utf-8")
            inline_count += 1
        except UnicodeDecodeError:
            # 二進位檔（webp/png）必須走 blob API
            res = api("POST", "/git/blobs", {
                "content": base64.b64encode(content).decode(), "encoding": "base64"})
            if res["sha"] != local_map[p]:
                print("blob sha mismatch", p, res["sha"], local_map[p], file=sys.stderr)
            entry["sha"] = local_map[p]
        entries.append(entry)
        time.sleep(0.01)  # 避免打太快觸發 rate limit
    for p in deleted:
        entries.append({"path": p, "mode": "100644", "type": "blob", "sha": "0000000000000000000000000000000000000000"})

    print(f"tree entries: {len(entries)}（inline {inline_count}）", flush=True)
    tree = api("POST", "/git/trees", {"base_tree": base_tree_sha, "tree": entries})
    print("tree:", tree["sha"], flush=True)

    msg = git("log", "-1", "--format=%B", local).strip()
    a = git("log", "-1", "--format=%an|%ae|%aI", local).strip().split("|")
    c = git("log", "-1", "--format=%cn|%ce|%cI", local).strip().split("|")
    commit = api("POST", "/git/commits", {
        "message": msg, "tree": tree["sha"], "parents": [remote],
        "author": {"name": a[0], "email": a[1], "date": a[2]},
        "committer": {"name": c[0], "email": c[1], "date": c[2]},
    })
    api("PATCH", f"/git/refs/heads/{BRANCH}", {"sha": commit["sha"], "force": False})
    final = api("GET", f"/git/ref/heads/{BRANCH}")["object"]["sha"]
    print("pushed commit:", commit["sha"])
    print("final remote:", final, "| local:", local)
    print("tree match:", tree["sha"] == git("rev-parse", "HEAD^{tree}").strip())

main()
