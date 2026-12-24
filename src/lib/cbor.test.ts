// Mirrored from Amavie (amavie.ai) — the reader behind amavie.ai/character-ai-export.
// Edit it in Amavie's codebase; this copy is regenerated on every sync.
// CBOR: значения — из приложения A к RFC 8949. Файл пишет чужая программа: любая форма длины обязана читаться одинаково.
import { describe, expect, it } from 'vitest';
import { cborValue, isCborExport } from './cbor';

const hex = (s: string) => Uint8Array.from(s.match(/../g)!.map((x) => parseInt(x, 16)));
const read = (s: string) => cborValue(hex(s));

describe('CBOR (RFC 8949, Appendix A)', () => {
    it.each([
        ['00', 0], ['17', 23], ['1818', 24], ['1903e8', 1000], ['1a000f4240', 1_000_000], ['1b000000e8d4a51000', 1_000_000_000_000],
        ['20', -1], ['3903e7', -1000],
        ['f93c00', 1], ['f93e00', 1.5], ['f90001', 5.960464477539063e-8], ['f9c400', -4], ['f97c00', Infinity],
        ['fa47c35000', 100_000], ['fb3ff199999999999a', 1.1], ['fbc010666666666666', -4.1],
        ['f4', false], ['f5', true], ['f6', null], ['f7', undefined], ['f0', undefined], ['f8ff', undefined],
        ['60', ''], ['6449455446', 'IETF'], ['62c3bc', 'ü'], ['64f0908591', '𐅑'],
        ['80', []], ['8301820203820405', [1, [2, 3], [4, 5]]],
        ['7f657374726561646d696e67ff', 'streaming'], ['9f018202039f0405ffff', [1, [2, 3], [4, 5]]], ['83018202039f0405ff', [1, [2, 3], [4, 5]]],
        // Метка вида: дата секундами — числом под ней; двоичное и числа за ним не теряются.
        ['c11a514b67b0', 1_363_896_240], ['8244010203040a', [null, 10]], ['825f42010243030405ff0a', [null, 10]], ['82d8184401020304f5', [null, true]],
    ])('%s', (bytes, value) => {
        expect(read(bytes)).toEqual(value);
    });

    it('NaN is a number, not a broken file', () => {
        expect(read('f97e00')).toBeNaN();
    });

    it('a dictionary keeps its fields, with the length named or not; `__proto__` is a field like any other', () => {
        expect({ ...(read('a26161016162820203') as object) }).toEqual({ a: 1, b: [2, 3] });
        expect({ ...(read('bf61610161629f0203ffff') as object) }).toEqual({ a: 1, b: [2, 3] });
        const odd = read('a1695f5f70726f746f5f5fa1616101') as Record<string, unknown>;
        expect(Object.keys(odd)).toEqual(['__proto__']);
        expect((odd as { a?: number }).a).toBeUndefined();
    });

    it.each(['', '62c3', '830102', 'a26161', '1903', '7f6573', '9f01', '5a00ffffff00'])('cut short: «%s»', (bytes) => {
        expect(() => cborValue(bytes ? hex(bytes) : new Uint8Array())).toThrow(expect.objectContaining({ code: 'unreadable' }));
    });

    it('is told from other files by its first key', () => {
        expect(isCborExport(hex('b90002646d657461b9000264747970'))).toBe(true);
        expect(isCborExport(hex('a2646d657461a16474797065'))).toBe(true);
        expect(isCborExport(new TextEncoder().encode('{"meta":{"type":"x"}}'))).toBe(false);
        expect(isCborExport(new TextEncoder().encode('Meta: a story about nothing'))).toBe(false);
    });
});
