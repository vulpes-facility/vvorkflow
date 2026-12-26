import type { Platform } from '@/shared/lib'

/** The terminal link notice and Keyboard shortcuts use the same gestures. */
export const pointerGestures = {
  openLink: { name: 'Open a terminal link', shortcut: 'mod+Click' },
  linkMenu: { name: 'Open the terminal link menu', shortcut: 'Right-click' },
  trackedLinkMenu: {
    name: 'Open the terminal link menu when a program requests mouse reports',
    shortcut: 'Shift+right-click',
  },
  moveTab: {
    name: 'Move a tab within or between groups',
    shortcut: 'Drag a tab',
  },
  closeTab: { name: 'Close an unpinned tab', shortcut: 'Middle-click' },
  keepTab: {
    name: 'Keep a preview tab open',
    shortcut: 'Double-click the tab',
  },
  newTextFile: {
    name: 'Open a new text file in a group',
    shortcut: 'Double-click the empty tab strip',
  },
  explorerToggle: {
    name: 'Toggle an item in the Explorer selection',
    shortcut: 'mod+Click',
  },
  explorerRange: {
    name: 'Select a range in Explorer',
    shortcut: 'Shift+Click',
  },
  explorerAddRange: {
    name: 'Add a range to the Explorer selection',
    shortcut: 'mod+Shift+Click',
  },
  explorerMenu: {
    name: 'Open the menu for the Explorer selection',
    shortcut: 'Right-click',
  },
  openToSide: {
    name: 'Open a file to the side from a side bar view',
    shortcut: 'alt+Click',
  },
  addCursor: { name: 'Add a cursor in the editor', shortcut: 'alt+Click' },
  columnSelection: {
    name: 'Select a column of text in the editor',
    shortcut: 'shift+alt+Drag',
  },
  dragEntries: {
    name: 'Move Explorer entries, open files in a group or paste their paths',
    shortcut: 'Drag an entry',
  },
  copyEntries: {
    name: 'Copy Explorer entries into a folder',
    shortcut: { macos: 'alt+Drag', other: 'ctrl+Drag' },
  },
}

/** The shortcut of a gesture on `platform`. */
export const gestureShortcut = (
  shortcut: string | { macos: string; other: string },
  platform: Platform,
) =>
  typeof shortcut === 'string'
    ? shortcut
    : platform === 'macos'
      ? shortcut.macos
      : shortcut.other
