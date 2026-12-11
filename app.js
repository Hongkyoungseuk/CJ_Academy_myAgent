// 일정 자동 등록 - 브라우저만으로 동작하는 버전
// - Gemini API를 브라우저에서 직접 부른다 (키는 이 브라우저에만 저장)
// - 일정은 브라우저 저장소(localStorage)에 보관한다
// - calendar.ics / schedule.md 는 내려받거나, 고른 폴더에 자동 저장한다 (Chrome·Edge)

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];
const STORE = {
  events: "scheduleAgent.events",
  apiKey: "scheduleAgent.apiKey",
  model: "scheduleAgent.model",
};
const DEFAULT_MODEL = "gemini-3.5-flash-lite";
const $ = (id) => document.getElementById(id);

let savedEvents = loadEvents();
let viewMonth = new Date();
viewMonth.setDate(1);

// ============================================================ 공통 도우미

function pad(n) {
  return String(n).padStart(2, "0");
}

function toKey(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function newId() {
  if (window.crypto?.randomUUID) return crypto.randomUUID().replaceAll("-", "");
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

function setStatus(text, isError = false) {
  $("status").textContent = text;
  $("status").classList.toggle("error", isError);
}

function timeText(ev) {
  if (!ev.start_time) return "하루 종일";
  return ev.end_time ? `${ev.start_time}~${ev.end_time}` : ev.start_time;
}

function dateText(dateStr) {
  const d = new Date(dateStr + "T00:00");
  return `${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEKDAYS[d.getDay()]})`;
}

// ============================================================ 설정 (API 키, 모델)

function getApiKey() {
  return localStorage.getItem(STORE.apiKey) || "";
}

function getModel() {
  return localStorage.getItem(STORE.model) || DEFAULT_MODEL;
}

function refreshSettings() {
  const hasKey = Boolean(getApiKey());
  $("keyState").textContent = hasKey ? "키가 이 브라우저에 저장돼 있어요." : "아직 키가 없어요.";
  $("keyState").classList.toggle("error", !hasKey);
  $("modelInput").value = getModel();
  $("deleteKeyBtn").disabled = !hasKey;
  if (!hasKey) $("settings").open = true;
}

$("saveKeyBtn").addEventListener("click", () => {
  const key = $("keyInput").value.trim();
  const model = $("modelInput").value.trim() || DEFAULT_MODEL;
  if (key) localStorage.setItem(STORE.apiKey, key);
  localStorage.setItem(STORE.model, model);
  $("keyInput").value = "";
  refreshSettings();
  setStatus(key ? "키를 저장했어요. 이제 대화를 붙여 넣어 보세요." : "모델 설정을 저장했어요.");
});

$("deleteKeyBtn").addEventListener("click", () => {
  if (!confirm("이 브라우저에 저장된 Gemini API 키를 지울까요?")) return;
  localStorage.removeItem(STORE.apiKey);
  refreshSettings();
  setStatus("키를 지웠어요.");
});

// ============================================================ Gemini로 약속 찾기

const EVENT_SCHEMA = {
  type: "object",
  properties: {
    events: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { type: "string", description: "짧은 약속 제목. 예: 민수와 저녁" },
          date: { type: "string", description: "YYYY-MM-DD" },
          start_time: { type: "string", description: "HH:MM (24시간). 모르면 빈 문자열" },
          end_time: { type: "string", description: "HH:MM (24시간). 모르면 빈 문자열" },
          location: { type: "string", description: "장소. 모르면 빈 문자열" },
          people: { type: "array", items: { type: "string" } },
          notes: { type: "string", description: "준비물 등 참고 사항. 없으면 빈 문자열" },
        },
        required: ["title", "date", "start_time", "end_time", "location", "people", "notes"],
        additionalProperties: false,
      },
    },
    comment: {
      type: "string",
      description: "사용자에게 보여 줄 한 줄 설명. 약속이 없거나 날짜가 애매하면 그 이유.",
    },
  },
  required: ["events", "comment"],
  additionalProperties: false,
};

