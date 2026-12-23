// Mirrored from Amavie (amavie.ai) — the reader behind amavie.ai/character-ai-export.
// Edit it in Amavie's codebase; this copy is regenerated on every sync.
/**
 * Пароль, которым архив уже открылся, — пока жива вкладка. Ключ — сам файл: просмотрщик открыл его и передал окну
 * переноса, окно сняли и поставили заново — второй раз пароль не спрашивают. На диск он попадает только вместе с копией
 * файла гостя, что ушёл на регистрацию (`handoff.ts::stashImportHandoff`), и стирается с нею; в сеть не идёт никогда.
 *
 * Отдельным модулем без импортов: передачу файла (`handoff.ts`) страница грузит сразу, а разбор архива — по выбору файла.
 */
const opened = new WeakMap<Blob, string>();

export function rememberZipPassword(file: Blob, password: string): void {
    opened.set(file, password);
}

export function zipPasswordOf(file: Blob): string | undefined {
    return opened.get(file);
}
