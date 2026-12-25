// Mirrored from Amavie (amavie.ai) — the reader behind amavie.ai/character-ai-export.
// Edit it in Amavie's codebase; this copy is regenerated on every sync.
import { baseName } from './media';
import { isObj, str, timeOf, type Msg, type Obj } from './fields';
import type { PickChat } from './parse';

/**
 * Выгрузка помощника — ChatGPT, Claude, DeepSeek, Grok. Весь аккаунт приходит одним файлом, а перенести человек хочет
 * один разговор: тот, где помощник был его персонажем (свой GPT, роль в обычном чате). Имён персонажей в такой выгрузке
 * нет, инструкций своего GPT — тоже: кто герой, сервис читает по его репликам и по первому сообщению человека.
 *
 * Ни один помощник свой формат не описывает; поля — по разборам настоящих выгрузок 2026 года
 * (docs/amavie/CHARACTER_IMPORT_PLAN.md §1):
 *  - ChatGPT: `conversations.json` или части `conversations-000.json`…; у разговора дерево `mapping`, показанная ветка —
 *    от `current_node` к корню, текст — `content.parts`; свой GPT — `gizmo_type: "gpt"`;
 *  - DeepSeek: то же дерево, но автора называет вид куска (`fragments`: REQUEST — человек, RESPONSE — помощник), а
 *    показанная ветка не названа;
 *  - Claude: `chat_messages` с `sender` human / assistant, ветки — `parent_message_uuid` (с весны 2026);
 *  - Grok: `prod-grok-backend.json`, `conversations[].responses[].response` с `sender`.
 *
 * 🔴 Едет один разговор, и называет его человек (`ImportChatPick`): рабочая переписка не уходит по догадке.
 */
export type AssistantApp = 'chatgpt' | 'claude' | 'deepseek' | 'grok';

export type AssistantChats = { app: AssistantApp; chats: PickChat[] };

/** Файлы разговоров в архиве помощника: ChatGPT, Claude и DeepSeek — целиком или частями, Grok — своим именем. */
const CHAT_FILE = /^(?:conversations(?:-\d+)?|prod-grok-backend)\.json$/i;

export function isAssistantChatFile(name: string): boolean {
    return CHAT_FILE.test(baseName(name));
}

/** Метки, которые приложение рисует значками, а в файле они текстом: сноски поиска, выделения (`U+E203 … U+E204`) и карточки. */
const MARKS = /\uE200[^\uE201]*\uE201|[\uE200-\uE2FF]|【[^】\n]{0,80}†[^】\n]{0,200}】|\[citation:\d+\]|<grok:render\b[\s\S]*?<\/grok:render>/g;

function line(role: 'user' | 'character', text: string, at: number): Msg | null {
    const t = text.replace(MARKS, '').trim();
    return t ? { text: t, role, name: '', at, chat: '' } : null;
}

// ── ChatGPT и DeepSeek: дерево реплик ───────────────────────────────────────

/** Дерево разговора: узлы с `message` и `children`, а не просто поле с тем же именем. */
function isTree(v: unknown): v is Obj & { mapping: Obj } {
    if (!isObj(v) || !isObj(v.mapping)) return false;
    return Object.values(v.mapping).slice(0, 5).some((n) => isObj(n) && ('message' in n || Array.isArray(n.children)));
}

/**
 * Показанная ветка, старшие первыми: от текущего узла к корню. Текущий не назван (DeepSeek) — от корня по последнему
 * ребёнку: последняя правка или переписанный ответ и есть то, что человек видел.
 */
function branchOf(mapping: Obj, current: string): Obj[] {
    const out: Obj[] = [];
    const seen = new Set<string>();
    const take = (id: string): Obj | null => {
        const n = mapping[id];
        if (!id || seen.has(id) || !isObj(n)) return null;
        seen.add(id);
        out.push(n);
        return n;
    };
    if (isObj(mapping[current])) {
        for (let n = take(current); n; n = take(str(n.parent)));
        return out.reverse();
    }
    const root = Object.keys(mapping).find((k) => {
        const n = mapping[k];
        return isObj(n) && !isObj(mapping[str(n.parent)]);
    });
    for (let n = take(root ?? ''); n;) {
        const kids: unknown[] = Array.isArray(n.children) ? n.children : [];
        n = take(str([...kids].reverse().find((k) => isObj(mapping[str(k)]))));
    }
    return out;
}

