// Mirrored from Amavie (amavie.ai) — the reader behind amavie.ai/character-ai-export.
// Edit it in Amavie's codebase; this copy is regenerated on every sync.
import { assistantChatsOf, chatsInOrder, isAssistantChatFile, type AssistantApp, type AssistantChats } from './assistants';
import { clipBytes } from './bundle';
import { cborValue, isCborExport } from './cbor';
import { decodeEntities, isObj, str, timeOf, type Msg, type Obj } from './fields';
import { janitorBookOf, janitorCardOf, janitorExportOf, janitorLinesOf, janitorTextOf } from './janitor';
import { pastedChatOf } from './pastedChat';
import { perchanceExportOf, perchanceFileCharacter, perchanceTextOf } from './perchance';
import { cardJsonFromPng, isPng } from './png';
import {
    IMPORT_LIMITS, ImportError,
    type ImportApp, type ImportChat, type ImportMessage, type ImportRequest, type ImportRole,
} from './types';
import { baseName, mediaKindByName, mediaTypeByName, type MediaKind, type VoiceNoteCandidate, type VoiceNoteHint } from './media';
import { bytesOf, firstBytes, gunzip, isGzip, isZip, zipBlob, zipEntries, zipPassword, zipRead, type ZipEntry } from './zip';

/**
 * Разбор файла переноса В БРАУЗЕРЕ (CHARACTER_IMPORT_PLAN §2): формат узнаётся
 * по содержимому, а не по расширению. Здесь только достаём и режем: чистку
 * (макросы, инструкции чужой модели, мусор) и чтение делает anima-character —
 * одно правило на все клиенты.
 *
 *  - PNG с блоком `chara` / `ccv3` — карточка (картинка — облик персонажа);
 *  - JSON карточки V1/V2/V3, Pygmalion, Agnai, запись Character.AI;
 *  - ZIP: CharX (`card.json` + картинки), выгрузка аккаунта Character.AI
 *    (закрыта паролем — почтой аккаунта, `zipLock.ts`; сообщения —
 *    `raw_content`, автор не пишется) — тогда человек выбирает,
 *    кого и какой разговор переносит, — выгрузка переписки WhatsApp или
 *    Telegram с голосовыми, документ Word или OpenDocument, навык помощника
 *    (`SKILL.md` — бывший Gem или свой GPT);
 *  - выгрузка помощника (ChatGPT, Claude, DeepSeek, Grok — `assistants.ts`):
 *    человек называет один разговор;
 *  - выгрузка Perchance (`perchance.ts`; обычно сжата gzip, аварийная — ещё и
 *    двоичная, `cbor.ts`): персонажи и чаты, один чат или его текст;
 *  - файлы Janitor AI (`janitor.ts`): ответ сайта с одним чатом, сводный файл
 *    аккаунта, запись персонажа, чат, сохранённый расширением текстом;
 *  - переписка: SillyTavern `.jsonl`, Oobabooga (`visible` парами), WhatsApp
 *    (`_chat.txt`), Telegram (`result.json`), массив сообщений любого вида,
 *    разговор, скопированный со страницы помощника (`pastedChat.ts`);
 *  - всё прочее текстом — вставленное описание.
 *
 * Голосовые и ролики в браузере не разбираются: из переписки берётся только,
 * КТО прислал запись и когда (`hints` по имени файла), а записи архива —
 * кандидатами (`notes`), которые зальёт окно переноса для агента голоса.
 */

const encoder = new TextEncoder();

// ── Карточки ────────────────────────────────────────────────────────────────

function appOfCard(d: Obj): ImportApp {
    const ext = isObj(d.extensions) ? d.extensions : {};
    if ('chub' in ext) return 'chub';
    if ('risuai' in ext) return 'risu';
    const notes = `${str(d.creator_notes)} ${str(d.creator)}`.toLowerCase();
    if (notes.includes('janitor')) return 'janitor';
    if (notes.includes('cai tools') || notes.includes('character.ai')) return 'cai_tools';
    return '';
}

/** Карточка ли это и как зовут персонажа; null — не карточка. */
export function cardOf(v: unknown): { name: string; app: ImportApp } | null {
    if (!isObj(v)) return null;
    const spec = str(v.spec);
    if (spec === 'chara_card_v2' || spec === 'chara_card_v3') {
        const d = isObj(v.data) ? v.data : {};
        return { name: str(d.name) || str(v.name), app: appOfCard(d) };
    }
    if (str(v.char_name) && ('char_persona' in v || 'char_greeting' in v)) return { name: str(v.char_name), app: 'pygmalion' };
    if (v.kind === 'character' && str(v.name)) return { name: str(v.name), app: 'agnai' };
    // Запись Character.AI (greeting, definition) — раньше V1: у неё тоже бывает description.
    if ((str(v.name) || str(v.title)) && ['greeting', 'definition'].some((k) => typeof v[k] === 'string')) {
        return { name: str(v.name) || str(v.title), app: 'character_ai' };
    }
    if (str(v.name) && ['description', 'personality', 'first_mes', 'scenario', 'mes_example'].some((k) => typeof v[k] === 'string')) {
        return { name: str(v.name), app: appOfCard(v) };
    }
    if (isObj(v.character)) return cardOf(v.character);
    return null;
}

// ── Сообщения ───────────────────────────────────────────────────────────────

const CHAT_KEYS = ['chat_id', 'history_id', 'chatId', 'history_external_id', 'conversation_id', 'external_history_id'];

/** Текст реплики: строка или куски с разметкой (Telegram: `["Привет, ", {type: "bold", text: "Аня"}]`). */
function textOf(v: unknown): string {
    if (typeof v === 'string') return v;
    if (!Array.isArray(v)) return '';
    return v.map((x) => (typeof x === 'string' ? x : isObj(x) ? str(x.text) : '')).join('');
}

