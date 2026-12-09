import { create } from 'zustand';
import type { MultiPolygon, Polygon } from 'geojson';
import type { ClassId, UUID } from '../types/api';

export const MAX_UNDO_STEPS = 30; // 契约硬约束：历史栈至少 20 步

export interface PolygonSnapshot {
  id: UUID;
  class_id: ClassId;
  geometry: Polygon | MultiPolygon;
  reason: string | null;
}

export type UndoOperation =
  | {
      type: 'create';
      label: string;
      after: PolygonSnapshot;
    }
  | {
      type: 'update';
      label: string;
      before: PolygonSnapshot;
      after: PolygonSnapshot;
      /** 这次修改是否包含几何：只改类别时回滚不能再把几何写一遍（缩远时是抽稀轮廓） */
      geometryChanged?: boolean;
    }
  | {
      type: 'delete';
      label: string;
      before: PolygonSnapshot;
    };

interface TaskUndoBucket {
  past: UndoOperation[];
  future: UndoOperation[];
}

interface UndoState {
  byTask: Record<string, TaskUndoBucket>;
  push: (taskId: string, op: UndoOperation) => void;
  popUndo: (taskId: string) => UndoOperation | null;
  pushRedo: (taskId: string, op: UndoOperation) => void;
  popRedo: (taskId: string) => UndoOperation | null;
  pushUndoAfterRedo: (taskId: string, op: UndoOperation) => void;
  remapPolygonId: (taskId: string, oldId: UUID, newId: UUID) => void;
  clearTask: (taskId: string) => void;
}

function getBucket(byTask: Record<string, TaskUndoBucket>, taskId: string): TaskUndoBucket {
  return byTask[taskId] ?? { past: [], future: [] };
}

function remapOp(op: UndoOperation, oldId: UUID, newId: UUID): UndoOperation {
  if (op.type === 'create') {
    return op.after.id === oldId
      ? { ...op, after: { ...op.after, id: newId } }
      : op;
  }
  if (op.type === 'delete') {
    return op.before.id === oldId
      ? { ...op, before: { ...op.before, id: newId } }
      : op;
  }
  return {
    ...op,
    before: op.before.id === oldId ? { ...op.before, id: newId } : op.before,
    after: op.after.id === oldId ? { ...op.after, id: newId } : op.after,
  };
}

export const useUndoStore = create<UndoState>((set, get) => ({
  byTask: {},

  push: (taskId, op) =>
    set((state) => {
      const bucket = getBucket(state.byTask, taskId);
      const nextPast = [...bucket.past, op].slice(-MAX_UNDO_STEPS);
      return {
        byTask: {
          ...state.byTask,
          [taskId]: { past: nextPast, future: [] },
        },
      };
    }),

  popUndo: (taskId) => {
    const bucket = getBucket(get().byTask, taskId);
    if (bucket.past.length === 0) return null;
    const op = bucket.past[bucket.past.length - 1];
    set((state) => {
      const cur = getBucket(state.byTask, taskId);
      return {
        byTask: {
          ...state.byTask,
          [taskId]: {
            ...cur,
            past: cur.past.slice(0, -1),
          },
        },
      };
    });
    return op;
  },

  pushRedo: (taskId, op) =>
    set((state) => {
      const cur = getBucket(state.byTask, taskId);
      return {
        byTask: {
          ...state.byTask,
          [taskId]: {
            ...cur,
            future: [...cur.future, op].slice(-MAX_UNDO_STEPS),
          },
        },
      };
    }),

  popRedo: (taskId) => {
    const bucket = getBucket(get().byTask, taskId);
    if (bucket.future.length === 0) return null;
    const op = bucket.future[bucket.future.length - 1];
    set((state) => {
      const cur = getBucket(state.byTask, taskId);
      return {
        byTask: {
          ...state.byTask,
          [taskId]: {
            ...cur,
            future: cur.future.slice(0, -1),
          },
        },
      };
    });
    return op;
  },

  pushUndoAfterRedo: (taskId, op) =>
    set((state) => {
      const cur = getBucket(state.byTask, taskId);
      return {
        byTask: {
          ...state.byTask,
          [taskId]: {
            ...cur,
            past: [...cur.past, op].slice(-MAX_UNDO_STEPS),
          },
        },
      };
    }),

  remapPolygonId: (taskId, oldId, newId) =>
    set((state) => {
      if (oldId === newId) return state;
      const cur = getBucket(state.byTask, taskId);
      return {
        byTask: {
          ...state.byTask,
          [taskId]: {
            past: cur.past.map((op) => remapOp(op, oldId, newId)),
            future: cur.future.map((op) => remapOp(op, oldId, newId)),
          },
        },
      };
    }),

  clearTask: (taskId) =>
    set((state) => ({
      byTask: {
        ...state.byTask,
        [taskId]: { past: [], future: [] },
      },
    })),
}));
