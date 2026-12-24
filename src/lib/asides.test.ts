// Mirrored from Amavie (amavie.ai) — the reader behind amavie.ai/character-ai-export.
// Edit it in Amavie's codebase; this copy is regenerated on every sync.
// Разметка реплики на экране: пара звёздочек — курсив или жирный, без пары — знак. Текст при этом не теряет ни буквы.
import { describe, expect, it } from 'vitest';
import { plainLine, writtenParts } from './asides';

/** Коротко: курсив — в `<>`, жирный — в `[]`. */
const seen = (text: string) => writtenParts(text).map((p) => {
    const inner = p.strong ? `[${p.text}]` : p.text;
    return p.em ? `<${inner}>` : inner;
}).join('');

describe('writtenParts', () => {
    it.each([
        ['*She steps aside.* Then come in.', '<She steps aside.> Then come in.'],
        ['Come in. *He waves.*\n\n*A pause.* Well?', 'Come in. <He waves.>\n\n<A pause.> Well?'],
        ['**Mira:** *smiles* “Hi”', '[Mira:] <smiles> “Hi”'],
        ['***Now.***', '<[Now.]>'],
        ['*она молчит*, потом: «Входи»', '<она молчит>, потом: «Входи»'],
        ['*少し黙る*「入って」', '<少し黙る>「入って」'],
        ['*Rain on two\nlines of text.*', '<Rain on two\nlines of text.>'],
    ])('%j', (text, expected) => {
        expect(seen(text)).toBe(expected);
    });

    it.each([
        'No marks at all.',
        '',
        '* bread\n* milk',
        '5 * 3 * 2 = 30',
        'Price*',
        '*She looks up.\n\n“Hello.”',
        '****',
        '** not bold **',
    ])('без пары остаётся знаком: %j', (text) => {
        expect(writtenParts(text)).toEqual([{ text, em: false, strong: false }]);
    });

    it('незакрытая ремарка не съедает следующую', () => {
        expect(seen('*She looks up.\n\n“Hello.”\n\n*He waves.*')).toBe('*She looks up.\n\n“Hello.”\n\n<He waves.>');
    });

    it('длинная реплика из одних звёздочек и пробелов разбирается сразу', () => {
        const started = performance.now();
        for (const text of ['*a '.repeat(40_000), '* '.repeat(60_000), `*${' '.repeat(120_000)}`, '*'.repeat(120_000), `*${'a '.repeat(60_000)}`]) {
            expect(writtenParts(text).map((p) => p.text).join('').length).toBeGreaterThan(0);
        }
        expect(performance.now() - started).toBeLessThan(2_000);
    });
});

describe('plainLine', () => {
    it.each([
        ['*A storm has cut the lighthouse off.*', 'A storm has cut the lighthouse off.'],
        // Список показывает начало реплики: вторая звёздочка осталась за обрезом.
        ['*A storm has cut the lighthouse off from the', 'A storm has cut the lighthouse off from the'],
        ['* bread\n* milk', '* bread\n* milk'],
        ['Hello', 'Hello'],
    ])('%j → %j', (text, expected) => {
        expect(plainLine(text)).toBe(expected);
    });
});
