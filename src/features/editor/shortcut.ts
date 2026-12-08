/** Whether this is an Apple device, where CodeMirror's "Mod" and the labels below mean ⌘. */
export const apple =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);

export const runShortcut = apple
  ? { label: "⌘ Enter", keys: "⌘↵", aria: "Meta+Enter" }
  : { label: "Ctrl+Enter", keys: "Ctrl ↵", aria: "Control+Enter" };

export const formatShortcut = { label: apple ? "⇧⌥F" : "Shift+Alt+F" };

/** Switch query tabs. Not Ctrl+Page Up/Down: browsers keep those for their own tabs. */
export const nextTabShortcut = { label: apple ? "⌥Page Down" : "Alt+Page Down" };
export const previousTabShortcut = { label: apple ? "⌥Page Up" : "Alt+Page Up" };
