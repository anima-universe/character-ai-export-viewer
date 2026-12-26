// The page around the reader: pick a file, show what is in it. Everything here runs in this browser; the reader
// (`./lib`) never sends the file anywhere.
import { plainLine, writtenParts } from './lib/asides';
import { readImportFile, type ImportPick, type PickChat } from './lib/parse';
import { ImportError, importAppName, type ImportRequest } from './lib/types';

type Line = { role: string; name: string; text: string; at: number };

const fileInput = document.getElementById('file') as HTMLInputElement;
const drop = document.getElementById('drop') as HTMLLabelElement;
const dropLabel = document.getElementById('drop-label') as HTMLSpanElement;
const errorBox = document.getElementById('error') as HTMLParagraphElement;
const result = document.getElementById('result') as HTMLElement;

const ERRORS: Record<string, string> = {
  unreadable:
    'This file could not be read. Pick the ZIP or a JSON file from your Character.AI data export, or the file you saved ' +
    'from a Perchance or Janitor AI chat. If it is that file, it is probably cut short: save it once more.',
  empty: 'No characters or chats were found in this file.',
  too_large: 'This file is too large to open here.',
  no_picture: 'This picture has no character card inside.',
  not_given: 'The device did not hand this file over. Save it on this device and pick it again.',
};

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function when(ms: number): string {
  return ms ? new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '';
}

function span(from: number, to: number): string {
  if (!from && !to) return '';
  const a = when(from);
  const b = when(to);
  return a === b || !b ? a : `${a} — ${b}`;
}

function showError(message: string): void {
  errorBox.textContent = message;
  errorBox.hidden = false;
}

/** `*asides*` in italics and `**words**` in bold, the way the chat itself showed them. */
function written(text: string): HTMLElement {
  const box = el('p', 'text');
  for (const part of writtenParts(text)) {
    let node: Node = document.createTextNode(part.text);
    for (const tag of [part.strong && 'strong', part.em && 'em'] as const) {
      if (!tag) continue;
      const wrap = document.createElement(tag);
      wrap.append(node);
      node = wrap;
    }
    box.append(node);
  }
  return box;
}

function messagesView(lines: Line[]): HTMLElement {
  const list = el('ol', 'messages');
  for (const line of lines) {
    const item = el('li', line.role === 'user' ? 'msg me' : 'msg');
    const meta = el('div', 'meta', [line.name, when(line.at)].filter(Boolean).join(' · '));
    item.append(meta, written(line.text));
    list.append(item);
  }
  return list;
}

function chatTitle(chat: PickChat): string {
  if (chat.group) return `Group chat: ${chat.group.title || chat.group.characters.join(', ') || 'Group'}`;
  return chat.names.length ? chat.names.join(', ') : 'Chat';
}

function renderPick(pick: ImportPick): void {
  result.append(el('h2', '', pick.file || 'Your export'));
  if (pick.characters.length) {
    result.append(el('h3', '', `Characters (${pick.characters.length})`));
    const names = el('ul', 'chips');
    for (const c of pick.characters) names.append(el('li', '', c.name));
    result.append(names);
  }
  const chats = [...pick.chats].sort((a, b) => b.lastAt - a.lastAt);
  result.append(el('h3', '', `Chats (${chats.length})`));
  const list = el('ul', 'chats');
  const reader = el('div', 'reader');
  for (const chat of chats) {
    const button = el('button', 'chat');
    button.type = 'button';
    button.append(
      el('strong', '', chatTitle(chat)),
      el('span', 'sub', [`${chat.count} messages`, span(chat.firstAt, chat.lastAt)].filter(Boolean).join(' · ')),
      el('span', 'first', plainLine(chat.first)),
    );
    button.addEventListener('click', () => {
      for (const b of list.querySelectorAll('button')) b.classList.toggle('on', b === button);
      reader.replaceChildren(el('h3', '', chatTitle(chat)), messagesView(chat.messages));
      reader.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    const item = el('li');
    item.append(button);
    list.append(item);
  }
  result.append(list, reader);
}

function renderRequest(request: ImportRequest): void {
  const app = importAppName(request.app);
  result.append(el('h2', '', request.file_name || 'Your file'));
  if (app) result.append(el('p', 'sub', `From ${app}`));
  if (request.card_json) {
    let card: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(request.card_json) as Record<string, unknown>;
      card = (parsed.data as Record<string, unknown>) || parsed;
    } catch {
      card = {};
    }
    const name = typeof card.name === 'string' ? card.name : '';
    const about = typeof card.description === 'string' ? card.description : '';
    if (name) result.append(el('h3', '', name));
    if (about) result.append(el('p', 'about', about));
  }
  if (request.chat?.messages.length) {
    const lines = request.chat.messages.map((m) => ({ role: m.role, name: m.name || '', text: m.text, at: m.at_ms }));
    result.append(el('h3', '', request.chat.title || `Chat (${request.chat.total} messages)`), messagesView(lines));
  } else if (request.text) {
    result.append(el('pre', 'plain', request.text));
  }
}

/** The official export arrives locked: its password is the email address of the account, in lowercase letters. */
function askPassword(file: File, wrong: boolean, typed = ''): void {
  const form = el('form', 'locked');
  const input = el('input');
  Object.assign(input, { type: 'text', inputMode: 'email', autocomplete: 'email', spellcheck: false, value: typed });
  input.setAttribute('autocapitalize', 'none');
  input.placeholder = 'name@example.com';
  input.setAttribute('aria-label', 'Archive password');
  const button = el('button', '', 'Open the archive');
  form.append(input, button);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    if (input.value.trim()) void open(file, input.value);
  });
  result.append(
    el('h2', '', 'This archive is locked with a password'),
    el(
      'p',
      '',
      'It is usually the email address of your Character.AI account, typed in lowercase letters, not the password you ' +
        'sign in with. What you type here stays on this device.',
    ),
    form,
  );
  if (wrong) {
    result.append(
      el('p', 'error', 'That did not open it. Check for a typo and try the address the export email came to.'),
    );
  }
  result.hidden = false;
  input.focus();
}

async function open(file: File, typed?: string): Promise<void> {
  errorBox.hidden = true;
  result.hidden = true;
  result.replaceChildren();
  dropLabel.textContent = `Reading ${file.name}…`;
  try {
    const reading = await readImportFile(file, typed);
    if (reading.kind === 'pick') renderPick(reading.pick);
    else if (reading.kind === 'request' && reading.whole) renderPick(reading.whole);
    else if (reading.kind === 'request') renderRequest(reading.request);
    else return showError('This archive holds only voice notes — there is no chat text to show.');
    result.hidden = false;
  } catch (e) {
    const code = e instanceof ImportError ? e.code : 'unreadable';
    if (code === 'locked' || code === 'wrong_password') askPassword(file, code === 'wrong_password', typed);
    else showError(ERRORS[code] || ERRORS.unreadable);
  } finally {
    dropLabel.textContent = 'Choose another file or drop it here';
  }
}

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  if (file) void open(file);
});
for (const type of ['dragenter', 'dragover']) {
  drop.addEventListener(type, (e) => {
    e.preventDefault();
    drop.classList.add('over');
  });
}
for (const type of ['dragleave', 'drop']) {
  drop.addEventListener(type, () => drop.classList.remove('over'));
}
drop.addEventListener('drop', (e) => {
  e.preventDefault();
  const file = (e as DragEvent).dataTransfer?.files?.[0];
  if (file) void open(file);
});
