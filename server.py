"""일정 자동 등록 에이전트 - 내 PC에서 도는 작은 서버.

- static/ 폴더의 HTML 화면을 보여 준다.
- 붙여 넣은 대화에서 Gemini(무료 등급)로 약속을 찾아낸다.
- 등록한 일정을 events.json에 보관하고 calendar.ics, schedule.md를 다시 만든다.

실행: .venv\\Scripts\\python.exe server.py  →  http://127.0.0.1:8000
"""

import json
import os
import sys
import uuid
from datetime import date, datetime, timedelta
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from google import genai
from google.genai import errors as genai_errors
from google.genai import types

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
EVENTS_FILE = BASE_DIR / "events.json"
ICS_FILE = BASE_DIR / "calendar.ics"
SCHEDULE_FILE = BASE_DIR / "schedule.md"

HOST, PORT = "127.0.0.1", 8000
# Gemini 무료 등급에서 쓸 수 있는 모델. .env의 GEMINI_MODEL로 바꿀 수 있다 (예: gemini-4-hydrogen).
DEFAULT_MODEL = "gemini-3.5-flash-lite"
WEEKDAYS = ["월", "화", "수", "목", "금", "토", "일"]


# ---------------------------------------------------------------- 설정

def load_env_file():
    """.env 파일이 있으면 그 안의 KEY=VALUE를 환경 변수로 읽는다 (이미 있으면 그대로 둔다)."""
    env_path = BASE_DIR / ".env"
    if not env_path.exists():
        return
    for line in env_path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


def has_api_key() -> bool:
    return bool(os.environ.get("GEMINI_API_KEY") or os.environ.get("GOOGLE_API_KEY"))


# ---------------------------------------------------------------- Gemini로 약속 찾기

EVENT_SCHEMA = {
    "type": "object",
    "properties": {
        "events": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "title": {"type": "string", "description": "짧은 약속 제목. 예: 민수와 저녁"},
                    "date": {"type": "string", "description": "YYYY-MM-DD"},
                    "start_time": {"type": "string", "description": "HH:MM (24시간). 모르면 빈 문자열"},
                    "end_time": {"type": "string", "description": "HH:MM (24시간). 모르면 빈 문자열"},
                    "location": {"type": "string", "description": "장소. 모르면 빈 문자열"},
                    "people": {"type": "array", "items": {"type": "string"}},
                    "notes": {"type": "string", "description": "준비물 등 참고 사항. 없으면 빈 문자열"},
                },
                "required": ["title", "date", "start_time", "end_time", "location", "people", "notes"],
                "additionalProperties": False,
            },
        },
        "comment": {
            "type": "string",
            "description": "사용자에게 보여 줄 한 줄 설명. 약속이 없거나 날짜가 애매하면 그 이유.",
        },
    },
    "required": ["events", "comment"],
    "additionalProperties": False,
}

SYSTEM_PROMPT = """당신은 문자·통화 내용에서 약속을 찾아 달력 일정으로 정리하는 도우미입니다.

- 실제로 잡힌 약속만 일정으로 만드세요. "언제 한번 보자"처럼 날짜가 정해지지 않은 말은 빼고, comment에 그 이유를 적으세요.
- 약속이 바뀌거나 취소된 경우에는 최종적으로 정해진 내용만 남기세요.
- "내일", "다음 주 화요일", "모레 저녁" 같은 표현은 아래에 주어진 오늘 날짜를 기준으로 실제 날짜(YYYY-MM-DD)로 바꾸세요.
- "토요일"처럼 요일만 말하면 오늘 이후 가장 가까운 그 요일입니다. 예: 오늘이 금요일이면 "토요일"은 내일입니다.
- 약속마다 따로 날짜를 계산하세요. 한 약속의 날짜 해석이 다른 약속에 영향을 주면 안 됩니다.
- "이번 주 목요일"처럼 이미 지난 날짜로 보이면 가장 가까운 미래의 그 요일로 정하고, comment에 날짜를 한 번 확인해 달라고 적으세요.
- 시간은 24시간 HH:MM으로 쓰세요. "저녁 7시"는 19:00입니다. 시간이 없으면 start_time과 end_time을 빈 문자열로 두세요.
- 끝나는 시간이 나오지 않았으면 end_time은 빈 문자열로 두세요.
- people에는 대화 상대 등 함께하는 사람 이름을 넣으세요. 사용자 본인은 넣지 마세요.
- 제목(title)은 "누구와 무엇" 형태로 짧게 쓰세요. 예: "민수와 저녁 식사".
- comment는 한국어 한 문장으로 쓰세요. 아직 등록 전이므로 "추가했습니다"가 아니라 "찾았어요"처럼 쓰세요."""


