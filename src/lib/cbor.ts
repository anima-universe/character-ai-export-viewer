// Mirrored from Amavie (amavie.ai) — the reader behind amavie.ai/character-ai-export.
// Edit it in Amavie's codebase; this copy is regenerated on every sync.
import type { Obj } from './fields';
import { ImportError } from './types';

/**
 * CBOR (RFC 8949) — двоичный JSON. Нужен одному файлу: аварийной выгрузке Perchance (`perchance.ts`). Человек получает её,
 * когда чат у него больше не открывается, и прочитать её, кроме самого чата, нечем.
 *
 * Берём слова, числа и списки; двоичное (векторы поиска по памяти) пропускаем: в разговоре его нет. Метка вида (дата,
 * большое число, набор) отдаёт то, что под ней.
 */

/** Аварийная выгрузка: словарь, первый ключ которого — `meta`. */
export function isCborExport(b: Uint8Array): boolean {
    return b.length > 8 && b[0] >> 5 === 5 && String.fromCharCode(...b.subarray(1, 8)).includes('dmeta');
}

/** Конец записи, длину которой файл не назвал. */
const END = Symbol('end');
/** Длина «до метки конца». */
const OPEN = -1;

/** Значение файла; `unreadable` — он оборван или это не CBOR. */
export function cborValue(b: Uint8Array): unknown {
    const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const utf8 = new TextDecoder();
    let at = 0;

    const number = (info: number): number => {
        if (info < 24) return info;
        const from = at;
        if (info === 24) { at += 1; return view.getUint8(from); }
        if (info === 25) { at += 2; return view.getUint16(from); }
        if (info === 26) { at += 4; return view.getUint32(from); }
        if (info === 27) { at += 8; return view.getUint32(from) * 2 ** 32 + view.getUint32(from + 4); }
        if (info === 31) return OPEN;
        throw new ImportError('unreadable');
    };

    const half = (n: number): number => {
        const [sign, exp, part] = [n & 0x8000 ? -1 : 1, (n >> 10) & 31, n & 0x3ff];
        if (exp === 31) return part ? NaN : sign * Infinity;
        return sign * (exp ? (1 + part / 1024) * 2 ** (exp - 15) : part * 2 ** -24);
    };

    /** Кусок байтов: оборванный файл — ошибка, а не короткая строка. */
    const piece = (n: number): Uint8Array => {
        if (at + n > b.length) throw new ImportError('unreadable');
        at += n;
        return b.subarray(at - n, at);
    };

    /** Строка или двоичное: целиком либо кусками до метки конца. */
    const chunks = (n: number, text: boolean): string | null => {
        if (n !== OPEN) { const part = piece(n); return text ? utf8.decode(part) : null; }
        let out = '';
        for (let part = value(); part !== END; part = value()) out += typeof part === 'string' ? part : '';
        return text ? out : null;
    };

    const list = (n: number): unknown[] => {
        const out: unknown[] = [];
        for (let i = 0; i !== n; i++) {
            const item = value();
            if (item === END) break;
            out.push(item);
        }
        return out;
    };

    const map = (n: number): Obj => {
        // Без прототипа: ключ `__proto__` из чужого файла — обычное поле.
        const out = Object.create(null) as Obj;
        for (let i = 0; i !== n; i++) {
            const key = value();
            if (key === END) break;
            out[String(key)] = value();
        }
        return out;
    };

    function value(): unknown {
        const first = view.getUint8(at++);
        const info = first & 31;
        switch (first >> 5) {
            case 0: return number(info);
            case 1: return -1 - number(info);
            case 2: return chunks(number(info), false);
            case 3: return chunks(number(info), true);
            case 4: return list(number(info));
            case 5: return map(number(info));
            case 6: number(info); return value();
        }
        if (info === 25) { at += 2; return half(view.getUint16(at - 2)); }
        if (info === 26) { at += 4; return view.getFloat32(at - 4); }
        if (info === 27) { at += 8; return view.getFloat64(at - 8); }
        if (info === 24) at += 1;
        return info === 20 ? false : info === 21 ? true : info === 22 ? null : info === 31 ? END : undefined;
    }

    try {
        return value();
    } catch {
        throw new ImportError('unreadable');
    }
}
