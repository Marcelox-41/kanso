import { uid } from "./utils.js";

const now = () => new Date().toISOString();

/**
 * Estado inicial de una cuenta nueva.
 * No contiene tableros, tarjetas, miembros, etiquetas, comentarios ni
 * subtareas de demostración. El workspace es el contenedor mínimo necesario.
 */
export function createEmptyState() {
  const stamp = now();
  const workspace = {
    id: "ws_local",
    name: "Mi espacio",
    plan: "Espacio local",
    role: "owner",
    createdAt: stamp,
    updatedAt: stamp,
  };

  return {
    schemaVersion: 4,
    createdAt: stamp,
    updatedAt: stamp,
    account: { id: "anonymous", label: "Local" },
    workspace: {
      id: workspace.id,
      name: workspace.name,
      plan: workspace.plan,
      createdAt: workspace.createdAt,
      updatedAt: workspace.updatedAt,
    },
    workspaces: [workspace],
    activeWorkspaceId: workspace.id,
    tombstones: [],
    members: [],
    tags: [],
    boards: [],
    activeBoardId: null,
    theme: "light",
    language: "es",
    sync: {
      deviceId: uid("device"),
      mode: "local",
      lastSyncAt: null,
    },
  };
}
