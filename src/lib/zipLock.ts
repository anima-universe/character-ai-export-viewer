// Mirrored from Amavie (amavie.ai) — the reader behind amavie.ai/character-ai-export.
// Edit it in Amavie's codebase; this copy is regenerated on every sync.
import { ImportError } from './types';

/**
 * Записи архива, закрытые паролем: обычное шифрование ZIP (ZipCrypto) и AES по WinZip (метод 99, AE-1 и AE-2).
 *
 * Зачем: официальная выгрузка Character.AI приходит ЗАКРЫТЫМ архивом, пароль — почта аккаунта строчными буквами. Справка
 * Character.AI об этом молчит, так его открывают пять независимых инструментов (сверено 23.12.2026: bottobook,
 * peakappsstudio, yanmate, ouba). До того дня закрытые записи мы молча пропускали, и человек с настоящим архивом читал
 * «файл не удалось прочитать» — на странице, которая обещает его открыть. Каким из двух способов архив закрыт, не описал
 * никто, поэтому читаем оба.
 *
 * Всё считается в этом браузере: ни файл, ни пароль устройство не покидают. AES — свой, на таблицах: счётчик WinZip идёт
 * от младшего байта, а `AES-CTR` браузера — от старшего, и по блоку за вызов стомегабайтный архив расшифровывался бы
 * минутами. Ключ и подпись считает сам браузер (PBKDF2 и HMAC). Замок — zipLock.test.ts: образцы собраны чужими
 * программами (Info-ZIP и libarchive).
 */
export type ZipLock =
    /** `checks` — чем может кончаться заголовок записи: старший байт её CRC или времени (так пишут разные программы). */
    | { kind: 'classic'; checks: readonly [number, number] }
    | { kind: 'aes'; keyBytes: 16 | 24 | 32 }
    /** Способ, которого мы не знаем (шифрование PKWARE с сертификатами). */
    | { kind: 'unknown' };

const wrong = () => new ImportError('wrong_password');

/** Байты записи без замка: тот же сжатый поток, что лежал бы в открытом архиве. */
export async function unlockBytes(raw: Uint8Array, lock: ZipLock, password: string): Promise<Uint8Array> {
    if (lock.kind === 'classic') return classic(raw, lock.checks, password);
    if (lock.kind === 'aes') return aes(raw, lock.keyBytes, password);
    throw new ImportError('unreadable');
}

/** Отдать кадр браузеру: архив на сто мегабайт расшифровывается секунды, и страница не должна замирать на них. */
const breathe = () => new Promise<void>((r) => setTimeout(r));
/** Сколько байт расшифровывается между передышками. */
const SLICE = 4 * 1024 * 1024;

// ── ZipCrypto ───────────────────────────────────────────────────────────────

let crcTable: Uint32Array | null = null;
function crcOf(): Uint32Array {
    if (crcTable) return crcTable;
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
        t[n] = c >>> 0;
    }
    crcTable = t;
    return t;
}

