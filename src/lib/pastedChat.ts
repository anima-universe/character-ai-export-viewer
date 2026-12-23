// Mirrored from Amavie (amavie.ai) — the reader behind amavie.ai/character-ai-export.
// Edit it in Amavie's codebase; this copy is regenerated on every sync.
import type { Msg } from './fields';
import type { ImportApp } from './types';

/**
 * Разговор с помощником, скопированный со страницы (выделить всё, скопировать) или сохранённый расширением.
 *
 * Зачем: выгрузку ChatGPT ждут до семи дней, а своего GPT уже нет (11.12.2026) — старый чат с персонажем открыт, и
 * его копируют. Перед каждой репликой страница держит заголовок для экранного диктора, и он попадает в буфер отдельной
 * строкой: «You said:» и «ChatGPT said:», у своего GPT — его имя («Luna said:»), у Gemini — без двоеточия, у Claude —
 * с началом реплики в той же строке. Метки — на языке приложения; каждая взята из настоящих вставок 2025–2026 годов
 * (docs/amavie/CHARACTER_IMPORT_PLAN.md §1). Расширения пишут то же короче: «#### You:», «ChatGPT:».
 *
 * 🔴 До первой метки в буфере лежит боковая панель — названия всех чатов человека: дальше устройства они не идут. От
 * текста над разговором берутся только длинные строки (`PROSE_MIN`) — вставленное вместе с чатом описание.
 */
export type PastedChat = { app: ImportApp; name: string; lead: string; messages: Msg[] };

/** Метка человека — строка целиком, без двоеточия. */
const PERSON = new Set([
    'you said', 'dijiste', 'tú dijiste', 'has dicho', 'você disse', 'o utilizador disse', 'vous avez dit', 'du hast gesagt', 'hai detto',
    'вы сказали', 'أنت قلت', 'आपने कहा', 'あなたの発言', 'あなたのプロンプト', '나의 말', '你说', '您说', '你說', '您說',
]);

/** Метка ответа на языке приложения: в скобках — имя помощника или своего GPT. */
const REPLY = [
    /^(.{1,60}) (?:said|responded)$/i, /^(.{1,60}) hat gesagt$/i, /^(.{1,60}) a dit$/i, /^(.{1,60}) dijo$/i, /^(?:O |A )?(.{1,60}) disse$/i,
    /^(.{1,60}) ha detto$/i, /^(.{1,60}) сказал(?:а|о|\(а\))?$/i, /^Ответ (.{1,60})$/i, /^قال (.{1,60})$/, /^(.{1,60}) ने कहा$/,
    /^(.{1,60}?) ?の(?:発言|回答)$/, /^(.{1,60}?)의 (?:말|응답)$/, /^(.{1,60}?) ?[说說]$/,
];

/** Подписи расширений выгрузки — только с двоеточием или заголовком разметки: голое «You» строкой бывает и в прозе. */
const SAVED_PERSON = new Set(['you', 'user', 'human', 'prompt', 'me']);
const SAVED_REPLY = new Set(['chatgpt', 'assistant', 'claude', 'gemini', 'deepseek', 'grok', 'copilot', 'ai', 'response']);

/** Сами помощники: по имени — приложение; любое другое имя в метке — персонаж, свой GPT человека. */
const APPS: Record<string, ImportApp> = { chatgpt: 'chatgpt', gemini: 'gemini', claude: 'claude', deepseek: 'deepseek', grok: 'grok' };
const NOT_A_NAME = new Set([...SAVED_REPLY]);

/** Короче — строка панели или кнопка, длиннее — проза. */
const PROSE_MIN = 80;

