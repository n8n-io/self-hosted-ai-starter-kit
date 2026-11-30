import { accent } from './format'

/**
 * The n8n logo in half blocks, 60 columns by 5 rows: the paths of the n8n logo SVG
 * (a pink #FF91AC mark and the wordmark, in black or white) rasterised once at 60 by 10 pixels, a pixel set
 * from 30 % coverage.
 * The mark takes the first 30 columns, the wordmark starts at column 39 like in the SVG.
 */
export const LOGO_MARK = [
  '     ██       ██       ██     ',
  '     ██       ██       ██     ',
  '██████████████████████████████',
  '     ██       ██       ██     ',
  '     ██       ██       ██     ',
] as const

export const LOGO_WORDMARK = [
  '                 ▄▄▄▄▄',
  '         ▄▄▄▄▄  ██▀ ▀██ ▄▄▄▄▄',
  '         ██▀▀██  █████  ██▀▀██',
  '         ██  ██ ██▄ ▄██ ██  ██',
  '         ▀▀  ▀▀  ▀▀▀▀▀  ▀▀  ▀▀',
] as const

/** The closing line of a setup that went through */
export const READY = 'self-hosted-ai-starter-kit ready to use'

/**
 * What to run next, in the order a first run takes: the root script (like every hint) and what it does. `config`
 * says that it runs beside `dev`, which keeps its terminal, and `import` needs the n8n that `dev` starts. Every line
 * fits 80 columns.
 */
const NEXT_STEPS = [
  ['pnpm run dev', 'starts the stack'],
  ['pnpm run config', 'changes its settings, also while dev is running'],
  ['pnpm run import', 'imports the example workflows in ./export once n8n is up'],
] as const

/**
 * The lines under it: one line per command, flush with the ready line. The commands are in the accent colour
 * instead of backticks, so they read as plain text where colours are off, and padded to one width, so the
 * descriptions line up.
 */
export function nextSteps(): string[] {
  const width = Math.max(...NEXT_STEPS.map(([command]) => command.length))
  return NEXT_STEPS.map(([command, description]) => `${accent(command)}${' '.repeat(width - command.length)}  ${description}`)
}

/** The indent of the text of a clack outro, which the banner follows */
const INDENT = '   '

/** The columns the logo needs, indent included */
export const LOGO_WIDTH = INDENT.length + Math.max(...LOGO_MARK.map((mark, row) => mark.length + LOGO_WORDMARK[row]!.length))

/**
 * The lines `setup` signs off with: the logo with the mark in the accent colour and the wordmark in the
 * foreground of the terminal (the two SVGs are that pair for a light and a dark background), an empty line, the
 * ready line and the next steps with their commands in the accent colour. A terminal narrower than the logo gets the text alone, since wrapped rows
 * are no logo; a width that is not known (no tty, or a pty that reports 0 columns) gets the logo.
 */
export function renderBanner(columns: number | undefined = process.stdout.columns): string[] {
  const closing = [READY, ...nextSteps()].map(line => `${INDENT}${line}`)
  if (columns !== undefined && columns > 0 && columns < LOGO_WIDTH)
    return closing
  return [
    ...LOGO_MARK.map((mark, row) => `${INDENT}${accent(mark)}${LOGO_WORDMARK[row]}`),
    '',
    ...closing,
  ]
}
