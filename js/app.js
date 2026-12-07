import { clearAllData, listBackups, restoreBackup } from "./db.js";
import {
  getLanguage,
  getLocale,
  setLanguage,
  translateDom,
  translateText,
} from "./i18n.js";
import { icon, logoSvg } from "./icons.js";
import {
  ensureLocalAccount,
  getActiveAccountId,
  setActiveAccountId,
} from "./accounts.js";
import * as auth from "./auth.js";
import { supabaseConfigured } from "./config.js";
import { createStore } from "./store.js";
import { createSyncEngine } from "./sync.js";
import {
  boardStats,
  clone,
  downloadText,
  escapeAttr,
  escapeHtml,
  formatDue,
  initials,
  isOverdue,
  progressOf,
  readFileText,
  safeColor,
  timeAgo,
  todayISO,
} from "./utils.js";

const PRIORITY = {
  low: { label: "Baja" },
  medium: { label: "Media" },
  high: { label: "Alta" },
  urgent: { label: "Urgente" },
};

const EMOJIS = ["🚀", "🧭", "🌱", "💡", "🎯", "📦", "🛠️", "📊", "🎨", "🗂️"];
const BOARD_COLORS = [
  "#6d5efc",
  "#0ea5e9",
  "#ec4899",
  "#16a34a",
  "#f59e0b",
  "#8b5cf6",
];

const TAG_COLORS = [
  { color: "#16a34a", bg: "#dcfce7" },
  { color: "#db2777", bg: "#fce7f3" },
  { color: "#7c3aed", bg: "#ede9fe" },
  { color: "#2563eb", bg: "#dbeafe" },
  { color: "#b45309", bg: "#fef3c7" },
  { color: "#dc2626", bg: "#fee2e2" },
  { color: "#0284c7", bg: "#e0f2fe" },
  { color: "#059669", bg: "#d1fae5" },
  { color: "#0891b2", bg: "#cffafe" },
];

const initialAccountId = getActiveAccountId();
const store = createStore({ accountId: initialAccountId });
const syncEngine = createSyncEngine({ store });

const ui = {
  view: "board",
  query: "",
  tagFilter: null,
  assignee: null,
  showFilters: false,
  sidebarOpen: window.innerWidth > 1180,
  drawer: null,
  draft: null,
  draftDirty: false,
  addingTo: null,
  addingColumn: false,
  renamingBoard: false,
  renamingColumn: null,
  columnMenu: null,
  boardMenu: false,
  addMenu: false,
  commandOpen: false,
  commandQuery: "",
  commandIndex: 0,
  newBoard: false,
  newWorkspaceDraft: "",
  newBoardDraft: { name: "", emoji: "🚀", color: "#6d5efc" },
  members: false,
  memberDraft: { name: "", color: "#6d5efc" },
  memberEditId: null,
  memberEditDraft: { name: "", role: "Miembro", color: "#6d5efc" },
  tags: false,
  tagDraft: { label: "", color: TAG_COLORS[0].color, bg: TAG_COLORS[0].bg },
  tagEditId: null,
  tagEditDraft: { label: "", color: TAG_COLORS[0].color, bg: TAG_COLORS[0].bg },
  settings: false,
  backups: [],
  help: false,
  confirm: null,
  toastTimer: null,
  toastId: 0,
  draggedCardId: null,
  dragFromColumn: null,
  dropIndex: 0,
  justDragged: false,
  focusSelector: null,
};

let saveStatus = "saved";
const authState = {
  session: null,
  profile: null,
  workspaces: [],
  loading: false,
  error: "",
};

const authUi = {
  open: false,
  mode: "login",
  busy: false,
  error: "",
  message: "",
  draft: { email: "", password: "", displayName: "" },
};

/* ------------------------------------------------------------------ */
/* Arranque                                                            */
/* ------------------------------------------------------------------ */

async function boot() {
  const params = new URLSearchParams(window.location.search);

  let session = null;
  try {
    session = await auth.restoreSession();
  } catch (error) {
    console.warn("Kanso: no se pudo recuperar la sesión de Supabase.", error);
  }

  if (session?.user?.id) {
    const account = ensureLocalAccount(
      session.user.id,
      session.user.email || "Cuenta Kanso",
    );
    if (!account || !setActiveAccountId(session.user.id)) {
      throw new Error(
        "No se pudo preparar el espacio local de esta cuenta. Revisa el almacenamiento del navegador.",
      );
    }
    authState.session = session;
    if (initialAccountId !== session.user.id) {
      window.location.reload();
      return;
    }
  } else if (initialAccountId !== "anonymous") {
    if (!setActiveAccountId("anonymous")) {
      throw new Error("No se pudo volver a la cuenta local anónima.");
    }
    window.location.reload();
    return;
  }

  await store.init();
  await syncEngine.init();
  syncEngine.subscribe(() => {
    if (ui.settings) render();
  });
  store.subscribe(() => {
    void syncEngine.flush();
  });

  if (authState.session) void loadCloudContext();

  setLanguage(store.getViewState().language);
  const languageParam = params.get("lang");
  if (languageParam === "en" || languageParam === "es") {
    setLanguage(languageParam);
    store.setLanguage(languageParam);
  }

  const themeParam = params.get("theme");
  if (themeParam === "dark" || themeParam === "light") {
    store.setTheme(themeParam);
  }
  document.documentElement.dataset.theme = store.getViewState().theme;
  if (window.innerWidth <= 1180) ui.sidebarOpen = false;

  store.subscribe(() => render());
  store.onStatus((status) => {
    const previous = saveStatus;
    saveStatus = status;
    updateSaveIndicator();
    if (status === "error" || (previous === "error" && status === "saved")) {
      render();
    }
  });

  bindGlobalEvents();
  render();
  registerServiceWorker();

  let lastWidth = window.innerWidth;
  window.addEventListener("resize", () => {
    const width = window.innerWidth;
    if (lastWidth > 1180 && width <= 1180 && ui.sidebarOpen) {
      ui.sidebarOpen = false;
      render();
    }
    lastWidth = width;
  });

  const flushPendingWrites = () =>
    Promise.allSettled([store.flush(), syncEngine.flush()]);

  window.addEventListener("pagehide", () => {
    void flushPendingWrites();
  });
  window.addEventListener("beforeunload", () => {
    void flushPendingWrites();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void flushPendingWrites();
  });
}

/* ------------------------------------------------------------------ */
/* Render principal                                                    */
/* ------------------------------------------------------------------ */

function render() {
  const state = store.getViewState();
  if (!state) return;

  applyTheme(state.theme);
  applyLanguage();

  const previousBoardScroll = document.querySelector(".board-scroll")?.scrollLeft || 0;
  const previousDrawerScroll = document.querySelector("#drawer-body")?.scrollTop || 0;
  const board = store.getActiveBoard();

  const root = document.getElementById("app");
  root.className = "app";
  root.classList.toggle("sidebar-collapsed", !ui.sidebarOpen);
  root.classList.toggle("sidebar-open", ui.sidebarOpen);
  root.dataset.theme = state.theme;

  root.innerHTML = `
    ${renderRail()}
    ${ui.sidebarOpen ? renderSidebar(state, board) : ""}
    <main class="main">
      ${
        board
          ? `
            ${renderBoardHead(board, state)}
            ${renderToolbar(board)}
            ${renderFilterBar(state)}
            ${saveStatus === "error" ? renderSaveBanner() : ""}
            <div id="content">${
              ui.view === "board" ? renderBoard(board, state) : renderTable(board, state)
            }</div>
          `
          : renderNoBoard()
      }
    </main>
    <div id="drawer-root">${ui.drawer ? renderDrawer(state) : ""}</div>
    ${ui.commandOpen ? renderCommand(state) : ""}
    ${ui.newBoard ? renderNewBoardModal() : ""}
    ${ui.members ? renderMembersModal(state) : ""}
    ${ui.tags ? renderTagsModal(state) : ""}
    ${ui.settings ? renderSettingsModal(state) : ""}
    ${authUi.open ? renderAuthModal() : ""}
    ${ui.help ? renderHelpModal() : ""}
    ${ui.confirm ? renderConfirm() : ""}
    <div id="toast-root" class="toast-root"></div>
  `;

  if (previousBoardScroll) {
    const boardScroll = document.querySelector(".board-scroll");
    if (boardScroll) boardScroll.scrollLeft = previousBoardScroll;
  }
  if (ui.drawer && previousDrawerScroll) {
    const body = document.querySelector("#drawer-body");
    if (body) body.scrollTop = previousDrawerScroll;
  }

  updateSaveIndicator();
  translateDom(root, getLanguage());
  runPendingFocus();
}

function applyLanguage() {
  const language = getLanguage();
  const english = language === "en";
  document.documentElement.lang = language;
  document.title = english
    ? "Kanso — Offline-first Kanban"
    : "Kanso — Kanban offline-first";
  const meta = document.querySelector('meta[name="description"]');
  if (meta) {
    meta.setAttribute(
      "content",
      english
        ? "Kanso — Offline-first Kanban, fast and with your data under your control."
        : "Kanso — Kanban offline-first, rápido y con los datos bajo tu control.",
    );
  }
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", theme === "dark" ? "#0e0f12" : "#f4f4f6");
}

function runPendingFocus() {
  if (!ui.focusSelector) return;
  const selector = ui.focusSelector;
  ui.focusSelector = null;
  requestAnimationFrame(() => {
    const element = document.querySelector(selector);
    if (!element) return;
    element.focus();
    if (typeof element.setSelectionRange === "function") {
      const length = element.value?.length || 0;
      try {
        element.setSelectionRange(length, length);
      } catch {
        /* algunos inputs no soportan selección */
      }
    }
  });
}

function updateSaveIndicator() {
  const labels =
    getLanguage() === "en"
      ? { saved: "Saved locally", saving: "Saving⬦", error: "Save failed" }
      : { saved: "Guardado local", saving: "Guardando⬦", error: "Error al guardar" };
  document.querySelectorAll("[data-save-state]").forEach((element) => {
    element.dataset.state = saveStatus;
    const label = element.querySelector(".save-text");
    if (label) label.textContent = labels[saveStatus] || labels.saved;
  });
}

/* ------------------------------------------------------------------ */
/* Rail y sidebar                                                      */
/* ------------------------------------------------------------------ */

function renderRail() {
  const state = store.getViewState();
  const me = state?.members[0] || null;
  const myWorkActive = Boolean(me && ui.assignee === me.id);
  const projectsActive = ui.sidebarOpen;
  return `
    <aside class="rail" aria-label="Navegación principal">
      <button class="rail-logo" data-action="select-first-board" title="Kanso" aria-label="Inicio de Kanso">
        ${logoSvg(32)}
      </button>
      <div class="rail-nav">
        <button class="rail-btn ${!myWorkActive && !ui.tagFilter ? "active" : ""}" data-action="select-first-board" title="Inicio" aria-label="Inicio">${icon("home")}</button>
        <button class="rail-btn ${myWorkActive ? "active" : ""}" data-action="my-work" title="Mi trabajo" aria-label="Mi trabajo">${icon("user")}</button>
        <button class="rail-btn ${projectsActive ? "active" : ""}" data-action="toggle-sidebar" title="Proyectos" aria-label="Proyectos">${icon("folder")}</button>
        <button class="rail-btn" data-action="open-command" title="Buscar (Ctrl+K)" aria-label="Buscar">${icon("search")}</button>
        <button class="rail-btn" data-action="toggle-filters" title="Filtros" aria-label="Filtros">${icon("filter")}</button>
      </div>
      <div class="rail-bottom">
        <div class="rail-sep"></div>
        <button class="rail-btn" data-action="open-help" title="Ayuda (?)" aria-label="Ayuda">${icon("help")}</button>
        <button class="rail-btn" data-action="open-settings" title="Ajustes" aria-label="Ajustes">${icon("settings")}</button>
        <button class="rail-btn" data-action="toggle-theme" title="Cambiar tema" aria-label="Cambiar tema">${icon(store.getViewState().theme === "dark" ? "sun" : "moon")}</button>
        <button class="avatar-button" data-action="open-settings" title="Tu perfil" aria-label="Tu perfil">
          ${avatar(me, "avatar-sm")}
        </button>
      </div>
    </aside>
  `;
}

