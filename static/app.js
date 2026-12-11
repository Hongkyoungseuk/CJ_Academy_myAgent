// 일정 자동 등록 - 화면 동작

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];
const $ = (id) => document.getElementById(id);

let savedEvents = [];
let viewMonth = new Date(); // 달력에 보여 줄 달
viewMonth.setDate(1);

// ------------------------------------------------------------ 서버 호출

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "알 수 없는 오류가 났어요.");
  return data;
}

function setStatus(text, isError = false) {
  $("status").textContent = text;
  $("status").classList.toggle("error", isError);
}

// ------------------------------------------------------------ 1. 약속 찾기

$("extractBtn").addEventListener("click", async () => {
  const text = $("input").value.trim();
  if (!text) return setStatus("대화 내용을 붙여 넣어 주세요.", true);

  $("extractBtn").disabled = true;
  setStatus("Gemini가 약속을 찾는 중이에요…");
  try {
    const result = await api("/api/extract", {
      method: "POST",
      body: JSON.stringify({ text }),
    });
    showCandidates(result);
    setStatus(result.events.length ? `${result.events.length}개의 약속을 찾았어요.` : "약속을 찾지 못했어요.");
  } catch (err) {
    setStatus(err.message, true);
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
    node.querySelector(".f-title").value = ev.title;
    node.querySelector(".f-date").value = ev.date;
    node.querySelector(".f-start").value = ev.start_time;
    node.querySelector(".f-end").value = ev.end_time;
    node.querySelector(".f-location").value = ev.location;
    node.querySelector(".f-people").value = (ev.people || []).join(", ");
    node.querySelector(".f-notes").value = ev.notes;
    box.appendChild(node);
  }
  $("saveBtn").hidden = result.events.length === 0;
}

// ------------------------------------------------------------ 2. 등록

$("saveBtn").addEventListener("click", async () => {
  const picked = [...document.querySelectorAll(".candidate")]
    .filter((node) => node.querySelector(".pick").checked)
    .map((node) => ({
      id: node.dataset.id,
      title: node.querySelector(".f-title").value,
      date: node.querySelector(".f-date").value,
      start_time: node.querySelector(".f-start").value,
      end_time: node.querySelector(".f-end").value,
      location: node.querySelector(".f-location").value,
      people: node.querySelector(".f-people").value,
      notes: node.querySelector(".f-notes").value,
    }));
  if (!picked.length) return setStatus("등록할 일정을 하나 이상 골라 주세요.", true);

  try {
    const data = await api("/api/events", {
      method: "POST",
      body: JSON.stringify({ events: picked }),
    });
    savedEvents = data.events;
    $("resultArea").hidden = true;
    $("input").value = "";
    setStatus(`${picked.length}개 일정을 등록했어요. calendar.ics와 schedule.md도 갱신했어요.`);
    const first = new Date(picked[0].date + "T00:00");
    viewMonth = new Date(first.getFullYear(), first.getMonth(), 1);
    render();
  } catch (err) {
    setStatus(err.message, true);
  }
});

// ------------------------------------------------------------ 달력과 목록

function timeText(ev) {
  if (!ev.start_time) return "하루 종일";
  return ev.end_time ? `${ev.start_time}~${ev.end_time}` : ev.start_time;
}

function dateText(dateStr) {
  const d = new Date(dateStr + "T00:00");
  return `${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEKDAYS[d.getDay()]})`;
}

function pad(n) {
  return String(n).padStart(2, "0");
}

function toKey(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// API 없이 "Google 캘린더에 추가" 화면을 여는 링크
function googleLink(ev) {
  const compact = (s) => s.replaceAll("-", "").replaceAll(":", "");
  let dates;
  if (ev.start_time) {
    const start = new Date(`${ev.date}T${ev.start_time}`);
    let end = ev.end_time ? new Date(`${ev.date}T${ev.end_time}`) : new Date(start.getTime() + 3600e3);
    if (end <= start) end = new Date(end.getTime() + 86400e3);
    const fmt = (d) => `${toKey(d).replaceAll("-", "")}T${pad(d.getHours())}${pad(d.getMinutes())}00`;
    dates = `${fmt(start)}/${fmt(end)}`;
  } else {
    const next = new Date(ev.date + "T00:00");
    next.setDate(next.getDate() + 1);
    dates = `${compact(ev.date)}/${compact(toKey(next))}`;
  }
  const details = [ev.people?.length ? "함께: " + ev.people.join(", ") : "", ev.notes]
    .filter(Boolean)
    .join("\n");
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: ev.title,
    dates,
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
      const data = await api(`/api/events/${ev.id}`, { method: "DELETE" });
      savedEvents = data.events;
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

// 처음 열 때 저장된 일정 불러오기
api("/api/events")
  .then((data) => {
    savedEvents = data.events;
    render();
  })
  .catch((err) => {
    setStatus("서버에 연결하지 못했어요. server.py를 실행했는지 확인해 주세요.", true);
    render();
  });
