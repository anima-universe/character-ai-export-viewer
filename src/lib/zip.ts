// Mirrored from Amavie (amavie.ai) — the reader behind amavie.ai/character-ai-export.
// Edit it in Amavie's codebase; this copy is regenerated on every sync.
import { gunzipSync, inflateSync } from 'fflate';
import { IMPORT_LIMITS, ImportError } from './types';
import { rememberZipPassword, zipPasswordOf } from './zipKeys';
import { crc32, unlockBytes, type ZipLock } from './zipLock';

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
    crc: number;
    /** Запись закрыта паролем: чем (`zipLock.ts`). */
    lock?: ZipLock;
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

function readBlob(blob: Blob): Promise<ArrayBuffer> {
    // У Blob jsdom и старых WebView нет `arrayBuffer`.
    if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer();
    return new Promise((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(r.result as ArrayBuffer);
        r.onerror = () => reject(r.error);
        r.readAsArrayBuffer(blob);
    });
}

/** Имена ошибок чтения, которыми браузер говорит: файла нет, он сменился после выбора, доступ к нему отозван. */
const NOT_GIVEN = new Set(['NotFoundError', 'NotReadableError', 'SecurityError']);

/**
 * Байты куска файла. Устройство не отдало выбранный файл (он в облаке и ещё не скачан, его пересохранили или унесли) —
 * `not_given`: разбирать нечего, поможет выбрать файл заново, а не другой вид файла.
 */
export async function bytesOf(blob: Blob): Promise<Uint8Array> {
    try {
        return new Uint8Array(await readBlob(blob));
    } catch (e) {
        if (NOT_GIVEN.has((e as { name?: string } | null)?.name ?? '')) throw new ImportError('not_given', String(e));
        throw e;
    }
}

/** Сколько ждать перед повтором: файл из облака телефон докачивает, расширение браузера — досохраняет. */
export const READ_RETRY_MS: readonly number[] = [400, 1500];

/** Первые байты выбранного файла — с них начинается любой разбор. Отдаёт его устройство не всегда сразу: читаем ещё дважды. */
export async function firstBytes(file: Blob, n: number): Promise<Uint8Array> {
    for (const wait of READ_RETRY_MS) {
        try {
            return await bytesOf(file.slice(0, n));
        } catch (e) {
            if (!(e instanceof ImportError) || e.code !== 'not_given') throw e;
            await new Promise((r) => setTimeout(r, wait));
        }
    }
    return bytesOf(file.slice(0, n));
}

/** ZIP ли это по первым байтам. */
export function isZip(b: Uint8Array): boolean {
    return b.length >= 4 && u32(b, 0) === SIG_LOCAL;
}

/** Сжат ли файл gzip (`….json.gz` — выгрузка Perchance по умолчанию). */
export function isGzip(b: Uint8Array): boolean {
    return b.length >= 18 && b[0] === 0x1f && b[1] === 0x8b && b[2] === 8;
}

/** Файл из gzip. Последние четыре байта — его размер: больше потолка не распаковываем вовсе. */
export function gunzip(b: Uint8Array): Uint8Array {
    if (u32(b, b.length - 4) > IMPORT_LIMITS.unzippedBytes) throw new ImportError('too_large');
    try {
        return gunzipSync(b);
    } catch {
        throw new ImportError('unreadable');
    }
}

const utf8 = new TextDecoder('utf-8');

const AES_KEY_BYTES = { 1: 16, 2: 24, 3: 32 } as const;

/** Записи архива (без папок); `maxEntries` — потолок записей. Закрытая паролем несёт `lock`. */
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
        let method = u16(cd, p + 10);
        const time = u16(cd, p + 12);
        const crc = u32(cd, p + 16);
        let aes: 16 | 24 | 32 | undefined;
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
            // Поле AES WinZip: сила ключа и способ сжатия — в заголовке записи вместо него стоит 99.
            if (id === 0x9901 && len >= 7) {
                aes = AES_KEY_BYTES[cd[e + 8] as keyof typeof AES_KEY_BYTES];
                method = u16(cd, e + 9);
            }
            e += 4 + len;
        }
        p = extraEnd + commentLen;
        if (name.endsWith('/')) continue;
        const lock: ZipLock | undefined = (flags & 1) === 0 ? undefined
            : aes ? { kind: 'aes', keyBytes: aes }
                : (flags & 0x40) !== 0 || method === 99 ? { kind: 'unknown' }
                    : { kind: 'classic', checks: [crc >>> 24, time >>> 8] };
        out.push({ name, method, compressedSize, size, offset, crc, ...(lock ? { lock } : {}) });
    }
    return out;
}

async function dataStart(file: Blob, e: ZipEntry): Promise<number> {
    const h = await bytesOf(file.slice(e.offset, e.offset + 30));
    if (h.length < 30 || u32(h, 0) !== SIG_LOCAL) throw new ImportError('unreadable');
    return e.offset + 30 + u16(h, 26) + u16(h, 28);
}

/** Байты записи (распакованные). Закрытой нужен пароль — тот, что вернул `zipPassword`. */
export async function zipRead(file: Blob, e: ZipEntry, password?: string): Promise<Uint8Array> {
    const start = await dataStart(file, e);
    let raw = await bytesOf(file.slice(start, start + e.compressedSize));
    if (e.lock) {
        if (password === undefined) throw new ImportError('locked');
        raw = await unlockBytes(raw, e.lock, password);
    }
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

/**
 * Пароль, которым архив открывается; нет закрытых записей — не нужен. Спрошенный пробуется на самой маленькой из них
 * (пустая не в счёт: сверить в ней нечего, и чужой пароль сошёл бы за верный): строчными без пробелов по краям (почта,
 * набранная с большой буквы, — самый частый промах), затем как набран. Не спросили — `locked`, не подошёл —
 * `wrong_password`. Подошедший помнит вкладка (`zipKeys.ts`).
 */
export async function zipPassword(file: Blob, entries: ZipEntry[], typed = zipPasswordOf(file)): Promise<string | undefined> {
    const locked = entries.filter((e) => e.lock).sort((a, b) => a.compressedSize - b.compressedSize);
    if (locked.length === 0) return undefined;
    const probe = locked.find((e) => e.size > 0) ?? locked[0];
    if (probe.lock?.kind === 'unknown') throw new ImportError('unreadable');
    if (typed === undefined) throw new ImportError('locked');
    for (const password of new Set([typed.trim().toLowerCase(), typed.trim(), typed])) {
        if (!password) continue;
        try {
            const bytes = await zipRead(file, probe, password);
            // У AE-2 суммы в каталоге нет — там за пароль отвечает подпись записи.
            if (probe.crc !== 0 && crc32(bytes) !== probe.crc) continue;
            rememberZipPassword(file, password);
            return password;
        } catch (e) {
            // Проверочный байт обычного шифрования сходится у одного чужого пароля из 128 — тогда не распакуется сама запись.
            if (!(e instanceof ImportError) || e.code === 'not_given') throw e;
        }
    }
    throw new ImportError('wrong_password');
}

/** Запись файлом: открытая несжатая — куском архива без копии, остальные — распакованными. */
export async function zipBlob(file: Blob, e: ZipEntry, type: string, password?: string): Promise<Blob> {
    if (e.method === 0 && !e.lock) {
        const start = await dataStart(file, e);
        return file.slice(start, start + e.size, type);
    }
    return new Blob([(await zipRead(file, e, password)) as BlobPart], { type });
}