class MissingKeyError(Exception):
    pass


def extract_events(text: str) -> dict:
    if not has_api_key():
        raise MissingKeyError()
    today = date.today()
    user_message = (
        f"오늘은 {today.isoformat()} ({WEEKDAYS[today.weekday()]}요일)입니다.\n\n"
        f"다음 대화에서 약속을 찾아 주세요.\n\n<대화>\n{text}\n</대화>"
    )
    client = genai.Client()  # .env의 GEMINI_API_KEY를 자동으로 읽는다
    response = client.models.generate_content(
        model=os.environ.get("GEMINI_MODEL") or DEFAULT_MODEL,
        contents=user_message,
        config=types.GenerateContentConfig(
            system_instruction=SYSTEM_PROMPT,
            response_mime_type="application/json",
            response_json_schema=EVENT_SCHEMA,
        ),
    )
    if not response.text:
        return {"events": [], "comment": "Gemini가 답을 주지 않았어요. 잠시 뒤 다시 시도해 주세요."}
    try:
        result = json.loads(response.text)
    except json.JSONDecodeError:
        return {"events": [], "comment": "답이 중간에 끊겼어요. 대화를 나눠서 넣어 주세요."}
    result.setdefault("events", [])
    result.setdefault("comment", "")
    for event in result["events"]:
        event["id"] = uuid.uuid4().hex
    return result


# ---------------------------------------------------------------- 일정 저장

def load_events() -> list:
    if not EVENTS_FILE.exists():
        return []
    return json.loads(EVENTS_FILE.read_text(encoding="utf-8"))


def save_events(events: list):
    events.sort(key=lambda e: (e["date"], e.get("start_time") or ""))
    EVENTS_FILE.write_text(json.dumps(events, ensure_ascii=False, indent=2), encoding="utf-8")
    ICS_FILE.write_bytes(build_ics(events).encode("utf-8"))
    SCHEDULE_FILE.write_text(build_schedule_md(events), encoding="utf-8")


def clean_event(raw: dict) -> dict:
    """화면에서 받은 일정을 검사하고 필요한 칸만 남긴다."""
    datetime.strptime(raw["date"], "%Y-%m-%d")  # 형식이 틀리면 ValueError
    for key in ("start_time", "end_time"):
        if raw.get(key):
            datetime.strptime(raw[key], "%H:%M")
    title = (raw.get("title") or "").strip()
    if not title:
        raise ValueError("제목이 비어 있어요.")
    people = raw.get("people") or []
    if isinstance(people, str):
        people = [p.strip() for p in people.split(",") if p.strip()]
    return {
        "id": raw.get("id") or uuid.uuid4().hex,
        "title": title,
        "date": raw["date"],
        "start_time": raw.get("start_time") or "",
        "end_time": raw.get("end_time") or "",
        "location": (raw.get("location") or "").strip(),
        "people": people,
        "notes": (raw.get("notes") or "").strip(),
        "created_at": raw.get("created_at") or datetime.now().isoformat(timespec="seconds"),
    }


# ---------------------------------------------------------------- calendar.ics 만들기

def ics_escape(value: str) -> str:
    return (
        value.replace("\\", "\\\\").replace(";", "\\;").replace(",", "\\,").replace("\n", "\\n")
    )


def ics_fold(line: str) -> str:
    """한 줄이 75바이트를 넘으면 표준대로 줄을 나눈다 (한글이 깨지지 않게 글자 단위로)."""
    parts, current = [], ""
    for ch in line:
        limit = 75 if not parts else 74
        if len((current + ch).encode("utf-8")) > limit:
            parts.append(current)
            current = ch
        else:
            current += ch
    parts.append(current)
    return "\r\n ".join(parts)


