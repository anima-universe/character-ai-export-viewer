// Mirrored from Amavie (amavie.ai) — the reader behind amavie.ai/character-ai-export.
// Edit it in Amavie's codebase; this copy is regenerated on every sync.
import { IMPORT_LIMITS, type ImportAttachment, type ImportRequest, type ImportSource, type ImportVoice } from './types';
import { baseName, IMPORT_MEDIA_LIMITS, pickVoiceNotes, type MediaKind, type VoiceNoteHint } from './media';

/**
 * Несколько файлов переноса — один запрос (CHARACTER_IMPORT_PLAN §5): человек
 * приносит всё, что у него есть о персонаже. Сервис читает карточку, тексты и
 * ОДИН разговор вместе (anima-character `charimport.Prepare`), поэтому
 * окно собирает из всего, что человек принёс, один запрос: карточка — первая
 * узнанная, разговор — тот, что человек выбрал в выгрузке, иначе самый
 * длинный (остальные с тем же героем едут следом, каждый своей сценой, —
 * `moreChats.ts`), тексты — подряд в потолке сервиса.
 * Записи для агента голоса едут номерами загрузок: свои файлы человека —
 * первыми, голосовые из архивов переписки — после, всего не больше 20.
 */

const encoder = new TextEncoder();

/** Не длиннее `max` байт UTF-8, по границе знака. */
export function clipBytes(s: string, max: number): string {
    const b = encoder.encode(s);
    if (b.length <= max) return s;
    return new TextDecoder('utf-8').decode(b.subarray(0, max)).replace(/�+$/, '');
}

/** Прочитанный файл: запрос, незнакомый ли это JSON (`loose`) и назвал ли человек этот разговор сам (`picked`). */
export type RequestPart = { request: ImportRequest; loose?: boolean; picked?: boolean };

/** Чей разговор едет с героем: выбранный человеком, иначе самый длинный. Остальные — `moreChats.ts`. */
export function mainChatPart(parts: RequestPart[]): RequestPart | undefined {
    return parts
        .filter((p) => (p.request.chat?.messages.length || 0) > 0)
        .sort((a, b) => Number(!!b.picked) - Number(!!a.picked) || (b.request.chat!.total || 0) - (a.request.chat!.total || 0))[0];
}

/** Один запрос из всех файлов и вставленного текста; null — нечего переносить. */
export function mergeRequests(parts: RequestPart[], pasted = ''): ImportRequest | null {
    const strictCard = parts.find((p) => !p.loose && p.request.card_json);
    const card = strictCard ?? parts.find((p) => p.request.card_json);
    const chat = mainChatPart(parts);

    // Тексты: свои тексты файлов, незнакомые JSON рядом с карточкой, вставленное.
    const texts: string[] = [];
    for (const p of parts) {
        if (p.request.text?.trim()) texts.push(p.request.text.trim());
        if (p !== card && p.loose && p.request.card_json) texts.push(p.request.card_json);
    }
    if (pasted.trim()) texts.push(pasted.trim());
    const text = clipBytes(texts.join('\n\n'), IMPORT_LIMITS.textBytes);

    if (!card && !chat && !text) return null;

    const names: string[] = [];
    for (const p of [card, chat, ...parts]) {
        for (const n of p?.request.character_names || []) if (n && !names.includes(n)) names.push(n);
    }
    const files: string[] = [];
    for (const p of parts) {
        const f = p.request.file_name;
        if (f && !files.includes(f) && (p === card || p === chat || p.request.text || p.loose)) files.push(f);
    }
    const exportPart = [card, chat].find((p) => p?.request.source === 'character_ai_export');
    const source: ImportSource = exportPart ? 'character_ai_export' : card ? 'card' : chat ? 'chat' : 'text';

    const out: ImportRequest = { source, app: card?.request.app || chat?.request.app || '' };
    const fileName = files.join(', ').slice(0, 200);
    if (fileName) out.file_name = fileName;
    if (card?.request.card_json) out.card_json = card.request.card_json;
    if (text) out.text = text;
    if (names.length) out.character_names = names.slice(0, 5);
    if (chat?.request.chat) out.chat = chat.request.chat;
    return out;
}

/** Запись к загрузке: свой файл человека или голосовое из архива переписки. */
export type MediaPick = {
    key: string;
    name: string;
    size: number;
    kind: MediaKind;
    /** Свой файл (выбран человеком) или запись архива. */
    direct: boolean;
    speaker?: string;
    at?: number;
    order: number;
};

/**
 * Какие записи архивов зальются: в остатке после своих файлов человека (их он
 * выбрал сам, они первые), поровну от каждого отправителя (`pickVoiceNotes`).
 */
export function archiveSlots<T extends MediaPick>(direct: number, notes: T[], hints: Record<string, VoiceNoteHint>): T[] {
    const left = Math.max(0, IMPORT_MEDIA_LIMITS.files - direct);
    return pickVoiceNotes(notes.map((n) => withHint(n, hints)), left, IMPORT_MEDIA_LIMITS.archiveBytes);
}

function withHint<T extends { name: string; speaker?: string; at?: number }>(n: T, hints: Record<string, VoiceNoteHint>): T {
    const h = hints[baseName(n.name)];
    if (!h) return n;
    return { ...n, speaker: n.speaker || h.speaker, at: n.at || h.at };
}

/** Залитая запись: номер загрузки и откуда она. */
export type UploadedMedia = { uploadId: string; name: string; direct: boolean; speaker?: string; order: number };