function renderSidebar(state, board) {
  const me = state.members[0] || null;
  return `
    <aside class="sidebar" aria-label="Proyectos y vistas">
      <div class="workspace">
        <span class="workspace-dot">K</span>
        <div class="workspace-text">
          <div class="workspace-name">
            <select class="workspace-select" data-workspace-select aria-label="Espacio de trabajo">
              ${state.workspaces
                .map(
                  (workspace) => `<option value="${escapeAttr(workspace.id)}" ${workspace.id === state.activeWorkspaceId ? "selected" : ""}>${escapeHtml(workspace.name)}</option>`,
                )
                .join("")}
            </select>
          </div>
          <div class="workspace-plan">${escapeHtml(state.workspace.plan)}</div>
        </div>
        <button class="workspace-add" data-action="open-new-board" title="Nuevo tablero" aria-label="Nuevo tablero">${icon("plus", 14)}</button>
      </div>

      <div class="side-search">
        ${icon("search")}
        <input type="search" placeholder="Buscar en Kanso⬦" value="${escapeAttr(ui.query)}" data-search aria-label="Buscar" />
      </div>

      <div class="side-scroll">
        <section class="side-section">
          <div class="side-heading">
            <span>Proyectos</span>
            <button data-action="open-new-board" title="Añadir proyecto">${icon("plus", 12)}</button>
          </div>
          ${state.boards
            .map((item) => {
              const stats = boardStats(item);
              return `
                <button class="side-item ${item.id === board?.id ? "active" : ""}" data-action="select-board" data-id="${item.id}">
                  <span class="emoji">${escapeHtml(item.emoji || "🗂️")}</span>
                  <span class="label">${escapeHtml(item.name)}</span>
                  <span class="count">${stats.cards}</span>
                </button>
              `;
            })
            .join("")}
        </section>

        <section class="side-section">
          <div class="side-heading"><span>Vistas</span></div>
          <button class="side-item ${ui.view === "board" ? "active" : ""}" data-action="set-view" data-view="board">
            ${icon("board")}<span class="label">Tablero</span>
          </button>
          <button class="side-item ${ui.view === "table" ? "active" : ""}" data-action="set-view" data-view="table">
            ${icon("table")}<span class="label">Tabla</span>
          </button>
          <button class="side-item ${me && ui.assignee === me.id ? "active" : ""}" data-action="my-work">
            ${icon("user")}<span class="label">Mi trabajo</span>
          </button>
        </section>

        <section class="side-section">
          <div class="side-heading">
            <span>Etiquetas</span>
            <button data-action="open-tags" title="Gestionar etiquetas">${icon("plus", 12)}</button>
          </div>
          <div class="side-tags">
            ${state.tags
              .map(
                (tag) => `
                  <button class="side-tag ${ui.tagFilter === tag.id ? "active" : ""}" data-action="filter-tag" data-id="${tag.id}" style="--tag-color:${safeColor(tag.color)}">
                    <i></i>${escapeHtml(tag.label)}
                  </button>
                `,
              )
              .join("")}
          </div>
        </section>

        <section class="side-section">
          <div class="side-heading">
            <span>Miembros</span>
            <button data-action="open-members" title="Gestionar miembros">${icon("plus", 12)}</button>
          </div>
          <div class="side-members">
            ${state.members
              .map(
                (member) => `
                  <button class="avatar-button" data-action="filter-assignee" data-id="${member.id}" aria-pressed="${ui.assignee === member.id}" title="${escapeAttr(member.name)}">
                    ${avatar(member, "avatar-sm")}
                  </button>
                `,
              )
              .join("")}
            <span class="side-member-label">${state.members.length} ${state.members.length === 1 ? "persona" : "personas"}</span>
          </div>
        </section>
      </div>

      <div class="side-footer">
        <div class="side-footer-row">
          <div class="save-indicator" data-save-state="${saveStatus}">
            <span class="save-dot"></span>
            <span class="save-text">${
              saveStatus === "saving"
                ? "Guardando⬦"
                : saveStatus === "error"
                  ? "Error al guardar"
                  : "Guardado local"
            }</span>
          </div>
          <button class="lang-toggle" data-action="toggle-language" title="Cambiar idioma">${getLanguage().toUpperCase()}</button>
        </div>
        <div class="local-badge">${icon("shield")}<span>Datos guardados en este dispositivo</span></div>
      </div>
    </aside>
  `;
}

/* ------------------------------------------------------------------ */
/* Cabecera, toolbar y filtros                                         */
/* ------------------------------------------------------------------ */

function renderBoardHead(board, state) {
  const stats = boardStats(board);
  const activeMembers = state.members.slice(0, 4);
  return `
    <header class="board-head">
      <div>
        <div class="board-title-row">
          <span class="board-emoji">${escapeHtml(board.emoji || "🗂️")}</span>
          ${
            ui.renamingBoard
              ? `<input id="board-title-input" class="board-title-input" data-board-title value="${escapeAttr(board.name)}" maxlength="80" aria-label="Nombre del tablero" />`
              : `<h1 class="board-title" data-action="rename-board" title="Clic para renombrar">${escapeHtml(board.name)}</h1>`
          }
          <button class="board-star ${board.starred ? "on" : ""}" data-action="toggle-star" title="${board.starred ? "Quitar de destacados" : "Destacar tablero"}" aria-label="Destacar tablero">${icon("star", 16)}</button>
        </div>
        <div class="board-sub">
          <span>${stats.cards} ${stats.cards === 1 ? "tarjeta" : "tarjetas"}</span>
          <span class="dot"></span>
          <span>${stats.columns} ${stats.columns === 1 ? "columna" : "columnas"}</span>
          <span class="dot"></span>
          <span>${stats.members} ${stats.members === 1 ? "miembro" : "miembros"}</span>
          <span class="dot"></span>
          <span>Offline-first</span>
        </div>
      </div>
      <div class="board-actions">
        <div class="avatar-stack">
          ${activeMembers.map((member) => avatar(member)).join("")}
        </div>
        <button class="btn" data-action="open-settings">${icon("settings")} Ajustes</button>
        <button class="btn primary" data-action="open-add-menu" aria-haspopup="menu">${icon("plus")} Añadir</button>
        <button class="icon-btn" data-action="board-menu" title="Opciones del tablero" aria-label="Opciones del tablero">${icon("more")}</button>
        ${
          ui.addMenu
            ? `<div class="menu-pop add-menu" role="menu">
                <button class="menu-item" data-action="add-menu-card">${icon("plus")} Nueva tarjeta</button>
                <button class="menu-item" data-action="add-menu-column">${icon("columns")} Nueva columna</button>
                <button class="menu-item" data-action="open-new-board">${icon("board")} Nuevo tablero</button>
                <div class="menu-sep"></div>
                <button class="menu-item" data-action="export-data">${icon("download")} Exportar copia</button>
                <button class="menu-item" data-action="open-import">${icon("upload")} Importar copia</button>
              </div>`
            : ""
        }
        ${
          ui.boardMenu
            ? `<div class="menu-pop" role="menu">
                <button class="menu-item" data-action="rename-board">${icon("edit")} Renombrar</button>
                <button class="menu-item" data-action="open-settings">${icon("settings")} Ajustes</button>
                <div class="menu-sep"></div>
                <button class="menu-item danger" data-action="delete-board">${icon("trash")} Eliminar tablero</button>
              </div>`
            : ""
        }
      </div>
    </header>
  `;
}

function renderSaveBanner() {
  return `
    <div class="save-banner" role="alert">
      ${icon("alert", 15)}
      <span>No se pudieron guardar los cambios. Revisa el almacenamiento del navegador.</span>
      <button class="btn sm" data-action="retry-save">Reintentar</button>
    </div>
  `;
}

function renderToolbar(board) {
  const filterActive = Boolean(ui.query || ui.tagFilter || ui.assignee);
  return `
    <div class="toolbar">
      <div class="view-tabs" role="tablist" aria-label="Vista">
        <button class="view-tab ${ui.view === "board" ? "active" : ""}" data-action="set-view" data-view="board" role="tab" aria-selected="${ui.view === "board"}">
          ${icon("board")} <span>Tablero</span>
        </button>
        <button class="view-tab ${ui.view === "table" ? "active" : ""}" data-action="set-view" data-view="table" role="tab" aria-selected="${ui.view === "table"}">
          ${icon("table")} <span>Tabla</span>
        </button>
      </div>
      <div class="toolbar-right">
        <div class="top-search">
          ${icon("search")}
          <input type="search" placeholder="Buscar tarjetas, etiquetas⬦" value="${escapeAttr(ui.query)}" data-search aria-label="Buscar tarjetas" />
          <span class="kbd">⌘K</span>
        </div>
        <button class="icon-btn ${filterActive || ui.showFilters ? "active" : ""}" data-action="toggle-filters" title="Filtros" aria-label="Filtros">${icon("filter")}</button>
        <button class="icon-btn" data-action="open-command" title="Comandos (Ctrl+K)" aria-label="Comandos">${icon("command")}</button>
      </div>
    </div>
  `;
}

function renderFilterBar(state) {
  const chips = [];
  if (ui.query.trim()) {
    chips.push(`
      <span class="filter-chip">Búsqueda: “${escapeHtml(ui.query.trim())}”
        <button data-action="clear-query" aria-label="Quitar búsqueda">${icon("x", 11)}</button>
      </span>`);
  }
  if (ui.tagFilter) {
    const tag = state.tags.find((item) => item.id === ui.tagFilter);
    if (tag) {
      chips.push(`
        <span class="filter-chip">${icon("tag", 11)} ${escapeHtml(tag.label)}
          <button data-action="filter-tag" data-id="${tag.id}" aria-label="Quitar etiqueta">${icon("x", 11)}</button>
        </span>`);
    }
  }
  if (ui.assignee) {
    const member = state.members.find((item) => item.id === ui.assignee);
    if (member) {
      chips.push(`
        <span class="filter-chip">${escapeHtml(member.name)}
          <button data-action="filter-assignee" data-id="${member.id}" aria-label="Quitar miembro">${icon("x", 11)}</button>
        </span>`);
    }
  }
  if (chips.length > 0) {
    chips.push(`<button class="filter-clear" data-action="clear-filters">Limpiar filtros</button>`);
  }

  const panel = ui.showFilters
    ? `<div class="filter-panel">
        <div class="filter-group">
          <span>Etiquetas</span>
          <div class="side-tags">
            ${state.tags
              .map(
                (tag) => `
                  <button class="side-tag ${ui.tagFilter === tag.id ? "active" : ""}" data-action="filter-tag" data-id="${tag.id}" style="--tag-color:${safeColor(tag.color)}">
                    <i></i>${escapeHtml(tag.label)}
                  </button>`,
              )
              .join("")}
          </div>
        </div>
        <div class="filter-group">
          <span>Miembros</span>
          <div class="side-tags">
            ${state.members
              .map(
                (member) => `
                  <button class="side-tag ${ui.assignee === member.id ? "active" : ""}" data-action="filter-assignee" data-id="${member.id}">
                    ${avatar(member, "avatar-sm")} ${escapeHtml(member.name.split(" ")[0])}
                  </button>`,
              )
              .join("")}
          </div>
        </div>
      </div>`
    : "";

  if (chips.length === 0 && !ui.showFilters) return `<div id="filter-bar"></div>`;
  return `<div class="filter-bar" id="filter-bar">${chips.join("")}${panel}</div>`;
}

/* ------------------------------------------------------------------ */
/* Tablero                                                             */
/* ------------------------------------------------------------------ */

function filterActive() {
  return Boolean(ui.query.trim() || ui.tagFilter || ui.assignee);
}

function cardMatches(card) {
  const state = store.getViewState();
  const query = ui.query.trim().toLowerCase();
  if (query) {
    const tagText = card.tags
      .map((id) => state.tags.find((tag) => tag.id === id)?.label || "")
      .join(" ");
    const memberText = card.assignees
      .map((id) => state.members.find((member) => member.id === id)?.name || "")
      .join(" ");
    const haystack = `${card.title} ${card.description} ${card.key} ${tagText} ${memberText}`.toLowerCase();
    if (!haystack.includes(query)) return false;
  }
  if (ui.tagFilter && !card.tags.includes(ui.tagFilter)) return false;
  if (ui.assignee && !card.assignees.includes(ui.assignee)) return false;
  return true;
}

function renderBoard(board, state) {
  const active = filterActive();
  const total = board.columns.reduce((sum, column) => sum + column.cards.length, 0);
  const visible = board.columns.reduce(
    (sum, column) => sum + column.cards.filter(cardMatches).length,
    0,
  );
  const note =
    active && visible === 0
      ? `<div class="board-note">No hay tarjetas que coincidan con estos filtros.</div>`
      : "";

  return `
    <section class="board-scroll">
      ${note}
      <div class="board-columns">
        ${board.columns.map((column) => renderColumn(board, column, state, active)).join("")}
        ${
          ui.addingColumn
            ? `<div class="new-card-form" style="width:246px;flex:none">
                <input id="new-column-input" class="field" placeholder="Nombre de la columna" maxlength="80" aria-label="Nombre de la columna" />
                <div class="new-card-actions">
                  <button class="btn primary sm" data-action="create-column">Crear</button>
                  <button class="btn ghost sm" data-action="cancel-add-column">Cancelar</button>
                </div>
              </div>`
            : `<button class="add-column" data-action="add-column">${icon("plus")} Añadir columna</button>`
        }
      </div>
    </section>
  `;
}

function renderColumn(board, column, state, active) {
  const cards = column.cards.filter(cardMatches);
  const isRenaming = ui.renamingColumn === column.id;
  const countLabel = active && cards.length !== column.cards.length
    ? `${cards.length}/${column.cards.length}`
    : String(column.cards.length);

  return `
    <section class="column" data-column="${column.id}">
      <div class="column-head">
        <span class="col-dot" style="--dot:${safeColor(column.color)}"></span>
        ${
          isRenaming
            ? `<input id="column-title-input" class="column-title-input" data-column-title data-col="${column.id}" value="${escapeAttr(column.name)}" maxlength="80" aria-label="Nombre de la columna" />`
            : `<h2 class="column-title" data-action="rename-column" data-col="${column.id}" title="Clic para renombrar">${escapeHtml(column.name)}</h2>`
        }
        <span class="column-count ${active ? "filtered" : ""}">${countLabel}</span>
        <div class="column-actions">
          <button class="icon-btn" data-action="add-card" data-col="${column.id}" title="Añadir tarjeta" aria-label="Añadir tarjeta">${icon("plus")}</button>
          <button class="icon-btn" data-action="column-menu" data-col="${column.id}" title="Opciones de columna" aria-label="Opciones de columna">${icon("more")}</button>
        </div>
        ${
          ui.columnMenu === column.id
            ? `<div class="menu-pop" role="menu">
                <button class="menu-item" data-action="rename-column" data-col="${column.id}">${icon("edit")} Renombrar</button>
                <button class="menu-item" data-action="move-column-left" data-col="${column.id}">${icon("chevronLeft")} Mover a la izquierda</button>
                <button class="menu-item" data-action="move-column-right" data-col="${column.id}">${icon("chevronRight")} Mover a la derecha</button>
                <div class="menu-sep"></div>
                <button class="menu-item danger" data-action="delete-column" data-col="${column.id}">${icon("trash")} Eliminar columna</button>
              </div>`
            : ""
        }
      </div>

      <div class="card-list" data-drop-col="${column.id}">
        ${cards.map((card) => renderCard(card, board, column, active)).join("")}
        ${
          cards.length === 0
            ? `<div class="empty-column">${active ? "Sin resultados" : "Sin tarjetas todavía"}</div>`
            : ""
        }
      </div>

      ${
        ui.addingTo === column.id
          ? `<div class="new-card-form">
              <textarea id="new-card-input" data-new-card-input data-col="${column.id}" placeholder="Escribe un título y pulsa Enter⬦" aria-label="Título de la nueva tarjeta"></textarea>
              <div class="new-card-actions">
                <button class="btn primary sm" data-action="create-card">Añadir tarjeta</button>
                <button class="btn ghost sm" data-action="cancel-add-card">Cancelar</button>
              </div>
            </div>`
          : `<button class="add-card-btn" data-action="add-card" data-col="${column.id}">${icon("plus")} Añadir tarjeta</button>`
      }
    </section>
  `;
}

