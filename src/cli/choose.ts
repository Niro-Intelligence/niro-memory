/**
 * An arrow-key picker for the install wizard: up and down (or j and k) move, space ticks,
 * `a` ticks everything (or nothing when everything is ticked), enter confirms.
 *
 * Ported from niro-cli (src/lib/choose.js) so the two installers feel the same. No dependency:
 * raw mode on stdin plus readline's keypress events. `reduce` holds all the behaviour as a pure
 * function, so it is tested without a terminal. Without a terminal the picker answers with its
 * defaults instead of waiting for keys that will never come.
 */
import { emitKeypressEvents, clearScreenDown, moveCursor } from 'node:readline';

export interface Item {
  value: string;
  label: string;
  detail?: string;
}

export interface PickerState {
  cursor: number;
  picked: Set<number>;
  count: number;
  done: number[] | null;
}

export interface Key {
  name?: string;
  ctrl?: boolean;
}

/** One key applied to the picker. Returns the next state; `done` holds the answer. */
export function reduce(state: PickerState, key: Key | undefined): PickerState {
  const { cursor, picked, count } = state;
  const name = key?.name;
  if (name === 'up' || name === 'k') return { ...state, cursor: (cursor - 1 + count) % count };
  if (name === 'down' || name === 'j') return { ...state, cursor: (cursor + 1) % count };
  if (name === 'space') {
    const next = new Set(picked);
    if (next.has(cursor)) next.delete(cursor);
    else next.add(cursor);
    return { ...state, picked: next };
  }
  if (name === 'a') {
    const all = picked.size === count;
    return { ...state, picked: new Set(all ? [] : Array.from({ length: count }, (_, i) => i)) };
  }
  if (name === 'return' || name === 'enter') {
    // Enter with nothing ticked means "this one", the way a single-choice list reads.
    return { ...state, done: picked.size > 0 ? [...picked].sort((a, b) => a - b) : [cursor] };
  }
  return state;
}

const colour = process.stdout.isTTY === true && process.env['NO_COLOR'] === undefined;
const paint = (code: string, text: string): string => (colour ? `\x1b[${code}m${text}\x1b[0m` : text);

function render(items: Item[], state: PickerState, pad: string): string[] {
  const width = Math.max(...items.map((it) => it.label.length));
  return items.map((it, i) => {
    const here = i === state.cursor;
    const pointer = here ? paint('36', '>') : ' ';
    const box = state.picked.has(i) ? paint('32', '[x]') : '[ ]';
    const name = it.detail !== undefined ? it.label.padEnd(width) : it.label;
    const label = here ? paint('1', name) : name;
    return `${pad}${pointer} ${box} ${label}${it.detail !== undefined ? `   ${paint('2', it.detail)}` : ''}`;
  });
}

/** Ask once. Resolves to the values ticked; `initial` are ticked to begin with. */
export function chooseMany(items: Item[], initial: string[], pad = '  '): Promise<string[]> {
  let state: PickerState = {
    cursor: Math.max(0, items.findIndex((it) => initial.includes(it.value))),
    picked: new Set(items.map((it, i) => (initial.includes(it.value) ? i : -1)).filter((i) => i >= 0)),
    count: items.length,
    done: null,
  };
  const answer = (indexes: number[]): string[] => indexes.map((i) => items[i]!.value);

  const input = process.stdin;
  if (!input.isTTY) return Promise.resolve(answer(state.picked.size > 0 ? [...state.picked] : [state.cursor]));

  const out = process.stdout;
  const help = 'up/down move, space select, a all, enter confirm';
  let drawn = 0;
  const draw = (): void => {
    if (drawn > 0) {
      moveCursor(out, 0, -drawn);
      clearScreenDown(out);
    }
    const lines = [...render(items, state, pad), `${pad}${paint('2', help)}`];
    out.write(`${lines.join('\n')}\n`);
    drawn = lines.length;
  };

  return new Promise((resolve) => {
    emitKeypressEvents(input);
    const wasRaw = input.isRaw;
    input.setRawMode(true);
    input.resume();
    out.write('\x1b[?25l');
    const finish = (): void => {
      input.removeListener('keypress', onKey);
      input.setRawMode(wasRaw);
      input.pause();
      out.write('\x1b[?25h');
    };
    const onKey = (_text: string, key: Key | undefined): void => {
      if (key?.ctrl === true && key.name === 'c') {
        finish();
        out.write('\n');
        process.exit(130);
      }
      state = reduce(state, key);
      if (state.done !== null) {
        finish();
        // Collapse the list to the answer, so the terminal keeps only what was chosen.
        moveCursor(out, 0, -drawn);
        clearScreenDown(out);
        out.write(`${pad}${paint('32', 'Chosen:')} ${state.done.map((i) => items[i]!.label).join(', ')}\n`);
        resolve(answer(state.done));
        return;
      }
      draw();
    };
    input.on('keypress', onKey);
    draw();
  });
}