def event_times(event: dict):
    """(시작, 끝)을 돌려준다. 시간이 없으면 하루 종일 일정이라 date 객체를 돌려준다."""
    day = datetime.strptime(event["date"], "%Y-%m-%d")
    if not event.get("start_time"):
        return day.date(), (day + timedelta(days=1)).date()
    start = datetime.strptime(f"{event['date']} {event['start_time']}", "%Y-%m-%d %H:%M")
    if event.get("end_time"):
        end = datetime.strptime(f"{event['date']} {event['end_time']}", "%Y-%m-%d %H:%M")
        if end <= start:  # 자정을 넘기는 약속
            end += timedelta(days=1)
    else:
        end = start + timedelta(hours=1)
    return start, end


def build_ics(events: list) -> str:
    stamp = datetime.now().strftime("%Y%m%dT%H%M%S")
    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//CJ_Academy_myAgent//Schedule Agent//KO",
        "CALSCALE:GREGORIAN",
        "X-WR-CALNAME:내 약속",
        "X-WR-TIMEZONE:Asia/Seoul",
        # 한국 표준시(KST, UTC+9, 서머타임 없음) 정의 - Outlook 등이 시간을 정확히 읽게 한다
        "BEGIN:VTIMEZONE",
        "TZID:Asia/Seoul",
        "BEGIN:STANDARD",
        "DTSTART:19700101T000000",
        "TZOFFSETFROM:+0900",
        "TZOFFSETTO:+0900",
        "TZNAME:KST",
        "END:STANDARD",
        "END:VTIMEZONE",
    ]
    for event in events:
        start, end = event_times(event)
        lines += ["BEGIN:VEVENT", f"UID:{event['id']}@schedule-agent", f"DTSTAMP:{stamp}"]
        if isinstance(start, datetime):
            lines += [
                f"DTSTART;TZID=Asia/Seoul:{start.strftime('%Y%m%dT%H%M%S')}",
                f"DTEND;TZID=Asia/Seoul:{end.strftime('%Y%m%dT%H%M%S')}",
            ]
        else:
            lines += [
                f"DTSTART;VALUE=DATE:{start.strftime('%Y%m%d')}",
                f"DTEND;VALUE=DATE:{end.strftime('%Y%m%d')}",
            ]
        lines.append(f"SUMMARY:{ics_escape(event['title'])}")
        if event.get("location"):
            lines.append(f"LOCATION:{ics_escape(event['location'])}")
        description = []
        if event.get("people"):
            description.append("함께: " + ", ".join(event["people"]))
        if event.get("notes"):
            description.append(event["notes"])
        if description:
            lines.append(f"DESCRIPTION:{ics_escape(chr(10).join(description))}")
        lines.append("END:VEVENT")
    lines.append("END:VCALENDAR")
    return "\r\n".join(ics_fold(line) for line in lines) + "\r\n"


# ---------------------------------------------------------------- schedule.md 만들기

def build_schedule_md(events: list) -> str:
    out = [
        "# 내 일정",
        "",
        f"> 일정 자동 등록 에이전트가 만든 파일이에요. 마지막 갱신: {datetime.now().strftime('%Y-%m-%d %H:%M')}",
        "",
    ]
    if not events:
        out.append("아직 등록된 일정이 없어요.")
        return "\n".join(out) + "\n"

    current_month = current_day = None
    for index, event in enumerate(events):
        day = datetime.strptime(event["date"], "%Y-%m-%d")
        month = day.strftime("%Y년 %m월")
        if month != current_month:
            out += [f"## {month}", ""]
            current_month = month
        if event["date"] != current_day:
            out += [f"### {day.month}월 {day.day}일 ({WEEKDAYS[day.weekday()]})", ""]
            current_day = event["date"]

        if event.get("start_time"):
            time_text = event["start_time"] + (f"~{event['end_time']}" if event.get("end_time") else "")
        else:
            time_text = "하루 종일"
        line = f"- **{time_text}** {event['title']}"
        details = []
        if event.get("location"):
            details.append(f"📍 {event['location']}")
        if event.get("people"):
            details.append("👥 " + ", ".join(event["people"]))
        if details:
            line += " — " + " · ".join(details)
        out.append(line)
        if event.get("notes"):
            out.append(f"  - {event['notes']}")
        # 날짜가 바뀌기 전에 빈 줄
        if index + 1 == len(events) or events[index + 1]["date"] != event["date"]:
            out.append("")
    return "\n".join(out)