function renderCard(card, board, column, active) {
  const state = store.getViewState();
  const tags = card.tags
    .map((id) => state.tags.find((tag) => tag.id === id))
    .filter(Boolean)
    .slice(0, 3);
  const members = card.assignees
    .map((id) => store.getMember(id))
    .filter(Boolean)
    .slice(0, 3);
  const pct = progressOf(card);
  const done = card.tasks.filter((task) => task.done).length;
  const overdue = isOverdue(card.dueDate);
  const priority = PRIORITY[card.priority] || PRIORITY.medium;

  return `
    <article
      class="card"
      data-action="open-card"
      data-id="${card.id}"
      data-col="${column.id}"
      data-board="${board.id}"
      draggable="${active ? "false" : "true"}"
      tabindex="0"
      role="button"
      aria-label="Abrir tarjeta ${escapeAttr(card.title)}"
    >
      ${
        tags.length
          ? `<div class="card-tags">
              ${tags
                .map(
                  (tag) =>
                    `<span class="tag" style="--tag-bg:${safeColor(tag.bg, "#eef2ff")};--tag-color:${safeColor(tag.color)}">${escapeHtml(tag.label)}</span>`,
                )
                .join("")}
            </div>`
          : ""
      }
      <h3 class="card-title">${escapeHtml(card.title)}</h3>
      <div class="card-facts">
        <div class="fact"><span class="fact-key"># ${escapeHtml(card.key)}</span></div>
        ${
          members.length
            ? `<div class="fact">${icon("users", 12)}<div class="avatar-stack">${members
                .map((member) => avatar(member, ""))
                .join("")}</div></div>`
            : ""
        }
        ${
          card.dueDate
            ? `<div class="fact">${icon("calendar", 12)}<span class="fact-value ${overdue ? "overdue" : ""}">${formatDue(card.dueDate, getLocale())}</span></div>`
            : ""
        }
      </div>
      ${
        pct > 0 || card.tasks.length
          ? `<div class="progress-row">
              <div class="progress-track"><span class="progress-fill" style="width:${pct}%"></span></div>
              <span class="progress-pct">${pct}%</span>
            </div>`
          : ""
      }
      <div class="card-foot">
        <span class="priority ${card.priority}">${priority.label}</span>
        <div class="card-meta-right">
          ${card.tasks.length ? `<span>${icon("checkCircle", 11)} ${done}/${card.tasks.length}</span>` : ""}
          ${card.comments.length ? `<span>${icon("comment", 11)} ${card.comments.length}</span>` : ""}
        </div>
      </div>
    </article>
  `;
}

/* ------------------------------------------------------------------ */
/* Vista tabla                                                         */
/* ------------------------------------------------------------------ */

