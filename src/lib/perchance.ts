// Mirrored from Amavie (amavie.ai) — the reader behind amavie.ai/character-ai-export.
// Edit it in Amavie's codebase; this copy is regenerated on every sync.
import { inOrder } from './assistants';
import { isObj, str, timeOf, type Msg, type Obj } from './fields';
import type { ImportPick, PickCharacter, PickChat, PickGroup, PickPicture } from './parse';
import { crc32 } from './zipLock';

/**
 * Выгрузка Perchance. Чаты и персонажи там лежат в браузере человека, а не на сервере, и файл — единственный способ их
 * унести. Формат сервис не описывает; поля — по коду самих чатов (копия 22.12.2026) и образцу, собранному их же библиотекой
 * (docs/amavie/CHARACTER_IMPORT_PLAN.md §1). Чатов там два, и файлы у них разные.
 *
 * AI Character Chat (`ai-character-chat` и его копии) — четыре файла:
 *  - «export» под списком чатов: `perchance-characters-export-ГГГГ-ММ-ДД.json.gz` (сжат, распаковывает `zip.ts::gunzip`)
 *    или `.json` — база браузера как есть: `formatName: "dexie"`, таблицы — в `data.data[]`;
 *  - выгрузка у одного чата, «whole thread» — тот же вид с одним чатом и его персонажами;
 *  - она же, «message text only» — текст: `[AI]: …`, `[USER]: …`, `[SYSTEM; name=Narrator]: …`;
 *  - аварийная («export data» на месте чата, который не открылся): `ai-character-chat-db-raw-export-v1.cbor.gz` — те же
 *    таблицы двоичным JSON (`cbor.ts`): `stores` по имени.
 *
 * Кто написал реплику, говорит номер персонажа: -1 — человек, -2 — система. Система с именем — рассказчик («/nar»), его
 * слова — часть истории; без имени — указание модели, историей оно не было.
 *
 * Простой чат (`ai-chat`, `ai-chat-modern`, `ai-chat-revamped`), «save this chat» — `format: "perchance-ai-chat-v1"`: имена
 * двоих, их описания, сценарий и разговор одним текстом, где реплика — абзац «Имя: слова».
 *
 * 🔴 Файл — всё, что человек писал в этом чате с кем угодно. Едет один разговор, который он выбрал, и его персонаж.
 */

const USER = -1;
const SYSTEM = -2;

/** Имя системы, если его не меняли: такая реплика — указание модели, а не слова истории. */
const SYSTEM_NAME = 'system';
const NARRATOR_NAME = 'narrator';
/** Чат, которому человек не дал имени. */
const UNNAMED = /^unnamed thread$/i;
/** Персонаж, вместо стёртого поставленный самой выгрузкой: о нём не известно ничего. */
const RECOVERED = /^Recovered Character #\d+$/;

/** С такой доли реплик персонажей разговор — его: случайная реплика другого не делает чат групповым. */
const LEAD_SHARE = 0.9;
/** Записей памяти чата и персонажа — сколько берёт сервис (anima-character `charimport.maxLoreEntries`). */
const FACTS_MAX = 60;

/** Вид аварийной выгрузки (`meta.type`). */
const RAW_TYPE = 'ai-character-chat-db-raw-export-v';