const SYSTEM_PROMPT = `당신은 문자·통화 내용에서 약속을 찾아 달력 일정으로 정리하는 도우미입니다.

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
- comment는 한국어 한 문장으로 쓰세요. 아직 등록 전이므로 "추가했습니다"가 아니라 "찾았어요"처럼 쓰세요.`;

async function extractEvents(text) {
  const apiKey = getApiKey();
  if (!apiKey) throw new Error("먼저 위의 '설정'에서 Gemini API 키를 넣어 주세요.");

  const today = new Date();
  const userMessage =
    `오늘은 ${toKey(today)} (${WEEKDAYS[today.getDay()]}요일)입니다.\n\n` +
    `다음 대화에서 약속을 찾아 주세요.\n\n<대화>\n${text}\n</대화>`;

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(getModel())}:generateContent`;
  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents: [{ role: "user", parts: [{ text: userMessage }] }],
        generationConfig: { responseMimeType: "application/json", responseJsonSchema: EVENT_SCHEMA },
      }),
    });
  } catch {
    throw new Error("Gemini에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.");
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = data.error?.message || "";
    if (res.status === 429) throw new Error("무료 사용 한도를 넘었어요. 잠시 뒤(하루 한도는 내일) 다시 시도해 주세요.");
    if (/API key/i.test(message) || res.status === 401 || res.status === 403)
      throw new Error("Gemini API 키가 틀렸어요. '설정'에서 키를 다시 넣어 주세요.");
    if (res.status === 404) throw new Error(`'${getModel()}' 모델을 찾을 수 없어요. '설정'에서 모델 이름을 확인해 주세요.`);
    if (res.status >= 500) throw new Error(`Gemini 서버가 잠시 응답하지 않아요 (${res.status}). 잠시 뒤 다시 시도해 주세요.`);
    throw new Error(`Gemini API 오류 (${res.status}): ${message}`);
  }

  const candidate = data.candidates?.[0];
  const answer = (candidate?.content?.parts || [])
    .filter((p) => !p.thought && p.text)
    .map((p) => p.text)
    .join("");
  if (!answer) {
    if (data.promptFeedback?.blockReason || candidate?.finishReason === "SAFETY")
      return { events: [], comment: "이 대화는 처리할 수 없다는 응답을 받았어요." };
    return { events: [], comment: "Gemini가 답을 주지 않았어요. 잠시 뒤 다시 시도해 주세요." };
  }

  let result;
  try {
    result = JSON.parse(answer);
  } catch {
    return { events: [], comment: "답이 중간에 끊겼어요. 대화를 나눠서 넣어 주세요." };
  }
  result.events = (result.events || []).map((ev) => ({ ...ev, id: newId() }));
  result.comment = result.comment || "";
  return result;
}

// ============================================================ 일정 보관 (브라우저 저장소)

function loadEvents() {
  try {
    return JSON.parse(localStorage.getItem(STORE.events) || "[]");
  } catch {
    return [];
  }
}

function cleanEvent(raw) {
  const title = (raw.title || "").trim();
  if (!title) throw new Error("제목이 비어 있는 일정이 있어요.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw.date || "") || isNaN(new Date(raw.date + "T00:00")))
    throw new Error(`"${title}"의 날짜를 확인해 주세요.`);
  for (const key of ["start_time", "end_time"]) {
    if (raw[key] && !/^([01]\d|2[0-3]):[0-5]\d$/.test(raw[key])) throw new Error(`"${title}"의 시간을 확인해 주세요.`);
  }
  let people = raw.people || [];
  if (typeof people === "string") people = people.split(",").map((p) => p.trim()).filter(Boolean);
  return {
    id: raw.id || newId(),
    title,
    date: raw.date,
    start_time: raw.start_time || "",
    end_time: raw.end_time || "",
    location: (raw.location || "").trim(),
    people,
    notes: (raw.notes || "").trim(),
    created_at: raw.created_at || new Date().toISOString(),
  };
}

async function saveEvents(events) {
  events.sort((a, b) => (a.date + (a.start_time || "")).localeCompare(b.date + (b.start_time || "")));
  savedEvents = events;
  localStorage.setItem(STORE.events, JSON.stringify(events));
  await writeToFolder(); // 폴더 자동 저장을 켜 둔 경우에만 동작
}

// ============================================================ calendar.ics 만들기

function icsEscape(value) {
  return value.replaceAll("\\", "\\\\").replaceAll(";", "\\;").replaceAll(",", "\\,").replaceAll("\n", "\\n");
}

// 한 줄이 75바이트를 넘으면 표준대로 줄을 나눈다 (한글이 깨지지 않게 글자 단위로)
function icsFold(line) {
  const enc = new TextEncoder();
  const parts = [];
  let current = "";
  for (const ch of line) {
    const limit = parts.length ? 74 : 75;
    if (enc.encode(current + ch).length > limit) {
      parts.push(current);
      current = ch;
    } else {
      current += ch;
    }
  }
  parts.push(current);
  return parts.join("\r\n ");
}

function icsStamp(d) {
  return `${toKey(d).replaceAll("-", "")}T${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

// 시작·끝 시각. 시간이 없으면 하루 종일 일정이라 allDay=true
function eventTimes(ev) {
  if (!ev.start_time) {
    const start = new Date(ev.date + "T00:00");
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    return { allDay: true, start, end };
  }
  const start = new Date(`${ev.date}T${ev.start_time}`);
  let end = ev.end_time ? new Date(`${ev.date}T${ev.end_time}`) : new Date(start.getTime() + 3600e3);
  if (end <= start) end = new Date(end.getTime() + 86400e3); // 자정을 넘기는 약속
  return { allDay: false, start, end };
}

function buildIcs(events) {
  const stamp = icsStamp(new Date());
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//CJ_Academy_myAgent//Schedule Agent//KO",
    "CALSCALE:GREGORIAN",
    "X-WR-CALNAME:내 약속",
    "X-WR-TIMEZONE:Asia/Seoul",
    // 한국 표준시(KST, UTC+9, 서머타임 없음) 정의 - Outlook 등이 시간을 정확히 읽게 한다
    "BEGIN:VTIMEZONE",
    "TZID:Asia/Seoul",
    "BEGIN:STANDARD",
    "DTSTART:19700101T000000",
    "TZOFFSETFROM:+0900",
    "TZOFFSETTO:+0900",
    "TZNAME:KST",
    "END:STANDARD",
    "END:VTIMEZONE",
  ];
  for (const ev of events) {
    const { allDay, start, end } = eventTimes(ev);
    lines.push("BEGIN:VEVENT", `UID:${ev.id}@schedule-agent`, `DTSTAMP:${stamp}`);
    if (allDay) {
      lines.push(
        `DTSTART;VALUE=DATE:${toKey(start).replaceAll("-", "")}`,
        `DTEND;VALUE=DATE:${toKey(end).replaceAll("-", "")}`,
      );
    } else {
      lines.push(`DTSTART;TZID=Asia/Seoul:${icsStamp(start)}`, `DTEND;TZID=Asia/Seoul:${icsStamp(end)}`);
    }
    lines.push(`SUMMARY:${icsEscape(ev.title)}`);
    if (ev.location) lines.push(`LOCATION:${icsEscape(ev.location)}`);
    const description = [];
    if (ev.people?.length) description.push("함께: " + ev.people.join(", "));
    if (ev.notes) description.push(ev.notes);
    if (description.length) lines.push(`DESCRIPTION:${icsEscape(description.join("\n"))}`);
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(icsFold).join("\r\n") + "\r\n";
}

// ============================================================ schedule.md 만들기

function buildScheduleMd(events) {
  const now = new Date();
  const out = [
    "# 내 일정",
    "",
    `> 일정 자동 등록 에이전트가 만든 파일이에요. 마지막 갱신: ${toKey(now)} ${pad(now.getHours())}:${pad(now.getMinutes())}`,
    "",
  ];
  if (!events.length) {
    out.push("아직 등록된 일정이 없어요.");
    return out.join("\n") + "\n";
  }
  let currentMonth = null;
  let currentDay = null;
  events.forEach((ev, i) => {
    const d = new Date(ev.date + "T00:00");
    const month = `${d.getFullYear()}년 ${pad(d.getMonth() + 1)}월`;
    if (month !== currentMonth) {
      out.push(`## ${month}`, "");
      currentMonth = month;
    }
    if (ev.date !== currentDay) {
      out.push(`### ${dateText(ev.date)}`, "");
      currentDay = ev.date;
    }
    let line = `- **${timeText(ev)}** ${ev.title}`;
    const details = [];
    if (ev.location) details.push(`📍 ${ev.location}`);
    if (ev.people?.length) details.push("👥 " + ev.people.join(", "));
    if (details.length) line += " — " + details.join(" · ");
    out.push(line);
    if (ev.notes) out.push(`  - ${ev.notes}`);
    if (i + 1 === events.length || events[i + 1].date !== ev.date) out.push("");
  });
  return out.join("\n");
}

// ============================================================ 파일 내려받기 · 폴더 자동 저장

function download(filename, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$("downloadIcsBtn").addEventListener("click", () =>
  download("calendar.ics", buildIcs(savedEvents), "text/calendar;charset=utf-8"),
);
$("downloadMdBtn").addEventListener("click", () =>
  download("schedule.md", buildScheduleMd(savedEvents), "text/markdown;charset=utf-8"),
);

// 고른 폴더를 기억해 두는 작은 저장소 (IndexedDB) - Chrome·Edge만 지원
const canPickFolder = "showDirectoryPicker" in window;
let folderHandle = null;

function idb(mode, fn) {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open("scheduleAgent", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("kv");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const tx = open.result.transaction("kv", mode);
      const req = fn(tx.objectStore("kv"));
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = () => reject(tx.error);
    };
  });
}