/** Реплика из объекта любого известного вида; null — не реплика. */
export function messageOf(o: unknown): Msg | null {
    if (!isObj(o)) return null;
    if (o.is_system === true || o.type === 'service') return null;
    const cand = isObj(o.candidate) ? o.candidate : null;
    const text = str(o.mes) || str(o.raw_content) || textOf(o.text) || str(o.content) || str(o.message) || (cand ? str(cand.raw_content) : '');
    if (!text.trim()) return null;
    let role: ImportRole = '';
    const human = o.is_user ?? o.is_human ?? o.src__is_human ?? (isObj(o.author) ? o.author.is_human : undefined) ?? (typeof o.is_bot === 'boolean' ? !o.is_bot : undefined);
    if (typeof human === 'boolean') role = human ? 'user' : 'character';
    else {
        const r = str(o.role).toLowerCase();
        if (r === 'user' || r === 'human') role = 'user';
        else if (['assistant', 'bot', 'char', 'character', 'model', 'ai'].includes(r)) role = 'character';
    }
    const name = str(o.name) || str(o.src__name) || str(o.author_name) || (isObj(o.author) ? str(o.author.name) : str(o.author)) || str(o.from);
    const at = timeOf(o.send_date ?? o.create_time ?? o.created_at ?? o.created ?? o.timestamp ?? o.date_unixtime ?? o.date ?? o.time);
    let chat = '';
    for (const k of CHAT_KEYS) {
        const v = o[k];
        if (typeof v === 'string' || typeof v === 'number') { chat = String(v); break; }
    }
    const mine = isObj(o.author) && o.author.is_me === true;
    return { text, role, name: name.trim(), at, chat, ...(mine ? { mine } : {}) };
}

function messagesOf(arr: unknown[]): Msg[] | null {
    if (arr.length === 0) return null;
    const probe = arr.slice(0, 30);
    const hits = probe.filter((x) => messageOf(x) !== null).length;
    if (hits === 0 || hits < probe.length * 0.6) return null;
    const out: Msg[] = [];
    for (const x of arr) {
        const m = messageOf(x);
        if (m) out.push(m);
    }
    return out;
}

/** Oobabooga: `{visible|internal: [[человек, персонаж], …]}`. */
function oobaboogaOf(v: unknown): Msg[] | null {
    if (!isObj(v)) return null;
    const pairs = Array.isArray(v.visible) ? v.visible : Array.isArray(v.internal) ? v.internal : null;
    if (!pairs || !pairs.every((p) => Array.isArray(p))) return null;
    const out: Msg[] = [];
    for (const p of pairs as unknown[][]) {
        const [u, c] = p;
        if (str(u).trim() && str(u) !== '<|BEGIN-VISIBLE-CHAT|>') out.push({ text: str(u), role: 'user', name: '', at: 0, chat: '' });
        if (str(c).trim()) out.push({ text: str(c), role: 'character', name: '', at: 0, chat: '' });
    }
    return out.length ? out : null;
}

/** Самый длинный массив реплик внутри значения (обход до глубины 6). */
function largestMessageArray(v: unknown, depth = 0): Msg[] | null {
    if (depth > 6) return null;
    let best: Msg[] | null = null;
    const consider = (m: Msg[] | null) => { if (m && (!best || m.length > best.length)) best = m; };
    if (Array.isArray(v)) {
        consider(messagesOf(v));
        for (const x of v.slice(0, 200)) if (isObj(x) || Array.isArray(x)) consider(largestMessageArray(x, depth + 1));
    } else if (isObj(v)) {
        consider(oobaboogaOf(v));
        for (const x of Object.values(v)) if (isObj(x) || Array.isArray(x)) consider(largestMessageArray(x, depth + 1));
    }
    return best;
}

/** SillyTavern `.jsonl`: строка заголовка (user_name, character_name), дальше реплики. */
export function sillyTavernOf(text: string): { messages: Msg[]; character: string } | null {
    const lines = text.split(/\r?\n/).filter((l) => l.trim());
    if (lines.length < 2) return null;
    let character = '';
    const out: Msg[] = [];
    for (const line of lines) {
        let o: unknown;
        try { o = JSON.parse(line); } catch { return null; }
        if (!isObj(o)) return null;
        if ('user_name' in o || 'character_name' in o) { character = str(o.character_name); continue; }
        const m = messageOf(o);
        if (m) out.push(m);
    }
    // Расширение Janitor AI пишет приветствие персонажа дважды.
    if (out.length > 1 && out[0].role === out[1].role && out[0].name === out[1].name && out[0].text === out[1].text) out.shift();
    return out.length ? { messages: out, character } : null;
}

// ── WhatsApp и Telegram ─────────────────────────────────────────────────────

/** Начало строки переписки WhatsApp: «[31.01.24, 12:34:56] …» (iPhone),
 *  «31/01/2024, 12:34 - …» (Android), «1/31/24, 2:05 PM - …», ISO-дата. */
