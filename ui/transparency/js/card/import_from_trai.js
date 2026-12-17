// One import path, shared by the card page. No independent click handler.
const OFFICIAL_HOST = 'trai.mever.gr';
const OFFICIAL_PATH = '/transparency/model_card.html';

function positiveId(raw) {
    const value = typeof raw === 'number' ? String(raw) : String(raw ?? '');
    const number = Number(value);
    return /^\d+$/.test(value) && Number.isSafeInteger(number) && number > 0
        ? number : null;
}

// Returns null for a non-card source, or {sourceId, valid, error} for a card URL.
export function detectTrAICard(raw, destinationId, pageUrl = window.location.href) {
    const text = String(raw ?? '').trim();
    if (!text) return null;
    const page = new URL(pageUrl);
    const candidate = /^(?:trai\.mever\.gr)(?=[:/?#]|$)/i.test(text) ? 'https://' + text : text;
    let url;
    try { url = new URL(candidate, page); } catch { return null; }
    const localPaths = new Set([
        new URL('model_card.html', page).pathname,
        new URL('card.html', page).pathname
    ]);
    const official = url.hostname === OFFICIAL_HOST;
    const local = url.origin === page.origin && localPaths.has(url.pathname);
    if (!official && !local) return null;
    const invalid = error => ({sourceId: null, valid: false, error});
    if (!/^https?:$/.test(url.protocol) || url.username || url.password ||
        (official && url.port && url.port !== '443' && url.port !== '80')) {
        return invalid('Invalid TrAI card URL.');
    }
    if (!local && url.pathname !== OFFICIAL_PATH) {
        return invalid('The URL must point to /transparency/model_card.html.');
    }
    // A numeric ID on another server cannot safely identify a local database card.
    if (url.origin !== page.origin && !(official && page.hostname === OFFICIAL_HOST)) {
        return invalid('This model card belongs to a different TrAI server.');
    }
    const ids = url.searchParams.getAll('id');
    const sourceId = ids.length === 1 ? positiveId(ids[0]) : null;
    if (sourceId === null) return invalid('The model card ID must be a positive integer.');
    if (positiveId(destinationId) === null) return invalid('The destination model card ID is invalid.');
    if (sourceId === positiveId(destinationId)) return invalid('Choose a different model card.');
    return {sourceId, valid: true, error: ''};
}

export async function importFromTraiCard(raw, destinationId, authToken, pageUrl = window.location.href) {
    const source = detectTrAICard(raw, destinationId, pageUrl);
    if (!source?.valid) throw new Error(source?.error || 'Provide a valid TrAI model card URL.');
    if (!authToken) throw new Error('Sign in before importing a model card.');
    return $.ajax({
        url: '/transparency/importFromTraiCard/' + source.sourceId + '/' + positiveId(destinationId),
        method: 'POST',
        dataType: 'json',
        headers: {Authorization: 'Bearer ' + authToken}
    });
}
