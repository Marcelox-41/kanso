// Pequeñas utilidades compartidas. Sin dependencias.

export function uid(prefix = "id") {
  const rand =
    typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 10)
      : Math.random().toString(36).slice(2, 12);
  return `${prefix}_${rand}`;
}

export function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, (char) => {
    switch (char) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      case "'":
        return "&#39;";
      default:
        return char;
    }
  });
}

export function escapeAttr(value = "") {
  return escapeHtml(value).replace(/\n/g, " ");
}

export function cls(...parts) {
  return parts.filter(Boolean).join(" ");
}

export function debounce(fn, wait = 200) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

export function safeColor(value, fallback = "#6d5efc") {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)
    ? value
    : fallback;
}

export function initials(name = "") {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function todayISO() {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

export function dateOffset(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

export function parseDateOnly(value) {
  if (!value) return null;
  const d = new Date(`${value}T12:00:00`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function intlLocale(locale = "es") {
  return String(locale).toLowerCase().startsWith("en") ? "en-US" : "es-ES";
}

function isEnglish(locale = "es") {
  return String(locale).toLowerCase().startsWith("en");
}

export function formatDue(value, locale = "es") {
  const d = parseDateOnly(value);
  if (!d) return "";
  const now = new Date();
  const sameYear = d.getFullYear() === now.getFullYear();
  return new Intl.DateTimeFormat(intlLocale(locale), {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  })
    .format(d)
    .replace(".", "");
}

export function dueLabel(value, locale = "es") {
  const d = parseDateOnly(value);
  if (!d) return "";
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const target = new Date(d);
  target.setHours(0, 0, 0, 0);
  const days = Math.round((target - today) / 86400000);
  const english = isEnglish(locale);
  if (days === 0) return english ? "Today" : "Hoy";
  if (days === 1) return english ? "Tomorrow" : "Mañana";
  if (days === -1) return english ? "Yesterday" : "Ayer";
  if (days > 1 && days <= 7) {
    return english ? `In ${days} days` : `En ${days} días`;
  }
  if (days < -1) {
    return english ? `${Math.abs(days)} days ago` : `Hace ${Math.abs(days)} días`;
  }
  return formatDue(value, locale);
}

export function isOverdue(value) {
  const d = parseDateOnly(value);
  if (!d) return false;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  d.setHours(0, 0, 0, 0);
  return d < today;
}

export function progressOf(card) {
  const tasks = Array.isArray(card.tasks) ? card.tasks : [];
  if (tasks.length > 0) {
    const done = tasks.filter((task) => task.done).length;
    return Math.round((done / tasks.length) * 100);
  }
  const value = Number(card.progress);
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function clone(value) {
  if (typeof structuredClone === "function") {
    try {
      return structuredClone(value);
    } catch {
      /* fall through */
    }
  }
  return JSON.parse(JSON.stringify(value));
}

export function downloadText(filename, text, type = "application/json") {
  const blob = new Blob([text], { type: `${type};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function readFileText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error || new Error("No se pudo leer el archivo"));
    reader.readAsText(file, "utf-8");
  });
}

export function timeAgo(iso, locale = "es") {
  if (!iso) return "";
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return "";
  const diff = Math.max(0, Date.now() - then);
  const minutes = Math.floor(diff / 60000);
  const english = isEnglish(locale);
  if (minutes < 1) return english ? "now" : "ahora";
  if (minutes < 60) return english ? `${minutes} min ago` : `hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return english ? `${hours} h ago` : `hace ${hours} h`;
  const days = Math.floor(hours / 24);
  if (days < 30) return english ? `${days} d ago` : `hace ${days} d`;
  return new Intl.DateTimeFormat(intlLocale(locale), {
    day: "numeric",
    month: "short",
  }).format(new Date(iso));
}

export function boardStats(board) {
  const cards = board.columns.flatMap((column) => column.cards);
  return {
    cards: cards.length,
    members: new Set(cards.flatMap((card) => card.assignees || [])).size,
    columns: board.columns.length,
    done: cards.filter((card) => progressOf(card) === 100).length,
  };
}
