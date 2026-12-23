// Mirrored from Amavie (amavie.ai) — the reader behind amavie.ai/character-ai-export.
// Edit it in Amavie's codebase; this copy is regenerated on every sync.
// @vitest-environment node
import { createCipheriv, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { timeOf } from './fields';
import { LOCKED_ZIP_PASSWORD, LOCKED_ZIP_WITH_EMPTY, LOCKED_ZIPS } from './lockedZip.fixture';
import { readImportFile, type ImportReading } from './parse';
import { zipEntries, zipPassword } from './zip';
import { aesCounter } from './zipLock';

const bytesOf64 = (b64: string) => Uint8Array.from(Buffer.from(b64, 'base64'));
const zipFile = (bytes: Uint8Array) => new File([bytes as BlobPart], 'export.zip', { type: 'application/zip' });
const samples = Object.entries(LOCKED_ZIPS).map(([name, b64]) => [name, bytesOf64(b64)] as const);

function pickOf(r: ImportReading) {
    if (r.kind !== 'pick') throw new Error('expected a pick');
    return r.pick;
}

describe('архив под паролем: официальная выгрузка Character.AI', () => {
    it.each(samples)('%s: спрашивает пароль и открывается почтой аккаунта', async (_, bytes) => {
        await expect(readImportFile(zipFile(bytes))).rejects.toMatchObject({ code: 'locked' });
        const pick = pickOf(await readImportFile(zipFile(bytes), LOCKED_ZIP_PASSWORD));
        expect(pick.characters).toEqual([expect.objectContaining({ name: 'Wren', own: true })]);
        expect(pick.chats.map((c) => c.count)).toEqual([4, 2]);
        expect(pick.chats[0].first).toBe('*The lamp room smells of salt.* You came back.');
        expect(pick.chats[0].firstAt).toBe(Date.UTC(2026, 9, 3, 19, 2, 11, 204));
    });

    it.each(samples)('%s: почта с большой буквы и пробелом подходит, чужая — нет', async (_, bytes) => {
        expect(pickOf(await readImportFile(zipFile(bytes), ' Nora.Quill@Example.com ')).chats).toHaveLength(2);
        for (const typed of ['nora.quill@example.org', 'nora', '', '   ']) {
            await expect(readImportFile(zipFile(bytes), typed)).rejects.toMatchObject({ code: 'wrong_password' });
        }
    });

    it('🔴 чужой пароль не проходит ни разу: проверочный байт обычного шифрования сходится случайно', async () => {
        const bytes = samples[0][1];
        for (let i = 0; i < 600; i++) {
            await expect(readImportFile(zipFile(bytes), `guess-${i}`)).rejects.toMatchObject({ code: 'wrong_password' });
        }
    });

    it('🔴 пустая запись пароль не подтверждает: сверить в ней нечего', async () => {
        const file = zipFile(bytesOf64(LOCKED_ZIP_WITH_EMPTY));
        const entries = await zipEntries(file, 10);
        expect(entries.map((e) => e.size)).toEqual([0, 19]);
        for (let i = 0; i < 600; i++) {
            await expect(zipPassword(file, entries, `guess-${i}`)).rejects.toMatchObject({ code: 'wrong_password' });
        }
        expect(await zipPassword(file, entries, LOCKED_ZIP_PASSWORD)).toBe(LOCKED_ZIP_PASSWORD);
    });

    it('открытый однажды файл второй раз пароль не спрашивает — тот же файл, а не такой же', async () => {
        const file = zipFile(samples[3][1]);
        await readImportFile(file, LOCKED_ZIP_PASSWORD);
        expect(pickOf(await readImportFile(file)).chats).toHaveLength(2);
        await expect(readImportFile(zipFile(samples[3][1]))).rejects.toMatchObject({ code: 'locked' });
    });

    it('AE-2: суммы в каталоге нет, за пароль отвечает подпись', async () => {
        const bytes = samples[3][1].slice();
        const view = new DataView(bytes.buffer);
        let patched = 0;
        for (let i = 0; i + 20 <= bytes.length; i++) {
            if (view.getUint32(i, true) === 0x02014b50 && (view.getUint16(i + 8, true) & 1) === 1) view.setUint32(i + 16, 0, true);
            // Поле AES: версия 1 → 2.
            if (view.getUint32(i, true) === 0x00079901 && view.getUint16(i + 4, true) === 1) { view.setUint16(i + 4, 2, true); patched++; }
        }
        expect(patched).toBe(6);
        expect(pickOf(await readImportFile(zipFile(bytes), LOCKED_ZIP_PASSWORD)).chats).toHaveLength(2);
        await expect(readImportFile(zipFile(bytes), 'nope')).rejects.toMatchObject({ code: 'wrong_password' });
    });

    it('неизвестное шифрование — «не прочитать», а не вечный вопрос о пароле', async () => {
        const bytes = samples[0][1].slice();
        const view = new DataView(bytes.buffer);
        for (let i = 0; i + 46 < bytes.length; i++) {
            if (view.getUint32(i, true) === 0x02014b50) view.setUint16(i + 8, view.getUint16(i + 8, true) | 0x41, true);
        }
        await expect(readImportFile(zipFile(bytes))).rejects.toMatchObject({ code: 'unreadable' });
    });
});

describe('AES в режиме счётчика WinZip', () => {
    it.each([16, 24, 32])('ключ %i байт — слово в слово с эталоном', async (size) => {
        for (const length of [1, 15, 16, 17, 4096 + 5]) {
            const key = randomBytes(size);
            const data = randomBytes(length);
            const counters = Buffer.alloc(Math.ceil(length / 16) * 16);
            for (let n = 0; n < counters.length / 16; n++) counters.writeUInt32LE(n + 1, n * 16);
            const cipher = createCipheriv(`aes-${size * 8}-ecb`, key, null).setAutoPadding(false);
            const stream = Buffer.concat([cipher.update(counters), cipher.final()]);
            const expected = Uint8Array.from(data, (b, i) => b ^ stream[i]);
            expect(Buffer.from(await aesCounter(Uint8Array.from(data), Uint8Array.from(key))).equals(Buffer.from(expected))).toBe(true);
        }
    });
});

describe('время официальной выгрузки', () => {
    it('пробел вместо T, микросекунды и пояс — одинаково во всех браузерах; без пояса время местное', () => {
        const at = Date.UTC(2026, 9, 3, 19, 2, 11, 204);
        expect(timeOf('2026-10-03 19:02:11.204188+00:00')).toBe(at);
        expect(timeOf('2026-10-03 22:02:11.204188+0300')).toBe(at);
        expect(timeOf('2026-10-03T19:02:11.204Z')).toBe(at);
        expect(timeOf('2026-10-03 19:02:11.2+00')).toBe(at - 4);
        expect(timeOf('2026-10-03T19:02:11')).toBe(new Date(2026, 9, 3, 19, 2, 11).getTime());
        expect(timeOf('2026-10-03 19:02:11')).toBe(new Date(2026, 9, 3, 19, 2, 11).getTime());
    });
});
