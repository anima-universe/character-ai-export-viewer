// Mirrored from Amavie (amavie.ai) — the reader behind amavie.ai/character-ai-export.
// Edit it in Amavie's codebase; this copy is regenerated on every sync.
import { inOrder } from './assistants';
import { htmlText, isObj, personOf, PICTURE_DATA, str, timeOf, type Msg, type Obj } from './fields';
import type { ImportPick, PickCharacter, PickChat } from './parse';
import { IMPORT_LIMITS } from './types';

/**
 * Файлы Janitor AI. Кнопки «сохранить чат» у сервиса нет, и файл — это ответ, которым сайт сам открывает чат: его сохраняют
 * из вкладки Network браузера или расширением; скрипты складывают в один файл чаты всего аккаунта. Формат сервис не
 * описывает: поля — по открытому коду этих инструментов (docs/amavie/CHARACTER_IMPORT_PLAN.md §1). Видов пять:
 *
 *  - один чат: `{ chat, character, chatMessages, personas }`; расширение дописывает имя человека — `persona_name`;
 *  - аккаунт целиком: `{ exported_at, characters: { номер: { card, lorebooks, chats } } }`;
 *  - только чаты аккаунта: та же карта персонажей без обёртки и карточек;
 *  - запись персонажа: у неё `first_message` и `example_dialogs` вместо полей карточки;
 *  - чат, сохранённый расширением для чтения: `.txt`, `.md`, строки SillyTavern `.jsonl` (их узнаёт имя «A Chat with …») и
 *    книга `.epub`.
 *
 * Варианты одного ответа лежат в чате подряд отдельными репликами. Выбранный помечен `is_main`, но только когда человек пошёл
 * дальше: у последнего ответа метки нет ни у одного. Сводный файл чатов и файлы для чтения меток не хранят вовсе.
 *
 * 🔴 Файл — всё, что человек писал с кем угодно: едет разговор, который он выбрал, и его персонаж. 🔴 Определение и книги,
 * которые автор персонажа скрыл, а скрипт достал в обход (`assembled_prompt`, `recovered`), не читаются: решает автор.
 */

/** Размышления модели сайт держит в тексте ответа; словами персонажа они не были. Ответ, оборванный на них, пуст. */
const THOUGHT = /<(think|thinking|thoughts?|reason|reasoning)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi;
/** Конец размышлений, начало которых в текст не попало. */
const THOUGHT_TAIL = /^[\s\S]*<\/(?:think|thinking|thoughts?|reason|reasoning)>/i;
/** Картинка в тексте — адрес на чужом сервере. */
const PICTURE_LINK = /!\[[^\]]*\]\([^)\n]*\)|<img\b[^>]*>/gi;

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const line = (v: unknown): string => str(v).trim();
const same = (a: string, b: string): boolean => a.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') === b.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

// ── Человек: его персона в этом чате ────────────────────────────────────────

/** Местоимения персоны: ими сайт подставляет в текст `{{sub}}`, `{{obj}}`, `{{poss}}`, `{{possP}}` и `{{ref}}`. */
type Pronouns = { sub: string; obj: string; poss: string; possp: string; ref: string };

const THEY: Pronouns = { sub: 'they', obj: 'them', poss: 'their', possp: 'theirs', ref: 'themselves' };
const KNOWN: Readonly<Record<string, Pronouns>> = {
    he: { sub: 'he', obj: 'him', poss: 'his', possp: 'his', ref: 'himself' },
    she: { sub: 'she', obj: 'her', poss: 'her', possp: 'hers', ref: 'herself' },
};

function pronounsOf(v: unknown): Pronouns | null {
    const [sub, obj] = (isObj(v) ? [v.subjective, v.objective] : line(v).split('/')).map((x) => line(x).toLowerCase());
    if (!sub) return null;
    const base = KNOWN[sub] ?? THEY;
    const own = isObj(v) ? v : {};
    return {
        sub, obj: obj || base.obj, poss: line(own.possessive) || base.poss,
        possp: line(own.possessivePronoun) || line(own.possessive_pronoun) || base.possp, ref: line(own.reflexive) || base.ref,
    };
}

type Persona = { name: string; about: string; says: Pronouns | null };

/** Слово вместо имени: расширение пишет «user», когда имени человека не нашло, и «Bot», когда персонажа удалили. */
const known = (name: string): string => (/^(?:user|bot)$/i.test(name) ? '' : name);

