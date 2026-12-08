import { useEffect, useRef } from 'react';

/**
 * 一条窗口级快捷键。
 * - `key` 为单个字符时按大小写不敏感匹配（'j' 同时匹配 'J'），
 *   否则按 `KeyboardEvent.key` 精确匹配（如 'Escape'）。
 * - `mod: true` 表示必须同时按 ⌘/Ctrl；不带 mod 的快捷键在按下 ⌘/Ctrl 时一律不触发，
 *   所以 Ctrl/Cmd + R、Ctrl/Cmd + K 之类的浏览器快捷键不会被抢。
 */
export interface KeyboardShortcut {
  key: string;
  handler: () => void;
  mod?: boolean;
  /** 只有确实覆盖了浏览器默认行为时才置 true。 */
  preventDefault?: boolean;
}

export interface UseKeyboardShortcutsOptions {
  enabled?: boolean;
}

const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (EDITABLE_TAGS.has(target.tagName)) return true;
  return Boolean(target.closest('[contenteditable=""],[contenteditable="true"]'));
}

/** 统一的 Modal 都带 aria-modal，用它判断"当前是否有弹窗"，避免快捷键穿透弹窗。 */
function hasOpenDialog(): boolean {
  return document.querySelector('[aria-modal="true"]') !== null;
}

/**
 * 在 window 上监听键盘的轻量快捷键 hook（不引入 hotkeys 依赖）。
 *
 * 触发条件（任一不满足就忽略按键）：
 * 1. 焦点不在 input / textarea / select / contenteditable 内；
 * 2. 当前没有 aria-modal="true" 的弹窗；
 * 3. 没有按 ⌘/Ctrl（除非该快捷键声明了 mod），没有按 Alt，不在输入法合成中。
 */
export function useKeyboardShortcuts(
  shortcuts: readonly KeyboardShortcut[],
  { enabled = true }: UseKeyboardShortcutsOptions = {},
): void {
  const shortcutsRef = useRef<readonly KeyboardShortcut[]>(shortcuts);
  useEffect(() => {
    shortcutsRef.current = shortcuts;
  });

  useEffect(() => {
    if (!enabled) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      if (event.altKey) return;
      if (isEditableTarget(event.target)) return;
      if (hasOpenDialog()) return;

      const withMod = event.metaKey || event.ctrlKey;
      for (const shortcut of shortcutsRef.current) {
        if (Boolean(shortcut.mod) !== withMod) continue;
        const matched =
          shortcut.key.length === 1
            ? event.key.toLowerCase() === shortcut.key.toLowerCase()
            : event.key === shortcut.key;
        if (!matched) continue;
        if (shortcut.preventDefault) event.preventDefault();
        shortcut.handler();
        return;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enabled]);
}