async function writeToFolder() {
  if (!folderHandle) return;
  try {
    let permission = await folderHandle.queryPermission({ mode: "readwrite" });
    if (permission === "prompt") permission = await folderHandle.requestPermission({ mode: "readwrite" });
    if (permission !== "granted") return;
    for (const [name, content] of [
      ["calendar.ics", buildIcs(savedEvents)],
      ["schedule.md", buildScheduleMd(savedEvents)],
    ]) {
      const file = await folderHandle.getFileHandle(name, { create: true });
      const writable = await file.createWritable();
      await writable.write(content);
      await writable.close();
    }
  } catch (err) {
    setStatus(`폴더에 저장하지 못했어요: ${err.message}`, true);
  }
}

function refreshFolderState() {
  if (!canPickFolder) {
    $("folderBtn").hidden = true;
    $("folderState").textContent = "폴더 자동 저장은 Chrome·Edge에서만 쓸 수 있어요.";
    return;
  }
  $("folderState").textContent = folderHandle
    ? `등록할 때마다 '${folderHandle.name}' 폴더에 calendar.ics, schedule.md를 저장해요.`
    : "";
  $("folderBtn").textContent = folderHandle ? "저장 폴더 바꾸기" : "폴더에 자동 저장";
}

$("folderBtn").addEventListener("click", async () => {
  try {
    folderHandle = await window.showDirectoryPicker({ mode: "readwrite" });
    await idb("readwrite", (s) => s.put(folderHandle, "folder"));
    await writeToFolder();
    refreshFolderState();
    setStatus(`'${folderHandle.name}' 폴더에 calendar.ics, schedule.md를 저장했어요.`);
  } catch (err) {
    if (err.name !== "AbortError") setStatus(`폴더를 고르지 못했어요: ${err.message}`, true);
  }
});

