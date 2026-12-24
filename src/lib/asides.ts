// Mirrored from Amavie (amavie.ai) — the reader behind amavie.ai/character-ai-export.
// Edit it in Amavie's codebase; this copy is regenerated on every sync.
/**
 * Реплика так, как её показывал сам чат: `*ремарка*` — курсивом, `**слово**` — жирным, без звёздочек.
 *
 * Character.AI и Perchance хранят разметку знаками, и ролевая переписка без этого читается частоколом звёздочек. Меняется
 * только вид на экране: поиск, сохранение текстом и перенос берут реплику как есть. Звёздочка без пары (список, сноска,
 * оборванная реплика) остаётся знаком. Взгляда назад в выражении нет: Safari до 16.4 на нём не разбирает весь файл.
 */
export type WrittenPart = { text: string; em: boolean; strong: boolean };

const MARKED = /(\*{1,3})([^\s*](?:[^*]*[^\s*])?)\1(?!\*)/g;

export function writtenParts(text: string): WrittenPart[] {
    const parts: WrittenPart[] = [];
    let from = 0;
    for (const m of text.matchAll(MARKED)) {
        const at = m.index ?? 0;
        if (at > from) parts.push({ text: text.slice(from, at), em: false, strong: false });
        parts.push({ text: m[2], em: m[1].length !== 2, strong: m[1].length > 1 });
        from = at + m[0].length;
    }
    if (from < text.length || parts.length === 0) parts.push({ text: text.slice(from), em: false, strong: false });
    return parts;
}

/** Та же реплика одной строкой без разметки — для списка разговоров; начало, обрезанное до второй звёздочки, — тоже без неё. */
export function plainLine(text: string): string {
    return text.replace(MARKED, '$2').replace(/^\*{1,3}(?=\S)/, '');
}
