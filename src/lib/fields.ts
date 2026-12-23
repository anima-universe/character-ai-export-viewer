// Mirrored from Amavie (amavie.ai) — the reader behind amavie.ai/character-ai-export.
// Edit it in Amavie's codebase; this copy is regenerated on every sync.
import type { ImportRole } from './types';

/** Поля чужих файлов — объект, строка, время — и реплика: общий вид всех разборщиков (`parse.ts`, `assistants.ts`). */

export type Obj = Record<string, unknown>;

export const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
export const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Время сообщения в мс: число (мс или секунды), ISO, строка SillyTavern
 *  «2023-8-1 @12h 30m 45s 123ms»; 0 — не знаем. */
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