function renderTable(board, state) {
  const rows = board.columns.flatMap((column) =>
    column.cards.filter(cardMatches).map((card) => ({ column, card })),
  );
  if (rows.length === 0) {
    return `
      <div class="table-wrap">
        <div class="table-card">
          <div class="table-empty">
            ${filterActive() ? "No hay tarjetas que coincidan con los filtros." : "Este tablero todavía no tiene tarjetas."}
          </div>
        </div>
      </div>
    `;
  }

  return `
    <div class="table-wrap">
      <div class="table-card">
        <table>
          <thead>
            <tr>
              <th>Tarea</th>
              <th>Estado</th>
              <th>Responsables</th>
              <th>Vence</th>
              <th>Prioridad</th>
              <th>Progreso</th>
              <th>Comentarios</th>
            </tr>
          </thead>
          <tbody>
            ${rows
              .map(({ column, card }) => {
                const pct = progressOf(card);
                const members = card.assignees
                  .map((id) => store.getMember(id))
                  .filter(Boolean);
                const tag = state.tags.find((item) => item.id === card.tags[0]);
                return `
                  <tr data-action="open-card" data-id="${card.id}">
                    <td>
                      <div class="table-title">
                        ${tag ? `<span class="tag" style="--tag-bg:${safeColor(tag.bg, "#eef2ff")};--tag-color:${safeColor(tag.color)}">${escapeHtml(tag.label)}</span>` : ""}
                        <span>${escapeHtml(card.title)}</span>
                      </div>
                    </td>
                    <td><span class="status-pill"><i style="--status-color:${safeColor(column.color)}"></i>${escapeHtml(column.name)}</span></td>
                    <td><div class="avatar-stack">${members.map((member) => avatar(member, "avatar-sm")).join("")}</div></td>
                    <td>${card.dueDate ? `<span class="${isOverdue(card.dueDate) ? "modal-danger" : ""}">${formatDue(card.dueDate, getLocale())}</span>` : "—"}</td>
                    <td><span class="priority ${card.priority}">${(PRIORITY[card.priority] || PRIORITY.medium).label}</span></td>
                    <td>
                      <div class="table-progress">
                        <div class="progress-track"><span class="progress-fill" style="width:${pct}%"></span></div>
                        <span>${pct}%</span>
                      </div>
                    </td>
                    <td>${card.comments.length || "—"}</td>
                  </tr>
                `;
              })
              .join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderNoBoard() {
  return `
    <div class="empty-state">
      <span class="empty-icon">${icon("board", 22)}</span>
      <h2>No hay tableros</h2>
      <p>Crea tu primer tablero para empezar.</p>
      <button class="btn primary" data-action="open-new-board">${icon("plus")} Nuevo tablero</button>
    </div>
  `;
}

/* ------------------------------------------------------------------ */
/* Drawer de tarjeta                                                   */
/* ------------------------------------------------------------------ */

function renderDrawer(state) {
  const found = ui.drawer ? store.getCard(ui.drawer) : null;
  if (!found || !ui.draft) return "";
  const { board, column: originalColumn, card } = found;
  const draft = ui.draft;
  const pct = progressOf(draft);
  const done = draft.tasks.filter((task) => task.done).length;
  const tags = draft.tags
    .map((id) => state.tags.find((tag) => tag.id === id))
    .filter(Boolean);
  const priority = PRIORITY[draft.priority] || PRIORITY.medium;

  return `
    <div class="overlay" data-action="close-drawer"></div>
    <aside class="drawer" role="dialog" aria-modal="true" aria-label="Editar tarjeta">
      <div class="drawer-head">
        <span class="drawer-key"># ${escapeHtml(draft.key || card.key)}</span>
        <div class="drawer-head-actions">
          <button class="icon-btn" data-action="delete-card" title="Eliminar tarjeta" aria-label="Eliminar tarjeta">${icon("trash")}</button>
          <button class="icon-btn" data-action="close-drawer" title="Cerrar" aria-label="Cerrar">${icon("x")}</button>
        </div>
      </div>

      <div class="drawer-body" id="drawer-body">
        <textarea class="drawer-title" data-draft="title" rows="2" aria-label="Título de la tarjeta">${escapeHtml(draft.title)}</textarea>
        ${tags.length ? `<div class="drawer-tags">${tags.map((tag) => tagChip(tag)).join("")}</div>` : ""}

        <div class="drawer-section">
          <div class="property-grid">
            <div class="property">
              <label for="drawer-column">Estado</label>
              <select id="drawer-column" data-draft="columnId">
                ${board.columns
                  .map(
                    (column) =>
                      `<option value="${column.id}" ${draft.columnId === column.id ? "selected" : ""}>${escapeHtml(column.name)}</option>`,
                  )
                  .join("")}
              </select>
            </div>
            <div class="property">
              <label for="drawer-priority">Prioridad</label>
              <select id="drawer-priority" data-draft="priority">
                ${Object.entries(PRIORITY)
                  .map(
                    ([value, meta]) =>
                      `<option value="${value}" ${draft.priority === value ? "selected" : ""}>${meta.label}</option>`,
                  )
                  .join("")}
              </select>
            </div>
            <div class="property">
              <label for="drawer-due">Fecha límite</label>
              <input id="drawer-due" type="date" data-draft="dueDate" value="${escapeAttr(draft.dueDate || "")}" />
            </div>
            <div class="property">
              <label>Progreso</label>
              <div class="table-progress" style="height:32px">
                <div class="progress-track"><span class="progress-fill" style="width:${pct}%"></span></div>
                <span>${pct}%</span>
              </div>
            </div>
          </div>
        </div>

        <div class="drawer-section">
          <div class="section-label">${icon("users", 12)} Responsables</div>
          <div class="assignee-picker">
            ${state.members
              .map(
                (member) => `
                  <button class="pick ${draft.assignees.includes(member.id) ? "on" : ""}" data-action="draft-toggle-assignee" data-id="${member.id}">
                    ${avatar(member, "avatar-sm")} ${escapeHtml(member.name.split(" ")[0])}
                  </button>`,
              )
              .join("")}
          </div>
        </div>

        <div class="drawer-section">
          <div class="section-label">
            ${icon("tag", 12)} Etiquetas
            <button class="section-action" data-action="open-tags" title="Gestionar etiquetas">${icon("edit", 12)}</button>
          </div>
          <div class="tag-picker">
            ${state.tags
              .map(
                (tag) => `
                  <button class="pick ${draft.tags.includes(tag.id) ? "on" : ""}" data-action="draft-toggle-tag" data-id="${tag.id}" style="--tag-color:${safeColor(tag.color)}">
                    <span class="dot"></span>${escapeHtml(tag.label)}
                  </button>`,
              )
              .join("")}
          </div>
        </div>

        <div class="drawer-section">
          <div class="section-label">${icon("list", 12)} Descripción</div>
          <textarea class="drawer-description" data-draft="description" placeholder="Añade contexto, criterios de aceptación o enlaces⬦" aria-label="Descripción">${escapeHtml(draft.description)}</textarea>
        </div>

        <div class="drawer-section">
          <div class="section-label">${icon("checkCircle", 12)} Checklist <span style="margin-left:auto;color:var(--muted)">${done}/${draft.tasks.length}</span></div>
          <div class="check-progress">
            <div class="progress-track"><span class="progress-fill" style="width:${pct}%"></span></div>
            <span>${pct}%</span>
          </div>
          <div class="checklist">
            ${
              draft.tasks.length
                ? draft.tasks
                    .map(
                      (task) => `
                        <div class="check-row ${task.done ? "done" : ""}">
                          <button class="check-box ${task.done ? "on" : ""}" data-action="draft-toggle-task" data-id="${task.id}" aria-label="${task.done ? "Marcar pendiente" : "Marcar completada"}">${icon("check", 10)}</button>
                          <span class="check-text">${escapeHtml(task.text)}</span>
                          <button class="check-delete" data-action="draft-delete-task" data-id="${task.id}" title="Eliminar subtarea" aria-label="Eliminar subtarea">${icon("x", 11)}</button>
                        </div>`,
                    )
                    .join("")
                : `<div class="empty-column" style="min-height:44px">Sin subtareas</div>`
            }
          </div>
          <div class="add-task-row">
            <input id="new-task-input" placeholder="Añadir subtarea y Enter⬦" maxlength="140" aria-label="Nueva subtarea" />
            <button class="btn sm" data-action="draft-add-task">${icon("plus")}</button>
          </div>
        </div>

        <div class="drawer-section">
          <div class="section-label">${icon("comment", 12)} Comentarios</div>
          <div class="comments">
            ${
              draft.comments.length
                ? draft.comments
                    .map((comment) => {
                      const author =
                        store.getMember(comment.authorId) || {
                          name: "Miembro eliminado",
                          initials: "—",
                          color: "#94a3b8",
                        };
                      return `
                        <div class="comment">
                          ${avatar(author, "avatar-sm")}
                          <div class="comment-body">
                            <div class="comment-head"><span class="comment-author">${escapeHtml(author.name)}</span><span>·</span><span>${timeAgo(comment.createdAt, getLocale())}</span></div>
                            <p class="comment-text">${escapeHtml(comment.text)}</p>
                          </div>
                        </div>`;
                    })
                    .join("")
                : `<div class="empty-column" style="min-height:44px">Todavía no hay comentarios</div>`
            }
          </div>
          <div class="comment-form">
            <textarea id="comment-input" placeholder="Escribe un comentario⬦ (Enter para enviar)" aria-label="Nuevo comentario"></textarea>
            <button class="btn primary sm" data-action="draft-add-comment">Enviar</button>
          </div>
        </div>
      </div>

      <div class="drawer-foot">
        <span class="drawer-hint">Guardado local · Ctrl+Enter</span>
        <span class="spacer"></span>
        <button class="btn" data-action="close-drawer">Cerrar</button>
        <button class="btn primary" data-action="save-card">${icon("check")} Guardar</button>
      </div>
    </aside>
  `;
}

/* ------------------------------------------------------------------ */
/* Modales                                                             */
/* ------------------------------------------------------------------ */

function renderNewBoardModal() {
  return `
    <div class="overlay" data-action="close-new-board"></div>
    <div class="modal" role="dialog" aria-modal="true" aria-label="Nuevo tablero">
      <div class="modal-head">
        <h2>Nuevo tablero</h2>
        <button class="icon-btn" data-action="close-new-board" aria-label="Cerrar">${icon("x")}</button>
      </div>
      <div class="modal-body">
        <div class="form-field">
          <label for="new-board-name">Nombre</label>
          <input id="new-board-name" data-new-board-name value="${escapeAttr(ui.newBoardDraft.name)}" placeholder="Ej. Lanzamiento Q1" maxlength="80" autocomplete="off" />
        </div>
        <div class="form-field">
          <label>Icono</label>
          <div class="emoji-grid">
            ${EMOJIS.map(
              (emoji) =>
                `<button class="emoji-choice ${ui.newBoardDraft.emoji === emoji ? "on" : ""}" data-action="pick-emoji" data-emoji="${emoji}">${emoji}</button>`,
            ).join("")}
          </div>
        </div>
        <div class="form-field">
          <label>Color</label>
          <div class="color-row">
            ${BOARD_COLORS.map(
              (color) =>
                `<button class="color-choice ${ui.newBoardDraft.color === color ? "on" : ""}" data-action="pick-color" data-color="${color}" style="background:${color}" aria-label="Color ${color}"></button>`,
            ).join("")}
          </div>
        </div>
      </div>
      <div class="modal-foot">
        <button class="btn" data-action="close-new-board">Cancelar</button>
        <button class="btn primary" data-action="create-board">${icon("plus")} Crear tablero</button>
      </div>
    </div>
  `;
}

function renderMembersModal(state) {
  const counts = {};
  for (const board of state.boards) {
    for (const column of board.columns) {
      for (const card of column.cards) {
        for (const memberId of card.assignees) {
          counts[memberId] = (counts[memberId] || 0) + 1;
        }
      }
    }
  }

  return `
    <div class="overlay" data-action="close-members"></div>
    <div class="modal wide" role="dialog" aria-modal="true" aria-label="Miembros del espacio">
      <div class="modal-head">
        <h2>Miembros del espacio</h2>
        <button class="icon-btn" data-action="close-members" aria-label="Cerrar">${icon("x")}</button>
      </div>
      <div class="modal-body">
        <p class="modal-text" style="margin-bottom:12px">Añade personas al espacio y asígnalas a las tarjetas desde el detalle de cada tarjeta.</p>

        <div class="member-list">
          ${state.members
            .map((member) => {
              const count = counts[member.id] || 0;
              if (ui.memberEditId === member.id) {
                return `
                  <div class="member-row member-edit-row">
                    <input id="member-edit-name" class="field" data-member-edit-name value="${escapeAttr(ui.memberEditDraft.name)}" maxlength="80" aria-label="Nombre" />
                    <select class="field" data-member-edit-role aria-label="Rol">
                      ${["Owner", "Admin", "Editor", "Miembro"]
                        .map(
                          (role) =>
                            `<option value="${role}" ${ui.memberEditDraft.role === role ? "selected" : ""}>${role}</option>`,
                        )
                        .join("")}
                    </select>
                    <div class="color-row">
                      ${BOARD_COLORS.map(
                        (color) =>
                          `<button class="color-choice ${ui.memberEditDraft.color === color ? "on" : ""}" data-action="pick-member-edit-color" data-color="${color}" style="background:${color}" aria-label="Color ${color}"></button>`,
                      ).join("")}
                    </div>
                    <button class="btn primary sm" data-action="save-member">Guardar</button>
                    <button class="btn ghost sm" data-action="cancel-member-edit">Cancelar</button>
                  </div>
                `;
              }
              return `
                <div class="member-row">
                  ${avatar(member, "avatar-lg")}
                  <div class="member-info">
                    <strong>${escapeHtml(member.name)}</strong>
                    <span><span class="member-role">${escapeHtml(member.role || "Miembro")}</span> · ${count} ${count === 1 ? "tarjeta" : "tarjetas"}</span>
                  </div>
                  <button class="icon-btn" data-action="edit-member" data-id="${member.id}" title="Editar miembro" aria-label="Editar miembro">${icon("edit")}</button>
                  <button class="icon-btn danger" data-action="remove-member" data-id="${member.id}" title="${state.members.length <= 1 ? "Debe quedar al menos un miembro" : "Eliminar miembro"}" aria-label="Eliminar miembro" ${state.members.length <= 1 ? "disabled" : ""}>${icon("trash")}</button>
                </div>
              `;
            })
            .join("")}
        </div>

        <div class="member-add">
          <div class="form-field">
            <label for="member-name">Nombre</label>
            <input id="member-name" data-member-name value="${escapeAttr(ui.memberDraft.name)}" placeholder="Ej. Ana Torres" maxlength="80" autocomplete="off" />
          </div>
          <div class="form-field">
            <label>Color</label>
            <div class="color-row">
              ${BOARD_COLORS.map(
                (color) =>
                  `<button class="color-choice ${ui.memberDraft.color === color ? "on" : ""}" data-action="pick-member-color" data-color="${color}" style="background:${color}" aria-label="Color ${color}"></button>`,
              ).join("")}
            </div>
          </div>
          <button class="btn primary" data-action="add-member">${icon("plus")} Añadir miembro</button>
        </div>
      </div>
      <div class="modal-foot">
        <button class="btn" data-action="close-members">Cerrar</button>
      </div>
    </div>
  `;
}

function renderTagsModal(state) {
  const counts = {};
  for (const board of state.boards) {
    for (const column of board.columns) {
      for (const card of column.cards) {
        for (const tagId of card.tags) {
          counts[tagId] = (counts[tagId] || 0) + 1;
        }
      }
    }
  }

  return `
    <div class="overlay" data-action="close-tags"></div>
    <div class="modal wide" role="dialog" aria-modal="true" aria-label="Etiquetas del espacio">
      <div class="modal-head">
        <h2>Etiquetas del espacio</h2>
        <button class="icon-btn" data-action="close-tags" aria-label="Cerrar">${icon("x")}</button>
      </div>
      <div class="modal-body">
        <p class="modal-text" style="margin-bottom:12px">Crea etiquetas reutilizables y asígnalas desde el detalle de cada tarjeta.</p>

        <div class="member-list">
          ${state.tags
            .map((tag) => {
              if (ui.tagEditId === tag.id) {
                return `
                  <div class="member-row tag-edit-row">
                    <input id="tag-edit-name" class="field" data-tag-edit-name value="${escapeAttr(ui.tagEditDraft.label)}" maxlength="40" aria-label="Nombre de la etiqueta" />
                    <div class="color-row">
                      ${TAG_COLORS.map(
                        (item) =>
                          `<button class="color-choice ${ui.tagEditDraft.color === item.color ? "on" : ""}" data-action="pick-tag-edit-color" data-color="${item.color}" data-bg="${item.bg}" style="background:${item.color}" aria-label="Color ${item.color}"></button>`,
                      ).join("")}
                    </div>
                    <button class="btn primary sm" data-action="save-tag">Guardar</button>
                    <button class="btn ghost sm" data-action="cancel-tag-edit">Cancelar</button>
                  </div>
                `;
              }
              const count = counts[tag.id] || 0;
              return `
                <div class="member-row">
                  <span class="tag-dot" style="--tag-color:${safeColor(tag.color)};--tag-bg:${safeColor(tag.bg, "#eef2ff")}"></span>
                  <div class="member-info">
                    <strong>${escapeHtml(tag.label)}</strong>
                    <span>${count} ${count === 1 ? "tarjeta" : "tarjetas"}</span>
                  </div>
                  <button class="icon-btn" data-action="edit-tag" data-id="${tag.id}" title="Editar etiqueta" aria-label="Editar etiqueta">${icon("edit")}</button>
                  <button class="icon-btn danger" data-action="delete-tag" data-id="${tag.id}" title="Eliminar etiqueta" aria-label="Eliminar etiqueta">${icon("trash")}</button>
                </div>
              `;
            })
            .join("")}
        </div>

        <div class="member-add">
          <div class="form-field">
            <label for="tag-name">Nombre</label>
            <input id="tag-name" data-tag-name value="${escapeAttr(ui.tagDraft.label)}" placeholder="Ej. Importante" maxlength="40" autocomplete="off" />
          </div>
          <div class="form-field">
            <label>Color</label>
            <div class="color-row">
              ${TAG_COLORS.map(
                (item) =>
                  `<button class="color-choice ${ui.tagDraft.color === item.color ? "on" : ""}" data-action="pick-tag-color" data-color="${item.color}" data-bg="${item.bg}" style="background:${item.color}" aria-label="Color ${item.color}"></button>`,
              ).join("")}
            </div>
          </div>
          <button class="btn primary" data-action="add-tag">${icon("plus")} Añadir etiqueta</button>
        </div>
      </div>
      <div class="modal-foot">
        <button class="btn" data-action="close-tags">Cerrar</button>
      </div>
    </div>
  `;
}

function renderAuthModal() {
  const configured = supabaseConfigured();
  const register = authUi.mode === "register";
  return `
    <div class="overlay" data-action="close-auth"></div>
    <div class="modal auth-modal" role="dialog" aria-modal="true" aria-label="Cuenta de Kanso">
      <div class="modal-head">
        <h2>${register ? "Crear cuenta" : "Iniciar sesión"}</h2>
        <button class="icon-btn" data-action="close-auth" aria-label="Cerrar">${icon("x")}</button>
      </div>
      <div class="modal-body">
        ${
          !configured
            ? `
              <p class="modal-text">Supabase todavía no está configurado en esta instalación. Kanso funciona en modo local y no envía datos.</p>
              <div class="local-badge">${icon("cloudOff")}<span>Configura SUPABASE_URL y SUPABASE_ANON_KEY en js/config.js</span></div>
              <div class="modal-actions"><button class="btn" data-action="close-auth">Cerrar</button></div>
            `
            : `
              <div class="auth-tabs">
                <button class="auth-tab ${!register ? "active" : ""}" data-action="auth-mode" data-auth-mode="login">Iniciar sesión</button>
                <button class="auth-tab ${register ? "active" : ""}" data-action="auth-mode" data-auth-mode="register">Crear cuenta</button>
              </div>
              <div class="form-field">
                <label for="auth-email">Email</label>
                <input id="auth-email" class="field" type="email" autocomplete="email" data-auth-field="email" value="${escapeAttr(authUi.draft.email)}" placeholder="tu@email.com" />
              </div>
              ${
                register
                  ? `<div class="form-field">
                      <label for="auth-name">Nombre</label>
                      <input id="auth-name" class="field" autocomplete="name" data-auth-field="displayName" value="${escapeAttr(authUi.draft.displayName)}" placeholder="Tu nombre" maxlength="80" />
                    </div>`
                  : ""
              }
              <div class="form-field">
                <label for="auth-password">Contraseña</label>
                <input id="auth-password" class="field" type="password" autocomplete="${register ? "new-password" : "current-password"}" data-auth-field="password" value="${escapeAttr(authUi.draft.password)}" placeholder="Mínimo 6 caracteres" />
              </div>
              ${authUi.error ? `<p class="modal-danger">${escapeHtml(authUi.error)}</p>` : ""}
              ${authUi.message ? `<p class="modal-success">${escapeHtml(authUi.message)}</p>` : ""}
              <p class="modal-help">La cuenta local anónima no se modifica ni se sube automáticamente.</p>
              <div class="modal-actions">
                <button class="btn" data-action="close-auth">Cancelar</button>
                <button class="btn primary" data-action="auth-submit" ${authUi.busy ? "disabled" : ""}>${authUi.busy ? "Procesando…" : register ? "Crear cuenta" : "Entrar"}</button>
              </div>
            `
        }
      </div>
    </div>
  `;
}

function renderSettingsModal(state) {
  const theme = state.theme;
  const sync = syncEngine.getStatus();
  const deviceShort = sync.deviceId ? sync.deviceId.slice(-6) : "local";
  return `
    <div class="overlay" data-action="close-settings"></div>
    <div class="modal wide" role="dialog" aria-modal="true" aria-label="Ajustes de Kanso">
      <div class="modal-head">
        <h2>Ajustes</h2>
        <button class="icon-btn" data-action="close-settings" aria-label="Cerrar">${icon("x")}</button>
      </div>
      <div class="modal-body">
        <div class="settings-section">
          <h3>Idioma</h3>
          <p>Elige el idioma de la interfaz.</p>
          <div class="theme-row">
            <button class="theme-choice ${getLanguage() === "es" ? "on" : ""}" data-action="set-language" data-lang="es" data-no-i18n>
              <span class="lang-code">ES</span>
              <span>${getLanguage() === "es" ? "Español" : "Spanish"}</span>
            </button>
            <button class="theme-choice ${getLanguage() === "en" ? "on" : ""}" data-action="set-language" data-lang="en" data-no-i18n>
              <span class="lang-code">EN</span>
              <span>${getLanguage() === "es" ? "Inglés" : "English"}</span>
            </button>
          </div>
        </div>

        <div class="settings-section">
          <h3>Apariencia</h3>
          <p>Kanso usa un tema claro por defecto. El tema se guarda en este dispositivo.</p>
          <div class="theme-row">
            <button class="theme-choice ${theme === "light" ? "on" : ""}" data-action="set-theme" data-theme="light">
              <span class="theme-swatch light"></span> Claro
            </button>
            <button class="theme-choice ${theme === "dark" ? "on" : ""}" data-action="set-theme" data-theme="dark">
              <span class="theme-swatch dark"></span> Oscuro
            </button>
          </div>
        </div>

        <div class="settings-section">
          <h3>Cuenta y Supabase</h3>
          ${
            !supabaseConfigured()
              ? `
                <p>Supabase no está configurado en esta instalación. Kanso sigue funcionando en modo local.</p>
                <div class="local-badge">${icon("cloudOff")}<span>Configura js/config.js para activar la cuenta</span></div>
              `
              : authState.session
                ? `
                  <div class="account-box">
                    <strong>${escapeHtml(authState.profile?.display_name || authState.session.user.email || "Cuenta Kanso")}</strong>
                    <span>${escapeHtml(authState.session.user.email || "")}</span>
                    <span>${escapeHtml(authState.workspaces[0]?.name || "Workspace personal")}</span>
                  </div>
                  <p>La sesión se recupera al abrir Kanso. Los tableros locales no se suben automáticamente.</p>
                  <button class="btn" data-action="logout-auth" ${authUi.busy ? "disabled" : ""}>Cerrar sesión</button>
                  ${authState.loading ? `<span class="account-hint">Consultando Supabase…</span>` : ""}
                  ${authState.error ? `<p class="modal-danger">${escapeHtml(authState.error)}</p>` : ""}
                `
                : `
                  <p>Inicia sesión para vincular este dispositivo con tu cuenta. La cuenta local anónima permanece intacta.</p>
                  <div class="settings-actions">
                    <button class="btn primary" data-action="open-auth" data-mode="login">Iniciar sesión</button>
                    <button class="btn" data-action="open-auth" data-mode="register">Crear cuenta</button>
                  </div>
                `
          }
        </div>

        <div class="settings-section">
          <h3>Datos y respaldo</h3>
          <p>Todo vive en IndexedDB dentro de este navegador. Exporta una copia antes de cambiar de equipo o limpiar el navegador.</p>
          <div class="settings-actions">
            <button class="btn" data-action="export-data">${icon("download")} Exportar JSON</button>
            <button class="btn" data-action="open-import">${icon("upload")} Importar JSON</button>
            <button class="btn" data-action="create-backup">${icon("shield")} Crear backup</button>
          </div>
          <div class="backup-list">
            ${
              ui.backups.length
                ? ui.backups
                    .slice(0, 5)
                    .map(
                      (backup) => `
                        <div class="backup-row">
                          ${icon("clock", 12)}
                          <time>${formatDateTime(backup.createdAt)}</time>
                          <span>· ${backup.boards} ${backup.boards === 1 ? "tablero" : "tableros"}</span>
                          <button class="btn sm" data-action="restore-backup" data-id="${backup.id}">Restaurar</button>
                        </div>`,
                    )
                    .join("")
                : `<div class="empty-column" style="min-height:42px">Sin backups todavía</div>`
            }
          </div>
        </div>

        <div class="settings-section">
          <h3>Sincronización</h3>
          <p>Modo local: los cambios se guardan en este dispositivo. La conexión online llegará en la Fase 1.</p>
          <div class="sync-status">
            <span class="sync-dot"></span>
            <span>${sync.pending === 0 ? "Sin cambios pendientes" : `${sync.pending} ${sync.pending === 1 ? "cambio pendiente" : "cambios pendientes"}`}</span>
          </div>
          <div class="local-badge" style="margin-top:7px">${icon("cloudOff")}<span>Dispositivo ${escapeHtml(deviceShort)}</span></div>
          ${sync.lastError ? `<p class="modal-danger" style="margin-top:7px">${escapeHtml(sync.lastError)}</p>` : ""}
        </div>

        <div class="settings-section">
          <h3>Espacios de trabajo</h3>
          <p>Cada espacio mantiene sus tableros, miembros y etiquetas separados.</p>
          <div class="settings-actions">
            <select class="field" data-workspace-select aria-label="Espacio de trabajo activo">
              ${state.workspaces
                .map(
                  (workspace) => `<option value="${escapeAttr(workspace.id)}" ${workspace.id === state.activeWorkspaceId ? "selected" : ""}>${escapeHtml(workspace.name)}</option>`,
                )
                .join("")}
            </select>
          </div>
          <div class="settings-actions" style="margin-top:7px">
            <input id="new-workspace-name" class="field" data-new-workspace-name value="${escapeAttr(ui.newWorkspaceDraft)}" placeholder="Nombre del espacio" maxlength="80" autocomplete="off" />
            <button class="btn" data-action="create-workspace">${icon("plus")} Crear espacio</button>
          </div>
        </div>

        <div class="settings-section">
          <h3>Zona de riesgo</h3>
          <p>Borrar todos los datos elimina tableros, backups y preferencias de este dispositivo. No se puede deshacer.</p>
          <button class="btn danger" data-action="clear-data">${icon("trash")} Borrar todos los datos</button>
        </div>

        <div class="settings-section">
          <h3>Acerca de Kanso</h3>
          <p>Kanso 0.5 · Base offline-first con cuenta opcional. Sin service_role, sin telemetría y con datos locales en este dispositivo.</p>
          <div class="local-badge">${icon("cloudOff")}<span>Modo local activo</span></div>
        </div>
      </div>
      <div class="modal-foot">
        <button class="btn primary" data-action="close-settings">Hecho</button>
      </div>
    </div>
  `;
}

function renderHelpModal() {
  const rows = [
    ["Buscar / comandos", ["Ctrl", "K"]],
    ["Nueva tarjeta", ["N"]],
    ["Nuevo tablero", ["B"]],
    ["Vista tablero / tabla", ["1", "2"]],
    ["Enfocar búsqueda", ["F"]],
    ["Deshacer", ["Ctrl", "Z"]],
    ["Rehacer", ["Ctrl", "Shift", "Z"]],
    ["Guardar tarjeta", ["Ctrl", "Enter"]],
    ["Cerrar", ["Esc"]],
    ["Ayuda", ["?"]],
  ];
  return `
    <div class="overlay" data-action="close-help"></div>
    <div class="modal" role="dialog" aria-modal="true" aria-label="Ayuda y atajos">
      <div class="modal-head">
        <h2>Ayuda y atajos</h2>
        <button class="icon-btn" data-action="close-help" aria-label="Cerrar">${icon("x")}</button>
      </div>
      <div class="modal-body">
        <div class="shortcut-grid">
          ${rows
            .map(
              ([label, keys]) => `
                <div class="shortcut-row">
                  <span>${label}</span>
                  <span class="shortcut-keys">${keys.map((key) => `<kbd>${key}</kbd>`).join("")}</span>
                </div>`,
            )
            .join("")}
        </div>
        <p class="modal-text" style="margin-top:14px">Kanso funciona 100% offline. Los cambios se guardan en IndexedDB y se respaldan en el navegador.</p>
      </div>
      <div class="modal-foot">
        <button class="btn primary" data-action="close-help">Entendido</button>
      </div>
    </div>
  `;
}

function renderConfirm() {
  const confirm = ui.confirm;
  if (!confirm) return "";
  return `
    <div class="overlay" data-action="close-confirm"></div>
    <div class="modal" role="dialog" aria-modal="true" aria-label="Confirmación">
      <div class="modal-head">
        <h2>${escapeHtml(confirm.title || "Confirmar")}</h2>
        <button class="icon-btn" data-action="close-confirm" aria-label="Cerrar">${icon("x")}</button>
      </div>
      <div class="modal-body">
        <p class="modal-text">${escapeHtml(confirm.message || "¿Continuar?")}</p>
      </div>
      <div class="modal-foot">
        <button class="btn" data-action="close-confirm">Cancelar</button>
        <button class="btn ${confirm.danger ? "danger" : "primary"}" data-action="confirm-yes">${escapeHtml(confirm.confirmLabel || "Confirmar")}</button>
      </div>
    </div>
  `;
}

/* ------------------------------------------------------------------ */
/* Command palette                                                     */
/* ------------------------------------------------------------------ */

function getCommands() {
  const state = store.getViewState();
  const board = store.getActiveBoard();
  const firstColumn = board?.columns[0];
  const commands = [
    {
      group: "Crear",
      icon: "plus",
      label: "Nueva tarjeta",
      hint: "N",
      run: () => {
        ui.view = "board";
        if (firstColumn) startAddCard(firstColumn.id);
      },
    },
    {
      group: "Crear",
      icon: "columns",
      label: "Nueva columna",
      run: () => {
        ui.view = "board";
        ui.addingColumn = true;
        ui.focusSelector = "#new-column-input";
        render();
      },
    },
    {
      group: "Crear",
      icon: "board",
      label: "Nuevo tablero",
      hint: "B",
      run: () => openNewBoard(),
    },
    {
      group: "Vista",
      icon: "board",
      label: "Vista tablero",
      hint: "1",
      run: () => {
        ui.view = "board";
        render();
      },
    },
    {
      group: "Vista",
      icon: "table",
      label: "Vista tabla",
      hint: "2",
      run: () => {
        ui.view = "table";
        render();
      },
    },
    {
      group: "Datos",
      icon: "download",
      label: "Exportar copia JSON",
      run: exportData,
    },
    {
      group: "Datos",
      icon: "upload",
      label: "Importar copia JSON",
      run: () => document.querySelector("#import-file")?.click(),
    },
    {
      group: "Apariencia",
      icon: state.theme === "dark" ? "sun" : "moon",
      label: state.theme === "dark" ? "Cambiar a tema claro" : "Cambiar a tema oscuro",
      run: () => store.setTheme(state.theme === "dark" ? "light" : "dark"),
    },
    {
      group: "Ayuda",
      icon: "help",
      label: "Atajos de teclado",
      hint: "?",
      run: () => openHelp(),
    },
    {
      group: "Ayuda",
      icon: "settings",
      label: "Ajustes y backups",
      run: () => openSettings(),
    },
  ];

  for (const item of state.boards) {
    commands.push({
      group: "Ir a tablero",
      icon: "board",
      label: `${item.emoji || "🗂️"} ${item.name}`,
      run: () => store.selectBoard(item.id),
    });
  }
  for (const tag of state.tags) {
    commands.push({
      group: "Filtrar por etiqueta",
      icon: "tag",
      label: tag.label,
      run: () => {
        ui.tagFilter = tag.id;
        ui.showFilters = true;
        render();
      },
    });
  }
  for (const member of state.members) {
    commands.push({
      group: "Filtrar por persona",
      icon: "user",
      label: member.name,
      run: () => {
        ui.assignee = member.id;
        render();
      },
    });
  }
  return commands;
}

function visibleCommands() {
  const query = ui.commandQuery.trim().toLowerCase();
  const commands = getCommands();
  if (!query) return commands;
  return commands.filter((command) => {
    const haystack = [
      command.group,
      command.label,
      translateText(command.group, "en"),
      translateText(command.label, "en"),
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(query);
  });
}

function renderCommand() {
  return `
    <div class="overlay" data-action="close-command"></div>
    <div class="command" role="dialog" aria-modal="true" aria-label="Comandos de Kanso">
      <div class="command-input-wrap">
        ${icon("search", 17)}
        <input id="command-input" class="command-input" data-command-input value="${escapeAttr(ui.commandQuery)}" placeholder="Busca una acción, tablero o etiqueta⬦" autocomplete="off" />
        <kbd>Esc</kbd>
      </div>
      <div class="command-list" id="command-list">${renderCommandList()}</div>
      <div class="command-foot">
        <span><kbd>↑</kbd><kbd>↓</kbd> navegar</span>
        <span><kbd>↵</kbd> ejecutar</span>
        <span style="margin-left:auto">Kanso · local</span>
      </div>
    </div>
  `;
}

function refreshCommandList() {
  const list = document.querySelector("#command-list");
  if (!list) return;
  list.innerHTML = renderCommandList();
  translateDom(list, getLanguage());
  const active = document.querySelector(".command-item.active");
  active?.scrollIntoView({ block: "nearest" });
}

function renderCommandList() {
  const commands = visibleCommands();
  if (commands.length === 0) {
    return `<div class="command-empty">No hay comandos que coincidan.</div>`;
  }
  if (ui.commandIndex >= commands.length) ui.commandIndex = commands.length - 1;
  if (ui.commandIndex < 0) ui.commandIndex = 0;

  let index = 0;
  let lastGroup = "";
  const html = [];
  for (const command of commands) {
    if (command.group !== lastGroup) {
      html.push(`<div class="command-group">${escapeHtml(command.group)}</div>`);
      lastGroup = command.group;
    }
    html.push(`
      <button class="command-item ${index === ui.commandIndex ? "active" : ""}" data-action="command-run" data-index="${index}">
        ${icon(command.icon, 15)}
        <span>${escapeHtml(command.label)}</span>
        ${command.hint ? `<span class="hint">${escapeHtml(command.hint)}</span>` : ""}
      </button>
    `);
    index += 1;
  }
  return html.join("");
}

/* ------------------------------------------------------------------ */
/* Eventos globales                                                    */
/* ------------------------------------------------------------------ */

function bindGlobalEvents() {
  document.addEventListener("click", onClick);
  document.addEventListener("input", onInput);
  document.addEventListener("change", onChange);
  document.addEventListener("keydown", onKeyDown);
  document.addEventListener("dragstart", onDragStart);
  document.addEventListener("dragover", onDragOver);
  document.addEventListener("drop", onDrop);
  document.addEventListener("dragend", cleanupDrag);
  document.addEventListener("dragleave", (event) => {
    if (!event.relatedTarget) cleanupDrag();
  });
}

function onClick(event) {
  const actionEl = event.target.closest("[data-action]");
  if (!actionEl) {
    if (ui.addMenu || ui.boardMenu || ui.columnMenu) {
      ui.addMenu = false;
      ui.boardMenu = false;
      ui.columnMenu = null;
      render();
    }
    return;
  }

  const action = actionEl.dataset.action;
  const id = actionEl.dataset.id;
  const columnId = actionEl.dataset.col;
  const state = store.getViewState();
  const board = store.getActiveBoard();

  if (action !== "open-card") ui.justDragged = false;

  switch (action) {
    case "select-first-board":
      if (state.boards[0]) store.selectBoard(state.boards[0].id);
      break;
    case "select-board":
      if (id) store.selectBoard(id);
      break;
    case "my-work": {
      const me = state.members[0];
      ui.assignee = me && ui.assignee === me.id ? null : me?.id || null;
      ui.tagFilter = null;
      ui.view = "board";
      render();
      toast(ui.assignee ? "Mostrando tus tarjetas" : "Filtro quitado", "info");
      break;
    }
    case "toggle-sidebar":
      ui.sidebarOpen = !ui.sidebarOpen;
      render();
      break;
    case "open-command":
      openCommand();
      break;
    case "close-command":
      closeCommand();
      break;
    case "command-run":
      runCommand(Number(actionEl.dataset.index));
      break;
    case "set-view":
      ui.view = actionEl.dataset.view === "table" ? "table" : "board";
      render();
      break;
    case "toggle-theme":
      store.setTheme(state.theme === "dark" ? "light" : "dark");
      break;
    case "set-theme":
      store.setTheme(actionEl.dataset.theme);
      break;
    case "set-language": {
      const language = actionEl.dataset.lang === "en" ? "en" : "es";
      setLanguage(language);
      store.setLanguage(language);
      break;
    }
    case "toggle-language": {
      const language = getLanguage() === "es" ? "en" : "es";
      setLanguage(language);
      store.setLanguage(language);
      break;
    }
    case "toggle-filters":
      ui.showFilters = !ui.showFilters;
      render();
      break;
    case "filter-tag":
      ui.tagFilter = ui.tagFilter === id ? null : id;
      ui.showFilters = true;
      render();
      break;
    case "filter-assignee":
      ui.assignee = ui.assignee === id ? null : id;
      ui.showFilters = true;
      render();
      break;
    case "clear-query":
      ui.query = "";
      syncSearchInputs("");
      refreshContent();
      break;
    case "clear-filters":
      ui.query = "";
      ui.tagFilter = null;
      ui.assignee = null;
      ui.showFilters = false;
      syncSearchInputs("");
      render();
      break;
    case "rename-board":
      ui.renamingBoard = true;
      ui.boardMenu = false;
      ui.focusSelector = "#board-title-input";
      render();
      break;
    case "toggle-star":
      if (board) store.updateBoard(board.id, { starred: !board.starred });
      break;
    case "board-menu":
      ui.boardMenu = !ui.boardMenu;
      ui.addMenu = false;
      ui.columnMenu = null;
      render();
      break;
    case "delete-board":
      ui.boardMenu = false;
      askDeleteBoard(board);
      break;
    case "open-add-menu":
      ui.addMenu = !ui.addMenu;
      ui.boardMenu = false;
      ui.columnMenu = null;
      render();
      break;
    case "add-menu-card":
      ui.addMenu = false;
      if (board?.columns[0]) startAddCard(board.columns[0].id);
      break;
    case "add-menu-column":
      ui.addMenu = false;
      ui.view = "board";
      ui.addingColumn = true;
      ui.focusSelector = "#new-column-input";
      render();
      break;
    case "add-card":
      if (columnId) startAddCard(columnId);
      break;
    case "cancel-add-card":
      ui.addingTo = null;
      render();
      break;
    case "create-card":
      createCardFromInput();
      break;
    case "column-menu":
      ui.columnMenu = ui.columnMenu === columnId ? null : columnId;
      ui.addMenu = false;
      ui.boardMenu = false;
      render();
      break;
    case "rename-column":
      ui.renamingColumn = columnId;
      ui.columnMenu = null;
      ui.focusSelector = "#column-title-input";
      render();
      break;
    case "move-column-left":
      if (board && columnId) store.moveColumn(board.id, columnId, -1);
      ui.columnMenu = null;
      render();
      break;
    case "move-column-right":
      if (board && columnId) store.moveColumn(board.id, columnId, 1);
      ui.columnMenu = null;
      render();
      break;
    case "delete-column":
      ui.columnMenu = null;
      askDeleteColumn(board, columnId);
      break;
    case "add-column":
      ui.addingColumn = true;
      ui.focusSelector = "#new-column-input";
      render();
      break;
    case "cancel-add-column":
      ui.addingColumn = false;
      render();
      break;
    case "create-column":
      createColumnFromInput();
      break;
    case "open-card":
      if (ui.justDragged) break;
      if (id) openCard(id);
      break;
    case "close-drawer":
      closeDrawer();
      break;
    case "save-card":
      saveDraft();
      break;
    case "delete-card":
      askDeleteCard();
      break;
    case "draft-toggle-assignee":
      if (ui.draft && id) {
        ui.draft.assignees = ui.draft.assignees.includes(id)
          ? ui.draft.assignees.filter((memberId) => memberId !== id)
          : [...ui.draft.assignees, id];
        ui.draftDirty = true;
        refreshDrawer();
      }
      break;
    case "draft-toggle-tag":
      if (ui.draft && id) {
        ui.draft.tags = ui.draft.tags.includes(id)
          ? ui.draft.tags.filter((tagId) => tagId !== id)
          : [...ui.draft.tags, id];
        ui.draftDirty = true;
        refreshDrawer();
      }
      break;
    case "draft-toggle-task":
      if (ui.draft && id) {
        const task = ui.draft.tasks.find((item) => item.id === id);
        if (task) task.done = !task.done;
        ui.draftDirty = true;
        refreshDrawer();
      }
      break;
    case "draft-delete-task":
      if (ui.draft && id) {
        ui.draft.tasks = ui.draft.tasks.filter((item) => item.id !== id);
        ui.draftDirty = true;
        refreshDrawer();
      }
      break;
    case "draft-add-task":
      addDraftTask();
      break;
    case "draft-add-comment":
      addDraftComment();
      break;
    case "create-workspace":
      createWorkspace();
      break;
    case "open-new-board":
      openNewBoard();
      break;
    case "close-new-board":
      ui.newBoard = false;
      render();
      break;
    case "pick-emoji":
      ui.newBoardDraft.emoji = actionEl.dataset.emoji;
      render();
      break;
    case "pick-color":
      ui.newBoardDraft.color = actionEl.dataset.color;
      render();
      break;
    case "create-board":
      createBoard();
      break;
    case "open-members":
      openMembers();
      break;
    case "close-members":
      ui.members = false;
      render();
      break;
    case "pick-member-color":
      ui.memberDraft.color = actionEl.dataset.color;
      render();
      break;
    case "add-member":
      addMember();
      break;
    case "remove-member":
      askRemoveMember(id);
      break;
    case "edit-member":
      startMemberEdit(id);
      break;
    case "pick-member-edit-color":
      ui.memberEditDraft.color = actionEl.dataset.color;
      render();
      break;
    case "save-member":
      saveMemberEdit();
      break;
    case "cancel-member-edit":
      ui.memberEditId = null;
      render();
      break;
    case "open-tags":
      openTags();
      break;
    case "close-tags":
      ui.tags = false;
      ui.tagEditId = null;
      render();
      break;
    case "pick-tag-color":
      ui.tagDraft.color = actionEl.dataset.color;
      ui.tagDraft.bg = actionEl.dataset.bg;
      render();
      break;
    case "pick-tag-edit-color":
      ui.tagEditDraft.color = actionEl.dataset.color;
      ui.tagEditDraft.bg = actionEl.dataset.bg;
      render();
      break;
    case "add-tag":
      addTagFromInput();
      break;
    case "edit-tag":
      startTagEdit(id);
      break;
    case "save-tag":
      saveTagEdit();
      break;
    case "cancel-tag-edit":
      ui.tagEditId = null;
      render();
      break;
    case "delete-tag":
      askDeleteTag(id);
      break;
    case "open-auth":
      openAuth(actionEl.dataset.mode || "login");
      break;
    case "close-auth":
      closeAuth();
      break;
    case "auth-submit":
      void submitAuth();
      break;
    case "auth-mode":
      authUi.mode = actionEl.dataset.authMode === "register" ? "register" : "login";
      authUi.error = "";
      authUi.message = "";
      render();
      requestAnimationFrame(() => document.querySelector("#auth-email")?.focus());
      break;
    case "logout-auth":
      void logoutAuth();
      break;
    case "open-settings":
      openSettings();
      break;
    case "close-settings":
      ui.settings = false;
      render();
      break;
    case "open-help":
      openHelp();
      break;
    case "close-help":
      ui.help = false;
      render();
      break;
    case "export-data":
      exportData();
      break;
    case "open-import":
      document.querySelector("#import-file")?.click();
      break;
    case "retry-save":
      store.retrySave().then((ok) => {
        toast(
          ok ? "Guardado restaurado" : "El guardado sigue fallando",
          ok ? "success" : "error",
        );
      });
      break;
    case "create-backup":
      store.createBackup("manual").then((ok) => {
        toast(ok ? "Backup creado" : "No se pudo crear el backup", ok ? "success" : "error");
        void refreshBackups();
      });
      break;
    case "restore-backup":
      askRestoreBackup(Number(id));
      break;
    case "clear-data":
      askClearData();
      break;
    case "close-confirm":
      ui.confirm = null;
      render();
      break;
    case "confirm-yes": {
      const callback = ui.confirm?.onConfirm;
      ui.confirm = null;
      if (typeof callback === "function") callback();
      else render();
      break;
    }
    default:
      break;
  }
}

function onInput(event) {
  const target = event.target;
  if (target.matches("[data-auth-field]")) {
    authUi.draft[target.dataset.authField] = target.value;
    return;
  }
  if (target.matches("[data-search]")) {
    ui.query = target.value;
    syncSearchInputs(target.value);
    refreshContent();
    return;
  }
  if (target.matches("[data-command-input]")) {
    ui.commandQuery = target.value;
    ui.commandIndex = 0;
    refreshCommandList();
    return;
  }
  if (target.matches("[data-new-board-name]")) {
    ui.newBoardDraft.name = target.value;
    return;
  }
  if (target.matches("[data-new-workspace-name]")) {
    ui.newWorkspaceDraft = target.value;
    return;
  }
  if (target.matches("[data-member-name]")) {
    ui.memberDraft.name = target.value;
    return;
  }
  if (target.matches("[data-member-edit-name]")) {
    ui.memberEditDraft.name = target.value;
    return;
  }
  if (target.matches("[data-tag-name]")) {
    ui.tagDraft.label = target.value;
    return;
  }
  if (target.matches("[data-tag-edit-name]")) {
    ui.tagEditDraft.label = target.value;
    return;
  }
  if (target.matches("[data-draft]")) {
    if (!ui.draft) return;
    const field = target.dataset.draft;
    if (field === "dueDate") {
      ui.draft.dueDate = target.value || null;
    } else if (field === "columnId" || field === "priority") {
      ui.draft[field] = target.value;
    } else {
      ui.draft[field] = target.value;
    }
    ui.draftDirty = true;
  }
}

function onChange(event) {
  const target = event.target;
  if (target.matches("[data-workspace-select]")) {
    if (store.setActiveWorkspace(target.value)) {
      ui.drawer = null;
      ui.draft = null;
      ui.tagFilter = null;
      ui.assignee = null;
      ui.query = "";
      ui.view = "board";
      ui.members = false;
      ui.tags = false;
      ui.settings = false;
      ui.confirm = null;
      render();
    }
    return;
  }
  if (target.matches("[data-import-file]")) {
    void handleImportFile(event);
    return;
  }
  if (target.matches("[data-board-title]")) {
    commitBoardRename(target.value);
    return;
  }
  if (target.matches("[data-column-title]")) {
    commitColumnRename(target.dataset.col, target.value);
    return;
  }
  if (target.matches("[data-member-edit-role]")) {
    ui.memberEditDraft.role = target.value;
    return;
  }
  if (target.matches("[data-draft]")) {
    if (!ui.draft) return;
    const field = target.dataset.draft;
    ui.draft[field] = target.value;
    ui.draftDirty = true;
    if (field === "dueDate" && target.value === "") ui.draft.dueDate = null;
  }
}

/* ------------------------------------------------------------------ */
/* Teclado                                                             */
/* ------------------------------------------------------------------ */

function onKeyDown(event) {
  const target = event.target;
  const isTyping =
    target.matches("input, textarea, select, [contenteditable='true']") ||
    target.isContentEditable;
  const meta = event.ctrlKey || event.metaKey;

  if (
    authUi.open &&
    event.key === "Enter" &&
    target.matches("[data-auth-field]")
  ) {
    event.preventDefault();
    void submitAuth();
    return;
  }

  if (event.key === "Escape") {
    if (authUi.open) {
      closeAuth();
      event.preventDefault();
      return;
    }
    if (ui.commandOpen) {
      closeCommand();
      event.preventDefault();
      return;
    }
    if (ui.confirm) {
      ui.confirm = null;
      render();
      event.preventDefault();
      return;
    }
    if (ui.tags) {
      if (ui.tagEditId) {
        ui.tagEditId = null;
      } else {
        ui.tags = false;
      }
      render();
      event.preventDefault();
      return;
    }
    if (ui.members) {
      if (ui.memberEditId) {
        ui.memberEditId = null;
      } else {
        ui.members = false;
      }
      render();
      event.preventDefault();
      return;
    }
    if (ui.settings) {
      ui.settings = false;
      render();
      event.preventDefault();
      return;
    }
    if (ui.help) {
      ui.help = false;
      render();
      event.preventDefault();
      return;
    }
    if (ui.newBoard) {
      ui.newBoard = false;
      render();
      event.preventDefault();
      return;
    }
    if (ui.drawer) {
      closeDrawer();
      event.preventDefault();
      return;
    }
    if (ui.renamingBoard || ui.renamingColumn || ui.addingTo || ui.addingColumn) {
      ui.renamingBoard = false;
      ui.renamingColumn = null;
      ui.addingTo = null;
      ui.addingColumn = false;
      render();
      event.preventDefault();
      return;
    }
    if (ui.addMenu || ui.boardMenu || ui.columnMenu) {
      ui.addMenu = false;
      ui.boardMenu = false;
      ui.columnMenu = null;
      render();
      event.preventDefault();
      return;
    }
  }

  if (meta && event.key.toLowerCase() === "k") {
    event.preventDefault();
    openCommand();
    return;
  }

  if (ui.commandOpen) {
    const commands = visibleCommands();
    if (event.key === "ArrowDown") {
      event.preventDefault();
      ui.commandIndex = Math.min(ui.commandIndex + 1, Math.max(0, commands.length - 1));
      refreshCommandList();
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      ui.commandIndex = Math.max(0, ui.commandIndex - 1);
      refreshCommandList();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      runCommand(ui.commandIndex);
      return;
    }
  }

  if (meta && event.key === "Enter" && ui.drawer) {
    event.preventDefault();
    saveDraft();
    return;
  }

  if (meta && event.key.toLowerCase() === "z" && !isTyping) {
    event.preventDefault();
    if (event.shiftKey) {
      const label = store.redo();
      if (label) {
        const translated = translateText(label, getLanguage());
        toast(
          getLanguage() === "en" ? `Redone: ${translated}` : `Rehecho: ${label}`,
          "info",
        );
      }
    } else {
      const label = store.undo();
      if (label) {
        const translated = translateText(label, getLanguage());
        toast(
          getLanguage() === "en" ? `Undone: ${translated}` : `Deshecho: ${label}`,
          "info",
        );
      }
    }
    return;
  }

  if (isTyping) {
    if (target.matches("[data-new-card-input]") && event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      createCardFromInput();
      return;
    }
    if (target.id === "new-column-input" && event.key === "Enter") {
      event.preventDefault();
      createColumnFromInput();
      return;
    }
    if (target.id === "new-task-input" && event.key === "Enter") {
      event.preventDefault();
      addDraftTask();
      return;
    }
    if (target.id === "comment-input" && event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      addDraftComment();
      return;
    }
    if (target.id === "member-name" && event.key === "Enter") {
      event.preventDefault();
      addMember();
      return;
    }
    if (target.id === "member-edit-name" && event.key === "Enter") {
      event.preventDefault();
      saveMemberEdit();
      return;
    }
    if (target.id === "tag-name" && event.key === "Enter") {
      event.preventDefault();
      addTagFromInput();
      return;
    }
    if (target.id === "tag-edit-name" && event.key === "Enter") {
      event.preventDefault();
      saveTagEdit();
      return;
    }
    if (target.matches("[data-board-title]") && event.key === "Enter") {
      event.preventDefault();
      commitBoardRename(target.value);
      return;
    }
    if (target.matches("[data-column-title]") && event.key === "Enter") {
      event.preventDefault();
      commitColumnRename(target.dataset.col, target.value);
      return;
    }
    return;
  }

  if (event.key === "Enter" || event.key === " ") {
    const card = target.closest(".card");
    if (card && !ui.drawer) {
      event.preventDefault();
      openCard(card.dataset.id);
      return;
    }
  }

  switch (event.key.toLowerCase()) {
    case "n":
      event.preventDefault();
      if (store.getActiveBoard()?.columns[0]) {
        startAddCard(store.getActiveBoard().columns[0].id);
      }
      break;
    case "b":
      event.preventDefault();
      openNewBoard();
      break;
    case "1":
      event.preventDefault();
      ui.view = "board";
      render();
      break;
    case "2":
      event.preventDefault();
      ui.view = "table";
      render();
      break;
    case "f":
      event.preventDefault();
      document.querySelector("[data-search]")?.focus();
      break;
    case "?":
      event.preventDefault();
      openHelp();
      break;
    default:
      break;
  }
}

/* ------------------------------------------------------------------ */
/* Acciones de UI                                                      */
/* ------------------------------------------------------------------ */

function openCommand() {
  ui.commandOpen = true;
  ui.commandQuery = "";
  ui.commandIndex = 0;
  ui.addMenu = false;
  ui.boardMenu = false;
  ui.columnMenu = null;
  ui.focusSelector = "#command-input";
  render();
}

function closeCommand() {
  ui.commandOpen = false;
  render();
}

function runCommand(index) {
  const commands = visibleCommands();
  const command = commands[index];
  if (!command) return;
  ui.commandOpen = false;
  ui.commandQuery = "";
  render();
  command.run();
}

function startAddCard(columnId) {
  if (!columnId) return;
  if (ui.drawer) closeDrawer();
  ui.addingTo = columnId;
  ui.addingColumn = false;
  ui.view = "board";
  ui.focusSelector = "#new-card-input";
  render();
}

function createCardFromInput() {
  const input = document.querySelector("#new-card-input");
  const title = input?.value?.trim();
  const columnId = ui.addingTo;
  if (!title) {
    toast("Escribe un título para la tarjeta", "error");
    input?.focus();
    return;
  }
  const board = store.getActiveBoard();
  if (!board || !columnId) return;
  store.addCard(board.id, columnId, { title });
  requestAnimationFrame(() => {
    const next = document.querySelector("#new-card-input");
    if (next) {
      next.value = "";
      next.focus();
    }
  });
}

function createColumnFromInput() {
  const input = document.querySelector("#new-column-input");
  const name = input?.value?.trim();
  if (!name) {
    toast("Escribe un nombre para la columna", "error");
    input?.focus();
    return;
  }
  const board = store.getActiveBoard();
  if (!board) return;
  ui.addingColumn = false;
  store.addColumn(board.id, name);
  toast("Columna creada");
}

function commitBoardRename(value) {
  const board = store.getActiveBoard();
  const name = String(value || "").trim();
  ui.renamingBoard = false;
  if (board && name && name !== board.name) {
    store.updateBoard(board.id, { name });
  } else {
    render();
  }
}

function commitColumnRename(columnId, value) {
  const board = store.getActiveBoard();
  const name = String(value || "").trim();
  ui.renamingColumn = null;
  if (board && columnId && name) {
    store.updateColumn(board.id, columnId, { name });
  } else {
    render();
  }
}

function openCard(cardId) {
  if (ui.drawer && ui.draftDirty) {
    saveDraft();
  }
  const found = store.getCard(cardId);
  if (!found) return;
  ui.drawer = cardId;
  ui.draft = clone(found.card);
  ui.draft.columnId = found.column.id;
  ui.draftDirty = false;
  ui.addMenu = false;
  ui.boardMenu = false;
  ui.columnMenu = null;
  render();
}

function refreshDrawer() {
  const root = document.querySelector("#drawer-root");
  if (!root || !ui.drawer) return;
  const scroll = document.querySelector("#drawer-body")?.scrollTop || 0;
  root.innerHTML = renderDrawer(store.getViewState());
  translateDom(root, getLanguage());
  requestAnimationFrame(() => {
    const body = document.querySelector("#drawer-body");
    if (body) body.scrollTop = scroll;
  });
  runPendingFocus();
}

function saveDraft() {
  if (!ui.drawer || !ui.draft) return;
  const found = store.getCard(ui.drawer);
  if (!found) {
    ui.drawer = null;
    ui.draft = null;
    ui.draftDirty = false;
    render();
    return;
  }
  const draft = ui.draft;
  const title = String(draft.title || "").trim() || "Sin título";
  const patch = {
    title,
    description: String(draft.description || ""),
    tags: [...draft.tags],
    assignees: [...draft.assignees],
    dueDate: draft.dueDate || null,
    priority: PRIORITY[draft.priority] ? draft.priority : "medium",
    tasks: draft.tasks,
    comments: draft.comments,
  };
  store.updateCardAndMove(found.card.id, patch, draft.columnId || found.column.id);
  ui.drawer = null;
  ui.draft = null;
  ui.draftDirty = false;
  render();
  toast("Cambios guardados");
}

function closeDrawer() {
  if (!ui.drawer) return;
  if (ui.draftDirty) {
    saveDraft();
    return;
  }
  ui.drawer = null;
  ui.draft = null;
  ui.draftDirty = false;
  render();
}

function addDraftTask() {
  const input = document.querySelector("#new-task-input");
  const text = input?.value?.trim();
  if (!text || !ui.draft) return;
  ui.draft.tasks.push({ id: `task_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, text, done: false });
  ui.draftDirty = true;
  ui.focusSelector = "#new-task-input";
  refreshDrawer();
}