const SIMPLE_FORMAT = 'perchance-ai-chat-v';
/** Имя перед двоеточием в тексте простого чата; длиннее сам чат именем не считает. */
const SPEAKER = /^([^\n:*"“”„«»()[\]{}<>]{1,49}):\s*/;
/** Пересказ сказанного, который длинный простой чат сам вставляет в разговор для модели. */
const SUMMARY = /^SUMMARY\^\d+:/;

/** Не слова: запрос картинки (`<image>описание</image>`), скрытое от модели (подсказки, кнопки кода), сами кнопки. */
const NOT_WORDS = /<!--hidden-from-ai-start-->[\s\S]*?<!--hidden-from-ai-end-->|<image\b[^>]*>[\s\S]*?<\/image>|<(button|script|style)\b[^>]*>[\s\S]*?<\/\1>/gi;
/** Картинка, оборванная на полуслове: описание идёт до конца строки. */
const CUT_IMAGE = /<image\b[^>]*>[^\n]*/gi;

/** Картинка, лежащая в самом файле. */
const PICTURE = /^data:(image\/(?:jpeg|png|webp|gif));base64,/;

const words = (v: unknown): string => str(v).replace(NOT_WORDS, '').replace(CUT_IMAGE, '').replace(/\n{3,}/g, '\n\n').trim();

/** Слова рассказчика — ремаркой, как действие в сцене; звёздочки уже стоят — как есть. */
const aside = (text: string): string => (text.includes('*') ? text : text.split('\n').map((l) => (l.trim() ? `*${l.trim()}*` : '')).join('\n'));

const nameOf = (v: unknown): string => (isObj(v) ? str(v.name).trim() : '');
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
/** Скрытое от человека — указания, скрытое от модели — подсказки: ни то ни другое в разговоре двоих не звучало. */
const hidden = (m: Obj): boolean => Array.isArray(m.hiddenFrom) && m.hiddenFrom.length > 0;

/** Вместо записи, которую браузер не отдал, аварийная выгрузка кладёт копию первой с именем CORRUPT: верны в ней только номера. */
function spared(table: string, r: Obj): Obj {
    if (r.name !== 'CORRUPT') return r;
    if (table === 'characters') return { id: r.id, name: `Recovered Character #${num(r.id)}` };
    return table === 'threads' ? { id: r.id, characterId: r.characterId } : r;
}

/** Таблицы выгрузки: строки по имени; null — это не она. */
function tablesOf(value: unknown): Map<string, Obj[]> | null {
    if (!isObj(value)) return null;
    const out = new Map<string, Obj[]>();
    if (isObj(value.meta) && str(value.meta.type).startsWith(RAW_TYPE) && isObj(value.stores)) {
        for (const [name, rows] of Object.entries(value.stores)) if (Array.isArray(rows)) out.set(name, rows.filter(isObj).map((r) => spared(name, r)));
        return out;
    }
    if (value.formatName !== 'dexie' || !isObj(value.data) || !Array.isArray(value.data.data)) return null;
    for (const t of value.data.data) if (isObj(t) && Array.isArray(t.rows)) out.set(str(t.tableName), t.rows.filter(isObj));
    return out.has('characters') && out.has('threads') && out.has('messages') ? out : null;
}

/** Персонаж — карточкой, которую читает сервис: описание, напоминание (манера речи), начало разговора, записи памяти. */
function cardOfCharacter(c: Obj, lore: Obj[]): Obj {
    const start = (Array.isArray(c.initialMessages) ? c.initialMessages.filter(isObj) : [])
        .filter((m) => !hidden(m)).map((m) => ({ author: str(m.author), text: words(m.content) })).filter((m) => m.text);
    const talk = start.filter((m) => m.author === 'ai' || m.author === 'user');
    const urls = new Set((Array.isArray(c.loreBookUrls) ? c.loreBookUrls : []).map(str).filter(Boolean));
    const known = lore.filter((l) => urls.has(str(l.bookUrl))).map((l) => str(l.text).trim()).filter(Boolean).slice(0, FACTS_MAX);
    return {
        spec: 'chara_card_v2', spec_version: '2.0',
        data: {
            name: nameOf(c), description: words(c.roleInstruction), personality: words(c.reminderMessage),
            scenario: start.filter((m) => m.author === 'system').map((m) => m.text).join('\n\n'),
            first_mes: talk.find((m) => m.author === 'ai')?.text ?? '',
            // Начало из нескольких реплик — ещё и пример того, как он говорит.
            mes_example: talk.length > 1 ? `<START>\n${talk.map((m) => `{{${m.author === 'ai' ? 'char' : 'user'}}}: ${m.text}`).join('\n')}` : '',
            ...(known.length ? { character_book: { entries: known.map((content) => ({ keys: [], content })) } } : {}),
        },
    };
}

/** Реплика чата и номер персонажа, который её сказал; у человека и рассказчика номера нет. */
type Said = Msg & { by?: number };

/** Картинки реплики, которые человек оставил себе кнопкой «keep»: остальные чат рисует заново по описанию, и в файле их нет. */
const keptPictures = (m: Obj): string[] => (isObj(m.customData) && isObj(m.customData.__savedImages) ? Object.values(m.customData.__savedImages) : [])
    .map((p) => (isObj(p) ? str(p.dataUrl) : '')).filter((url) => PICTURE.test(url));

function saidIn(rows: Obj[], thread: Obj, characters: Map<number, Obj>): { said: Said[]; pictures: PickPicture[] } {
    const main = characters.get(num(thread.characterId));
    const system = nameOf(thread.systemCharacter) || nameOf(main?.systemCharacter) || SYSTEM_NAME;
    const out: Said[] = [];
    const pictures: PickPicture[] = [];
    // Порядок — `order`: реплику можно вставить в середину, и номер строки его не знает.
    for (const m of [...rows].sort((a, b) => num(a.order ?? a.id) - num(b.order ?? b.id))) {
        if (hidden(m) || typeof m.characterId !== 'number') continue;
        const line = { text: words(m.message), at: timeOf(m.creationTime), chat: '' };
        const own = str(m.name).trim();
        if (line.text && m.characterId === USER) {
            out.push({ ...line, role: 'user', name: '' });
        } else if (line.text && m.characterId === SYSTEM) {
            if ((own || system).toLowerCase() !== SYSTEM_NAME) out.push({ ...line, text: aside(line.text), role: 'character', name: '' });
        } else if (line.text) {
            const renamed = m.characterId === thread.characterId ? nameOf(thread.character) : '';
            out.push({ ...line, role: 'character', name: own || renamed || nameOf(characters.get(m.characterId)), by: m.characterId });
        }
        // Реплика из одной картинки словами не становится: картинка стоит под сказанным до неё.
        for (const url of keptPictures(m)) pictures.push({ after: Math.max(0, out.length - 1), url });
    }
    return { said: out, pictures };
}

/** Кем человек был в этом разговоре — его слова о себе: персонаж помнит, с кем говорит. */
const personOf = (hero: string, about: string): string[] => (about ? [`The person who talks with ${hero || 'the character'} (not a description of the character): ${about}`] : []);

type Talk = PickChat & { by?: number };

/** Разговор из его реплик: с кем он (`hero` — чей это чат) или групповой; null — продолжать нечего. */
function talkOf(said: Said[], hero: number, called: (id: number) => string, about: { id: string; title: string; facts: string[]; pictures?: PickPicture[] }): Talk | null {
    const lines = new Map<number, number>();
    for (const m of said) if (m.by !== undefined) lines.set(m.by, (lines.get(m.by) ?? 0) + 1);
    const cast = [...lines.entries()].sort((a, b) => b[1] - a[1]);
    const total = cast.reduce((n, [, k]) => n + k, 0);
    // Чей разговор: персонажа чата, а если тот молчит — того, кто говорит больше всех.
    const lead = lines.has(hero) || cast.length === 0 ? hero : cast[0][0];
    const alone = cast.length < 2 || (lines.get(lead) ?? 0) >= total * LEAD_SHARE;
    const messages = inOrder(said.map(({ by, ...m }): Msg => (
        // Редкая реплика другого в разговоре двоих остаётся строкой истории — с его именем.
        alone && by !== undefined && by !== lead ? { ...m, name: '', text: m.name ? `${m.name}: ${m.text}` : m.text } : m
    )));
    if (messages.length < 2 || !messages.some((m) => m.role === 'character')) return null;
    const { id, title, facts, pictures } = about;
    const group: PickGroup = { title, characters: [...new Set(cast.map(([n]) => called(n)).filter(Boolean))], others: 0 };
    return {
        id, count: messages.length,
        firstAt: messages[0].at, lastAt: messages[messages.length - 1].at, first: messages[0].text.slice(0, 160),
        names: alone ? [called(lead)].filter(Boolean) : group.characters, messages,
        ...(title ? { title } : {}), ...(alone ? { by: lead } : { group }), ...(facts.length ? { facts } : {}), ...(pictures?.length ? { pictures } : {}),
    };
}

/** Чат AI Character Chat. */
function chatOfThread(thread: Obj, rows: Obj[], characters: Map<number, Obj>, lore: Obj[]): Talk | null {
    const { said, pictures } = saidIn(rows, thread, characters);
    const main = characters.get(num(thread.characterId));
    const role = (o: unknown) => (isObj(o) && isObj(o.userCharacter) ? words(o.userCharacter.roleInstruction) : '');
    const known = lore.filter((l) => !str(l.bookUrl) && l.bookId !== undefined && l.bookId === thread.loreBookId)
        .map((l) => str(l.text).trim()).filter(Boolean).slice(0, FACTS_MAX);
    return talkOf(said, num(thread.characterId), (id) => said.find((m) => m.by === id && m.name)?.name || nameOf(characters.get(id)), {
        // Номер чата свой у каждого браузера: с временем создания он не совпадёт с чатом другого устройства.
        id: `${num(thread.id)}-${num(thread.creationTime)}`,
        title: UNNAMED.test(nameOf(thread)) ? '' : nameOf(thread),
        facts: [...personOf(nameOf(main), role(thread) || role(main)), ...known],
        pictures,
    });
}

/**
 * Разговор простого чата: реплика — абзац «Имя: слова». Абзац без имени продолжает сказанное; чужое имя, встреченное однажды,
 * говорящим не считаем («Запомни это: …» — тоже слова с двоеточием), строка остаётся в истории как есть.
 */
function saidInText(logs: string, hero: string, me: string): { said: Said[]; cast: string[] } {
    const paragraphs = words(logs).split(/\n\s*\n/).map((p) => p.trim().replace(/^\{\{(char|user)\}\}(?=:)/i, (_, who: string) => (who.toLowerCase() === 'char' ? hero : me)))
        .filter((p) => p && !SUMMARY.test(p));
    const key = (name: string) => name.toLowerCase();
    const label = (p: string) => SPEAKER.exec(p)?.[1].trim() ?? '';
    const times = new Map<string, number>();
    for (const p of paragraphs) times.set(key(label(p)), (times.get(key(label(p))) ?? 0) + 1);
    const cast = [hero];
    const said: Said[] = [];
    for (const p of paragraphs) {
        const name = label(p);
        const text = p.slice(SPEAKER.exec(p)?.[0].length ?? 0).trim();
        const line = { at: 0, chat: '' };
        const few = name.split(/\s+/).length <= 4;
        if (name && !text) continue;
        if (name && key(name) === key(me)) {
            said.push({ ...line, role: 'user', name: '', text });
        } else if (name && key(name) === NARRATOR_NAME && key(hero) !== NARRATOR_NAME) {
            said.push({ ...line, role: 'character', name: '', text: aside(text) });
        } else if (name && (key(name) === key(hero) || (few && (times.get(key(name)) ?? 0) > 1))) {
            const known = cast.findIndex((c) => key(c) === key(name));
            const by = known >= 0 ? known : cast.push(name) - 1;
            said.push({ ...line, role: 'character', name: cast[by], text, by });
        } else if (said.length > 0 && !(name && few)) {
            const last = said[said.length - 1];
            said[said.length - 1] = { ...last, text: `${last.text}\n\n${p}` };
        } else {
            said.push({ ...line, role: 'character', name: '', text: name ? p : aside(p) });
        }
    }
    return { said, cast };
}

/** Сохранение простого чата — один персонаж и один разговор; null — это не оно. */
function simpleChatOf(value: unknown): ImportPick | null {
    if (!isObj(value) || !str(value.format).startsWith(SIMPLE_FORMAT) || typeof value.chatLogs !== 'string') return null;
    // Пустое имя сам чат пишет так.
    const hero = str(value.botName).trim() || 'Bot';
    const me = str(value.userName).trim() || 'User';
    const { said, cast } = saidInText(value.chatLogs, hero, me);
    const about = words(value.botDescription);
    const scenario = words(value.scenario);
    // Номера у чата нет: тот же разговор узнаётся по тому, с чего он начался.
    const start = new TextEncoder().encode([hero, me, ...said.slice(0, 2).map((m) => m.text)].join('\n'));
    const talk = talkOf(said, 0, (id) => cast[id] ?? '', {
        id: `ai-chat-${crc32(start).toString(16)}`, title: '', facts: personOf(hero, words(value.userDescription)),
    });
    const { by, ...chat } = talk ?? {};
    const face = str(value.botAvatarUrl);
    const record = {
        spec: 'chara_card_v2', spec_version: '2.0',
        data: { name: hero, description: about, personality: '', scenario, first_mes: said[0]?.by === 0 ? said[0].text : '', mes_example: '' },
    };
    return {
        file: '', from: 'perchance',
        characters: about || scenario || talk ? [{ name: hero, record, own: !!about, ...(face.startsWith('data:image/') ? { face } : {}) }] : [],
        chats: talk ? [{ ...(chat as PickChat), ...(by === 0 ? { who: 0 } : {}) }] : [],
    };
}

/** Персонажи и чаты выгрузки, с кем говорили больше — первыми; null — это не выгрузка Perchance. */
export function perchanceExportOf(value: unknown): ImportPick | null {
    const tables = tablesOf(value);
    if (!tables) return simpleChatOf(value);
    const rows = (name: string) => tables.get(name) ?? [];
    const characters = new Map(rows('characters').map((c) => [num(c.id), c]));
    const byThread = new Map<number, Obj[]>();
    for (const m of rows('messages')) {
        const list = byThread.get(num(m.threadId));
        if (list) list.push(m);
        else byThread.set(num(m.threadId), [m]);
    }
    const found = rows('threads').map((t) => chatOfThread(t, byThread.get(num(t.id)) ?? [], characters, rows('lore'))).filter((c) => c !== null);
    found.sort((a, b) => b.count - a.count);

    const talked = new Map<number, number>();
    for (const c of found) if (c.by !== undefined) talked.set(c.by, (talked.get(c.by) ?? 0) + c.count);
    const people = [...characters.values()]
        .filter((c) => nameOf(c) && (!RECOVERED.test(nameOf(c)) || talked.has(num(c.id))))
        .sort((a, b) => (talked.get(num(b.id)) ?? 0) - (talked.get(num(a.id)) ?? 0) || num(b.lastMessageTime) - num(a.lastMessageTime));
    const place = new Map(people.map((c, i) => [num(c.id), i]));
    return {
        file: '', from: 'perchance',
        characters: people.map((c): PickCharacter => {
            const face = isObj(c.avatar) ? str(c.avatar.url) : '';
            return {
                name: nameOf(c), record: cardOfCharacter(c, rows('lore')), own: !!words(c.roleInstruction),
                ...(face.startsWith('data:image/') ? { face } : {}),
            };
        }),
        // Имена повторяются (копия персонажа — тоже персонаж): чей чат, говорит номер, а не имя.
        chats: found.map(({ by, ...c }): PickChat => {
            const who = by === undefined ? undefined : place.get(by);
            return who === undefined ? c : { ...c, who };
        }),
    };
}

/**
 * Картинка, лежащая в самом файле (`data:image/…;base64,`), — облик персонажа. Адрес в сети не скачивается: это чужой
 * сервер, и он узнал бы, кого человек переносит.
 */
export function pictureOf(face: string | undefined): Blob | undefined {
    const m = PICTURE.exec(face ?? '');
    if (!face || !m) return undefined;
    try {
        const bin = atob(face.slice(m[0].length));
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return bytes.length ? new Blob([bytes as BlobPart], { type: m[1] }) : undefined;
    } catch {
        return undefined;
    }
}

const TEXT_MARK = /^\[(AI|USER|SYSTEM)((?:;[^\]\n]*)?)\]:[ \t]?/;

/**
 * Чат, выгруженный текстом (или вставленный из него): реплики по меткам `[AI]:`, `[USER]:`, `[SYSTEM; name=…]:`. Другой
 * персонаж чата в этом файле — тоже SYSTEM с именем. null — это не он.
 */
export function perchanceTextOf(text: string): Msg[] | null {
    const lines = text.split(/\r?\n/);
    if (!TEXT_MARK.test(lines.find((l) => l.trim())?.trimStart() ?? '')) return null;
    const raw: { who: string; params: string; body: string[] }[] = [];
    for (const line of lines) {
        const m = TEXT_MARK.exec(line.trimStart());
        if (m) raw.push({ who: m[1], params: m[2], body: [line.trimStart().slice(m[0].length)] });
        else raw[raw.length - 1]?.body.push(line);
    }
    const out: Msg[] = [];
    for (const r of raw) {
        const said = words(r.body.join('\n'));
        const name = /(?:^|[;,])\s*name=([^,\]]+)/.exec(r.params)?.[1].trim() ?? '';
        if (!said || r.params.includes('hiddenFrom=') || (r.who === 'SYSTEM' && !name)) continue;
        out.push({
            role: r.who === 'USER' ? 'user' : 'character', name: '', at: 0, chat: '',
            text: r.who !== 'SYSTEM' ? said : name.toLowerCase() === NARRATOR_NAME ? aside(said) : `${name}: ${said}`,
        });
    }
    return out.length >= 2 && out.some((m) => m.role === 'character') ? out : null;
}

/** Тот же чат, сохранённый текстом, — разговором выгрузки: просмотрщик показывает его целиком. */
export function perchanceTextPick(text: string, file: string): ImportPick | null {
    const messages = perchanceTextOf(text.replace(/^\ufeff/, ''));
    if (!messages) return null;
    const names = [perchanceFileCharacter(file)].filter(Boolean);
    return {
        file, from: 'perchance', characters: names.map((name) => ({ name })),
        chats: [{ id: file, count: messages.length, firstAt: 0, lastAt: 0, first: messages[0].text.slice(0, 160), names, messages }],
    };
}

/** Имя персонажа из имени текстового файла: «The_storm_-_Mira.txt» → «Mira» (так их называет сам чат). */
export function perchanceFileCharacter(fileName: string): string {
    let name = fileName;
    try { name = decodeURIComponent(fileName); } catch { /* имя без кодировки — как есть */ }
    return (/_-_([^/]+?)(?:\s?\(\d+\))?\.txt$/i.exec(name)?.[1] ?? '').replace(/_/g, ' ').trim().slice(0, 60);
}
