import { create } from 'zustand';

export type ToastTone = 'info' | 'success' | 'warning' | 'error';

export interface ToastMessage {
  id: string;
  tone: ToastTone;
  title: string;
  description?: string;
}

interface ToastState {
  items: ToastMessage[];
  push: (tone: ToastTone, title: string, description?: string) => void;
  dismiss: (id: string) => void;
}

export const useToastStore = create<ToastState>((set) => ({
  items: [],
  push: (tone, title, description) => {
    const id = `${Date.now()}-${Math.random().toString(16).slice(2, 7)}`;
    set((state) => ({
      items: [...state.items.slice(-3), { id, tone, title, description }],
    }));
    setTimeout(() => {
      set((state) => ({
        items: state.items.filter((item) => item.id !== id),
      }));
    }, 4200);
  },
  dismiss: (id) =>
    set((state) => ({
      items: state.items.filter((item) => item.id !== id),
    })),
}));
