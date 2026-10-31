// Mirrored from Amavie (amavie.ai) — the reader behind amavie.ai/character-ai-export.
// Edit it in Amavie's codebase; this copy is regenerated on every sync.
// Переписка и документы из других мест (CHARACTER_IMPORT_PLAN §5): WhatsApp
// (текст и архив с голосовыми), Telegram (`result.json`), Word и OpenDocument,
// архив кусками с диска — несжатая запись отдаётся куском файла без копии.
import { describe, expect, it } from 'vitest';
import { zipSync } from 'fflate';
import { documentText, readImportArchive, readImportText, telegramHints, whatsAppOf, type ImportReading } from './parse';
import { bytesOf, zipBlob, zipEntries } from './zip';

const enc = new TextEncoder();
const u8 = (s: string) => Uint8Array.from(enc.encode(s));
const bytes = (n: number, fill = 7) => new Uint8Array(n).fill(fill);

function asRequest(r: ImportReading) {
    if (r.kind !== 'request') throw new Error(`expected a request, got ${r.kind}`);
    return r;
}

const IOS = [
    '[31.01.24, 21:04:11] Anya: ‎Messages and calls are end-to-end encrypted.',
    '[31.01.24, 21:05:02] Anya: Привет! Ты где?',
    '[31.01.24, 21:05:40] Me: Дома, а что?',
    'Вторая строка того же сообщения.',
    '[01.02.24, 09:15:00] Anya: ‎<attached: 00000012-AUDIO-2024-02-01-09-15-00.opus>',
    '[01.02.24, 09:16:30] Me: ‎image omitted',
    '[01.02.24, 09:17:00] Anya: Слушай голосовое 🙂',
].join('\n');

const ANDROID_US = [
    '1/31/24, 9:04 PM - Messages and calls are end-to-end encrypted. No one outside of this chat can read them.',
    '1/31/24, 9:05 PM - Anya: hey you',
    '1/31/24, 9:06 PM - Me: hi',
    '2/1/24, 10:00 AM - Anya: PTT-20240201-WA0003.opus (file attached)',
    '2/1/24, 10:01 AM - Me: <Media omitted>',
    '2/1/24, 10:02 AM - Anya: did you listen?',
].join('\n');

describe('WhatsApp', () => {
    it('iPhone export: senders, multi-line messages, attachment hints, system lines out', () => {
        const wa = whatsAppOf(IOS)!;
        expect(wa).not.toBeNull();
        expect(wa.messages.map((m) => `${m.name}: ${m.text}`)).toEqual([
            'Anya: Привет! Ты где?',
            'Me: Дома, а что?\nВторая строка того же сообщения.',
            'Anya: Слушай голосовое 🙂',
        ]);
        expect(wa.hints['00000012-AUDIO-2024-02-01-09-15-00.opus']).toMatchObject({ speaker: 'Anya' });
        // Точка — день первым: 01.02.24 — первое февраля.
        expect(new Date(wa.messages[2].at).getMonth()).toBe(1);
        expect(wa.messages.every((m) => m.role === '')).toBe(true);
    });

    it('Android export in US format: month first, AM/PM, file attached in any language', () => {
        const wa = whatsAppOf(ANDROID_US)!;
        expect(wa.messages.map((m) => m.text)).toEqual(['hey you', 'hi', 'did you listen?']);
        expect(wa.hints['PTT-20240201-WA0003.opus']).toMatchObject({ speaker: 'Anya' });
        const d = new Date(wa.messages[0].at);
        expect([d.getMonth(), d.getDate(), d.getHours()]).toEqual([0, 31, 21]);
        const ru = ANDROID_US.replace('(file attached)', '(файл добавлен)');
        expect(whatsAppOf(ru)!.messages.map((m) => m.text)).not.toContain('PTT-20240201-WA0003.opus (файл добавлен)');
    });

    it('order that runs time backwards is dropped — the file order stays', () => {
        // 12/01 и 13/01: день первым (второе число > 12 нет, а первое > 12 — есть).
        const wa = whatsAppOf(['12/01/24, 10:00 - A: one', '13/01/24, 10:00 - B: two', '14/01/24, 10:00 - A: three'].join('\n'))!;
        expect(wa.messages.map((m) => new Date(m.at).getDate())).toEqual([12, 13, 14]);
    });

    it('a chat text becomes a chat request with its hints; plain text is not WhatsApp', () => {
        const r = asRequest(readImportText(IOS, '_chat.txt'));
        expect(r.request.source).toBe('chat');
        expect(r.request.character_names).toEqual(['Anya', 'Me']);
        expect(Object.keys(r.hints || {})).toEqual(['00000012-AUDIO-2024-02-01-09-15-00.opus']);
        expect(whatsAppOf('Nova is a starship AI.\nShe hates small talk.')).toBeNull();
    });

    it('an export archive: the chat, and its voice notes as candidates without unpacking', async () => {
        const zip = zipSync({
            '_chat.txt': u8(IOS),
            '00000012-AUDIO-2024-02-01-09-15-00.opus': [bytes(9000), { level: 0 }],
            '00000013-PHOTO-2024-02-01-09-16-30.jpg': [bytes(5000), { level: 0 }],
            '00000014-VIDEO-2024-02-01-09-20-00.mp4': bytes(20000),
        });
        const r = await readImportArchive(new Blob([zip as BlobPart]), 'WhatsApp Chat - Anya.zip');
        if (r.kind !== 'request') throw new Error('expected a request');
        expect(r.request.chat?.messages).toHaveLength(3);
        expect(r.hints?.['00000012-AUDIO-2024-02-01-09-15-00.opus']?.speaker).toBe('Anya');
        expect(r.notes?.map((n) => [n.name, n.kind, n.size])).toEqual([
            ['00000012-AUDIO-2024-02-01-09-15-00.opus', 'audio', 9000],
            ['00000014-VIDEO-2024-02-01-09-20-00.mp4', 'video', 20000],
        ]);
        const voice = await r.notes![0].open();
        expect(voice.size).toBe(9000);
        expect(voice.type).toBe('audio/ogg');
        const video = await r.notes![1].open();
        expect((await bytesOf(video))[0]).toBe(7);
    });

    it('a folder of voice notes only — recordings without a character', async () => {
        const zip = zipSync({ 'voice/a.m4a': [bytes(6000), { level: 0 }], 'voice/b.mp3': [bytes(6000), { level: 0 }] });
        const r = await readImportArchive(new Blob([zip as BlobPart]), 'voices.zip');
        expect(r.kind).toBe('notes');
        expect(r.notes?.map((n) => n.name)).toEqual(['a.m4a', 'b.mp3']);
    });
});