const WA_STAMP = /^‎?\[?(\d{1,4})([./-])(\d{1,2})[./-](\d{1,4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:[\s  ]*([AaPp])\.?[\s  ]?[Mm]\.?)?\]?\s*(?:[-–—]\s+)?([\s\S]*)$/;
/** Отправитель и текст после отметки времени. */
const WA_SENDER = /^([^:‎\n]{1,80}?):\s([\s\S]*)$/;
/** Имя записи в строке переписки: «<attached: 00000012-AUDIO-….opus>», «PTT-….opus (file attached)». */
const WA_FILE = /([\w\-. ]+?\.(?:opus|ogg|oga|m4a|mp3|aac|amr|wav|flac|mp4|m4v|mov|3gp|webm))\b/i;

type WaLine = { p1: number; p2: number; p3: number; p1len: number; sep: string; h: number; mi: number; s: number; pm: string; rest: string };

function waLine(line: string): WaLine | null {
    const m = WA_STAMP.exec(line);
    if (!m) return null;
    return {
        p1: +m[1], p2: +m[3], p3: +m[4], p1len: m[1].length, sep: m[2],
        h: +m[5], mi: +m[6], s: +(m[7] || 0), pm: (m[8] || '').toLowerCase(), rest: m[9] || '',
    };
}

type DateOrder = 'dmy' | 'mdy' | 'ymd';

function waTime(l: WaLine, order: DateOrder): number {
    const [yy, mo, d] = order === 'ymd' ? [l.p1, l.p2, l.p3] : order === 'dmy' ? [l.p3, l.p2, l.p1] : [l.p3, l.p1, l.p2];
    const y = yy < 100 ? yy + 2000 : yy;
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return 0;
    let h = l.h % 24;
    if (l.pm === 'p' && h < 12) h += 12;
    if (l.pm === 'a' && h === 12) h = 0;
    const t = new Date(y, mo - 1, d, h, l.mi, l.s).getTime();
    return Number.isFinite(t) ? t : 0;
}

/** Сколько раз время идёт назад — порядок дня и месяца, который даёт меньше, верный. */
function backwards(times: number[]): number {
    let n = 0;
    for (let i = 1; i < times.length; i++) if (times[i] && times[i - 1] && times[i] < times[i - 1]) n++;
    return n;
}

/**
 * Переписка WhatsApp («Экспорт чата»): реплики с отправителем и временем и
 * подсказки, кто прислал голосовые (по имени файла в строке). Порядок дня и
 * месяца у выгрузки свой на каждый язык телефона: точка — день первым, год из
 * четырёх цифр в начале — ISO, иначе выбирается порядок, при котором время не
 * идёт назад; не вышло — времени нет (порядок файла и так хронологический).
 * null — не WhatsApp.
 */
export function whatsAppOf(text: string): { messages: Msg[]; hints: Record<string, VoiceNoteHint> } | null {
    const lines = text.replace(/^﻿/, '').split(/\r?\n/);
    const firstLines = lines.filter((l) => l.trim()).slice(0, 50);
    if (firstLines.length < 2 || !waLine(firstLines[0])) return null;
    if (firstLines.filter((l) => waLine(l)).length < Math.min(3, firstLines.length)) return null;

    type Raw = { stamp: WaLine; name: string; text: string; system: boolean };
    const raws: Raw[] = [];
    for (const line of lines) {
        const st = waLine(line);
        if (!st) {
            const last = raws[raws.length - 1];
            if (last && line.trim()) last.text += `\n${line}`;
            continue;
        }
        const sender = WA_SENDER.exec(st.rest);
        if (!sender) {
            raws.push({ stamp: st, name: '', text: st.rest, system: true });
            continue;
        }
        raws.push({ stamp: st, name: sender[1].trim(), text: sender[2], system: false });
    }
    const named = raws.filter((r) => !r.system && r.name);
    if (named.length < 2) return null;

    const stamps = raws.map((r) => r.stamp);
    let order: DateOrder;
    if (stamps.some((s) => s.p1len === 4)) order = 'ymd';
    else if (stamps[0].sep === '.') order = 'dmy';
    else if (stamps.some((s) => s.p1 > 12)) order = 'dmy';
    else if (stamps.some((s) => s.p2 > 12)) order = 'mdy';
    else order = stamps.some((s) => s.pm) ? 'mdy' : 'dmy';
    let times = stamps.map((s) => waTime(s, order));
    if (order !== 'ymd' && backwards(times) > Math.max(1, times.length / 100)) {
        const other: DateOrder = order === 'dmy' ? 'mdy' : 'dmy';
        const alt = stamps.map((s) => waTime(s, other));
        times = backwards(alt) < backwards(times) ? alt : times;
    }
    if (backwards(times) > Math.max(1, times.length / 100)) times = times.map(() => 0);

    const messages: Msg[] = [];
    const hints: Record<string, VoiceNoteHint> = {};
    raws.forEach((r, i) => {
        if (r.system || !r.name) return;
        const body = r.text.trim();
        const file = WA_FILE.exec(body);
        if (file) hints[baseName(file[1])] = { speaker: r.name, at: times[i] };
        // Вложение и «медиа пропущено» — метки WhatsApp, не слова человека: с U+200E
        // (iPhone), в <…> или «имя.ext (файл добавлен)» на языке телефона (Android).
        if (!body || r.text.startsWith('‎') || /^<[^>]*>$/.test(body) || /^\S+\.\w{2,5}\s*\([^)]*\)$/.test(body)) return;
        messages.push({ text: body, role: '', name: r.name, at: times[i], chat: '' });
    });
    return messages.length >= 2 || Object.keys(hints).length > 0 ? { messages, hints } : null;
}

