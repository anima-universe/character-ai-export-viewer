// Mirrored from Amavie (amavie.ai) — the reader behind amavie.ai/character-ai-export.
// Edit it in Amavie's codebase; this copy is regenerated on every sync.
import { inflateSync } from 'fflate';
import { ImportError } from './types';

/**
 * Архив переноса читается С ДИСКА кусками, а не целиком в память: выгрузка
 * переписки WhatsApp с голосовыми бывает на сотни мегабайт, а нужны из неё
 * текст разговора и голосовые. Центральный каталог берётся с хвоста файла,
 * запись — своим куском (`Blob.slice`); несжатая запись отдаётся куском того
 * же файла без копии. ZIP64 — для архивов больше 4 ГБ и 65 535 записей.
 */

export type ZipEntry = {
    name: string;
    /** 0 — без сжатия, 8 — DEFLATE; прочее не читаем. */
    method: number;
    compressedSize: number;
    size: number;
    /** Начало локального заголовка записи в файле. */
    offset: number;
};

const SIG_EOCD = 0x06054b50;
const SIG_EOCD64_LOCATOR = 0x07064b50;
const SIG_EOCD64 = 0x06064b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;
const U32_MAX = 0xffffffff;

const u16 = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8);
const u32 = (b: Uint8Array, i: number) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
const u64 = (b: Uint8Array, i: number) => u32(b, i) + u32(b, i + 4) * 2 ** 32;

/** Байты куска файла (у Blob jsdom и старых WebView нет `arrayBuffer`). */
export async function bytesOf(blob: Blob): Promise<Uint8Array> {
    if (typeof blob.arrayBuffer === 'function') return new Uint8Array(await blob.arrayBuffer());
    return new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(new Uint8Array(r.result as ArrayBuffer));
        r.onerror = () => reject(r.error);
        r.readAsArrayBuffer(blob);
    });
}

/** ZIP ли это по первым байтам. */
export function isZip(b: Uint8Array): boolean {
    return b.length >= 4 && u32(b, 0) === SIG_LOCAL;
}

const utf8 = new TextDecoder('utf-8');

/** Записи архива (без папок и зашифрованных); `maxEntries` — потолок записей. */
export async function zipEntries(file: Blob, maxEntries: number): Promise<ZipEntry[]> {
    // Конец каталога: 22 байта + комментарий до 64 КБ, перед ним — указатель ZIP64.
    const tailLen = Math.min(file.size, 22 + 0xffff + 20);
    const tail = await bytesOf(file.slice(file.size - tailLen));
    let at = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
        if (u32(tail, i) === SIG_EOCD) { at = i; break; }
    }
    if (at < 0) throw new ImportError('unreadable');
    let count = u16(tail, at + 10);
    let cdSize = u32(tail, at + 12);
    let cdOffset = u32(tail, at + 16);
    if (count === 0xffff || cdSize === U32_MAX || cdOffset === U32_MAX) {
        const loc = at - 20;
        if (loc >= 0 && u32(tail, loc) === SIG_EOCD64_LOCATOR) {
            const recAt = u64(tail, loc + 8);
            const rec = await bytesOf(file.slice(recAt, recAt + 56));
            if (rec.length >= 56 && u32(rec, 0) === SIG_EOCD64) {
                count = u64(rec, 32);
                cdSize = u64(rec, 40);
                cdOffset = u64(rec, 48);
            }
        }
    }
    if (count > maxEntries) throw new ImportError('too_large');
    if (cdOffset + cdSize > file.size) throw new ImportError('unreadable');
    const cd = await bytesOf(file.slice(cdOffset, cdOffset + cdSize));
    const out: ZipEntry[] = [];
    let p = 0;
    for (let n = 0; n < count && p + 46 <= cd.length; n++) {
        if (u32(cd, p) !== SIG_CENTRAL) throw new ImportError('unreadable');
        const flags = u16(cd, p + 8);
        const method = u16(cd, p + 10);
        let compressedSize = u32(cd, p + 20);
        let size = u32(cd, p + 24);
        const nameLen = u16(cd, p + 28);
        const extraLen = u16(cd, p + 30);
        const commentLen = u16(cd, p + 32);
        let offset = u32(cd, p + 42);
        const name = utf8.decode(cd.subarray(p + 46, p + 46 + nameLen));
        // Поле ZIP64: значения, которые не влезли в 32 бита, — по порядку.
        let e = p + 46 + nameLen;
        const extraEnd = e + extraLen;
        while (e + 4 <= extraEnd) {
            const id = u16(cd, e);
            const len = u16(cd, e + 2);
            if (id === 0x0001) {
                let f = e + 4;
                if (size === U32_MAX && f + 8 <= e + 4 + len) { size = u64(cd, f); f += 8; }
                if (compressedSize === U32_MAX && f + 8 <= e + 4 + len) { compressedSize = u64(cd, f); f += 8; }
                if (offset === U32_MAX && f + 8 <= e + 4 + len) { offset = u64(cd, f); }
            }
            e += 4 + len;
        }
        p = extraEnd + commentLen;
        if (name.endsWith('/') || (flags & 1) !== 0) continue;
        out.push({ name, method, compressedSize, size, offset });
    }
    return out;
}

async function dataStart(file: Blob, e: ZipEntry): Promise<number> {
    const h = await bytesOf(file.slice(e.offset, e.offset + 30));
    if (h.length < 30 || u32(h, 0) !== SIG_LOCAL) throw new ImportError('unreadable');
    return e.offset + 30 + u16(h, 26) + u16(h, 28);
}

/** Байты записи (распакованные). */
export async function zipRead(file: Blob, e: ZipEntry): Promise<Uint8Array> {
    const start = await dataStart(file, e);
    const raw = await bytesOf(file.slice(start, start + e.compressedSize));
    if (e.method === 0) return raw;
    if (e.method === 8) {
        try {
            return inflateSync(raw);
        } catch {
            throw new ImportError('unreadable');
        }
    }
    throw new ImportError('unreadable');
}

/** Запись файлом: несжатая — куском архива без копии, сжатая — распакованной. */
export async function zipBlob(file: Blob, e: ZipEntry, type: string): Promise<Blob> {
    if (e.method === 0) {
        const start = await dataStart(file, e);
        return file.slice(start, start + e.size, type);
    }
    return new Blob([(await zipRead(file, e)) as BlobPart], { type });
}