/** «Thought for 8 seconds», «Réflexion durant 15s» — строка о ходе мысли над ответом: число с единицей времени, без точки. */
const THOUGHT = /^[\p{L}\s’']{0,30}\d+\s?(?:s|sec|seconds?|m|min|minutes?|с|сек\p{L}*|мин\p{L}*|秒|초|분)(?:\s?\d+\s?(?:s|sec|seconds?|с|秒|초))?[\p{L}\s]{0,16}$/u;
/** Строка под разговором: «ChatGPT can make mistakes. Check important info.» — на любом языке начинается именем. */
const FOOTER = /^(?:ChatGPT|Gemini|Claude|Grok|DeepSeek)\S{0,3}\s.*(?:mistake|error|erreur|Fehler|erros?\b|ошиб|間違|실수|错误|錯誤|出错|गलत|أخطاء)/iu;
/** Реплика кончается знаком; строка без него под разговором — кнопка («4o», «Инструменты»). */
const ENDED = /[.!?…»”"』」。！？*)\]～~♡♥]$/u;

type Label = { user: true } | { user: false; name: string };

/** Строка — метка реплики? `rest` — следующая непустая строка: Claude повторяет в метке начало самой реплики. */
function labelOf(line: string, rest: string): Label | null {
    const marked = /^\s*(?:#{1,6}\s|\*\*)/.test(line);
    let s = line.replace(/^\s*#{1,6}\s+/, '').replace(/\*\*/g, '').trim();
    if (!s) return null;
    const cut = s.search(/[:：]/);
    if (cut > 0 && cut < s.length - 1) {
        const told = s.slice(cut + 1).replace(/(?:…|\.\.\.)$/, '').trim();
        if (!told || !rest.startsWith(told.slice(0, 40))) return null;
        s = s.slice(0, cut + 1);
    }
    const bare = s.replace(/\s*[:：]$/, '').trim();
    if (!bare || bare.length > 70) return null;
    const low = bare.toLowerCase();
    if (PERSON.has(low)) return { user: true };
    if (marked || bare !== s) {
        if (SAVED_PERSON.has(low)) return { user: true };
        if (SAVED_REPLY.has(low)) return { user: false, name: bare };
    }
    for (const re of REPLY) {
        const m = re.exec(bare);
        if (m) return { user: false, name: m[1].trim() };
    }
    return null;
}

/** Чьи метки — ответы: помощник, если он назван, иначе имя, которое встречается чаще (свой GPT человека). */
function speakerOf(labels: (Label | null)[]): string {
    const times = new Map<string, number>();
    for (const l of labels) if (l && !l.user) times.set(l.name, (times.get(l.name) ?? 0) + 1);
    const names = [...times.keys()].sort((a, b) => times.get(b)! - times.get(a)!);
    return names.find((n) => NOT_A_NAME.has(n.toLowerCase())) ?? names[0] ?? '';
}

/** Текст реплики без служебных строк: имя под меткой, «Thought for 8 seconds», подпись страницы под последней. */
function said(lines: string[], name: string, last: boolean): string {
    let from = 0;
    while (from < lines.length) {
        const s = lines[from].trim();
        if (s && s !== name && !/^ChatGPT(?: Plus| Pro| Go)?$/.test(s) && !THOUGHT.test(s)) break;
        from++;
    }
    let to = lines.length;
    if (last) {
        const foot = lines.findIndex((l, i) => i >= from && FOOTER.test(l.trim()));
        if (foot >= 0) {
            to = foot;
            while (to > from && lines[to - 1].trim().length < 45 && !ENDED.test(lines[to - 1].trim())) to--;
        }
    }
    return lines.slice(from, to).join('\n').trim();
}

/** Разговор из вставленного текста; null — это не он: описание, карточка словами, глава рассказа. */
export function pastedChatOf(text: string): PastedChat | null {
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    const nextFull: string[] = new Array(lines.length).fill('');
    for (let i = lines.length - 2; i >= 0; i--) nextFull[i] = lines[i + 1].trim() || nextFull[i + 1];
    const found = lines.map((l, i) => (l.length > 200 ? null : labelOf(l, nextFull[i])));
    const speaker = speakerOf(found);
    if (!speaker) return null;
    const labels = found.map((l) => (l && (l.user || l.name === speaker) ? l : null));
    const at = labels.flatMap((l, i) => (l ? [i] : []));
    const messages: Msg[] = at.flatMap((start, k) => {
        const end = at[k + 1] ?? lines.length;
        const t = said(lines.slice(start + 1, end), speaker, k === at.length - 1);
        return t ? [{ text: t, role: labels[start]!.user ? 'user' as const : 'character' as const, name: '', at: 0, chat: '' }] : [];
    });
    if (!messages.some((m) => m.role === 'user') || !messages.some((m) => m.role === 'character')) return null;
    const low = speaker.toLowerCase();
    return {
        app: APPS[low] ?? (NOT_A_NAME.has(low) ? '' : 'chatgpt'),
        name: NOT_A_NAME.has(low) ? '' : speaker,
        lead: lines.slice(0, at[0]).filter((l) => l.trim().length >= PROSE_MIN).join('\n').trim(),
        messages,
    };
}