/** Куски сообщения: строки и расшифровка голоса; картинки и файлы — не слова. */
function partsText(parts: unknown): string {
    if (!Array.isArray(parts)) return '';
    return parts.map((p) => (typeof p === 'string' ? p : isObj(p) ? str(p.text) : '')).filter(Boolean).join('\n');
}

/**
 * Реплика ChatGPT. Не реплики: система и инструменты, обращение к инструменту (`recipient`), ход мысли (`channel`,
 * `thoughts`), скрытое от человека и отменённое (`weight: 0`).
 */
function gptLine(m: Obj): Msg | null {
    const role = isObj(m.author) ? str(m.author.role) : '';
    if (role !== 'user' && role !== 'assistant') return null;
    if (m.weight === 0 || (isObj(m.metadata) && m.metadata.is_visually_hidden_from_conversation === true)) return null;
    if (!['', 'all'].includes(str(m.recipient)) || !['', 'final'].includes(str(m.channel))) return null;
    const content = isObj(m.content) ? m.content : {};
    if (!['text', 'multimodal_text'].includes(str(content.content_type))) return null;
    return line(role === 'user' ? 'user' : 'character', partsText(content.parts), timeOf(m.create_time));
}

/** Реплика DeepSeek: куски REQUEST и RESPONSE; в старых выгрузках — `role` и `content` строкой. */
function deepSeekLine(m: Obj): Msg | null {
    const at = timeOf(m.inserted_at);
    if (Array.isArray(m.fragments)) {
        const said = (kind: string) => (m.fragments as unknown[])
            .map((f) => (isObj(f) && str(f.type).toUpperCase() === kind ? str(f.content) : '')).filter(Boolean).join('\n\n');
        return line('user', said('REQUEST'), at) ?? line('character', said('RESPONSE'), at);
    }
    const role = str(m.role).toUpperCase();
    return role === 'USER' || role === 'ASSISTANT' ? line(role === 'USER' ? 'user' : 'character', str(m.content), at) : null;
}

function treeChat(v: Obj & { mapping: Obj }): { app: AssistantApp; lines: Msg[] } {
    const said = branchOf(v.mapping, str(v.current_node)).map((n) => n.message).filter(isObj);
    const deepSeek = said.some((m) => 'fragments' in m || typeof m.role === 'string') || (said.length === 0 && 'inserted_at' in v);
    return { app: deepSeek ? 'deepseek' : 'chatgpt', lines: said.map(deepSeek ? deepSeekLine : gptLine).filter((m) => m !== null) };
}

// ── Claude ──────────────────────────────────────────────────────────────────

/** Реплика Claude: куски `text`; у старых выгрузок кусков нет — `text` целиком. Ход мысли и инструменты — не слова. */
function claudeLine(m: Obj): Msg | null {
    const sender = str(m.sender);
    if (sender !== 'human' && sender !== 'assistant') return null;
    const blocks = Array.isArray(m.content) ? m.content.filter(isObj) : [];
    const text = blocks.filter((b) => b.type === 'text' || b.type === 'voice_note').map((b) => str(b.text)).filter(Boolean).join('\n\n');
    return line(sender === 'human' ? 'user' : 'character', text || (blocks.length === 0 ? str(m.text) : ''), timeOf(m.created_at));
}

/** Показанная ветка Claude: от самой поздней реплики по родителям; родителей не назвали — порядок по времени. */
function claudeLines(msgs: Obj[]): Msg[] {
    const byId = new Map(msgs.map((m) => [str(m.uuid), m]));
    if (!msgs.some((m) => byId.has(str(m.parent_message_uuid)))) return msgs.map(claudeLine).filter((m) => m !== null);
    const last = msgs.reduce((a, b) => (timeOf(b.created_at) >= timeOf(a.created_at) ? b : a));
    const chain: Obj[] = [];
    const seen = new Set<Obj>();
    for (let m: Obj | undefined = last; m && !seen.has(m); m = byId.get(str(m.parent_message_uuid))) {
        seen.add(m);
        chain.push(m);
    }
    return chain.reverse().map(claudeLine).filter((m) => m !== null);
}

// ── Grok ────────────────────────────────────────────────────────────────────

/** Время Grok — запись Mongo `{ $date: { $numberLong: "…" } }`. */
function grokTime(v: unknown): number {
    const d = isObj(v) ? v.$date : v;
    return timeOf(isObj(d) ? d.$numberLong : d);
}

