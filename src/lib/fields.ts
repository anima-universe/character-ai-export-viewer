// Mirrored from Amavie (amavie.ai) — the reader behind amavie.ai/character-ai-export.
// Edit it in Amavie's codebase; this copy is regenerated on every sync.
import type { ImportRole } from './types';

/** Поля чужих файлов — объект, строка, время, разметка, картинка — и реплика: общий вид всех разборщиков (`parse.ts` и соседи). */

export type Obj = Record<string, unknown>;

export const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
export const str = (v: unknown): string => (typeof v === 'string' ? v : '');

const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Сущности разметки (`&amp;`, `&#39;`, `&#x2014;`) — знаками; незнакомая остаётся как есть. */
export function decodeEntities(s: string): string {
    return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
        if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? m;
        const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    });
}

/** Описание, набранное разметкой HTML, — текстом: оформление (стили, скрипты, заметки) прочь, абзацы — строками. */
export function htmlText(html: string): string {
    const bare = html
        .replace(/<!--[\s\S]*?-->|<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
        .replace(/<br\b[^>]*>|<\/(?:p|div|li|tr|h[1-6])>/gi, '\n')
        .replace(/<\/?[a-z][^>]*>/gi, '');
    return decodeEntities(bare).replace(/[ \t\u00a0]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** Время сообщения в мс: число (мс или секунды), ISO, строки SillyTavern
 *  «2023-8-1 @12h 30m 45s 123ms» и «June 30, 2026 5:04pm»; 0 — не знаем. */
export function timeOf(v: unknown): number {
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v > 1e12 ? Math.round(v) : Math.round(v * 1000);
    const s = str(v).trim();
    if (!s) return 0;
    if (/^\d{9,13}(\.\d+)?$/.test(s)) return timeOf(Number(s));
    const st = /^(\d{4})-(\d{1,2})-(\d{1,2})\s*@\s*(\d{1,2})h\s*(\d{1,2})m\s*(\d{1,2})s(?:\s*(\d{1,3})ms)?/.exec(s);
    if (st) {
        const [, y, mo, d, h, mi, se, ms] = st;
        return new Date(+y, +mo - 1, +d, +h, +mi, +se, +(ms || 0)).getTime();
    }
    // Так время пишет и расширение Janitor AI: «5:04PM» без пробела `Date.parse` читает не в каждом браузере.
    const said = /^([a-z]+) (\d{1,2}), (\d{4}),? (\d{1,2}):(\d{2})\s*([ap])m$/i.exec(s);
    const month = MONTHS.indexOf(said?.[1].toLowerCase() ?? '');
    if (said && month >= 0) return new Date(+said[3], month, +said[2], (+said[4] % 12) + (/p/i.test(said[6]) ? 12 : 0), +said[5]).getTime();
    // Официальная выгрузка Character.AI: «2026-10-03 19:02:11.204188+00:00» — пробел вместо T и микросекунды. Такую строку Chrome
    // читает, а Safari не обязан: приводим к виду, который понимают все. Без пояса время — местное, как и было.
    const iso = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d)(?:\.(\d+))?\s*(Z|[+-]\d\d(?::?\d\d)?)?$/i.exec(s);
    const zone = iso?.[4]?.toUpperCase() ?? '';
    const t = Date.parse(!iso ? s : `${iso[1]}T${iso[2]}.${(iso[3] ?? '').slice(0, 3).padEnd(3, '0')}${
        zone && zone !== 'Z' ? `${zone.slice(0, 3)}:${zone.slice(3).replace(':', '') || '00'}` : zone}`);
    return Number.isFinite(t) ? t : 0;
}

/**
 * `mine` — файл говорит, что реплику написал сам хозяин аккаунта (расширение выгрузки метит так свои строки группового
 * чата); `other` — её написал ДРУГОЙ человек комнаты: такую строку показывает просмотрщик, но в перенос она не идёт.
 */
export type Msg = { text: string; role: ImportRole; name: string; at: number; chat: string; mine?: boolean; other?: boolean };

/** Кем человек был в этом разговоре — его слова о себе: персонаж помнит, с кем говорит. */
export const personOf = (hero: string, about: string): string[] => (about ? [`The person who talks with ${hero || 'the character'} (not a description of the character): ${about}`] : []);

/** Картинка, лежащая в самом файле. */
export const PICTURE_DATA = /^data:(image\/(?:jpeg|png|webp|gif));base64,/;

/** Она же — облик персонажа. Адрес в сети не скачивается: это чужой сервер, и он узнал бы, кого человек переносит. */
export function pictureOf(face: string | undefined): Blob | undefined {
    const m = PICTURE_DATA.exec(face ?? '');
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