function addDraftComment() {
  const input = document.querySelector("#comment-input");
  const text = input?.value?.trim();
  if (!text || !ui.draft) return;
  const state = store.getViewState();
  const author = state.members[0];
  if (!author) {
    toast("Añade un miembro antes de comentar", "error");
    return;
  }
  ui.draft.comments.push({
    id: `comment_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    authorId: author.id,
    text,
    createdAt: new Date().toISOString(),
  });
  ui.draftDirty = true;
  ui.focusSelector = "#comment-input";
  refreshDrawer();
}

function openMembers() {
  if (ui.drawer) closeDrawer();
  const state = store.getViewState();
  ui.members = true;
  ui.memberEditId = null;
  ui.memberDraft = {
    name: "",
    color: BOARD_COLORS[state.members.length % BOARD_COLORS.length],
  };
  ui.settings = false;
  ui.help = false;
  ui.newBoard = false;
  ui.tags = false;
  ui.tagEditId = null;
  ui.addMenu = false;
  ui.boardMenu = false;
  ui.focusSelector = "#member-name";
  render();
}

function addMember() {
  const name = ui.memberDraft.name.trim();
  if (!name) {
    toast("Escribe un nombre para el miembro", "error");
    document.querySelector("#member-name")?.focus();
    return;
  }
  const members = store.getViewState().members;
  if (members.some((member) => member.name.toLowerCase() === name.toLowerCase())) {
    toast("Ese miembro ya existe", "error");
    document.querySelector("#member-name")?.focus();
    return;
  }
  ui.memberDraft.name = "";
  ui.focusSelector = "#member-name";
  store.addMember({ name, color: ui.memberDraft.color });
  toast("Miembro añadido");
}

function askRemoveMember(memberId) {
  const state = store.getViewState();
  const member = state.members.find((item) => item.id === memberId);
  if (!member) return;
  if (state.members.length <= 1) {
    toast("Debe quedar al menos un miembro", "error");
    return;
  }
  let assigned = 0;
  for (const board of state.boards) {
    for (const column of board.columns) {
      for (const card of column.cards) {
        if (card.assignees.includes(member.id)) assigned += 1;
      }
    }
  }
  ui.confirm = {
    title: "Eliminar miembro",
    message:
      assigned > 0
        ? `“${member.name}” dejará de ser miembro. Sus ${assigned} ${assigned === 1 ? "tarjeta asignada quedará" : "tarjetas asignadas quedarán"} sin responsable.`
        : `“${member.name}” dejará de ser miembro del espacio.`,
    confirmLabel: "Eliminar",
    danger: true,
    onConfirm: () => {
      if (ui.assignee === member.id) ui.assignee = null;
      store.deleteMember(member.id);
      toast("Miembro eliminado");
    },
  };
  render();
}

function startMemberEdit(memberId) {
  const member = store.getViewState().members.find((item) => item.id === memberId);
  if (!member) return;
  ui.memberEditId = memberId;
  ui.memberEditDraft = {
    name: member.name,
    role: member.role || "Miembro",
    color: member.color,
  };
  ui.focusSelector = "#member-edit-name";
  render();
}

function saveMemberEdit() {
  const state = store.getViewState();
  const member = state.members.find((item) => item.id === ui.memberEditId);
  if (!member) return;
  const name = ui.memberEditDraft.name.trim();
  if (!name) {
    toast("Escribe un nombre para el miembro", "error");
    document.querySelector("#member-edit-name")?.focus();
    return;
  }
  if (
    state.members.some(
      (item) => item.id !== member.id && item.name.toLowerCase() === name.toLowerCase(),
    )
  ) {
    toast("Ese miembro ya existe", "error");
    document.querySelector("#member-edit-name")?.focus();
    return;
  }
  ui.memberEditId = null;
  store.updateMember(member.id, {
    name,
    role: ui.memberEditDraft.role,
    color: ui.memberEditDraft.color,
  });
  toast("Miembro actualizado");
}

function openTags() {
  if (ui.drawer) closeDrawer();
  ui.tags = true;
  ui.tagEditId = null;
  ui.tagDraft = { label: "", color: TAG_COLORS[0].color, bg: TAG_COLORS[0].bg };
  ui.settings = false;
  ui.members = false;
  ui.help = false;
  ui.newBoard = false;
  ui.addMenu = false;
  ui.boardMenu = false;
  ui.focusSelector = "#tag-name";
  render();
}

function addTagFromInput() {
  const label = ui.tagDraft.label.trim();
  if (!label) {
    toast("Escribe un nombre para la etiqueta", "error");
    document.querySelector("#tag-name")?.focus();
    return;
  }
  const tags = store.getViewState().tags;
  if (tags.some((tag) => tag.label.toLowerCase() === label.toLowerCase())) {
    toast("Esa etiqueta ya existe", "error");
    document.querySelector("#tag-name")?.focus();
    return;
  }
  ui.tagDraft.label = "";
  ui.focusSelector = "#tag-name";
  store.addTag({
    label,
    color: ui.tagDraft.color,
    bg: ui.tagDraft.bg,
  });
  toast("Etiqueta añadida");
}

function startTagEdit(tagId) {
  const tag = store.getViewState().tags.find((item) => item.id === tagId);
  if (!tag) return;
  ui.tagEditId = tagId;
  ui.tagEditDraft = {
    label: tag.label,
    color: tag.color,
    bg: tag.bg,
  };
  ui.focusSelector = "#tag-edit-name";
  render();
}

function saveTagEdit() {
  const tag = store.getViewState().tags.find((item) => item.id === ui.tagEditId);
  if (!tag) return;
  const label = ui.tagEditDraft.label.trim();
  if (!label) {
    toast("Escribe un nombre para la etiqueta", "error");
    document.querySelector("#tag-edit-name")?.focus();
    return;
  }
  if (
    store
      .getState()
      .tags.some(
        (item) =>
          item.id !== tag.id && item.label.toLowerCase() === label.toLowerCase(),
      )
  ) {
    toast("Esa etiqueta ya existe", "error");
    document.querySelector("#tag-edit-name")?.focus();
    return;
  }
  ui.tagEditId = null;
  store.updateTag(tag.id, {
    label,
    color: ui.tagEditDraft.color,
    bg: ui.tagEditDraft.bg,
  });
  toast("Etiqueta actualizada");
}

function askDeleteTag(tagId) {
  const state = store.getViewState();
  const tag = state.tags.find((item) => item.id === tagId);
  if (!tag) return;
  let used = 0;
  for (const board of state.boards) {
    for (const column of board.columns) {
      for (const card of column.cards) {
        if (card.tags.includes(tag.id)) used += 1;
      }
    }
  }
  ui.confirm = {
    title: "Eliminar etiqueta",
    message:
      used > 0
        ? `“${tag.label}” se quitará de ${used} ${used === 1 ? "tarjeta" : "tarjetas"}.`
        : `“${tag.label}” se eliminará del espacio.`,
    confirmLabel: "Eliminar",
    danger: true,
    onConfirm: () => {
      if (ui.tagFilter === tag.id) ui.tagFilter = null;
      store.deleteTag(tag.id);
      toast("Etiqueta eliminada");
    },
  };
  render();
}

function openNewBoard() {
  ui.newBoard = true;
  ui.newBoardDraft = { name: "", emoji: "🚀", color: "#6d5efc" };
  ui.addMenu = false;
  ui.boardMenu = false;
  ui.settings = false;
  ui.members = false;
  ui.tags = false;
  ui.tagEditId = null;
  ui.focusSelector = "#new-board-name";
  render();
}

function createBoard() {
  const name = ui.newBoardDraft.name.trim();
  if (!name) {
    toast("Escribe un nombre para el tablero", "error");
    document.querySelector("#new-board-name")?.focus();
    return;
  }
  ui.newBoard = false;
  store.addBoard({
    name,
    emoji: ui.newBoardDraft.emoji,
    color: ui.newBoardDraft.color,
  });
  toast("Tablero creado");
}

function createWorkspace() {
  const name = ui.newWorkspaceDraft.trim();
  if (!name) {
    toast("Escribe un nombre para el espacio", "error");
    document.querySelector("#new-workspace-name")?.focus();
    return;
  }
  const id = store.addWorkspace(name);
  if (!id) return;
  ui.newWorkspaceDraft = "";
  ui.settings = false;
  ui.drawer = null;
  ui.draft = null;
  ui.tagFilter = null;
  ui.assignee = null;
  ui.query = "";
  ui.view = "board";
  render();
  toast("Espacio creado");
}

async function loadCloudContext() {
  if (!authState.session) return;
  authState.loading = true;
  try {
    const context = await auth.loadAccountContext(authState.session);
    authState.profile = context?.profile || null;
    authState.workspaces = context?.workspaces || [];
    authState.error = "";
  } catch (error) {
    authState.error = error?.message || "No se pudo consultar Supabase.";
  } finally {
    authState.loading = false;
    if (ui.settings) render();
  }
}

function openAuth(mode = "login") {
  authUi.open = true;
  authUi.mode = mode === "register" ? "register" : "login";
  authUi.error = "";
  authUi.message = "";
  authUi.busy = false;
  render();
  requestAnimationFrame(() => document.querySelector("#auth-email")?.focus());
}

function closeAuth() {
  authUi.open = false;
  authUi.busy = false;
  authUi.error = "";
  authUi.message = "";
  render();
}

async function activateAuthSession(session) {
  if (!session?.user?.id) {
    throw new Error("Supabase no devolvió un usuario válido.");
  }
  const account = ensureLocalAccount(
    session.user.id,
    session.user.email || "Cuenta Kanso",
  );
  if (!account) {
    throw new Error("No se pudo guardar la cuenta local de Kanso.");
  }
  if (!setActiveAccountId(session.user.id)) {
    throw new Error("No se pudo activar la cuenta local de Kanso.");
  }
  window.location.reload();
}

async function submitAuth() {
  if (authUi.busy) return;
  authUi.error = "";
  authUi.message = "";
  const email = authUi.draft.email.trim();
  const password = authUi.draft.password;
  const displayName = authUi.draft.displayName.trim();
  if (!email || !email.includes("@")) {
    authUi.error = "Escribe un email válido.";
    render();
    return;
  }
  if (password.length < 6) {
    authUi.error = "La contraseña debe tener al menos 6 caracteres.";
    render();
    return;
  }
  if (!supabaseConfigured()) {
    authUi.error = "Supabase no está configurado en esta instalación.";
    render();
    return;
  }

  authUi.busy = true;
  render();
  try {
    if (authUi.mode === "register") {
      const result = await auth.signUp({ email, password, displayName });
      if (result.needsConfirmation) {
        authUi.message =
          "Cuenta creada. Revisa tu email para confirmarla y luego inicia sesión.";
        authUi.mode = "login";
        return;
      }
      await activateAuthSession(result.session);
      return;
    }
    const session = await auth.signIn({ email, password });
    await activateAuthSession(session);
  } catch (error) {
    authUi.error = error?.message || "No se pudo completar la autenticación.";
  } finally {
    authUi.busy = false;
    if (authUi.open) render();
  }
}

async function logoutAuth() {
  if (authUi.busy) return;
  authUi.busy = true;
  render();
  try {
    await auth.signOut(authState.session);
  } finally {
    await auth.clearSession();
    setActiveAccountId("anonymous");
    window.location.reload();
  }
}

function openSettings() {
  ui.settings = true;
  ui.help = false;
  ui.newBoard = false;
  ui.members = false;
  ui.tags = false;
  ui.tagEditId = null;
  ui.addMenu = false;
  ui.boardMenu = false;
  render();
  void refreshBackups();
}

async function refreshBackups() {
  ui.backups = await listBackups();
  if (ui.settings) render();
}

function openHelp() {
  ui.help = true;
  ui.settings = false;
  ui.newBoard = false;
  ui.members = false;
  ui.tags = false;
  ui.tagEditId = null;
  ui.addMenu = false;
  ui.boardMenu = false;
  render();
}

function exportData() {
  const name = `kanso-backup-${todayISO()}.json`;
  downloadText(name, store.exportJSON());
  toast("Copia exportada");
}

async function handleImportFile(event) {
  const input = event.target;
  const file = input.files?.[0];
  if (!file) return;
  try {
    const text = await readFileText(file);
    const parsed = store.parseImport(text);
    input.value = "";
    const boardCount = parsed.boards.length;
    ui.confirm = {
      title: "Importar copia",
      message: `Se reemplazarán los datos actuales por ${boardCount} ${boardCount === 1 ? "tablero" : "tableros"} del archivo. Se creará un backup antes de continuar.`,
      confirmLabel: "Importar y reemplazar",
      danger: true,
      onConfirm: async () => {
        await syncEngine.clearPending();
        store.replaceState(parsed);
        ui.settings = false;
        render();
        toast("Copia importada");
      },
    };
    render();
  } catch (error) {
    input.value = "";
    toast(error?.message || "No se pudo importar el archivo", "error");
  }
}

function askDeleteCard() {
  if (!ui.drawer) return;
  const found = store.getCard(ui.drawer);
  if (!found) return;
  ui.confirm = {
    title: "Eliminar tarjeta",
    message: `“${found.card.title}” se eliminará de este tablero. Puedes deshacerlo con Ctrl+Z.`,
    confirmLabel: "Eliminar",
    danger: true,
    onConfirm: () => {
      store.deleteCard(found.card.id);
      ui.drawer = null;
      ui.draft = null;
      ui.draftDirty = false;
      render();
      toast("Tarjeta eliminada");
    },
  };
  render();
}

function askDeleteColumn(board, columnId) {
  const column = board?.columns.find((item) => item.id === columnId);
  if (!column) return;
  ui.confirm = {
    title: "Eliminar columna",
    message: `Se eliminarán “${column.name}” y sus ${column.cards.length} ${column.cards.length === 1 ? "tarjeta" : "tarjetas"}. Puedes deshacerlo con Ctrl+Z.`,
    confirmLabel: "Eliminar",
    danger: true,
    onConfirm: () => {
      store.deleteColumn(board.id, columnId);
      toast("Columna eliminada");
    },
  };
  render();
}

function askDeleteBoard(board) {
  if (!board) return;
  if (store.getViewState().boards.length <= 1) {
    toast("Debe quedar al menos un tablero", "error");
    return;
  }
  ui.confirm = {
    title: "Eliminar tablero",
    message: `“${board.name}” y todas sus tarjetas se eliminarán. Puedes deshacerlo con Ctrl+Z.`,
    confirmLabel: "Eliminar tablero",
    danger: true,
    onConfirm: () => {
      store.deleteBoard(board.id);
      toast("Tablero eliminado");
    },
  };
  render();
}

function askRestoreBackup(id) {
  ui.confirm = {
    title: "Restaurar backup",
    message: "Se reemplazarán los datos actuales por los del backup. Se creará un backup del estado actual antes de restaurar.",
    confirmLabel: "Restaurar",
    onConfirm: async () => {
      const data = await restoreBackup(id);
      if (!data) {
        toast("No se pudo leer el backup", "error");
        return;
      }
      await syncEngine.clearPending();
      store.replaceState(data);
      ui.settings = false;
      render();
      toast("Backup restaurado");
    },
  };
  render();
}

function askClearData() {
  ui.confirm = {
    title: "Borrar todos los datos",
    message: "Se eliminarán todos los tableros, backups y preferencias de este dispositivo. No se puede deshacer.",
    confirmLabel: "Borrar todo",
    danger: true,
    onConfirm: async () => {
      await clearAllData();
      window.location.reload();
    },
  };
  render();
}

/* ------------------------------------------------------------------ */
/* Búsqueda / contenido                                                */
/* ------------------------------------------------------------------ */

function syncSearchInputs(value) {
  document.querySelectorAll("[data-search]").forEach((input) => {
    if (input.value !== value) input.value = value;
  });
}

function refreshContent() {
  const state = store.getViewState();
  const board = store.getActiveBoard();
  if (!board) return;
  const content = document.querySelector("#content");
  if (content) {
    content.innerHTML =
      ui.view === "board" ? renderBoard(board, state) : renderTable(board, state);
  }
  const filterBar = document.querySelector("#filter-bar");
  if (filterBar) {
    const wrapper = document.createElement("div");
    wrapper.innerHTML = renderFilterBar(state);
    const newBar = wrapper.firstElementChild;
    if (newBar) filterBar.replaceWith(newBar);
  }
  if (content) translateDom(content, getLanguage());
  const updatedFilterBar = document.querySelector("#filter-bar");
  if (updatedFilterBar) translateDom(updatedFilterBar, getLanguage());
}

/* ------------------------------------------------------------------ */
/* Helpers de render                                                   */
/* ------------------------------------------------------------------ */

function avatar(member, size = "") {
  if (!member) return "";
  const label = member.initials || initials(member.name);
  return `<span class="avatar ${size}" style="--avatar:${safeColor(member.color)}" title="${escapeAttr(member.name)}">${escapeHtml(label)}</span>`;
}

function tagChip(tag) {
  return `<span class="tag" style="--tag-bg:${safeColor(tag.bg, "#eef2ff")};--tag-color:${safeColor(tag.color)}">${escapeHtml(tag.label)}</span>`;
}

function formatDateTime(timestamp) {
  try {
    return new Intl.DateTimeFormat(getLocale(), {
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(timestamp));
  } catch {
    return "";
  }
}

/* ------------------------------------------------------------------ */
/* Drag & drop                                                         */
/* ------------------------------------------------------------------ */

function onDragStart(event) {
  const card = event.target.closest(".card");
  if (!card || filterActive()) {
    event.preventDefault();
    return;
  }
  ui.draggedCardId = card.dataset.id;
  ui.dragFromColumn = card.dataset.col;
  ui.justDragged = true;
  card.classList.add("dragging");
  const list = card.closest(".card-list");
  if (list) list.classList.add("dragging-list");
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", card.dataset.id);
  }
}

function onDragOver(event) {
  if (!ui.draggedCardId) return;
  const list = event.target.closest(".card-list");
  if (!list) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "move";

  document.querySelectorAll(".column.drag-over").forEach((column) => {
    column.classList.remove("drag-over");
  });
  list.closest(".column")?.classList.add("drag-over");

  let placeholder = list.querySelector(".drop-placeholder");
  if (!placeholder) {
    placeholder = document.createElement("div");
    placeholder.className = "drop-placeholder";
  }
  const cards = [...list.querySelectorAll(".card:not(.dragging)")];
  const after = cards.find((card) => {
    const rect = card.getBoundingClientRect();
    return event.clientY < rect.top + rect.height / 2;
  });
  if (after) list.insertBefore(placeholder, after);
  else list.appendChild(placeholder);
}

function onDrop(event) {
  if (!ui.draggedCardId) return;
  const list = event.target.closest(".card-list");
  if (!list) {
    cleanupDrag();
    return;
  }
  event.preventDefault();
  const placeholder = list.querySelector(".drop-placeholder");
  const children = [...list.children].filter(
    (element) => element.classList.contains("card") || element.classList.contains("drop-placeholder"),
  );
  const index = placeholder ? children.indexOf(placeholder) : children.filter((el) => el.classList.contains("card")).length;
  const targetColumn = list.dataset.dropCol;
  const board = store.getActiveBoard();
  if (board && targetColumn) {
    store.moveCard(ui.draggedCardId, board.id, targetColumn, index);
    toast("Tarjeta movida", "info");
  }
  cleanupDrag();
}

function cleanupDrag() {
  document.querySelectorAll(".drop-placeholder").forEach((element) => element.remove());
  document.querySelectorAll(".card.dragging").forEach((element) => {
    element.classList.remove("dragging");
  });
  document.querySelectorAll(".column.drag-over").forEach((column) => {
    column.classList.remove("drag-over");
  });
  document.querySelectorAll(".card-list.dragging-list").forEach((list) => {
    list.classList.remove("dragging-list");
  });
  ui.draggedCardId = null;
  ui.dragFromColumn = null;
  ui.justDragged = true;
  setTimeout(() => {
    ui.justDragged = false;
  }, 300);
}

/* ------------------------------------------------------------------ */
/* Toasts y PWA                                                        */
/* ------------------------------------------------------------------ */

function toast(message, type = "success") {
  const root = document.querySelector("#toast-root");
  if (!root) {
    console.log(`[Kanso] ${message}`);
    return;
  }
  const id = ++ui.toastId;
  const toastIcon = type === "error" ? "x" : type === "info" ? "sparkles" : "checkCircle";
  root.innerHTML = `<div class="toast ${type}" role="status">${icon(toastIcon, 14)}<span>${escapeHtml(message)}</span></div>`;
  translateDom(root, getLanguage());
  clearTimeout(ui.toastTimer);
  ui.toastTimer = setTimeout(() => {
    if (ui.toastId === id) root.innerHTML = "";
  }, 3200);
}

function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  if (!location.protocol.startsWith("http")) return;
  const register = () => {
    navigator.serviceWorker.register("./sw.js").catch((error) => {
      console.warn("Kanso: service worker no registrado.", error);
    });
  };
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}

/* ------------------------------------------------------------------ */

boot().catch((error) => {
  console.error("Kanso: error de arranque.", error);
  const root = document.getElementById("app");
  if (root) {
    root.innerHTML = `
      <div class="empty-state" style="height:100vh">
        <span class="empty-icon">${icon("x", 22)}</span>
        <h2>No se pudo iniciar Kanso</h2>
        <p>${escapeHtml(error?.message || "Error desconocido")}</p>
        <button class="btn" onclick="location.reload()">Reintentar</button>
      </div>
    `;
  }
});