# ---------------------------------------------------------------- 웹 서버

class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(STATIC_DIR), **kwargs)

    def log_message(self, fmt, *args):
        print(f"[{self.log_date_time_string()}] {fmt % args}")

    def send_json(self, data, status=200):
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        length = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(length) or b"{}")

    def do_GET(self):
        if self.path == "/api/events":
            return self.send_json({"events": load_events()})
        if self.path == "/calendar.ics":
            if not ICS_FILE.exists():
                save_events(load_events())
            body = ICS_FILE.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "text/calendar; charset=utf-8")
            self.send_header("Content-Disposition", 'attachment; filename="calendar.ics"')
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        return super().do_GET()

    def do_POST(self):
        try:
            data = self.read_json()
            if self.path == "/api/extract":
                text = (data.get("text") or "").strip()
                if not text:
                    return self.send_json({"error": "대화 내용을 붙여 넣어 주세요."}, 400)
                return self.send_json(extract_events(text))
            if self.path == "/api/events":
                new_events = [clean_event(e) for e in data.get("events", [])]
                events = load_events()
                known = {e["id"] for e in events}
                events += [e for e in new_events if e["id"] not in known]
                save_events(events)
                return self.send_json({"events": events, "added": len(new_events)})
            return self.send_json({"error": "없는 주소예요."}, 404)
        except MissingKeyError:
            return self.send_json(
                {"error": "Gemini API 키가 없어요. 이 폴더의 .env 파일에 GEMINI_API_KEY를 적고 서버를 다시 켜 주세요."}, 500
            )
        except genai_errors.ClientError as e:
            if e.code in (400, 401, 403) and "API key" in str(e):
                return self.send_json({"error": "Gemini API 키가 틀렸어요. .env 파일을 확인해 주세요."}, 500)
            if e.code == 429:
                return self.send_json({"error": "무료 사용 한도를 넘었어요. 잠시 뒤(하루 한도는 내일) 다시 시도해 주세요."}, 429)
            return self.send_json({"error": f"Gemini API 오류 ({e.code}): {e.message}"}, 502)
        except genai_errors.ServerError as e:
            return self.send_json({"error": f"Gemini 서버가 잠시 응답하지 않아요 ({e.code}). 잠시 뒤 다시 시도해 주세요."}, 502)
        except (ValueError, KeyError) as e:
            return self.send_json({"error": f"입력 형식이 맞지 않아요: {e}"}, 400)
        except Exception as e:  # 예상 못 한 오류도 화면에 알려 준다
            print(f"[오류] {type(e).__name__}: {e}")
            return self.send_json({"error": f"서버 오류가 났어요: {type(e).__name__}"}, 500)

    def do_DELETE(self):
        if self.path.startswith("/api/events/"):
            event_id = self.path.rsplit("/", 1)[-1]
            events = [e for e in load_events() if e["id"] != event_id]
            save_events(events)
            return self.send_json({"events": events})
        return self.send_json({"error": "없는 주소예요."}, 404)


def main():
    # 한글 Windows 콘솔(cp949)에서도 메시지 출력 때문에 꺼지지 않게 한다.
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(errors="replace")
    load_env_file()
    if not has_api_key():
        print("[주의] Gemini API 키가 없어요. 이 폴더의 .env 파일에 GEMINI_API_KEY=... 를 적어 주세요.")
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print(f"일정 자동 등록 에이전트가 켜졌어요 → http://{HOST}:{PORT}  (끄려면 Ctrl+C)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n서버를 껐어요.")


if __name__ == "__main__":
    main()