// ============================================================ 백업 내보내기 · 가져오기

$("exportBtn").addEventListener("click", () =>
  download(`schedule-backup-${toKey(new Date())}.json`, JSON.stringify(savedEvents, null, 2), "application/json"),
);

$("importBtn").addEventListener("click", () => $("importFile").click());
$("importFile").addEventListener("change", async () => {
  const file = $("importFile").files[0];
  $("importFile").value = "";
  if (!file) return;
  try {
    const imported = JSON.parse(await file.text()).map(cleanEvent);
    const known = new Set(savedEvents.map((e) => e.id));
    const fresh = imported.filter((e) => !known.has(e.id));
    await saveEvents([...savedEvents, ...fresh]);
    render();
    setStatus(`백업에서 ${fresh.length}개 일정을 가져왔어요.`);
  } catch (err) {
    setStatus(`백업 파일을 읽지 못했어요: ${err.message}`, true);
  }
});

// ============================================================ 1. 약속 찾기

$("extractBtn").addEventListener("click", async () => {
  const text = $("input").value.trim();
  if (!text) return setStatus("대화 내용을 붙여 넣어 주세요.", true);

  $("extractBtn").disabled = true;
  setStatus("Gemini가 약속을 찾는 중이에요…");
  try {
    const result = await extractEvents(text);
    showCandidates(result);
    setStatus(result.events.length ? `${result.events.length}개의 약속을 찾았어요.` : "약속을 찾지 못했어요.");
  } catch (err) {
    setStatus(err.message, true);
    if (!getApiKey()) $("settings").open = true;
  } finally {
    $("extractBtn").disabled = false;
  }
});

