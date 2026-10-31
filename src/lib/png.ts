// Mirrored from Amavie (amavie.ai) — the reader behind amavie.ai/character-ai-export.
// Edit it in Amavie's codebase; this copy is regenerated on every sync.
import { unzlibSync } from 'fflate';

/**
 * Карточка персонажа внутри PNG (Character Card V2 — текстовый блок `chara`,
 * V3 — `ccv3`; так выгружают SillyTavern, Chub, JanitorAI, RisuAI и CAI Tools):
 * base64 JSON в tEXt (бывает в zTXt / iTXt). Сама картинка — облик персонажа:
 * она уходит первым референсом, а блок с карточкой — только текстом запроса.
 */

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

export function isPng(bytes: Uint8Array): boolean {
    return bytes.length > 8 && SIGNATURE.every((b, i) => bytes[i] === b);
}

const latin1 = new TextDecoder('latin1');
const utf8 = new TextDecoder('utf-8');

function zeroAt(b: Uint8Array, from: number): number {
    for (let i = from; i < b.length; i++) if (b[i] === 0) return i;
    return -1;
}

/** Текстовые блоки PNG по ключевому слову (последний одноимённый выигрывает). */
export function pngTextChunks(bytes: Uint8Array): Record<string, string> {
    const out: Record<string, string> = {};
    if (!isPng(bytes)) return out;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let pos = 8;
    while (pos + 12 <= bytes.length) {
        const len = view.getUint32(pos);
        const type = latin1.decode(bytes.subarray(pos + 4, pos + 8));
        const start = pos + 8;
        const end = start + len;
        if (end > bytes.length) break;
        const data = bytes.subarray(start, end);
        try {
            if (type === 'tEXt') {
                const z = zeroAt(data, 0);
                if (z > 0) out[latin1.decode(data.subarray(0, z))] = latin1.decode(data.subarray(z + 1));
            } else if (type === 'zTXt') {
                const z = zeroAt(data, 0);
                if (z > 0) out[latin1.decode(data.subarray(0, z))] = latin1.decode(unzlibSync(data.subarray(z + 2)));
            } else if (type === 'iTXt') {
                const z = zeroAt(data, 0);
                if (z > 0) {
                    const compressed = data[z + 1] === 1;
                    const langEnd = zeroAt(data, z + 3);
                    const transEnd = langEnd < 0 ? -1 : zeroAt(data, langEnd + 1);
                    if (transEnd > 0) {
                        const raw = data.subarray(transEnd + 1);
                        out[latin1.decode(data.subarray(0, z))] = utf8.decode(compressed ? unzlibSync(raw) : raw);
                    }
                }
            } else if (type === 'IEND') {
                break;
            }
        } catch {
            // Битый блок — не карточка; остальные читаем дальше.
        }
        pos = end + 4;
    }
    return out;
}

/** base64 (или сырой JSON) блока карточки → текст JSON; '' — не JSON. */
export function decodeCardText(value: string): string {
    const v = value.trim();
    if (v.startsWith('{')) return v;
    try {
        const bin = atob(v.replace(/\s+/g, ''));
        const b = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
        const text = utf8.decode(b).trim();
        return text.startsWith('{') ? text : '';
    } catch {
        return '';
    }
}

/** JSON карточки из PNG (V3 главнее V2); '' — в картинке карточки нет. */
export function cardJsonFromPng(bytes: Uint8Array): string {
    const chunks = pngTextChunks(bytes);
    for (const key of ['ccv3', 'chara']) {
        const found = Object.entries(chunks).find(([k]) => k.toLowerCase() === key);
        if (found) {
            const json = decodeCardText(found[1]);
            if (json) return json;
        }
    }
    return '';
}
