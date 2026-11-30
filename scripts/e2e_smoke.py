"""End-to-end tutun testi (haqiqiy stack ustida).

Talab: `docker compose up -d` ishlab turgan bo'lsin.
    python scripts/e2e_smoke.py

Qadamlar: login -> rozilik/pre-check/kalibratsiya -> token -> livekit-cli bilan "o'quvchi"
demo video publish qiladi -> o'qituvchi yozuvni boshlaydi -> hodisa yuboriladi ->
yakunlanadi -> Egress webhook'lari -> MinIO'dagi mp4 presigned URL orqali tekshiriladi.
"""

import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request

BASE = os.environ.get("BASE", "http://localhost:3000/api/v1")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def env(key: str) -> str:
    for line in open(os.path.join(ROOT, ".env"), encoding="utf-8"):
        if line.startswith(key + "="):
            return line.split("=", 1)[1].strip()
    raise KeyError(key)


def req(method, path, token=None, body=None, form=None):
    headers = {}
    data = None
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if body is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(body).encode()
    if form is not None:
        boundary = "----oe" + str(time.time_ns())
        parts = []
        for name, value in form.items():
            if isinstance(value, tuple):
                fname, content, ctype = value
                parts.append(
                    f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"; filename="{fname}"\r\n'
                    f"Content-Type: {ctype}\r\n\r\n".encode() + content + b"\r\n"
                )
            else:
                parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode())
        data = b"".join(parts) + f"--{boundary}--\r\n".encode()
        headers["Content-Type"] = f"multipart/form-data; boundary={boundary}"
    r = urllib.request.Request(BASE + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(r, timeout=60) as resp:
            return resp.status, json.loads(resp.read() or b"null")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read() or b"null")


def ok(cond, msg):
    print(("  OK  " if cond else "  FAIL ") + msg)
    if not cond:
        sys.exit(1)


# Seed akkauntlari telefon raqam bilan kiradi
TEACHER1_PHONE = "+998901111101"
STUDENT01_PHONE = "+998902222201"


def login(phone, p):
    st, d = req("POST", "/auth/login", body={"phone": phone, "password": p})
    ok(st == 200, f"login {phone}")
    return d["access_token"]


def main():
    tt = login(TEACHER1_PHONE, "teacher123")
    st, students = req("GET", "/teacher/students", tt)
    stu = next(x for x in students if x["phone"] == STUDENT01_PHONE)
    st, s = req("POST", "/sessions", tt, {
        "student_id": stu["id"], "subject": "E2E test",
        "scheduled_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "duration_min": 10,
        "questions": ["Birinchi savol", "Ikkinchi savol"],
    })
    ok(st == 200, "seans yaratildi")
    sid = s["id"]
    print("seans:", sid)

    ts = login(STUDENT01_PHONE, "student123")
    ok(req("POST", f"/sessions/{sid}/consent", ts, {"agreed": True})[0] == 200, "rozilik")
    checks = {k: {"ok": True} for k in ["browser", "camera", "microphone", "speaker", "face", "network", "single_monitor"]}
    st, d = req("POST", f"/sessions/{sid}/precheck", ts, form={"results": json.dumps(checks), "face_photo": ("f.jpg", b"\xff\xd8\xff\xe0fakejpeg", "image/jpeg")})
    ok(st == 200, f"pre-check {d}")
    cal = {"h": {"min": 0.42, "max": 0.58}, "v": {"min": 0.35, "max": 0.65}, "version": 1}
    ok(req("POST", f"/sessions/{sid}/calibration", ts, {"calibration": cal})[0] == 200, "kalibratsiya")
    st, tok = req("POST", f"/sessions/{sid}/token", ts, {"device_id": "e2e-device-0001"})
    ok(st == 200 and tok["token"], f"LiveKit token ({tok.get('identity') if isinstance(tok, dict) else tok})")

    identity = tok["identity"]
    room = tok["room"]
    print("livekit-cli: demo video publish...")
    cli = subprocess.Popen(
        [
            "docker", "run", "--rm", "--name", "oe-e2e-student", "--network", "container:oralexam-livekit-1",
            "livekit/livekit-cli:v2.20.1", "room", "join", "--url", "ws://127.0.0.1:7880",
            "--api-key", env("LIVEKIT_API_KEY"), "--api-secret", env("LIVEKIT_API_SECRET"),
            "--identity", identity, "--publish-demo", room,
        ],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    try:
        for _ in range(60):
            st, state = req("GET", f"/sessions/{sid}/state", tt)
            if state["student_connected"]:
                break
            time.sleep(2)
        ok(state["student_connected"], f"webhook participant_joined -> holat {state['status']}")
        time.sleep(4)  # track'lar publish bo'lishi uchun

        st, d = req("POST", f"/sessions/{sid}/start", tt)
        ok(st == 200 and d["status"] == "in_progress", f"yozuv boshlandi {d if st != 200 else ''}")

        now = time.time()
        iso = lambda t: time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(t)) + "Z"  # noqa: E731
        ev = {"client_event_id": f"e2e-{int(now)}-evt", "type": "look_side", "severity": "warning", "direction": "left",
              "started_at": iso(now), "ended_at": iso(now + 3)}
        st, d = req("POST", f"/sessions/{sid}/events", ts, {"events": [ev]})
        ok(st == 200, f"hodisa yuborildi, shubha balli {d.get('suspicion_score')}")
        ok(req("POST", f"/sessions/{sid}/markers", tt, {"kind": "bookmark", "note": "e2e"})[0] == 200, "bookmark")

        print("15 s yozilmoqda...")
        time.sleep(15)
        st, d = req("POST", f"/sessions/{sid}/end", tt)
        ok(st == 200 and d["status"] == "finished", "yakunlandi")
    finally:
        subprocess.run(["docker", "rm", "-f", "oe-e2e-student"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        cli.wait(timeout=30)

    print("Egress tugashini kutish...")
    review = None
    for _ in range(60):
        st, review = req("GET", f"/sessions/{sid}/review", tt)
        statuses = [r["status"] for r in review["recordings"]]
        if statuses and all(x in ("complete", "failed") for x in statuses):
            break
        time.sleep(3)
    for r in review["recordings"]:
        print(f"   {r['kind']}: {r['status']} {r['duration_ms']} ms {r['size_bytes']} bayt {r['error'] or ''}")
    ok(all(r["status"] == "complete" for r in review["recordings"]), "ikkala yozuv tayyor")
    for r in review["recordings"]:
        with urllib.request.urlopen(r["url"], timeout=30) as resp:
            head = resp.read(12)
        ok(b"ftyp" in head, f"{r['kind']} mp4 presigned URL orqali o'qildi")
    ok(review["events"][0]["offset_ms"] is not None, f"hodisa offseti {review['events'][0]['offset_ms']} ms")
    st, d = req("PUT", f"/sessions/{sid}/grade", tt, {"score": 87, "decision": "accepted", "comment": "e2e"})
    ok(st == 200, "baholandi")
    print("\nE2E muvaffaqiyatli.")


if __name__ == "__main__":
    main()