function showCandidates(result) {
  $("resultArea").hidden = false;
  $("comment").textContent = result.comment || "";
  const box = $("candidates");
  box.innerHTML = "";
  for (const ev of result.events) {
    const node = $("candidateTpl").content.firstElementChild.cloneNode(true);
    node.dataset.id = ev.id;
    node.querySelector(".f-title").value = ev.title || "";
    node.querySelector(".f-date").value = ev.date || "";
    node.querySelector(".f-start").value = ev.start_time || "";
    node.querySelector(".f-end").value = ev.end_time || "";
    node.querySelector(".f-location").value = ev.location || "";
    node.querySelector(".f-people").value = (ev.people || []).join(", ");
    node.querySelector(".f-notes").value = ev.notes || "";
    box.appendChild(node);
  }
  $("saveBtn").hidden = result.events.length === 0;
}

// ============================================================ 2. 등록

$("saveBtn").addEventListener("click", async () => {
  try {
    const picked = [...document.querySelectorAll(".candidate")]
      .filter((node) => node.querySelector(".pick").checked)
      .map((node) =>
        cleanEvent({
          id: node.dataset.id,
          title: node.querySelector(".f-title").value,
          date: node.querySelector(".f-date").value,
          start_time: node.querySelector(".f-start").value,
          end_time: node.querySelector(".f-end").value,
          location: node.querySelector(".f-location").value,
          people: node.querySelector(".f-people").value,
          notes: node.querySelector(".f-notes").value,
        }),
      );
    if (!picked.length) return setStatus("등록할 일정을 하나 이상 골라 주세요.", true);

    const known = new Set(savedEvents.map((e) => e.id));
    await saveEvents([...savedEvents, ...picked.filter((e) => !known.has(e.id))]);
    $("resultArea").hidden = true;
    $("input").value = "";
    setStatus(
      `${picked.length}개 일정을 등록했어요.` +
        (folderHandle ? ` '${folderHandle.name}' 폴더의 파일도 갱신했어요.` : " 오른쪽에서 calendar.ics, schedule.md를 받을 수 있어요."),
    );
    const first = new Date(picked[0].date + "T00:00");
    viewMonth = new Date(first.getFullYear(), first.getMonth(), 1);
    render();
  } catch (err) {
    setStatus(err.message, true);
  }
});

// ============================================================ 달력과 목록

// API 없이 "Google 캘린더에 추가" 화면을 여는 링크
function googleLink(ev) {
  const { allDay, start, end } = eventTimes(ev);
  const fmt = allDay ? (d) => toKey(d).replaceAll("-", "") : icsStamp;
  const details = [ev.people?.length ? "함께: " + ev.people.join(", ") : "", ev.notes].filter(Boolean).join("\n");
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: ev.title,
    dates: `${fmt(start)}/${fmt(end)}`,
    ctz: "Asia/Seoul",
    location: ev.location || "",
    details,
  });
  return `https://calendar.google.com/calendar/render?${params}`;
}

