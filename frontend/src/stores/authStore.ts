import { create } from 'zustand';
import { clearStoredTokens, restoreStoredSession } from '../api/client';
import type { User } from '../types/api';

const SESSION_USER_KEY = 'lai_lcs_session_user';

function loadSessionUser(): User | null {
  try {
    const raw = sessionStorage.getItem(SESSION_USER_KEY);
    if (!raw) return null;
    const user = JSON.parse(raw) as User;
    if (user?.id && restoreStoredSession(user.id)) return user;
    clearStoredTokens();
    sessionStorage.removeItem(SESSION_USER_KEY);
    return null;
  } catch {
    return null;
  }
}

interface AuthState {
  user: User | null;
  setUser: (user: User) => void;
  logout: () => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  user: loadSessionUser(),
  setUser: (user) => {
    try {
      sessionStorage.setItem(SESSION_USER_KEY, JSON.stringify(user));
    } catch {
      // Ignore storage restrictions
    }
    set({ user });
  },
  logout: () => {
    clearStoredTokens();
    try {
      sessionStorage.removeItem(SESSION_USER_KEY);
    } catch {
      // Ignore
    }
    set({ user: null });
  },
}));
