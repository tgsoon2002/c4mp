// Theme choice (Auto / Light / Dark) to the value the page gets. Pure: no `vscode` import.
// `kind` is the numeric ColorThemeKind: Light 1, Dark 2, HighContrast 3, HighContrastLight 4.
export function themeValueFor(kind: number, choice: 'auto' | 'light' | 'dark'): 'light' | 'dark' {
  if (choice === 'light' || choice === 'dark') return choice;
  return kind === 1 || kind === 4 ? 'light' : 'dark';
}