/** Записи превью: свои файлы первыми, отправитель — из переписки, всего не больше 20. */
export function attachmentsOf(uploaded: UploadedMedia[], hints: Record<string, VoiceNoteHint>): ImportAttachment[] {
    return [...uploaded]
        .sort((a, b) => Number(b.direct) - Number(a.direct) || a.order - b.order)
        .slice(0, IMPORT_MEDIA_LIMITS.files)
        .map((u) => {
            const speaker = (u.speaker || hints[baseName(u.name)]?.speaker || '').trim();
            return { upload_id: u.uploadId, name: u.name.slice(0, 160), ...(speaker ? { speaker: speaker.slice(0, 80) } : {}) };
        });
}

/**
 * Голос из записей — на выбор (CHARACTER_IMPORT_PLAN §5): нужного голоса в них
 * может не быть вовсе, а говорят часто двое и больше. Агент называет до трёх
 * голосов, первым — того,
 * кого считает персонажем, человек слушает и выбирает. Голос из записей берётся
 * только с его согласием (условия поставщика голосов: свой голос или голос с
 * согласия человека); иначе — голос по описанию, как у любого нового персонажа.
 */

/** Сколько голосов человек выбирает (charimport.MaxVoiceCandidates anima-character). */
export const IMPORT_VOICES_MAX = 3;

/** Выбор агента: человек решил, пока агент слушал (charimport.VoiceAuto). */
export const VOICE_AUTO = -1;

/** Найденный голос, как его рисует окно. */
export type VoiceOption = { file: string; speaker: string; seconds: number; likely: boolean };

/** Что окно говорит о голосе из записей. */
export type VoiceView =
    | { state: 'none' }
    | { state: 'searching' }
    | { state: 'found'; voices: VoiceOption[] }
    | { state: 'missing'; reason: 'no_speech' | 'many_speakers' | 'too_short' | 'unreadable' | 'public_figure' | 'failed' };

const REASONS = ['no_speech', 'many_speakers', 'too_short', 'unreadable', 'public_figure', 'failed'] as const;

/** Голос превью → что показать: нет записей, ищем, нашли (голоса на выбор), не нашли (с причиной). */
export function voiceView(v: ImportVoice | undefined): VoiceView {
    const status = v?.status || '';
    if (status === 'searching') return { state: 'searching' };
    if (status === 'found') {
        let voices: VoiceOption[] = (v?.candidates || []).slice(0, IMPORT_VOICES_MAX).map((c) => ({
            file: c.file_name || '', speaker: c.speaker || '', seconds: c.seconds || 0, likely: !!c.likely,
        }));
        // Сервис без candidates отдаёт один голос полями верхнего уровня.
        if (voices.length === 0 && (v?.file_name || v?.seconds)) {
            voices = [{ file: v.file_name || '', speaker: v.speaker || '', seconds: v.seconds || 0, likely: true }];
        }
        return voices.length > 0 ? { state: 'found', voices } : { state: 'missing', reason: 'failed' };
    }
    if (status === 'refused') return { state: 'missing', reason: 'public_figure' };
    if (status === 'none') {
        const r = (REASONS as readonly string[]).includes(v?.reason || '') ? (v!.reason as (typeof REASONS)[number]) : 'failed';
        return { state: 'missing', reason: r };
    }
    return { state: 'none' };
}

/** Выбор человека: номер найденного голоса, 'auto' — как решит агент, 'design' — голос по описанию. */
export type VoicePick = number | 'auto' | 'design';

/** Что выбрано на деле: голос из записей (номер; VOICE_AUTO — пока агент слушает), по описанию или выбора нет. */
export type VoiceTake = { kind: 'record'; index: number } | { kind: 'design' } | { kind: 'none' };

/**
 * Выбор человека → голос. Пока агент слушает, «из записей» — выбор агента
 * (VOICE_AUTO). Нашёл: свой номер — этот голос; «как решит агент» — тот, кого
 * агент назвал персонажем, а никого не назвал — голос по описанию: чужой голос
 * наугад не берётся.
 */
export function voiceTake(view: VoiceView, pick: VoicePick): VoiceTake {
    if (view.state === 'searching') return pick === 'design' ? { kind: 'design' } : { kind: 'record', index: VOICE_AUTO };
    if (view.state !== 'found') return { kind: 'none' };
    if (pick === 'design') return { kind: 'design' };
    if (typeof pick === 'number' && pick >= 0 && pick < view.voices.length) return { kind: 'record', index: pick };
    const likely = view.voices.findIndex((v) => v.likely);
    return likely >= 0 ? { kind: 'record', index: likely } : { kind: 'design' };
}

/** Голос из записей выбран, а согласия нет — «Перенести» ждёт галочку. */
export function voiceConsentMissing(take: VoiceTake, consent: boolean): boolean {
    return take.kind === 'record' && !consent;
}

/** Поля создания: голос из записей — только с согласием человека; номер 0 не шлётся. */
export function importVoiceFields(take: VoiceTake, consent: boolean): { import_voice?: true; import_voice_index?: number } {
    if (take.kind !== 'record' || !consent) return {};
    return take.index === 0 ? { import_voice: true } : { import_voice: true, import_voice_index: take.index };
}

/** Длина «0:42». */
export function clockOf(seconds: number): string {
    const s = Math.max(0, Math.round(seconds));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
