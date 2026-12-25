// Mirrored from Amavie (amavie.ai) — the reader behind amavie.ai/character-ai-export.
// Edit it in Amavie's codebase; this copy is regenerated on every sync.
/**
 * Перенос персонажа из другого приложения (docs/amavie/CHARACTER_IMPORT_PLAN.md).
 *
 * Файл выгрузки разбирается ЗДЕСЬ, в браузере человека: на сервер уходят
 * только карточка и разговоры, которые выбрал человек, каждый своим запросом
 * (`moreChats.ts`), — переписка аккаунта целиком устройство не покидает. Формы
 * ниже — зеркала anima-proto `character.v1.PrepareCharacterImportRequest`,
 * `CharacterImportPreview` и `ImportCharacterChat…` (шлюз печатает proto как
 * есть — имена snake_case).
 */

export type ImportSource = 'character_ai_export' | 'card' | 'chat' | 'text';

/** Откуда, если узнаётся (charimport `apps` в anima-character); '' — не знаем. */
export type ImportApp =
    | 'character_ai' | 'cai_tools' | 'sillytavern' | 'chub' | 'janitor' | 'risu'
    | 'agnai' | 'backyard' | 'tavern' | 'pygmalion'
    | 'chatgpt' | 'claude' | 'deepseek' | 'grok' | 'gemini' | 'perchance' | '';

/** Автор реплики: '' — файл не говорит (выгрузка Character.AI), решает сервис. */
export type ImportRole = '' | 'user' | 'character';

export type ImportMessage = { role: ImportRole; name?: string; text: string; at_ms: number };

export type ImportChat = {
    title?: string;
    /** Сколько сообщений в разговоре было всего (уходят последние IMPORT_LIMITS.messages). */
    total: number;
    /** Старшие первыми. */
    messages: ImportMessage[];
};

/**
 * Запись для агента голоса (CHARACTER_IMPORT_PLAN §5): аудио или видео, уже
 * залитое в закрытое хранилище (`api/character/importUploads.ts`). Объект
 * ставит шлюз по номеру загрузки ЭТОГО человека; имя и отправитель — только
 * подсказка агенту.
 */
export type ImportAttachment = { upload_id: string; name?: string; speaker?: string };

export type ImportRequest = {
    source: ImportSource;
    app: ImportApp;
    file_name?: string;
    /** Карточка как в файле — сырым текстом JSON. */
    card_json?: string;
    /** Вставленный текст или текст файла, который здесь не разобран. */
    text?: string;
    /** Имена персонажей выгрузки — подсказка, кто в разговоре персонаж. */
    character_names?: string[];
    chat?: ImportChat;
    attachments?: ImportAttachment[];
};

/** Что агент нашёл в записях (anima-character `charimport.Voice*`). */
export type ImportVoiceStatus = '' | 'searching' | 'found' | 'none' | 'refused';

/**
 * Один голос из записей (ImportVoiceCandidate anima-proto): откуда образец, чей
 * он (отправитель голосового), язык речи, длина; likely — его агент считает
 * голосом персонажа.
 */
export type ImportVoiceCandidate = {
    file_name?: string;
    speaker?: string;
    lang?: string;
    /** Длина образца, секунды. */
    seconds?: number;
    likely?: boolean;
    from_s?: number;
    to_s?: number;
};

/** Почему голоса нет: no_speech · many_speakers · too_short · unreadable · public_figure · failed. */
export type ImportVoice = {
    status?: ImportVoiceStatus | string;
    reason?: string;
    /** Найденные голоса, до трёх: первый — тот, кого агент считает персонажем. */
    candidates?: ImportVoiceCandidate[];
    /** Первый голос — для сервиса без candidates. */
    file_name?: string;
    speaker?: string;
    seconds?: number;
};

export type ImportPreview = {
    import_id: string;
    status?: 'ready' | 'creating' | 'finishing' | 'done' | 'failed' | string;
    name?: string;
    gender?: string;
    description?: string;
    greeting?: string;
    alt_greetings?: string[];
    lore_count?: number;
    speech_samples?: number;
    left_out?: string[];
    warnings?: string[];
    chat_total?: number;
    chat_history?: number;
    chat_memory?: number;
    chat_from_ms?: number;
    source_app?: string;
    age?: string;
    minor?: boolean;
    lang?: string;
    character_id?: string;
    /** Голос из записей; нет поля — записей не было. */
    voice?: ImportVoice;
    /** Сцена ролевки, где продолжилась перенесённая история (status done); нет — разговор лёг в чат. */
    episode_id?: string;
    /** Этот разговор человек уже перенёс, и тот герой жив: второго не создаём, ведём к первому. */
    already?: ImportAlready;
    /** Этого героя человек уже перенёс, а разговор новый: он продолжается с ним же. Вместе с `already` не приходит. */
    known_hero?: ImportKnownHero;
    /** Сколько других разговоров едет с этим переносом (`moreChats.ts`): ждут рождения или уже сценами. */
    more_chats?: number;
};