/**
 * Кем человек был в чате: персона с именем, которое называет файл, или единственная; из нескольких наугад не выбираем. Имя
 * расширение берёт со страницы и порой принимает за него имя самого персонажа.
 */
function personaOf(all: Obj[], told: string, hero: string): Persona | null {
    const mine = all.find((p) => told && same(line(p.name), told)) ?? (all.length === 1 ? all[0] : undefined);
    const named = same(told, hero) ? '' : known(told);
    if (!mine) return named ? { name: named, about: '', says: null } : null;
    return { name: line(mine.name) || named, about: line(mine.appearance), says: pronounsOf(mine.pronouns) };
}

/** Слова о себе для памяти героя: «Mia (she/her). Short red hair…». */
function aboutPerson(me: Persona | null): string {
    const who = [me?.name, me?.says && `(${me.says.sub}/${me.says.obj})`].filter(Boolean).join(' ');
    return [who, me?.about].filter(Boolean).join('. ');
}

// ── Текст ───────────────────────────────────────────────────────────────────

const PRONOUN = /\{\{\s*(sub|obj|poss_?p|poss|ref)\s*\}\}/gi;

/** Слова поля или реплики: без размышлений и картинок, местоимения — как у человека. Имена в карточке подставит сервис. */
function words(v: unknown, me: Persona | null): string {
    return str(v).replace(THOUGHT, '').replace(THOUGHT_TAIL, '').replace(PICTURE_LINK, '')
        .replace(PRONOUN, (_, key: string) => {
            const said = (me?.says ?? THEY)[key.toLowerCase().replace('_', '') as keyof Pronouns];
            return key[0] === key[0].toUpperCase() ? said[0].toUpperCase() + said.slice(1) : said;
        })
        .replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Реплика — ещё и с именами: их сайт подставляет при показе, а в чате лежат `{{char}}` и `{{user}}`. */
const spoken = (v: unknown, hero: string, me: Persona | null): string => words(v, me)
    .replace(/\{\{\s*char\s*\}\}/gi, (m) => hero || m).replace(/\{\{\s*user\s*\}\}/gi, (m) => me?.name || m);

/** Не длиннее `max` знаков; пара, разрезанная посередине, уходит целиком. */
const clip = (s: string, max: number): string => (s.length > max ? s.slice(0, max).replace(/[\ud800-\udbff]$/, '') : s);

// ── Персонаж карточкой ──────────────────────────────────────────────────────

/** Сколько знаков поля читает сервис (anima-character `charimport`): длиннее — только лишний вес карточки. */
const FIELD = { personality: 6000, scenario: 6000, greeting: 4000, examples: 8000, lore: 3000 };
const GREETINGS_MAX = 6;
const TAGS_MAX = 20;
const LORE_MAX = 60;
/** Описание сервис читает с начала и не до конца: определение длиннее едет двумя полями. */
const DESCRIPTION_READ = 7000;
/** Аннотация — слова автора для читателей; место определения она занимает, только когда автор его скрыл. */
const BLURB_MAX = 2000;

const bytesOf = (v: unknown): number => new TextEncoder().encode(JSON.stringify(v)).length;

/** Определение: сколько сервис читает из описания и остальное — вторым полем; рубеж — конец строки. */
function halves(text: string): [string, string] {
    if (text.length <= DESCRIPTION_READ) return [text, ''];
    const end = text.lastIndexOf('\n', DESCRIPTION_READ);
    const at = end > DESCRIPTION_READ / 2 ? end : DESCRIPTION_READ;
    return [clip(text, at).trim(), clip(text.slice(at).trim(), FIELD.personality)];
}

/** Записи книг, которые автор оставил открытыми: постоянные — первыми, пока карточка помещается в потолок сервиса. */
function loreOf(books: Obj[], me: Persona | null, room: number): Obj[] {
    const open = books.filter((b) => b.recovered !== true).flatMap((b) => list(b.entries)).filter(isObj)
        .filter((e) => e.enabled !== false && line(e.content));
    const out: Obj[] = [];
    let left = room;
    for (const e of [...open.filter((x) => x.constant === true), ...open.filter((x) => x.constant !== true)]) {
        const entry = { keys: list(e.key).map(line).filter(Boolean).slice(0, 10), content: clip(words(e.content, me), FIELD.lore) };
        left -= bytesOf(entry) + 1;
        if (left < 0 || out.length === LORE_MAX) break;
        out.push(entry);
    }
    return out;
}

/** Как героя зовут в разговоре: имя для чата, которое дал автор, иначе название до черты («Kai | The lighthouse keeper»). */
const calledOf = (c: Obj): string => line(c.chat_name) || line(c.name).split('|')[0].trim() || line(c.name);

/** Запись персонажа — карточкой, которую читает сервис; undefined — о персонаже в файле нет ни слова. */
function cardOfRecord(c: Obj, books: Obj[], me: Persona | null): Obj | undefined {
    const definition = words(c.personality, me);
    const [description, personality] = definition ? halves(definition) : [clip(htmlText(str(c.description)), BLURB_MAX), ''];
    const greetings = [...new Set([c.first_mes, c.first_message, ...list(c.alternate_greetings), ...list(c.first_messages)]
        .map((g) => clip(words(g, me), FIELD.greeting)).filter(Boolean))].slice(0, GREETINGS_MAX);
    const scenario = clip(words(c.scenario, me), FIELD.scenario);
    const examples = clip(words(c.mes_example, me) || words(c.example_dialogs, me), FIELD.examples);
    if (!description && !scenario && !examples && greetings.length === 0) return undefined;
    const data: Obj = {
        name: calledOf(c), description, personality, scenario,
        first_mes: greetings[0] ?? '', alternate_greetings: greetings.slice(1), mes_example: examples,
        tags: [...list(c.tags), ...list(c.custom_tags)].map((t) => line(isObj(t) ? t.name : t)).filter(Boolean).slice(0, TAGS_MAX),
    };
    // Карточку тяжелее потолка сервис не берёт целиком: книга занимает только оставшееся место.
    const entries = loreOf(books, me, IMPORT_LIMITS.cardJsonBytes - bytesOf(data) - 1024);
    return { spec: 'chara_card_v2', spec_version: '2.0', data: { ...data, ...(entries.length ? { character_book: { entries } } : {}) } };
}

/** Чем запись персонажа Janitor AI отличается от карточки с теми же полями. */
const RECORD_KEYS = ['chat_name', 'first_messages', 'allow_proxy', 'token_counts', 'showdefinition'];

/** Запись персонажа, сохранённая отдельным файлом, — карточкой; null — это не она. */
export function janitorCardOf(value: unknown): { name: string; card: Obj } | null {
    if (!isObj(value) || !line(value.name) || !RECORD_KEYS.some((k) => k in value)) return null;
    if (!['first_message', 'first_messages', 'example_dialogs'].some((k) => k in value)) return null;
    const card = cardOfRecord(value, [], null);
    return card ? { name: calledOf(value), card } : null;
}

// ── Разговор ────────────────────────────────────────────────────────────────

type Talk = { id: unknown; title: unknown; memory: unknown; rows: Obj[]; me: Persona | null };

/** Порядок сайт не обещает: реплики встают по времени, одновременные — по номеру; времени нет — как лежат. */
function inTime(rows: Obj[]): { r: Obj; at: number }[] {
    const timed = rows.map((r) => ({ r, at: timeOf(r.created_at), n: typeof r.id === 'number' ? r.id : 0 }));
    return timed.every((t) => t.at > 0) ? timed.sort((a, b) => a.at - b.at || a.n - b.n) : timed;
}

/** Слова человека — все, из вариантов одного ответа — выбранный, а без метки — последний: на нём человек и остановился. */
function oneReply(lines: { m: Msg; main?: boolean }[]): Msg[] {
    const out: Msg[] = [];
    let variants: typeof lines = [];
    const settle = () => {
        const chosen = variants.filter((v) => v.main);
        out.push(...(chosen.length ? chosen : variants.slice(-1)).map((v) => v.m));
        variants = [];
    };
    for (const l of lines) {
        if (l.m.role === 'character') {
            variants.push(l);
        } else {
            settle();
            out.push(l.m);
        }
    }
    settle();
    return out;
}

function saidIn(talk: Talk, hero: string): Msg[] {
    return inOrder(oneReply(inTime(talk.rows).map(({ r, at }) => {
        const bot = r.is_bot === true;
        const text = spoken(r.message, hero, talk.me);
        return { m: { text, role: bot ? 'character' : 'user', name: bot ? hero : talk.me?.name ?? '', at, chat: '' } satisfies Msg, main: r.is_main === true };
    }).filter((l) => l.m.text)));
}

/** Разговор выгрузки; null — продолжать нечего: одно приветствие или ни слова от персонажа. */
function chatOf(talk: Talk, title: string, hero: string): PickChat | null {
    const messages = saidIn(talk, hero);
    if (messages.length < 2 || !messages.some((m) => m.role === 'character')) return null;
    const id = typeof talk.id === 'number' || typeof talk.id === 'string' ? String(talk.id) : '';
    const memory = words(talk.memory, talk.me);
    const facts = [...personOf(hero, aboutPerson(talk.me)), ...(memory ? [`What has happened in their story so far: ${memory}`] : [])];
    return {
        // Номера нет — тот же чат узнаётся по герою и началу.
        id: id || `${title}-${messages[0].at}`, count: messages.length,
        firstAt: messages[0].at, lastAt: messages[messages.length - 1].at, first: messages[0].text.slice(0, 160),
        names: title ? [title] : [], messages,
        ...(line(talk.title) ? { title: line(talk.title) } : {}), ...(facts.length ? { facts } : {}),
    };
}

/** Персонаж файла и чаты с ним; `id` — его номер на сайте: тёзок разных авторов различает он. */
type Hero = { id: unknown; about: Obj; books: Obj[]; talks: Talk[] };

/** Один чат — ответ сайта; null — это не он. Персонажа автор мог удалить: чат остаётся, а записи нет. */
function oneChat(v: Obj): Hero | null {
    const rows = list(v.chatMessages).filter(isObj);
    if (!Array.isArray(v.chatMessages) || !(isObj(v.character) || rows.some((r) => typeof r.is_bot === 'boolean'))) return null;
    const chat = isObj(v.chat) ? v.chat : {};
    const about = isObj(v.character) ? v.character : {};
    const me = personaOf(list(v.personas).filter(isObj), line(v.persona_name), calledOf(about));
    return {
        id: about.id ?? chat.character_id, about, books: [],
        talks: [{ id: chat.id ?? rows[0]?.chat_id, title: chat.title, memory: chat.summary, rows, me }],
    };
}

/** Персонажи сводного файла: карта по номеру, с обёрткой или без; null — это не он. */
function everyChat(v: Obj): Hero[] | null {
    const all = Object.values(isObj(v.characters) ? v.characters : v);
    if (all.length === 0 || !all.every((e) => isObj(e) && Array.isArray(e.chats) && ('character_id' in e || 'character_name' in e))) return null;
    return all.filter(isObj).map((e) => ({
        id: e.character_id,
        about: { name: e.character_name, ...(isObj(e.card) ? e.card : {}) }, books: list(e.lorebooks).filter(isObj),
        talks: list(e.chats).filter(isObj).map((c) => ({
            id: c.chat_id, title: c.title, memory: c.summary, rows: list(c.messages).filter(isObj), me: personaOf(isObj(c.persona) ? [c.persona] : [], '', ''),
        })),
    }));
}

/** Картинка персонажа, лежащая в самом файле; имя файла на чужом сервере — не она. */
function faceOf(about: Obj): string {
    const kept = isObj(about.avatar_data) ? about.avatar_data : {};
    const url = `data:${line(kept.mimeType)};base64,${str(kept.base64)}`;
    return PICTURE_DATA.test(url) && str(kept.base64) ? url : '';
}

/** Персонажи и чаты файла, с кем говорили больше — первыми; null — это не файл Janitor AI. */
export function janitorExportOf(value: unknown): ImportPick | null {
    if (!isObj(value)) return null;
    const one = oneChat(value);
    const found = one ? [one] : everyChat(value);
    if (!found) return null;
    const heroes = found.map(({ id, about, books, talks }) => {
        // Название целиком — по нему человек узнаёт персонажа в списке; в разговоре героя зовут короче.
        const title = line(about.name) || line(about.chat_name);
        const hero = calledOf(about);
        const chats = talks.map((talk) => ({ talk, chat: chatOf(talk, title, hero) }))
            .filter((t): t is { talk: Talk; chat: PickChat } => t.chat !== null).sort((a, b) => b.chat.count - a.chat.count);
        // Чей пол подставить в приветствие, знает разговор, который едет с героем первым.
        const record = cardOfRecord(about, books, chats[0]?.talk.me ?? talks[0]?.me ?? null);
        const face = faceOf(about);
        const character: PickCharacter = { name: title, ...(line(id) ? { id: line(id) } : {}), ...(record ? { record } : {}), ...(face ? { face } : {}) };
        return { character, chats: chats.map((t) => t.chat), said: chats.reduce((n, t) => n + t.chat.count, 0) };
    }).filter((h) => h.character.name || h.chats.length > 0).sort((a, b) => b.said - a.said);
    const characters = heroes.filter((h) => h.character.name);
    return {
        file: '', from: 'janitor', characters: characters.map((h) => h.character),
        chats: heroes.flatMap((h) => {
            const who = characters.indexOf(h);
            return h.chats.map((c): PickChat => (who < 0 ? c : { ...c, who }));
        }).sort((a, b) => b.count - a.count),
    };
}

// ── Чат, сохранённый расширением для чтения ─────────────────────────────────

/** Имя персонажа из имени файла: «A Chat with Kai.txt» → «Kai» (второй такой же файл браузер нумерует). '' — файл назван иначе. */
export function janitorFileCharacter(fileName: string): string {
    return (/^A Chat with (.+?)(?:\s?\(\d+\))?\.(?:txt|md|jsonl)$/i.exec(fileName)?.[1] ?? '').trim().slice(0, 120);
}

/** Чат и кто в нём персонаж. */
export type JanitorTalk = { messages: Msg[]; character: string };

const talkOf = (lines: Msg[], character: string): JanitorTalk | null => {
    const messages = oneReply(lines.filter((m) => m.text).map((m) => ({ m: { ...m, name: known(m.name) } })));
    return messages.length >= 2 && messages.some((m) => m.role === 'character') ? { messages, character: known(character) } : null;
};

/**
 * Чат текстом: над каждой репликой — строка с именем («Kai:», в `.md` — «#### Kai»), перед нею пустая. Строка с двоеточием
 * бывает и словами («Thoughts:»), поэтому говорящих ровно двое: герой — тот, чьё имя у файла, иначе первый, человек — тот,
 * после чьих слов герой отвечает. null — это не он.
 */
export function janitorTextOf(text: string, fileName: string): JanitorTalk | null {
    const title = janitorFileCharacter(fileName);
    if (!title) return null;
    const lines = text.split(/\r?\n/);
    const label = lines[0].startsWith('#### ') ? /^#### (.{1,120})$/ : /^(.{1,120}):$/;
    const marks = lines.flatMap((l, i) => {
        const name = i === 0 || !lines[i - 1].trim() ? label.exec(l)?.[1].trim() : '';
        return name ? [{ name, i }] : [];
    });
    if (marks[0]?.i !== 0) return null;
    const hero = marks.find((m) => same(m.name, title))?.name ?? marks[0].name;
    const answered = new Map<string, number>();
    marks.forEach((m, n) => {
        if (m.name !== hero) answered.set(m.name, (answered.get(m.name) ?? 0) + (marks[n + 1]?.name === hero ? 1 : 0));
    });
    // Ответа не было вовсе — человек тот, кто заговорил позже: подпись внутри приветствия стоит раньше него.
    const me = [...answered.entries()].reverse().sort((a, b) => b[1] - a[1])[0]?.[0];
    if (me === undefined) return null;
    const turns = marks.filter((m) => m.name === hero || m.name === me);
    return talkOf(turns.map((m, n): Msg => ({
        text: spoken(lines.slice(m.i + 1, turns[n + 1]?.i).join('\n'), hero, { name: me, about: '', says: null }),
        role: m.name === hero ? 'character' : 'user', name: m.name, at: 0, chat: '',
    })), hero);
}

/** Чат строками SillyTavern: этот вид пишет и расширение — вместе со всеми вариантами ответов; null — файл не его. */
export function janitorLinesOf(messages: Msg[], fileName: string): JanitorTalk | null {
    return janitorFileCharacter(fileName) ? talkOf(messages, messages.find((m) => m.role === 'character')?.name ?? '') : null;
}

/**
 * Чат книгой (`content.xhtml` из `.epub`): реплика — блок, чей он, говорит класс, имя — первым заголовком, ремарки — тегами.
 * Книгу расширение собирает двумя способами: со страницы чата и со страницы своей читалки, где у тегов ещё и стили. null —
 * книга не отсюда.
 */
export function janitorBookOf(xhtml: string): JanitorTalk | null {
    const lines = xhtml.split(/<div class="message-container (?=(?:char|user)-message")/).slice(1).map((block): Msg => {
        const [, name = '', body = ''] = /<h3\b[^>]*>([\s\S]*?)<\/h3>([\s\S]*)/.exec(block) ?? [];
        return {
            text: htmlText(body.replace(/<\/body>[\s\S]*/, '').replace(/<\/?em\b[^>]*>/g, '*').replace(/<\/?strong\b[^>]*>/g, '**')),
            role: block.startsWith('char') ? 'character' : 'user', name: htmlText(name), at: 0, chat: '',
        };
    });
    return talkOf(lines, lines.find((m) => m.role === 'character')?.name ?? '');
}