describe('Telegram', () => {
    const exportJson = {
        name: 'Anya',
        type: 'personal_chat',
        messages: [
            { id: 1, type: 'service', date: '2024-01-31T21:00:00', actor: 'Anya', action: 'phone_call' },
            { id: 2, type: 'message', date: '2024-01-31T21:05:02', date_unixtime: '1706735102', from: 'Anya', text: ['Привет, ', { type: 'bold', text: 'ты' }, '!'] },
            { id: 3, type: 'message', date: '2024-01-31T21:05:40', date_unixtime: '1706735140', from: 'Me', text: 'Дома' },
            { id: 4, type: 'message', date: '2024-02-01T09:15:00', date_unixtime: '1706778900', from: 'Anya', file: 'voice_messages/audio_1@01-02-2024_09-15-00.ogg', media_type: 'voice_message', mime_type: 'audio/ogg', text: '' },
            { id: 5, type: 'message', date: '2024-02-01T09:17:00', date_unixtime: '1706779020', from: 'Anya', text: 'Слушай' },
        ],
    };

    it('reads messages with formatted text and senders; voice hints by file name', () => {
        const r = asRequest(readImportText(JSON.stringify(exportJson), 'result.json'));
        expect(r.request.source).toBe('chat');
        expect(r.request.chat?.messages.map((m) => `${m.name}: ${m.text}`)).toEqual(['Anya: Привет, ты!', 'Me: Дома', 'Anya: Слушай']);
        expect(r.hints?.['audio_1@01-02-2024_09-15-00.ogg']).toMatchObject({ speaker: 'Anya' });
        expect(telegramHints({ chats: { list: [exportJson] } })['audio_1@01-02-2024_09-15-00.ogg']?.speaker).toBe('Anya');
    });
});

describe('documents', () => {
    it('Word: paragraphs, tabs, breaks and entities', async () => {
        const xml = '<w:document><w:body><w:p><w:r><w:t>Nova &amp; the crew</w:t></w:r></w:p><w:p><w:r><w:t>Line</w:t><w:br/><w:t>two</w:t><w:tab/><w:t>&#x2014;end</w:t></w:r></w:p></w:body></w:document>';
        expect(documentText(xml)).toBe('Nova & the crew\nLine\ntwo\t—end');
        const docx = zipSync({ '[Content_Types].xml': u8('<Types/>'), 'word/document.xml': u8(xml) });
        const r = asRequest(await readImportArchive(new Blob([docx as BlobPart]), 'nova.docx'));
        expect(r.request).toMatchObject({ source: 'text', file_name: 'nova.docx', text: 'Nova & the crew\nLine\ntwo\t—end' });
    });

    it('OpenDocument: paragraphs and runs of spaces', () => {
        expect(documentText('<office:text><text:h>Nova</text:h><text:p>a<text:s text:c="3"/>b</text:p></office:text>')).toBe('Nova\na   b');
    });
});

describe('zip reader', () => {
    it('stored entries are slices of the file, deflated ones are unpacked', async () => {
        const zip = zipSync({ 'a.bin': [bytes(300, 1), { level: 0 }], 'b.txt': u8('hello '.repeat(200)) });
        const file = new Blob([zip as BlobPart]);
        const entries = await zipEntries(file, 10);
        expect(entries.map((e) => [e.name, e.method])).toEqual([['a.bin', 0], ['b.txt', 8]]);
        expect((await bytesOf(await zipBlob(file, entries[0], 'x/y')))).toEqual(bytes(300, 1));
        expect(new TextDecoder().decode(await bytesOf(await zipBlob(file, entries[1], 'text/plain')))).toBe('hello '.repeat(200));
    });

    it('too many entries — too large; not a zip — unreadable', async () => {
        const many: Record<string, Uint8Array> = {};
        for (let i = 0; i < 12; i++) many[`f${i}.txt`] = u8('x');
        await expect(zipEntries(new Blob([zipSync(many) as BlobPart]), 10)).rejects.toMatchObject({ code: 'too_large' });
        await expect(zipEntries(new Blob([u8('not a zip at all')]), 10)).rejects.toMatchObject({ code: 'unreadable' });
    });
});