function renderCalendar() {
  const year = viewMonth.getFullYear();
  const month = viewMonth.getMonth();
  $("monthTitle").textContent = `${year}년 ${month + 1}월`;

  const grid = $("calendar");
  grid.innerHTML = "";
  WEEKDAYS.forEach((w, i) => {
    const cell = document.createElement("div");
    cell.className = "dow" + (i === 0 ? " sun" : i === 6 ? " sat" : "");
    cell.textContent = w;
    grid.appendChild(cell);
  });

  const byDate = {};
  for (const ev of savedEvents) (byDate[ev.date] ||= []).push(ev);

  const start = new Date(year, month, 1 - new Date(year, month, 1).getDay());
  const todayKey = toKey(new Date());
  for (let i = 0; i < 42; i++) {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
    const key = toKey(d);
    const cell = document.createElement("div");
    cell.className = "day" + (d.getMonth() !== month ? " other" : "") + (key === todayKey ? " today" : "");
    const num = document.createElement("span");
    num.className = "num" + (d.getDay() === 0 ? " sun" : d.getDay() === 6 ? " sat" : "");
    num.textContent = d.getDate();
    cell.appendChild(num);
    for (const ev of byDate[key] || []) {
      const chip = document.createElement("span");
      chip.className = "chip";
      chip.textContent = (ev.start_time ? ev.start_time + " " : "") + ev.title;
      chip.title = `${timeText(ev)} ${ev.title}${ev.location ? " @ " + ev.location : ""}`;
      cell.appendChild(chip);
    }
    grid.appendChild(cell);
  }
}

function renderList() {
  const list = $("eventList");
  list.innerHTML = "";
  if (!savedEvents.length) {
    list.innerHTML = '<li class="empty">아직 등록된 일정이 없어요.</li>';
    return;
  }
  for (const ev of savedEvents) {
    const li = document.createElement("li");

    const when = document.createElement("div");
    when.className = "when";
    when.textContent = `${dateText(ev.date)} ${timeText(ev)}`;

    const what = document.createElement("div");
    what.className = "what";
    const title = document.createElement("div");
    title.textContent = ev.title;
    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = [ev.location && `📍 ${ev.location}`, ev.people?.length && `👥 ${ev.people.join(", ")}`, ev.notes]
      .filter(Boolean)
      .join(" · ");
    what.append(title, meta);

    const actions = document.createElement("div");
    actions.className = "actions";
    const g = document.createElement("a");
    g.className = "link";
    g.href = googleLink(ev);
    g.target = "_blank";
    g.rel = "noopener";
    g.textContent = "Google 캘린더에 추가";
    const del = document.createElement("button");
    del.textContent = "삭제";
    del.addEventListener("click", async () => {
      if (!confirm(`"${ev.title}" 일정을 삭제할까요?`)) return;
      await saveEvents(savedEvents.filter((e) => e.id !== ev.id));
      render();
    });
    actions.append(g, del);

    li.append(when, what, actions);
    list.appendChild(li);
  }
}

function render() {
  renderCalendar();
  renderList();
}

$("prevMonth").addEventListener("click", () => {
  viewMonth = new Date(viewMonth.getFullYear(), viewMonth.getMonth() - 1, 1);
  renderCalendar();
});
$("nextMonth").addEventListener("click", () => {
  viewMonth = new Date(viewMonth.getFullYear(), viewMonth.getMonth() + 1, 1);
  renderCalendar();
});

// ============================================================ 시작

refreshSettings();
render();
if (canPickFolder) {
  idb("readonly", (s) => s.get("folder"))
    .then((handle) => {
      folderHandle = handle || null;
      refreshFolderState();
    })
    .catch(() => refreshFolderState());
} else {
  refreshFolderState();
}