/** Реплики Grok — по времени; при равном времени вопрос раньше ответа. */
function grokLines(responses: unknown[]): Msg[] {
    return responses
        .map((r) => (isObj(r) && isObj(r.response) ? r.response : null))
        .map((r) => r && line(str(r.sender).toLowerCase() === 'human' ? 'user' : 'character', str(r.message), grokTime(r.create_time)))
        .filter((m) => m !== null)
        .sort((a, b) => a.at - b.at || Number(b.role === 'user') - Number(a.role === 'user'));
}

// ── Разговоры выгрузки ──────────────────────────────────────────────────────

/**
 * Свой GPT — не обычный чат и не проект (`g-p-…`); до 2025 года вид не писали, только номер. По номеру (`gptId`) узнаются
 * его другие разговоры — разговоры с тем же героем (`moreChats.ts`).
 */
function customGpt(v: Obj): { gpt: boolean; gptId: string } {
    const kind = str(v.gizmo_type);
    const gpt = kind ? kind === 'gpt' : /^g-(?!p-)/.test(str(v.gizmo_id));
    return { gpt, gptId: gpt ? str(v.gizmo_id) || str(v.conversation_template_id) : '' };
}

/** Один разговор помощника любого вида; null — это не он. */
function chatOfAssistant(v: unknown): { app: AssistantApp; id: string; title: string; gpt?: boolean; gptId?: string; lines: Msg[] } | null {
    if (isTree(v)) {
        return { ...treeChat(v), id: str(v.conversation_id) || str(v.id), title: str(v.title).trim(), ...customGpt(v) };
    }
    if (!isObj(v)) return null;
    if (Array.isArray(v.chat_messages)) {
        return { app: 'claude', id: str(v.uuid), title: str(v.name).trim(), lines: claudeLines(v.chat_messages.filter(isObj)) };
    }
    if (isObj(v.conversation) && Array.isArray(v.responses)) {
        return { app: 'grok', id: str(v.conversation.id), title: str(v.conversation.title).trim(), lines: grokLines(v.responses) };
    }
    return null;
}

/**
 * 🔴 Порядок реплик — порядок ветки, а время только подтягивается вперёд: разговор сортируют по времени и здесь
 * (`chatOf`), и на сервере, и расхождение часов на секунду поменяло бы вопрос с ответом местами.
 */
export function inOrder(lines: Msg[]): Msg[] {
    let last = 0;
    return lines.map((m) => {
        last = Math.max(last, m.at);
        return m.at === last ? m : { ...m, at: last };
    });
}

/** Свои GPT — первыми (за ними и приходят), дальше — от длинного к короткому; один разговор — одной строкой. */
export function chatsInOrder(chats: PickChat[]): PickChat[] {
    const byId = new Map<string, PickChat>();
    for (const c of chats) {
        const had = byId.get(c.id);
        if (!had || c.count > had.count) byId.set(c.id, c);
    }
    return [...byId.values()].sort((a, b) => Number(!!b.gpt) - Number(!!a.gpt) || b.count - a.count);
}

/** Разговоры помощника в разобранном JSON; null — это не выгрузка помощника. Разговор без ответа помощника не едет. */
export function assistantChatsOf(value: unknown): AssistantChats | null {
    const items: unknown[] = Array.isArray(value) ? value : isObj(value) && Array.isArray(value.conversations) ? value.conversations : [value];
    let app: AssistantApp | null = null;
    const chats: PickChat[] = [];
    items.forEach((item, i) => {
        const talk = chatOfAssistant(item);
        if (!talk) return;
        app = app ?? talk.app;
        const messages = inOrder(talk.lines);
        if (messages.length < 2 || !messages.some((m) => m.role === 'character')) return;
        chats.push({
            id: talk.id || `${talk.title}:${messages[0].at}:${i}`, count: messages.length,
            firstAt: messages[0].at, lastAt: messages[messages.length - 1].at,
            first: messages[0].text.slice(0, 160), names: [], messages,
            ...(talk.title ? { title: talk.title } : {}), ...(talk.gpt ? { gpt: true } : {}), ...(talk.gptId ? { gptId: talk.gptId } : {}),
        });
    });
    return app ? { app, chats: chatsInOrder(chats) } : null;
}
