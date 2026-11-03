// Shared by the forum content script and the saved-topics page. One local key per
// topic keeps changes to different topics in different tabs from overwriting each other.
// This personal list stays on this browser, outside the small settings-sync quota.
(function () {
    'use strict';

    const PREFIX = 'followedTopic:';
    const HOSTS = /(^|\.)(ivelt\.com|yiddishworld\.com|198\.153\.76\.147)$/;

    function validId(id) {
        return /^[1-9]\d*$/.test(String(id)) && Number.isSafeInteger(Number(id));
    }

    function topicId(url, base) {
        try {
            const parsed = new URL(url, base);
            const id = parsed.searchParams.get('t');
            if (!['https:', 'http:'].includes(parsed.protocol) || !HOSTS.test(parsed.hostname) ||
                parsed.pathname !== '/forum/viewtopic.php' || !validId(id)) return null;
            return id;
        } catch (e) {
            return null;
        }
    }

    function topicUrl(id, unread = true) {
        if (!validId(id)) throw new Error('Invalid topic ID');
        return 'https://www.ivelt.com/forum/viewtopic.php?t=' + id + (unread ? '&view=unread' : '');
    }

    function read(items) {
        const topics = new Map();
        Object.entries(items).forEach(([key, value]) => {
            if (!key.startsWith(PREFIX)) return;
            const id = key.slice(PREFIX.length);
            if (!validId(id) || !value || typeof value.title !== 'string') return;
            topics.set(id, {
                id,
                title: value.title.trim().slice(0, 500) || 'אשכול #' + id,
                addedAt: Number.isFinite(value.addedAt) ? value.addedAt : 0
            });
        });
        return topics;
    }

    async function follow(id, title) {
        if (!validId(id)) throw new Error('Invalid topic ID');
        const key = PREFIX + id;
        const existing = await chrome.storage.local.get(key);
        await chrome.storage.local.set({
            [key]: {
                title: String(title || '').trim().slice(0, 500) || 'אשכול #' + id,
                addedAt: existing[key]?.addedAt || Date.now()
            }
        });
    }

    async function unfollow(id) {
        if (!validId(id)) throw new Error('Invalid topic ID');
        await chrome.storage.local.remove(PREFIX + id);
    }

    function hasChanges(changes) {
        return Object.keys(changes).some(key => key.startsWith(PREFIX));
    }

    globalThis.iveltFollowedTopics = { topicId, topicUrl, read, follow, unfollow, hasChanges };
}());
