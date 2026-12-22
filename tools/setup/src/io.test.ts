import { PassThrough } from 'node:stream'
import { stripVTControlCharacters } from 'node:util'
import { describe, expect, it } from 'vitest'
import { confirm, Redactor, UsageError } from './io.ts'
import { createPrompter } from './process-io.ts'

/** A terminal as readline sees it; everything echoed ends up in `shown`. */
function terminal() {
  const input = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => {} })
  const screen = { shown: '' }
  const prompter = createPrompter(input, {
    write: (text) => {
      screen.shown += text
    },
  })
  return { input, screen, prompter }
}

describe('questions in a terminal', () => {
  it('shows what is typed, but nothing of a hidden answer', async () => {
    const { input, screen, prompter } = terminal()
    const visible = prompter.ask('Tiếp tục? ')
    input.write('yes\r')
    expect(await visible).toBe('yes')
    // Proves that this terminal echoes, so the next expectation means something.
    expect(screen.shown).toContain('yes')

    screen.shown = ''
    const hidden = prompter.askHidden('Dán secret: ')
    for (const part of ['super', '-secret', '-value', '\r']) input.write(part)
    expect(await hidden).toBe('super-secret-value')
    // readline also moves the cursor to the start of the line.
    expect(stripVTControlCharacters(screen.shown)).toBe('Dán secret: \n')
  })

  it('does not bring a hidden answer back with the arrow key', async () => {
    const { input, screen, prompter } = terminal()
    const hidden = prompter.askHidden('Dán secret: ')
    input.write('super-secret-value\r')
    await hidden
    const next = prompter.ask('Tiếp tục? ')
    input.write('\u001b[A\r')
    expect(await next).toBe('')
    expect(screen.shown).not.toContain('super')
  })

  it('drops the rest of a pasted text after a hidden answer, so the shell never runs it', async () => {
    const { input, screen, prompter } = terminal()
    const hidden = prompter.askHidden('Dán secret: ')
    input.write('super-secret-value\rrest-of-paste\r')
    // The terminal hands over a long paste in pieces: this one comes after the answer is complete.
    await new Promise((resolve) => setTimeout(resolve, 50))
    input.write('more-of-paste\r')
    expect(await hidden).toBe('super-secret-value')
    const next = prompter.ask('Tiếp tục? ')
    input.write('no\r')
    expect(await next).toBe('no')
    expect(screen.shown).not.toMatch(/paste|super/)
  })

  it('takes Ctrl+C as no answer', async () => {
    const { input, prompter } = terminal()
    const answer = prompter.askHidden('Dán secret: ')
    input.write('half\u0003')
    expect(await answer).toBeNull()
  })
})

describe('questions on a pipe', () => {
  it('reads one line per question and refuses to ask for a secret it cannot hide', async () => {
    const input = new PassThrough()
    const prompter = createPrompter(input, { write: () => {} })
    input.end('một\nhai\n')
    expect(await prompter.ask('1? ')).toBe('một')
    expect(await prompter.ask('2? ')).toBe('hai')
    expect(await prompter.ask('3? ')).toBeNull()
    await expect(prompter.askHidden('secret? ')).rejects.toBeInstanceOf(UsageError)
  })
})

it('takes only an explicit yes', async () => {
  const answerWith = (answer: string | null) => confirm({ io: { ask: async () => answer } as never }, 'Ghi?')
  for (const yes of ['y', 'Y ', 'yes', 'có']) expect(await answerWith(yes)).toBe(true)
  for (const no of ['', 'n', 'không', 'yep', null]) expect(await answerWith(no)).toBe(false)
})

it('hides a secret also in the form JSON gives it, and single lines of a key', () => {
  const redactor = new Redactor()
  const key = `-----BEGIN PRIVATE KEY-----\n${'A1b2'.repeat(16)}\n${'C3d4'.repeat(8)}\n-----END PRIVATE KEY-----\n`
  redactor.add(key)
  redactor.add('short')
  redactor.add('')
  for (const text of [key, JSON.stringify({ key }), `line ${'C3d4'.repeat(8)}!`]) {
    expect(redactor.hide(text)).toContain('[đã ẩn]')
    expect(redactor.hide(text)).not.toMatch(/A1b2|C3d4/)
  }
  expect(redactor.hide('a short text')).toBe('a [đã ẩn] text')
})