/** Герой, которого человек перенёс раньше (anima-character `ImportKnownHero`). */
export type ImportKnownHero = { character_id: string; name?: string };

/** Ещё один разговор с героем: к превью (`import_id`) или к герою, который уже есть (`character_id`), — ровно одно из двух. */
export type ImportChatRequest = {
    import_id?: string;
    character_id?: string;
    app: ImportApp;
    chat: ImportChat;
    character_names?: string[];
};

/**
 * Что стало с разговором: `waiting` — ждёт рождения героя, `finishing` — сцена ставится, `done` — стоит (`episode_id`);
 * `done` без сцены — не вышла, разговор можно принести снова. `already` — он уже приезжал, вот его сцена.
 */
export type ImportedChat = {
    id: string;
    status: 'waiting' | 'finishing' | 'done' | string;
    character_id?: string;
    episode_id?: string;
    already?: boolean;
};

/** Прежний перенос того же разговора (anima-character `ImportAlready`). */
export type ImportAlready = {
    import_id: string;
    character_id: string;
    name?: string;
    /** Сцена, где продолжилась история; нет — разговор в чате. */
    episode_id?: string;
};

/**
 * Потолки. Сообщения и тексты — те же, что режет anima-character
 * (`charimport.MaxMessages`, `MaxMessageRunes`, `MaxChatTextBytes`,
 * `MaxCardJSONBytes`, `MaxTextBytes`): слать больше — только гонять байты.
 * Файл и распаковка — защита вкладки: `fileBytes` — файл, который читается
 * целиком (не архив); архив читается кусками (`zip.ts`), и потолки у него —
 * записи каталога и распакованные тексты (`unzippedBytes`). Выгрузка WhatsApp
 * с медиа — тысячи файлов, поэтому записей много.
 */
export const IMPORT_LIMITS = {
    fileBytes: 300 * 1024 * 1024,
    unzippedBytes: 400 * 1024 * 1024,
    zipEntries: 50000,
    messages: 5200,
    messageChars: 4000,
    chatTextBytes: 3 * 1024 * 1024,
    cardJsonBytes: 256 * 1024,
    textBytes: 200 * 1024,
    /** Сколько других разговоров едет с одним героем (`charimport.MaxMoreChats`): это же число называют страницы. */
    moreChats: 10,
} as const;

/** Почему файл не прочитался — слова рисует окно (`characterImport.*`). */
/**
 * `not_given` — файл ни при чём: устройство его не отдало (`zip.ts::bytesOf`). `locked` — архив закрыт паролем, и его
 * ещё не спросили; `wrong_password` — спросили, не подошёл (`zipLock.ts`).
 */
export type ImportErrorCode = 'unreadable' | 'empty' | 'too_large' | 'no_picture' | 'not_given' | 'locked' | 'wrong_password';

export class ImportError extends Error {
    constructor(readonly code: ImportErrorCode, message?: string) {
        super(message || code);
        this.name = 'ImportError';
    }
}

/** Названия приложений — бренды, не переводятся. */
const APP_NAMES: Record<string, string> = {
    character_ai: 'Character.AI', cai_tools: 'Character.AI', sillytavern: 'SillyTavern', chub: 'Chub',
    janitor: 'JanitorAI', risu: 'RisuAI', agnai: 'Agnai', backyard: 'Backyard AI', tavern: 'TavernAI',
    pygmalion: 'Pygmalion', chatgpt: 'ChatGPT', claude: 'Claude', deepseek: 'DeepSeek', grok: 'Grok',
    gemini: 'Gemini', perchance: 'Perchance',
};

/** Имя приложения для строк «From …»; '' — не знаем. */
export function importAppName(app: string | undefined | null): string {
    return APP_NAMES[(app || '').trim().toLowerCase()] || '';
}
