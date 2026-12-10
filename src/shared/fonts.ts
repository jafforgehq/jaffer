/** The terminal fonts on offer: macOS's own Menlo and Monaco, the rest bundled with the app (styles.css). One at a time, never a list of the person's own. */
export const FONTS = ['Menlo', 'Monaco', 'JetBrains Mono', 'Fira Code', 'IBM Plex Mono'];
/** What the terminal and the block pictures get; Menlo stands behind a font that fails to load. */
export const fontStack = (name: string): string => `"${name}", Menlo, monospace`;