/** Кто прислал голосовые и ролики в выгрузке Telegram (`result.json`: `file`, `media_type`, `from`). */
export function telegramHints(v: unknown, depth = 0): Record<string, VoiceNoteHint> {
    const out: Record<string, VoiceNoteHint> = {};
    if (depth > 4 || !isObj(v)) return out;
    if (Array.isArray(v.messages)) {
        for (const m of v.messages) {
            if (!isObj(m) || typeof m.file !== 'string') continue;
            const kind = str(m.media_type);
            const mime = str(m.mime_type);
            if (!['voice_message', 'video_message', 'audio_file', 'video_file'].includes(kind) && !/^(audio|video)\//.test(mime)) continue;
            const speaker = str(m.from).trim();
            if (speaker) out[baseName(m.file)] = { speaker, at: timeOf(m.date_unixtime ?? m.date) };
        }
    }
    for (const x of Object.values(v)) {
        if (isObj(x)) Object.assign(out, telegramHints(x, depth + 1));
        else if (Array.isArray(x)) for (const y of x.slice(0, 500)) if (isObj(y)) Object.assign(out, telegramHints(y, depth + 1));
    }
    return out;
}

// ── Разговор в запрос ───────────────────────────────────────────────────────

function byTime(msgs: Msg[]): Msg[] {
    return msgs.every((m) => m.at > 0) ? [...msgs].sort((a, b) => a.at - b.at) : msgs;
}

/** Последние сообщения в потолках сервиса: число, длина реплики, текст разговора. */
export function chatOf(msgs: Msg[], title?: string): ImportChat {
    const all = byTime(msgs);
    let picked = all.slice(-IMPORT_LIMITS.messages).map<ImportMessage>((m) => ({
        role: m.role,
        ...(m.name ? { name: m.name.slice(0, 120) } : {}),
        text: m.text.length > IMPORT_LIMITS.messageChars ? m.text.slice(0, IMPORT_LIMITS.messageChars) : m.text,
        at_ms: m.at,
    }));
    let bytes = 0;
    let from = picked.length;
    while (from > 0) {
        const b = encoder.encode(picked[from - 1].text).length;
        if (bytes + b > IMPORT_LIMITS.chatTextBytes) break;
        bytes += b;
        from--;
    }
    picked = picked.slice(from);
    return { ...(title ? { title: title.slice(0, 200) } : {}), total: all.length, messages: picked };
}

/** Имена тех, кто говорит в разговоре, кроме самого человека: его имя — не имя персонажа (файл расширения подписывает и его строки). */
function namesOf(msgs: Msg[]): string[] {
    const seen = new Map<string, number>();
    for (const m of msgs) if (m.name && m.role !== 'user') seen.set(m.name, (seen.get(m.name) || 0) + 1);
    return [...seen.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n).slice(0, 5);
}

// ── Выгрузка Character.AI ───────────────────────────────────────────────────

/**
 * Персонаж выгрузки: `record` — его запись (карточка для переноса), `own` — это персонаж самого человека, с определением.
 * Официальная выгрузка отдаёт записи только своих персонажей; файл расширения — и чужих, какими их показывает сайт,
 * и говорит, чей персонаж, полем `mine`. `face` — картинка, лежащая в самом файле (`fields.ts::pictureOf`), `id` — номер
 * персонажа в приложении: тёзок разных авторов в разных файлах различает только он.
 */
export type PickCharacter = { name: string; id?: string; record?: Obj; own?: boolean; face?: string };
/**
 * Групповой чат (у Character.AI — «комната»; в файле нашего расширения — `group_chats`): название, его персонажи и
 * сколько реплик в нём написали ДРУГИЕ люди (`others`).
 * 🔴 Историей одного героя он не переносится: в нём говорят несколько персонажей, и их слова легли бы в память одного
 * героя как его собственные. Он продолжается ИСТОРИЕЙ, которую ведёт Рассказчик (`story.ts`, шлюз
 * `handler/episode_import.go`), а его персонажи переносятся героями по одному. 🔴 Слова других людей комнаты
 * устройство не покидают: в запрос идут только строки хозяина аккаунта и персонажей (`Msg.other`).
 */
export type PickGroup = { title: string; characters: string[]; others: number };
/** Картинка, лежащая в самом файле (`data:image/…`), и номер реплики, под которой она стоит. */
export type PickPicture = { after: number; url: string };
/**
 * `title` — как разговор назван в приложении, `gpt` — его вёл свой GPT человека, `gptId` — который (`assistants.ts`);
 * `who` — номер персонажа выгрузки, с которым этот разговор (файл назвал его сам — имена бывают одинаковыми), `facts` — что
 * человек велел персонажу помнить в этом разговоре (`perchance.ts`, `janitor.ts`), `pictures` — картинки, которые он сохранил
 * в чате: их видит только просмотрщик, в перенос они не идут.
 */
export type PickChat = {
    id: string; count: number; firstAt: number; lastAt: number; first: string; names: string[]; messages: Msg[];
    group?: PickGroup; title?: string; gpt?: boolean; gptId?: string; who?: number; facts?: string[]; pictures?: PickPicture[];
};

/** `app` — выгрузка помощника: персонажей в ней нет, выбирают разговор. `from` — чьи персонажи; нет — Character.AI. */
export type ImportPick = {
    file: string;
    app?: AssistantApp;
    from?: 'perchance' | 'janitor';
    characters: PickCharacter[];
    chats: PickChat[];
};

/** Файл нашего расширения выгрузки (`scripts/cai-exporter`, один JSON): тот же выбор, что у официальной выгрузки, но реплики подписаны. */
const CAI_EXPORTER_FORMAT = 'amavie.character-ai-export';

function isCaiMessage(o: unknown): boolean {
    return isObj(o) && (typeof o.raw_content === 'string' || (isObj(o.candidate) && typeof o.candidate.raw_content === 'string'));
}

/** Персонажи и разговоры выгрузки (по всем её JSON). Форма выгрузки
 *  официально не описана: ищем реплики `raw_content` и записи персонажей
 *  где угодно в файлах. */
export function caiExportOf(jsons: { name: string; value: unknown }[]): ImportPick | null {
    const chats = new Map<string, Msg[]>();
    const characters = new Map<string, PickCharacter>();
    const groups = new Map<string, { title: string; characters: string[]; people: number }>();
    /** Имена хозяина аккаунта из файла расширения: по ним узнаются его строки, если файл их не пометил. */
    const owner = new Set<string>();
    const visit = (v: unknown, file: string, depth: number) => {
        if (depth > 7) return;
        if (Array.isArray(v)) {
            if (v.slice(0, 20).some(isCaiMessage)) {
                for (const x of v) {
                    if (!isCaiMessage(x)) continue;
                    const m = messageOf(x);
                    if (!m) continue;
                    const key = m.chat || file;
                    const list = chats.get(key) || [];
                    list.push(m);
                    chats.set(key, list);
                }
                return;
            }
            for (const x of v) visit(x, file, depth + 1);
            return;
        }
        if (!isObj(v)) return;
        if (v.format === CAI_EXPORTER_FORMAT && isObj(v.user)) {
            for (const n of [str(v.user.username), str(v.user.name)]) if (n.trim()) owner.add(n.trim().toLowerCase());
        }
        // Групповой чат: его реплики лежат под id комнаты, как реплики разговора — под id чата.
        if (str(v.room_id) && Array.isArray(v.messages)) {
            const cast = Array.isArray(v.characters) ? v.characters.map((c) => (isObj(c) ? str(c.name).trim() : '')).filter(Boolean) : [];
            groups.set(str(v.room_id), { title: str(v.title).trim(), characters: [...new Set(cast)], people: Array.isArray(v.people) ? v.people.length : 0 });
        }
        const card = cardOf(v);
        if (card && card.name && card.app === 'character_ai') {
            const prev = characters.get(card.name);
            const record = isObj(v.character) ? v.character : v;
            if (!prev || !prev.record) characters.set(card.name, { name: card.name, record, own: record.mine !== false });
        } else {
            const name = str(v.participant__name) || (typeof v.external_id === 'string' ? str(v.name) || str(v.title) : '');
            if (name && !characters.has(name)) characters.set(name, { name });
        }
        for (const x of Object.values(v)) if (isObj(x) || Array.isArray(x)) visit(x, file, depth + 1);
    };
    for (const j of jsons) visit(j.value, j.name, 0);
    if (chats.size === 0 && characters.size === 0) return null;
    const pickChats: PickChat[] = [...chats.entries()].map(([id, msgs]) => {
        const room = groups.get(id);
        const sorted = byTime(room ? markOthers(msgs, room.people, owner) : msgs);
        const group: PickGroup | undefined = room && { title: room.title, characters: room.characters, others: sorted.filter((m) => m.other).length };
        return {
            id, count: sorted.length,
            firstAt: sorted[0]?.at || 0, lastAt: sorted[sorted.length - 1]?.at || 0,
            first: (sorted[0]?.text || '').slice(0, 160), names: namesOf(sorted), messages: sorted,
            ...(group ? { group } : {}),
        };
    }).sort((a, b) => b.count - a.count);
    return { file: '', characters: [...characters.values()], chats: pickChats };
}

/**
 * Чьи реплики людей в групповом чате: хозяина аккаунта или другого человека (`other`). Файл пометил свои строки
 * (`mine`) — остальные люди чужие. Не пометил: в комнате один человек — это хозяин; несколько — свои узнаются по имени
 * хозяина, а где его не назвать, чужими считаются все: чужое слово не уходит по догадке.
 */
function markOthers(msgs: Msg[], people: number, owner: Set<string>): Msg[] {
    const marked = msgs.some((m) => m.mine);
    return msgs.map((m) => {
        if (m.role !== 'user') return m;
        const mine = marked ? m.mine === true : people <= 1 || owner.has(m.name.trim().toLowerCase());
        return mine ? m : { ...m, other: true };
    });
}

/** Первое сообщение длиннее — вступление, которым человек описал персонажа: в разговоре сервис читает из реплики только 500 знаков. */
const LEAD_MIN = 500;

/** Разговор помощника: кто говорит, известно, а кто он — в его репликах и во вступлении человека (едет и текстом). */
function assistantRequest(app: AssistantApp, chat: PickChat, fileName: string): ImportRequest {
    const lead = chat.messages[0];
    const told = lead?.role === 'user' && lead.text.length > LEAD_MIN ? clipBytes(lead.text, IMPORT_LIMITS.textBytes) : '';
    return {
        source: 'chat', app, file_name: fileName, ...(told ? { text: told } : {}),
        chat: chatOf(chat.messages, chat.title || chat.first),
    };
}

/** Запрос из выбора в выгрузке: персонаж (его запись — карточка, если это свой
 *  бот) и один разговор. Групповой чат разговором не едет (`PickGroup`). */
export function pickRequest(pick: ImportPick, character: PickCharacter | null, chat: PickChat | null): ImportRequest {
    if (pick.app) {
        if (!chat) throw new ImportError('empty');
        return assistantRequest(pick.app, chat, pick.file);
    }
    const solo = chat && !chat.group ? chat : null;
    // Имена остальных персонажей — подсказка там, где файл не говорит, кто написал реплику (официальная выгрузка).
    const names = [character?.name, ...(pick.from ? [] : pick.characters.map((c) => c.name)), ...(solo?.names || [])]
        .filter((n): n is string => !!n)
        .filter((n, i, a) => a.indexOf(n) === i)
        .slice(0, 5);
    let card = character?.record ? JSON.stringify(character.record) : '';
    if (encoder.encode(card).length > IMPORT_LIMITS.cardJsonBytes) card = '';
    const req: ImportRequest = {
        ...(pick.from ? { source: card ? 'card' : 'chat', app: pick.from } : { source: 'character_ai_export', app: 'character_ai' }),
        file_name: pick.file, character_names: names,
    };
    if (card) req.card_json = card;
    if (solo) req.chat = chatOf(solo.messages, solo.title || solo.first);
    if (solo?.facts) req.text = clipBytes(solo.facts.join('\n'), IMPORT_LIMITS.textBytes);
    if (!req.card_json && !req.chat) throw new ImportError('empty');
    return req;
}

/**
 * Персонажи нескольких выгрузок одного приложения: тот же герой — одной строкой, `place` — его номер в общем списке по
 * номеру в своём файле. Тёзки одного файла — разные герои (копия персонажа — тоже персонаж) и между собой не сливаются.
 */
function joinCharacters(parts: ImportPick[]): { characters: PickCharacter[]; place: number[][] } {
    const characters: PickCharacter[] = [];
    const place = parts.map((part) => {
        const room = new Set(characters.keys());
        return part.characters.map((c) => {
            const name = c.name.trim().toLowerCase();
            const twins = [...room].filter((i) => (c.id && characters[i].id ? characters[i].id === c.id : characters[i].name.trim().toLowerCase() === name));
            const record = JSON.stringify(c.record);
            const at = twins.find((i) => JSON.stringify(characters[i].record) === record) ?? twins[0];
            if (at === undefined) return characters.push(c) - 1;
            room.delete(at);
            // Запись персонажа знает не каждый файл, а «свой он или чужой» — тем более: берётся та, что знает больше.
            if ((c.record && !characters[at].record) || (c.own && !characters[at].own)) characters[at] = { ...characters[at], ...c };
            return at;
        });
    });
    return { characters, place };
}

/**
 * Выгрузки одного приложения, выбранные отдельными файлами, — один выбор: части выгрузки помощника
 * (`conversations-000.json`…), файлы расширения Character.AI, чаты Perchance и Janitor AI. Приложений несколько — берётся
 * первое: герой один, и он из одного места.
 */
export function joinPicks(picks: ImportPick[]): ImportPick | null {
    const first = picks[0];
    if (!first) return null;
    const parts = picks.filter((p) => p.app === first.app && p.from === first.from);
    if (parts.length === 1) return first;
    const { characters, place } = joinCharacters(parts);
    const chats = parts.flatMap((p, n) => p.chats.map((c) => (c.who === undefined ? c : { ...c, who: place[n][c.who] })));
    return { ...first, file: [...new Set(parts.map((p) => p.file))].join(', ').slice(0, 200), characters, chats: chatsInOrder(chats) };
}

// ── Файл ────────────────────────────────────────────────────────────────────

/** Запись архива переписки — кандидат для агента голоса; `open` достаёт её файлом. */
export type ArchiveNote = VoiceNoteCandidate & { open: () => Promise<Blob> };

/**
 * Что дал файл: запрос сразу (и картинка облика, если есть), выбор (выгрузка
 * Character.AI или помощника) или только записи (архив голосовых, переписка из одних
 * голосовых). `loose` — незнакомый JSON: сервис прочитает его моделью, а рядом
 * с настоящей карточкой он едет текстом. `whole` — один сохранённый чат без потолков
 * переноса: его показывает просмотрщик. `hints` — кто прислал записи (по
 * имени файла), `notes` — записи самого архива.
 */
export type ImportReading =
    | { kind: 'request'; request: ImportRequest; picture?: Blob; loose?: boolean; whole?: ImportPick; hints?: Record<string, VoiceNoteHint>; notes?: ArchiveNote[] }
    | { kind: 'pick'; pick: ImportPick; hints?: Record<string, VoiceNoteHint>; notes?: ArchiveNote[] }
    | { kind: 'notes'; hints?: Record<string, VoiceNoteHint>; notes?: ArchiveNote[] };

function parseJsonLoose(text: string): unknown {
    try { return JSON.parse(text); } catch { return undefined; }
}

const IMAGE_TYPES: Record<string, string> = { png: 'image/png', webp: 'image/webp', jpg: 'image/jpeg', jpeg: 'image/jpeg' };

function blobOf(name: string, bytes: Uint8Array): Blob {
    const ext = name.toLowerCase().split('.').pop() || '';
    return new Blob([bytes as BlobPart], { type: IMAGE_TYPES[ext] || 'application/octet-stream' });
}

function textRequest(text: string, fileName?: string): ImportRequest {
    const t = text.trim();
    if (!t) throw new ImportError('empty');
    if (encoder.encode(t).length > IMPORT_LIMITS.textBytes) throw new ImportError('too_large');
    return { source: 'text', app: '', ...(fileName ? { file_name: fileName } : {}), text: t };
}

function cardRequest(json: string, name: string, app: ImportApp, fileName: string): ImportRequest {
    if (encoder.encode(json).length > IMPORT_LIMITS.cardJsonBytes) throw new ImportError('too_large');
    return { source: 'card', app, file_name: fileName, card_json: json, ...(name ? { character_names: [name] } : {}) };
}

function chatRequest(msgs: Msg[], fileName: string, app: ImportApp, character?: string): ImportRequest {
    const names = [character, ...namesOf(msgs)].filter((n): n is string => !!n).filter((n, i, a) => a.indexOf(n) === i);
    return { source: 'chat', app, ...(fileName ? { file_name: fileName } : {}), character_names: names.slice(0, 5), chat: chatOf(msgs) };
}

/** JSON-значение файла → запрос; null — не узнали (решит вызывающий). */
function jsonRequest(value: unknown, raw: string, fileName: string): ImportRequest | null {
    const record = janitorCardOf(value);
    if (record) return cardRequest(JSON.stringify(record.card), record.name, 'janitor', fileName);
    const card = cardOf(value);
    if (card) return cardRequest(raw, card.name, card.app, fileName);
    const msgs = largestMessageArray(value);
    if (msgs && msgs.length >= 2) return chatRequest(msgs, fileName, '');
    return null;
}

/** Разговоры помощника → выбор: какой из них персонаж, знает только человек. */
function assistantPick({ app, chats }: AssistantChats, fileName: string): ImportReading {
    if (chats.length === 0) throw new ImportError('empty');
    return { kind: 'pick', pick: { file: fileName, app, characters: [], chats } };
}

/** Разговор, скопированный со страницы помощника: вступление человека едет и текстом, как из выгрузки (`assistantRequest`). */
function pastedRequest(text: string, fileName?: string): ImportRequest | null {
    const talk = pastedChatOf(text);
    if (!talk) return null;
    const first = talk.messages[0];
    const told = [talk.lead, first.role === 'user' && first.text.length > LEAD_MIN ? first.text : ''].filter(Boolean).join('\n\n');
    return {
        source: 'chat', app: talk.app, ...(fileName ? { file_name: fileName } : {}),
        ...(told ? { text: clipBytes(told, IMPORT_LIMITS.textBytes) } : {}), ...(talk.name ? { character_names: [talk.name] } : {}),
        chat: chatOf(talk.messages, first.text.slice(0, 160)),
    };
}

/** Вставленное в поле — переписка (с помощником, из Perchance, из WhatsApp)? null — это описание персонажа, оно едет текстом. */
export function pastedChatRequest(text: string): ImportRequest | null {
    const marked = perchanceTextOf(text);
    if (marked) return chatRequest(marked, '', 'perchance');
    const talk = pastedRequest(text);
    if (talk) return talk;
    const wa = whatsAppOf(text.trim());
    return wa && wa.messages.length >= 2 ? chatRequest(wa.messages, '', '') : null;
}

const withHints = (hints: Record<string, VoiceNoteHint>) => (Object.keys(hints).length > 0 ? { hints } : {});

/** Выгрузка персонажей и чатов (Perchance, Janitor AI) → выбор; null — это не она. */
function exportPick(pick: ImportPick | null, fileName: string): ImportReading | null {
    if (pick && pick.chats.length === 0 && pick.characters.length === 0) throw new ImportError('empty');
    return pick && { kind: 'pick', pick: { ...pick, file: fileName } };
}

/** Один чат, сохранённый файлом: чей он, реплики целиком и кто в нём персонаж ('' — файл не назвал). */
type SavedChat = { app: 'perchance' | 'janitor' | 'sillytavern'; messages: Msg[]; character: string };

function savedChatOf(t: string, fileName: string): SavedChat | null {
    const marked = perchanceTextOf(t);
    if (marked) return { app: 'perchance', messages: marked, character: perchanceFileCharacter(fileName) };
    const lines = t.startsWith('{') ? sillyTavernOf(t) : null;
    const said = lines ? janitorLinesOf(lines.messages, fileName) : janitorTextOf(t, fileName);
    return said ? { app: 'janitor', ...said } : lines && { app: 'sillytavern', ...lines };
}

function savedReading({ app, messages, character }: SavedChat, fileName: string): ImportReading {
    const names = (character ? [character] : namesOf(messages)).slice(0, 1);
    return {
        kind: 'request', request: chatRequest(messages, fileName, app, character),
        whole: {
            file: fileName, ...(app === 'sillytavern' ? {} : { from: app }), characters: names.map((name) => ({ name })),
            chats: [{
                // Номера у чата нет, а имя файла у двух чатов с одним персонажем бывает одно.
                id: `${fileName}-${messages.length}`, count: messages.length, firstAt: messages[0].at, lastAt: messages[messages.length - 1].at,
                first: messages[0].text.slice(0, 160), names, messages,
            }],
        },
    };
}

/** Текст файла (не архив и не PNG) → запрос, выбор или только подсказки о записях. */
export function readImportText(text: string, fileName: string): ImportReading {
    const t = text.replace(/^﻿/, '').trim();
    if (!t) throw new ImportError('empty');
    if (t.startsWith('{') || t.startsWith('[')) {
        const value = parseJsonLoose(t);
        if (value !== undefined) {
            const own = exportPick(perchanceExportOf(value) ?? janitorExportOf(value), fileName);
            if (own) return own;
            const talks = assistantChatsOf(value);
            if (talks) {
                // Один разговор, сохранённый файлом, выбирать не из чего.
                const only = Array.isArray(value) ? undefined : talks.chats[0];
                return only && talks.chats.length === 1
                    ? { kind: 'request', request: assistantRequest(talks.app, only, fileName) }
                    : assistantPick(talks, fileName);
            }
            if ((Array.isArray(value) && value.slice(0, 20).some(isCaiMessage)) || (isObj(value) && value.format === CAI_EXPORTER_FORMAT)) {
                const pick = caiExportOf([{ name: fileName, value }]);
                if (pick) return { kind: 'pick', pick: { ...pick, file: fileName } };
            }
            const hints = telegramHints(value);
            const req = jsonRequest(value, t, fileName);
            if (req) return { kind: 'request', request: req, ...withHints(hints) };
            if (Object.keys(hints).length > 0) return { kind: 'notes', hints };
            // Незнакомый JSON — сервис прочитает его моделью.
            if (encoder.encode(t).length <= IMPORT_LIMITS.cardJsonBytes) {
                return { kind: 'request', request: { source: 'card', app: '', file_name: fileName, card_json: t }, loose: true };
            }
            throw new ImportError('unreadable');
        }
    }
    const saved = savedChatOf(t, fileName);
    if (saved) return savedReading(saved, fileName);
    const talk = pastedRequest(t, fileName);
    if (talk) return { kind: 'request', request: talk };
    // Оборванный JSON не велик, а испорчен: коротким он ещё едет текстом (модель прочтёт и такую карточку), длинный читать нечем.
    if (/\.json$/i.test(fileName) && encoder.encode(t).length > IMPORT_LIMITS.textBytes) throw new ImportError('unreadable');
    const wa = whatsAppOf(t);
    if (wa) {
        if (wa.messages.length >= 2) return { kind: 'request', request: chatRequest(wa.messages, fileName, ''), ...withHints(wa.hints) };
        return { kind: 'notes', ...withHints(wa.hints) };
    }
    return { kind: 'request', request: textRequest(t, fileName) };
}

/** Текст документа Word (`word/document.xml`) или OpenDocument (`content.xml`): абзацы — строками. */
export function documentText(xml: string): string {
    return decodeEntities(xml
        .replace(/<w:tab\/>|<text:tab\/>/g, '\t')
        .replace(/<w:br\/>|<text:line-break\/>/g, '\n')
        .replace(/<text:s(?:\s+text:c="(\d+)")?\s*\/>/g, (_, n) => ' '.repeat(Math.min(Number(n) || 1, 40)))
        .replace(/<\/w:p>|<\/text:p>|<\/text:h>/g, '\n')
        .replace(/<[^>]+>/g, ''))
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

/** Текст файла: UTF-8, а с меткой порядка байт — UTF-16 (так сохраняет Блокнот). */
function decodeText(b: Uint8Array, fatal: boolean): string {
    if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return new TextDecoder('utf-16le').decode(b.subarray(2));
    if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) return new TextDecoder('utf-16be').decode(b.subarray(2));
    return new TextDecoder('utf-8', { fatal }).decode(b);
}

/** Байты файла (не архив) → запрос или выбор; архив — `readImportArchive`. */
export async function readImportBytes(bytes: Uint8Array, fileName: string): Promise<ImportReading> {
    if (isZip(bytes)) return readImportArchive(new Blob([bytes as BlobPart]), fileName);
    if (isGzip(bytes)) return readImportBytes(gunzip(bytes), fileName.replace(/\.gz$/i, ''));
    if (bytes.length > IMPORT_LIMITS.unzippedBytes) throw new ImportError('too_large');
    if (isPng(bytes)) {
        const json = cardJsonFromPng(bytes);
        if (!json) throw new ImportError('no_picture');
        const card = cardOf(parseJsonLoose(json));
        return {
            kind: 'request',
            request: cardRequest(json, card?.name || '', card?.app || '', fileName),
            picture: new Blob([bytes as BlobPart], { type: 'image/png' }),
        };
    }
    if (isCborExport(bytes)) {
        const reading = exportPick(perchanceExportOf(cborValue(bytes)), fileName);
        if (reading) return reading;
    }
    let text: string;
    try {
        text = decodeText(bytes, true);
    } catch {
        throw new ImportError('unreadable');
    }
    return readImportText(text, fileName);
}

const ARCHIVE_TEXT = /\.(json|jsonl|txt|md|markdown)$/i;
/** Навык помощника — папка с `SKILL.md`: так Gemini и ChatGPT отдают бывшие Gems и свои GPT. */
const SKILL_FILE = /(?:^|\/)skill\.md$/i;
const SKILL_TEXT = /\.(md|markdown|txt)$/i;
/** PNG-карточка в архиве не больше; крупнее — фотографии переписки. */
const ARCHIVE_PNG_MAX = 8 * 1024 * 1024;

/** Записи архива с видом по имени — кандидаты для агента голоса. */
function archiveNotes(file: Blob, entries: ZipEntry[], password: string | undefined): ArchiveNote[] {
    const out: ArchiveNote[] = [];
    entries.forEach((e, order) => {
        const kind: MediaKind | null = mediaKindByName(e.name);
        if (!kind) return;
        out.push({ name: baseName(e.name), size: e.size, kind, order, open: () => zipBlob(file, e, mediaTypeByName(e.name), password) });
    });
    return out;
}

/**
 * Архив (ZIP, CharX, документ Word) — читается кусками с диска (`zip.ts`): из
 * него достаются только тексты, карточка и её картинка; записи — кандидатами
 * для агента голоса, без распаковки. Архив закрыт, а пароля нет (или не тот) —
 * отказ `locked` (`wrong_password`): окно спрашивает его и читает снова.
 */
export async function readImportArchive(file: Blob, fileName: string, typed?: string): Promise<ImportReading> {
    const entries = (await zipEntries(file, IMPORT_LIMITS.zipEntries))
        .filter((e) => !/^__macosx\//i.test(e.name) && !baseName(e.name).startsWith('._'));
    const password = await zipPassword(file, entries, typed);
    const byName = new Map(entries.map((e) => [e.name, e]));
    let budget = IMPORT_LIMITS.unzippedBytes;
    const read = async (e: ZipEntry): Promise<Uint8Array | null> => {
        if (e.size > budget) return null;
        budget -= e.size;
        return zipRead(file, e, password);
    };
    const notes = archiveNotes(file, entries, password);
    const withNotes = (r: ImportReading): ImportReading => (notes.length > 0 ? { ...r, notes } : r);

    // Документ Word или OpenDocument — его текст.
    const doc = byName.get('word/document.xml') || (byName.has('mimetype') ? byName.get('content.xml') : undefined);
    if (doc) {
        const b = await read(doc);
        if (!b) throw new ImportError('too_large');
        return withNotes({ kind: 'request', request: textRequest(documentText(decodeText(b, false)), fileName) });
    }

    // Чат, сохранённый книгой для читалки.
    const book = entries.find((e) => /(?:^|\/)content\.xhtml$/i.test(e.name));
    const said = book && janitorBookOf(decodeText((await read(book)) ?? new Uint8Array(), false));
    if (said) return savedReading({ app: 'janitor', ...said }, fileName);

    // Навык помощника: указания персонажу и справочники рядом с ними — его описание.
    const skills = entries.filter((e) => SKILL_FILE.test(e.name));
    if (skills.length > 0) {
        const told: string[] = [];
        for (const e of [...skills, ...entries.filter((x) => SKILL_TEXT.test(x.name) && !SKILL_FILE.test(x.name))]) {
            const b = await read(e);
            if (b) told.push(decodeText(b, false).trim());
        }
        const text = clipBytes(told.filter(Boolean).join('\n\n'), IMPORT_LIMITS.textBytes);
        return withNotes({ kind: 'request', request: textRequest(text, fileName) });
    }

    // Выгрузка помощника. Части читаются по одной, и от каждой остаются только реплики: у тех, кто говорит с ним каждый
    // день, это сотни мегабайт, — общий разбор ниже держал бы их в памяти телефона все разом. 🔴 Записи такого архива
    // (голосовой режим) — из всех разговоров, а не из выбранного: кандидатами голоса они не становятся.
    const talks: AssistantChats[] = [];
    for (const e of entries) {
        if (!isAssistantChatFile(e.name) || e.size > IMPORT_LIMITS.unzippedBytes) continue;
        const part = assistantChatsOf(parseJsonLoose(decodeText(await zipRead(file, e, password), false)));
        if (part) talks.push(part);
    }
    if (talks.length > 0) {
        return assistantPick({ app: talks[0].app, chats: chatsInOrder(talks.flatMap((x) => x.chats)) }, fileName);
    }

    // CharX: card.json и картинка карточки.
    const cardEntry = entries.find((e) => e.name.toLowerCase() === 'card.json');
    if (cardEntry) {
        const b = await read(cardEntry);
        const raw = b ? decodeText(b, false) : '';
        const value = parseJsonLoose(raw);
        const card = cardOf(value);
        if (card) {
            const picture = isObj(value) ? await charxPicture(file, entries, value, read) : undefined;
            return withNotes({ kind: 'request', request: cardRequest(raw, card.name, card.app || 'risu', fileName), picture });
        }
    }

    const texts: { name: string; text: string }[] = [];
    for (const e of entries) {
        if (!ARCHIVE_TEXT.test(e.name)) continue;
        const b = await read(e);
        if (b) texts.push({ name: e.name, text: decodeText(b, false) });
    }
    const jsons = texts
        .filter((t) => /\.json$/i.test(t.name))
        .map((t) => ({ name: t.name, value: parseJsonLoose(t.text) }))
        .filter((j) => j.value !== undefined);
    const pick = caiExportOf(jsons);
    if (pick && (pick.chats.length > 0 || pick.characters.some((c) => c.record))) {
        return withNotes({ kind: 'pick', pick: { ...pick, file: fileName } });
    }

    // Карточка или переписка внутри (WhatsApp, Telegram, SillyTavern); простой
    // текст — только если ничего другого нет.
    let plain: ImportReading | null = null;
    const hints: Record<string, VoiceNoteHint> = {};
    const picks: ImportPick[] = [];
    let told: ImportReading | null = null;
    for (const t of texts) {
        let r: ImportReading;
        try {
            r = readImportText(t.text, baseName(t.name));
        } catch {
            continue;
        }
        Object.assign(hints, r.hints);
        // Чаты, сохранённые по одному и сложенные в архив, — один выбор, как и выбранные по отдельности.
        if (r.kind === 'pick') picks.push(r.pick);
        else if (r.kind === 'request' && r.request.source !== 'text' && !r.loose) told = told || r;
        else if (r.kind === 'request') plain = plain || r;
    }
    const joined = joinPicks(picks);
    if (joined) return withNotes({ kind: 'pick', pick: { ...joined, file: fileName }, ...withHints(hints) });
    if (told) return withNotes({ ...told, ...withHints(hints) });
    for (const e of entries) {
        if (!/\.png$/i.test(e.name) || e.size > ARCHIVE_PNG_MAX) continue;
        const b = await read(e);
        if (b && cardJsonFromPng(b)) return withNotes({ ...(await readImportBytes(b, baseName(e.name))), ...withHints(hints) });
    }
    if (plain) return withNotes({ ...plain, ...withHints(hints) });
    if (notes.length > 0) return { kind: 'notes', notes, ...withHints(hints) };
    throw new ImportError('unreadable');
}

/** Картинка CharX: ассет `icon` карточки, иначе первая картинка в assets/icon. */
async function charxPicture(
    file: Blob, entries: ZipEntry[], card: Obj, read: (e: ZipEntry) => Promise<Uint8Array | null>,
): Promise<Blob | undefined> {
    const data = isObj(card.data) ? card.data : card;
    const assets = Array.isArray(data.assets) ? data.assets : [];
    const byName = new Map(entries.map((e) => [e.name, e]));
    for (const a of assets) {
        if (!isObj(a) || str(a.type) !== 'icon') continue;
        const uri = str(a.uri).replace(/^embedd?ed:\/\//, '');
        const e = byName.get(uri);
        const b = e ? await read(e) : null;
        if (b) return blobOf(uri, b);
    }
    const icon = entries.find((e) => /^assets\/icon\/.*\.(png|webp|jpe?g)$/i.test(e.name));
    const b = icon ? await read(icon) : null;
    return icon && b ? blobOf(icon.name, b) : undefined;
}

/** Файл с устройства → запрос, выбор или записи: архив читается кусками, остальное — целиком. `typed` — пароль архива. */
export async function readImportFile(file: File, typed?: string): Promise<ImportReading> {
    if (isZip(await firstBytes(file, 8))) return readImportArchive(file, file.name, typed);
    if (file.size > IMPORT_LIMITS.fileBytes) throw new ImportError('too_large');
    return readImportBytes(await bytesOf(file), file.name);
}