/** CRC-32 распакованной записи — той же таблицей: ею проверяется, что пароль подошёл. */
export function crc32(b: Uint8Array): number {
    const t = crcOf();
    let c = 0xffffffff;
    for (let i = 0; i < b.length; i++) c = t[(c ^ b[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

const HEADER = 12;

async function classic(raw: Uint8Array, checks: readonly [number, number], password: string): Promise<Uint8Array> {
    if (raw.length < HEADER) throw new ImportError('unreadable');
    const t = crcOf();
    let k0 = 0x12345678;
    let k1 = 0x23456789;
    let k2 = 0x34567890;
    for (const p of new TextEncoder().encode(password)) {
        k0 = t[(k0 ^ p) & 0xff] ^ (k0 >>> 8);
        k1 = (Math.imul(k1 + (k0 & 0xff), 134775813) + 1) | 0;
        k2 = t[(k2 ^ (k1 >>> 24)) & 0xff] ^ (k2 >>> 8);
    }
    const out = new Uint8Array(raw.length - HEADER);
    let last = 0;
    for (let i = 0; i < raw.length; i++) {
        const x = (k2 | 2) & 0xffff;
        const p = raw[i] ^ ((Math.imul(x, x ^ 1) >>> 8) & 0xff);
        k0 = t[(k0 ^ p) & 0xff] ^ (k0 >>> 8);
        k1 = (Math.imul(k1 + (k0 & 0xff), 134775813) + 1) | 0;
        k2 = t[(k2 ^ (k1 >>> 24)) & 0xff] ^ (k2 >>> 8);
        if (i >= HEADER) out[i - HEADER] = p;
        else last = p;
        if (i === HEADER - 1 && last !== checks[0] && last !== checks[1]) throw wrong();
        if (i % SLICE === SLICE - 1) await breathe();
    }
    return out;
}

// ── AES (WinZip) ────────────────────────────────────────────────────────────

const VERIFIER = 2;
const SIGNATURE = 10;
/** Число повторов PBKDF2 — часть формата. */
const ROUNDS = 1000;

async function aes(raw: Uint8Array, keyBytes: 16 | 24 | 32, password: string): Promise<Uint8Array> {
    // Без защищённого соединения (http) этих функций у страницы нет.
    const subtle = globalThis.crypto?.subtle;
    const saltBytes = keyBytes / 2;
    if (!subtle || raw.length < saltBytes + VERIFIER + SIGNATURE) throw new ImportError('unreadable');
    const salt = raw.subarray(0, saltBytes);
    const body = raw.subarray(saltBytes + VERIFIER, raw.length - SIGNATURE);
    const material = await subtle.importKey('raw', new TextEncoder().encode(password) as BufferSource, 'PBKDF2', false, ['deriveBits']);
    const derived = new Uint8Array(await subtle.deriveBits(
        { name: 'PBKDF2', hash: 'SHA-1', salt: salt as BufferSource, iterations: ROUNDS }, material, (2 * keyBytes + VERIFIER) * 8,
    ));
    if (derived[2 * keyBytes] !== raw[saltBytes] || derived[2 * keyBytes + 1] !== raw[saltBytes + 1]) throw wrong();
    const signer = await subtle.importKey('raw', derived.subarray(keyBytes, 2 * keyBytes) as BufferSource, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
    const signed = new Uint8Array(await subtle.sign('HMAC', signer, body as BufferSource));
    // Проверочные два байта сходятся и у одного чужого пароля из 65 536 — тогда не сойдётся подпись.
    for (let i = 0; i < SIGNATURE; i++) if (signed[i] !== raw[raw.length - SIGNATURE + i]) throw wrong();
    return aesCounter(body, derived.subarray(0, keyBytes));
}

let sbox: Uint8Array | null = null;
let te: Uint32Array[] = [];

/** Таблицы раунда AES: подстановка и четыре её произведения, сдвинутые на байт. */
function tables(): { s: Uint8Array; t: Uint32Array[] } {
    if (sbox) return { s: sbox, t: te };
    const s = new Uint8Array(256);
    const rot = (x: number, n: number) => ((x << n) | (x >>> (8 - n))) & 0xff;
    let p = 1;
    let q = 1;
    do {
        p = (p ^ (p << 1) ^ (p & 0x80 ? 0x11b : 0)) & 0xff;
        q ^= q << 1;
        q ^= q << 2;
        q = (q ^ (q << 4)) & 0xff;
        if (q & 0x80) q ^= 0x09;
        s[p] = (q ^ rot(q, 1) ^ rot(q, 2) ^ rot(q, 3) ^ rot(q, 4) ^ 0x63) & 0xff;
    } while (p !== 1);
    s[0] = 0x63;
    const t = [0, 1, 2, 3].map(() => new Uint32Array(256));
    for (let i = 0; i < 256; i++) {
        const x = s[i];
        const x2 = ((x << 1) ^ (x & 0x80 ? 0x11b : 0)) & 0xff;
        const w = ((x2 << 24) | (x << 16) | (x << 8) | (x2 ^ x)) >>> 0;
        for (let k = 0; k < 4; k++) t[k][i] = k === 0 ? w : ((w >>> (8 * k)) | (w << (32 - 8 * k))) >>> 0;
    }
    sbox = s;
    te = t;
    return { s, t };
}

function schedule(key: Uint8Array): Uint32Array {
    const { s } = tables();
    const nk = key.length / 4;
    const w = new Uint32Array(4 * (nk + 7));
    for (let i = 0; i < nk; i++) w[i] = ((key[4 * i] << 24) | (key[4 * i + 1] << 16) | (key[4 * i + 2] << 8) | key[4 * i + 3]) >>> 0;
    const sub = (x: number) => ((s[x >>> 24] << 24) | (s[(x >>> 16) & 0xff] << 16) | (s[(x >>> 8) & 0xff] << 8) | s[x & 0xff]) >>> 0;
    let rcon = 1;
    for (let i = nk; i < w.length; i++) {
        let x = w[i - 1];
        if (i % nk === 0) {
            x = (sub(((x << 8) | (x >>> 24)) >>> 0) ^ (rcon << 24)) >>> 0;
            rcon = ((rcon << 1) ^ (rcon & 0x80 ? 0x11b : 0)) & 0xff;
        } else if (nk > 6 && i % nk === 4) {
            x = sub(x);
        }
        w[i] = (w[i - nk] ^ x) >>> 0;
    }
    return w;
}

/** AES в режиме счётчика WinZip: номер блока — с единицы, от младшего байта. Открыта для сверки с эталоном в тесте. */
export async function aesCounter(data: Uint8Array, key: Uint8Array): Promise<Uint8Array> {
    const { s, t: [t0, t1, t2, t3] } = tables();
    const w = schedule(key);
    const rounds = w.length / 4 - 1;
    const out = new Uint8Array(data.length);
    for (let at = 0, n = 1; at < data.length; at += 16, n++) {
        let a = ((((n & 0xff) << 24) | ((n & 0xff00) << 8) | ((n >>> 8) & 0xff00) | (n >>> 24)) ^ w[0]) >>> 0;
        let b = w[1];
        let c = w[2];
        let d = w[3];
        for (let r = 1; r < rounds; r++) {
            const k = 4 * r;
            const a1 = t0[a >>> 24] ^ t1[(b >>> 16) & 0xff] ^ t2[(c >>> 8) & 0xff] ^ t3[d & 0xff] ^ w[k];
            const b1 = t0[b >>> 24] ^ t1[(c >>> 16) & 0xff] ^ t2[(d >>> 8) & 0xff] ^ t3[a & 0xff] ^ w[k + 1];
            const c1 = t0[c >>> 24] ^ t1[(d >>> 16) & 0xff] ^ t2[(a >>> 8) & 0xff] ^ t3[b & 0xff] ^ w[k + 2];
            d = (t0[d >>> 24] ^ t1[(a >>> 16) & 0xff] ^ t2[(b >>> 8) & 0xff] ^ t3[c & 0xff] ^ w[k + 3]) >>> 0;
            a = a1 >>> 0;
            b = b1 >>> 0;
            c = c1 >>> 0;
        }
        const k = 4 * rounds;
        const block = [
            (s[a >>> 24] << 24) ^ (s[(b >>> 16) & 0xff] << 16) ^ (s[(c >>> 8) & 0xff] << 8) ^ s[d & 0xff] ^ w[k],
            (s[b >>> 24] << 24) ^ (s[(c >>> 16) & 0xff] << 16) ^ (s[(d >>> 8) & 0xff] << 8) ^ s[a & 0xff] ^ w[k + 1],
            (s[c >>> 24] << 24) ^ (s[(d >>> 16) & 0xff] << 16) ^ (s[(a >>> 8) & 0xff] << 8) ^ s[b & 0xff] ^ w[k + 2],
            (s[d >>> 24] << 24) ^ (s[(a >>> 16) & 0xff] << 16) ^ (s[(b >>> 8) & 0xff] << 8) ^ s[c & 0xff] ^ w[k + 3],
        ];
        const end = Math.min(16, data.length - at);
        for (let i = 0; i < end; i++) out[at + i] = data[at + i] ^ ((block[i >> 2] >>> (24 - 8 * (i & 3))) & 0xff);
        if (at % SLICE === SLICE - 16) await breathe();
    }
    return out;
}
