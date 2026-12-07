// Fixture de demostración para tests y herramientas de desarrollo.
// No debe importarse desde el flujo de producción: js/initial-state.js es el
// estado inicial real de una cuenta nueva.
import { dateOffset, uid } from "./utils.js";

const now = () => new Date().toISOString();

function makeCard({
  key,
  title,
  description = "",
  tags = [],
  assignees = [],
  dueDate = null,
  priority = "medium",
  tasks = [],
  comments = [],
  progress = 0,
}) {
  const stamp = now();
  return {
    id: uid("card"),
    key,
    title,
    description,
    tags,
    assignees,
    dueDate,
    priority,
    progress,
    tasks: tasks.map((task) => ({
      id: uid("task"),
      text: task.text,
      done: Boolean(task.done),
    })),
    comments: comments.map((comment) => ({
      id: uid("comment"),
      authorId: comment.authorId,
      text: comment.text,
      createdAt: comment.createdAt || stamp,
    })),
    createdAt: stamp,
    updatedAt: stamp,
  };
}

export function createSeedState() {
  const members = [
    { id: "m_marce", name: "Marce Rivas", initials: "MR", color: "#6d5efc", role: "Owner" },
    { id: "m_ana", name: "Ana Torres", initials: "AT", color: "#ec4899", role: "Editor" },
    { id: "m_leo", name: "Leo Vidal", initials: "LV", color: "#0ea5e9", role: "Editor" },
    { id: "m_sofia", name: "Sofía Paz", initials: "SP", color: "#f59e0b", role: "Miembro" },
  ];

  const tags = [
    { id: "t_open", label: "Open", color: "#16a34a", bg: "#dcfce7" },
    { id: "t_tofu", label: "TOFU", color: "#db2777", bg: "#fce7f3" },
    { id: "t_mofu", label: "MOFU", color: "#7c3aed", bg: "#ede9fe" },
    { id: "t_bofu", label: "BOFU", color: "#2563eb", bg: "#dbeafe" },
    { id: "t_important", label: "Importante", color: "#b45309", bg: "#fef3c7" },
    { id: "t_urgent", label: "Urgente", color: "#dc2626", bg: "#fee2e2" },
    { id: "t_progress", label: "En curso", color: "#0284c7", bg: "#e0f2fe" },
    { id: "t_quick", label: "Quick win", color: "#059669", bg: "#d1fae5" },
    { id: "t_research", label: "Research", color: "#0891b2", bg: "#cffafe" },
  ];

  const marketing = {
    id: "b_marketing",
    name: "Marketing site",
    emoji: "🚀",
    color: "#6d5efc",
    starred: true,
    description:
      "Lanzamiento del nuevo sitio: investigación, briefs de contenido y producción.",
    columns: [
      {
        id: "col_research",
        name: "Research",
        color: "#8b5cf6",
        cards: [
          makeCard({
            key: "KAN-101",
            title: "Ways to get a slipping project back on track",
            description:
              "Recopilar tácticas para recuperar proyectos retrasados. Priorizar las que se puedan aplicar en una semana.",
            tags: ["t_open", "t_tofu"],
            assignees: ["m_ana", "m_marce"],
            dueDate: dateOffset(2),
            priority: "high",
            tasks: [
              { text: "Entrevistar a 3 project managers", done: true },
              { text: "Sintetizar patrones comunes", done: true },
              { text: "Escribir borrador de artículo", done: false },
            ],
            comments: [
              {
                authorId: "m_ana",
                text: "Tengo dos entrevistas agendadas para el jueves.",
                createdAt: new Date(Date.now() - 1000 * 60 * 60 * 26).toISOString(),
              },
              {
                authorId: "m_marce",
                text: "Perfecto. Sumemos una sección de checklist accionable.",
                createdAt: new Date(Date.now() - 1000 * 60 * 60 * 5).toISOString(),
              },
            ],
          }),
          makeCard({
            key: "KAN-102",
            title: "Top Asana alternatives",
            description:
              "Comparativa honesta: Kanso, Linear, Height, Focalboard y Notion. Enfocar en equipos pequeños.",
            tags: ["t_important", "t_bofu"],
            assignees: ["m_leo"],
            dueDate: dateOffset(5),
            priority: "medium",
            tasks: [
              { text: "Definir criterios de comparación", done: true },
              { text: "Validar precios y límites", done: false },
            ],
            comments: [
              {
                authorId: "m_leo",
                text: "Propongo una tabla con offline, precio y self-host.",
                createdAt: new Date(Date.now() - 1000 * 60 * 60 * 8).toISOString(),
              },
            ],
          }),
          makeCard({
            key: "KAN-115",
            title: "Customer interview synthesis",
            description:
              "Agrupar hallazgos de las 8 entrevistas y convertirlos en oportunidades priorizadas.",
            tags: ["t_research", "t_open"],
            assignees: ["m_sofia"],
            dueDate: dateOffset(6),
            priority: "medium",
            tasks: [
              { text: "Etiquetar citas clave", done: true },
              { text: "Agrupar por tema", done: false },
              { text: "Priorizar oportunidades", done: false },
            ],
            comments: [
              {
                authorId: "m_sofia",
                text: "Ya subí las notas al documento compartido.",
                createdAt: new Date(Date.now() - 1000 * 60 * 60 * 12).toISOString(),
              },
            ],
          }),
        ],
      },
      {
        id: "col_content",
        name: "Content brief",
        color: "#ec4899",
        cards: [
          makeCard({
            key: "KAN-103",
            title: "Tools for entrepreneurs",
            description:
              "Brief para la guía de herramientas. Tono cercano, ejemplos reales y enlaces a plantillas.",
            tags: ["t_mofu"],
            assignees: ["m_marce", "m_sofia"],
            dueDate: dateOffset(4),
            priority: "high",
            tasks: [
              { text: "Definir ángulo y audiencia", done: true },
              { text: "Listar 8 herramientas", done: false },
              { text: "Escribir introducción", done: false },
              { text: "Revisar CTAs", done: false },
            ],
            comments: [
              {
                authorId: "m_sofia",
                text: "¿Incluimos una sección de errores comunes?",
                createdAt: new Date(Date.now() - 1000 * 60 * 60 * 30).toISOString(),
              },
            ],
          }),
          makeCard({
            key: "KAN-104",
            title: "What are OKRs?",
            description:
              "Explicar OKRs con un ejemplo de equipo de producto. Evitar jerga y cerrar con plantilla descargable.",
            tags: ["t_tofu"],
            assignees: ["m_ana"],
            dueDate: dateOffset(7),
            priority: "low",
            tasks: [],
            progress: 20,
            comments: [],
          }),
          makeCard({
            key: "KAN-116",
            title: "Newsletter launch sequence",
            description:
              "Secuencia de 3 correos para anunciar el nuevo sitio. Medir apertura y clic en el primer envío.",
            tags: ["t_mofu", "t_important"],
            assignees: ["m_ana", "m_leo"],
            dueDate: dateOffset(8),
            priority: "high",
            tasks: [
              { text: "Definir asunto del correo 1", done: true },
              { text: "Escribir cuerpo del correo 1", done: true },
              { text: "Diseñar correo 2", done: false },
              { text: "Configurar automatización", done: false },
            ],
            comments: [
              {
                authorId: "m_ana",
                text: "El primer correo ya está en revisión.",
                createdAt: new Date(Date.now() - 1000 * 60 * 60 * 6).toISOString(),
              },
              {
                authorId: "m_leo",
                text: "Sugiero un CTA único por correo.",
                createdAt: new Date(Date.now() - 1000 * 60 * 60 * 4).toISOString(),
              },
            ],
          }),
        ],
      },
      {
        id: "col_production",
        name: "Production",
        color: "#0ea5e9",
        cards: [
          makeCard({
            key: "KAN-105",
            title: "How to automate your weekly review",
            description:
              "Artículo + vídeo corto. Mostrar un flujo real con recordatorios y una plantilla de revisión.",
            tags: ["t_progress", "t_urgent"],
            assignees: ["m_leo", "m_marce"],
            dueDate: dateOffset(-1),
            priority: "urgent",
            tasks: [
              { text: "Guion del vídeo", done: true },
              { text: "Grabar pantalla", done: true },
              { text: "Edición", done: true },
              { text: "Miniaturas", done: false },
              { text: "Publicar y medir", done: false },
            ],
            comments: [
              {
                authorId: "m_leo",
                text: "La edición está lista; falta la miniatura.",
                createdAt: new Date(Date.now() - 1000 * 60 * 60 * 3).toISOString(),
              },
            ],
          }),
          makeCard({
            key: "KAN-106",
            title: "Project management templates",
            description:
              "Empaquetar 3 plantillas: lanzamiento, sprint y revisión semanal. Deben importarse en Kanso.",
            tags: ["t_quick"],
            assignees: ["m_sofia"],
            dueDate: dateOffset(9),
            priority: "medium",
            tasks: [
              { text: "Diseñar plantilla de sprint", done: false },
              { text: "Probar importación", done: false },
            ],
            comments: [],
          }),
          makeCard({
            key: "KAN-117",
            title: "Landing page QA",
            description:
              "Revisar la nueva landing en desktop y móvil: enlaces, formularios, accesibilidad y velocidad.",
            tags: ["t_progress", "t_quick"],
            assignees: ["m_sofia", "m_ana"],
            dueDate: dateOffset(2),
            priority: "high",
            tasks: [
              { text: "Revisar enlaces y CTAs", done: true },
              { text: "Probar formulario", done: true },
              { text: "Auditar contraste", done: true },
              { text: "Medir Lighthouse", done: false },
            ],
            comments: [
              {
                authorId: "m_sofia",
                text: "Encontré un enlace roto en el footer; lo corregí.",
                createdAt: new Date(Date.now() - 1000 * 60 * 60 * 2).toISOString(),
              },
            ],
          }),
        ],
      },
    ],
  };

  const product = {
    id: "b_product",
    name: "Product roadmap",
    emoji: "🧭",
    color: "#0ea5e9",
    starred: false,
    description: "Lo que viene para Kanso: offline-first, sync y experiencia de teclado.",
    columns: [
      {
        id: "col_backlog",
        name: "Backlog",
        color: "#94a3b8",
        cards: [
          makeCard({
            key: "KAN-107",
            title: "Sync offline-first (Fase 1)",
            description:
              "Outbox local, IDs de cliente, secuencia del servidor y resolución last-write-wins por campo.",
            tags: ["t_important", "t_progress"],
            assignees: ["m_marce", "m_leo"],
            dueDate: dateOffset(10),
            priority: "high",
            tasks: [
              { text: "Modelo de datos con timestamps", done: true },
              { text: "Cola de cambios local", done: true },
              { text: "Endpoint de pull", done: false },
              { text: "Pruebas de conflicto", done: false },
            ],
            comments: [],
          }),
          makeCard({
            key: "KAN-108",
            title: "Vista de métricas",
            description:
              "WIP, pendientes, vencidas, cumplimiento, lead time y throughput por tablero.",
            tags: ["t_research"],
            assignees: ["m_marce"],
            dueDate: dateOffset(14),
            priority: "low",
            tasks: [
              { text: "Definir fórmulas", done: false },
              { text: "Prototipo visual", done: false },
              { text: "Validar con datos reales", done: false },
            ],
            comments: [],
          }),
        ],
      },
      {
        id: "col_doing",
        name: "In progress",
        color: "#6d5efc",
        cards: [
          makeCard({
            key: "KAN-109",
            title: "Command palette",
            description:
              "Ctrl+K para crear tarjetas, cambiar de tablero, exportar y navegar sin ratón.",
            tags: ["t_quick"],
            assignees: ["m_ana"],
            dueDate: dateOffset(3),
            priority: "medium",
            tasks: [
              { text: "Diseñar acciones", done: true },
              { text: "Implementar atajos", done: true },
            ],
            comments: [],
          }),
          makeCard({
            key: "KAN-110",
            title: "Archivo CSV",
            description:
              "Exportar tarjetas finalizadas, retirarlas del tablero y conservar un histórico sin duplicados.",
            tags: ["t_bofu"],
            assignees: ["m_sofia"],
            dueDate: dateOffset(6),
            priority: "medium",
            tasks: [
              { text: "Definir columnas del CSV", done: true },
              { text: "Implementar dedupe", done: false },
            ],
            comments: [],
          }),
        ],
      },
      {
        id: "col_review",
        name: "Review",
        color: "#f59e0b",
        cards: [
          makeCard({
            key: "KAN-111",
            title: "Onboarding",
            description:
              "Primeros 5 minutos: crear tablero, ejemplo guiado y atajos esenciales.",
            tags: ["t_open"],
            assignees: ["m_leo"],
            dueDate: dateOffset(-3),
            priority: "high",
            tasks: [{ text: "Guion de bienvenida", done: false }],
            comments: [],
          }),
        ],
      },
      {
        id: "col_done",
        name: "Done",
        color: "#16a34a",
        cards: [],
      },
    ],
  };

  const personal = {
    id: "b_personal",
    name: "Personal",
    emoji: "🌱",
    color: "#059669",
    starred: false,
    description: "Una lista simple para lo importante fuera del trabajo.",
    columns: [
      {
        id: "col_today",
        name: "Hoy",
        color: "#16a34a",
        cards: [
          makeCard({
            key: "KAN-112",
            title: "Revisar suscripciones",
            description: "Cancelar las que no uso y mover las anuales a una sola tarjeta.",
            tags: ["t_quick"],
            assignees: ["m_marce"],
            dueDate: dateOffset(0),
            priority: "low",
            tasks: [
              { text: "Listar suscripciones activas", done: true },
              { text: "Cancelar duplicadas", done: false },
            ],
            comments: [],
          }),
          makeCard({
            key: "KAN-113",
            title: "Reservar coworking",
            description: "Confirmar sala para el martes y avisar al equipo.",
            tags: ["t_urgent"],
            assignees: ["m_marce"],
            dueDate: dateOffset(1),
            priority: "urgent",
            tasks: [{ text: "Comparar dos opciones", done: false }],
            comments: [],
          }),
        ],
      },
      {
        id: "col_week",
        name: "Esta semana",
        color: "#0284c7",
        cards: [
          makeCard({
            key: "KAN-114",
            title: "Plan de lectura de diciembre",
            description: "Tres libros: uno técnico, uno de diseño y uno de ficción.",
            tags: ["t_open"],
            assignees: ["m_marce"],
            dueDate: dateOffset(12),
            priority: "low",
            tasks: [],
            progress: 10,
            comments: [],
          }),
        ],
      },
      {
        id: "col_someday",
        name: "Algún día",
        color: "#94a3b8",
        cards: [],
      },
    ],
  };

  return {
    schemaVersion: 4,
    createdAt: now(),
    updatedAt: now(),
    account: { id: "anonymous", label: "Local" },
    workspace: {
      id: "ws_local",
      name: "Kanso Studio",
      plan: "Espacio local",
    },
    workspaces: [
      {
        id: "ws_local",
        name: "Kanso Studio",
        plan: "Espacio local",
        role: "owner",
      },
    ],
    activeWorkspaceId: "ws_local",
    tombstones: [],
    members,
    tags,
    boards: [marketing, product, personal],
    activeBoardId: marketing.id,
    theme: "light",
    language: "es",
    sync: {
      deviceId: uid("device"),
      mode: "local",
      lastSyncAt: null,
    },
  };
}
