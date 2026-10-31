// Mirrored from Amavie (amavie.ai) — the reader behind amavie.ai/character-ai-export.
// Edit it in Amavie's codebase; this copy is regenerated on every sync.
/**
 * Записи для агента голоса (CHARACTER_IMPORT_PLAN §5). Аудио и видео в браузере
 * не разбираются: они целиком уходят в закрытое хранилище
 * (`api/character/importUploads.ts`), слушает их агент anima-character. Здесь —
 * узнать запись по первым байтам (то же правило, что у шлюза:
 * `sniffImportMedia` в anima_gateway `handler/character_import_uploads.go` —
 * правится парой) и решить, какие записи поедут, когда их больше потолка.
 */

export type MediaKind = 'audio' | 'video';

/** Потолки — зеркало шлюза: запись 300 МБ, ролик 2 ГБ, файлов 20 (`charimport.MaxAttachments`). */
export const IMPORT_MEDIA_LIMITS = {
    audioBytes: 300 * 1024 * 1024,
    videoBytes: 2 * 1024 * 1024 * 1024,
    files: 20,
    /** Голосовое меньше — меньше секунды речи: агенту в нём нечего слушать. */
    minBytes: 4 * 1024,
    /** Записей из архивов переписки за один перенос, байт: агент слушает до получаса. */
    archiveBytes: 300 * 1024 * 1024,
} as const;

const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));

/** Вид записи по первым байтам: тип для шлюза; '' — не запись. */
export function sniffImportMedia(b: Uint8Array): string {
    if (b.length >= 3 && ascii(b, 0, 3) === 'ID3') return 'audio/mpeg';
    if (b.length >= 4 && ascii(b, 0, 4) === 'OggS') return 'audio/ogg';
    if (b.length >= 4 && ascii(b, 0, 4) === 'fLaC') return 'audio/flac';
    if (b.length >= 12 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 12) === 'WAVE') return 'audio/wav';
    if (b.length >= 5 && ascii(b, 0, 5) === '#!AMR') return 'audio/amr';
    if (b.length >= 4 && ascii(b, 0, 4) === 'caff') return 'audio/x-caf';
    if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'video/webm';
    if (b.length >= 2 && b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return 'audio/aac';
    if (b.length >= 2 && b[0] === 0xff && (b[1] & 0xe0) === 0xe0) return 'audio/mpeg';
    if (b.length >= 12 && ascii(b, 4, 8) === 'ftyp') {
        const brand = ascii(b, 8, 12);
        if (brand.startsWith('M4A') || brand.startsWith('M4B')) return 'audio/mp4';
        if (brand === 'qt  ') return 'video/quicktime';
        if (brand.startsWith('3gp') || brand.startsWith('3g2')) return 'video/3gpp';
        if (['heic', 'heix', 'mif1', 'avif'].some((h) => brand.startsWith(h))) return '';
        return 'video/mp4';
    }
    return '';
}

export function mediaKindOf(mime: string): MediaKind | null {
    if (mime.startsWith('audio/')) return 'audio';
    if (mime.startsWith('video/')) return 'video';
    return null;
}

const AUDIO_EXT = /\.(opus|ogg|oga|m4a|m4b|mp3|aac|amr|wav|flac|weba|caf)$/i;
const VIDEO_EXT = /\.(mp4|m4v|mov|webm|mkv|3gp|3g2)$/i;

/** Вид записи по имени — для записей архива, которые не распаковываем ради первых байт. */
export function mediaKindByName(name: string): MediaKind | null {
    if (AUDIO_EXT.test(name)) return 'audio';
    if (VIDEO_EXT.test(name)) return 'video';
    return null;
}

/** Тип для шлюза по имени (вид окончательно решают первые байты на шлюзе). */
export function mediaTypeByName(name: string): string {
    const ext = (name.split('.').pop() || '').toLowerCase();
    const map: Record<string, string> = {
        opus: 'audio/ogg', ogg: 'audio/ogg', oga: 'audio/ogg', m4a: 'audio/mp4', m4b: 'audio/mp4', mp3: 'audio/mpeg',
        aac: 'audio/aac', amr: 'audio/amr', wav: 'audio/wav', flac: 'audio/flac', weba: 'audio/webm', caf: 'audio/x-caf',
        mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/webm',
        '3gp': 'video/3gpp', '3g2': 'video/3gpp',
    };
    return map[ext] || 'application/octet-stream';
}

/** Больше потолка своего вида. */
export function mediaTooLarge(size: number, kind: MediaKind): boolean {
    return size > (kind === 'video' ? IMPORT_MEDIA_LIMITS.videoBytes : IMPORT_MEDIA_LIMITS.audioBytes);
}

/** Имя файла без папок: голосовое в переписке названо им. */
export function baseName(path: string): string {
    return (path.split(/[\\/]/).pop() || path).trim();
}

/** Кто прислал запись и когда — из переписки, где она упомянута (по имени файла). */
export type VoiceNoteHint = { speaker: string; at: number };

/** Запись архива переписки — кандидат в образцы. */
export type VoiceNoteCandidate = {
    name: string;
    size: number;
    kind: MediaKind;
    speaker?: string;
    at?: number;
    /** Место в архиве — для «свежих первыми», когда времени нет. */
    order: number;
};

/**
 * Какие записи архива поедут: не больше `max` и `maxBytes`, сначала голосовые,
 * потом ролики; поровну от каждого отправителя по кругу, свежие первыми;
 * записи без отправителя — после. Совсем короткие (`minBytes`) не едут.
 * Поровну, а не «самого разговорчивого»: кто из двоих персонаж, решает агент
 * по переписке и описанию, ему нужны голоса обоих.
 */
export function pickVoiceNotes<T extends VoiceNoteCandidate>(notes: T[], max: number, maxBytes: number): T[] {
    if (max <= 0) return [];
    const picked: T[] = [];
    let bytes = 0;
    const take = (kind: MediaKind) => {
        const groups = new Map<string, T[]>();
        for (const n of notes) {
            if (n.kind !== kind || n.size < IMPORT_MEDIA_LIMITS.minBytes || mediaTooLarge(n.size, n.kind)) continue;
            const key = n.speaker || '';
            const list = groups.get(key) || [];
            list.push(n);
            groups.set(key, list);
        }
        const ordered = [...groups.entries()]
            .sort(([a, la], [b, lb]) => (a === '' ? 1 : 0) - (b === '' ? 1 : 0) || lb.length - la.length || a.localeCompare(b))
            .map(([, list]) => [...list].sort((x, y) => (y.at || 0) - (x.at || 0) || y.order - x.order));
        let progressed = true;
        while (picked.length < max && progressed) {
            progressed = false;
            for (const list of ordered) {
                if (picked.length >= max) break;
                while (list.length > 0) {
                    const n = list.shift()!;
                    if (bytes + n.size > maxBytes) continue;
                    picked.push(n);
                    bytes += n.size;
                    progressed = true;
                    break;
                }
            }
        }
    };
    take('audio');
    take('video');
    return picked.sort((x, y) => x.order - y.order);
}
