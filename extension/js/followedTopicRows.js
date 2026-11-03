// Read native phpBB topic-list rows without visiting (and marking read) a topic.
// Cached rows are local only; the forum remains the authority for unread state.
(function () {
    'use strict';
    const CACHE_PREFIX = 'followedTopicRow:';
    const store = globalThis.iveltFollowedTopics;
    const TAGS = new Set(['LI', 'DL', 'DT', 'DD', 'DIV', 'SPAN', 'A', 'I', 'BR', 'TIME', 'UL', 'STRONG', 'EM', 'B', 'DFN', 'IMG', 'SMALL']);

    function listUrl(value, base) {
        try {
            const url = new URL(value, base);
            const origin = new URL(base).origin;
            if (!/^https?:$/.test(url.protocol) || url.origin !== origin) return null;
            const clean = new URL(url.pathname, url.origin);
            let keys;
            if (url.pathname === '/forum/viewforum.php' && /^[1-9]\d*$/.test(url.searchParams.get('f')))
                keys = ['f', 'start', 'st', 'sk', 'sd'];
            else if (url.pathname === '/forum/search.php' && url.searchParams.get('search_id') === 'active_topics')
                keys = ['search_id', 'start', 'st', 'fid[]'];
            else if (url.pathname === '/forum/ucp.php' && url.searchParams.get('i') === 'ucp_main' &&
                url.searchParams.get('mode') === 'bookmarks')
                keys = ['i', 'mode', 'start'];
            else return null;
            keys.forEach(key => url.searchParams.getAll(key).forEach(value => clean.searchParams.append(key, value)));
            return clean.href;
        } catch (e) { return null; }
    }

    function nextPage(doc, url) {
        for (const link of doc.querySelectorAll('.pagination .next a[href], .pagination a[rel="next"]')) {
            if (link.closest('li.row')) continue;
            const next = listUrl(link.getAttribute('href'), url);
            if (!next) continue;
            const current = new URL(url), candidate = new URL(next);
            const start = Number(candidate.searchParams.get('start'));
            if (!Number.isSafeInteger(start) || start <= Number(current.searchParams.get('start') || 0)) continue;
            current.searchParams.delete('start');
            candidate.searchParams.delete('start');
            current.searchParams.sort();
            candidate.searchParams.sort();
            if (current.href === candidate.href) return next;
        }
        return null;
    }

    function safeRow(source, base) {
        const title = source.querySelector('a.topictitle');
        const id = title && store.topicId(title.getAttribute('href'), base);
        const dl = source.querySelector(':scope > dl.row-item');
        const bookmark = !!source.closest('.topiclist.cplist') && !!dl?.querySelector('dd.mark');
        if (!id || !dl || (!bookmark && (!dl.querySelector('dd.posts') || !dl.querySelector('dd.views'))) ||
            !dl.querySelector('dd.lastpost')) return null;
        const row = document.createElement('li');
        row.className = 'row';
        ['bg1', 'bg2', 'sticky', 'announce', 'ivh-bookmark-row'].forEach(name => row.classList.toggle(name, source.classList.contains(name)));
        // Copy only the topic's definition list, never neighbouring ads or scripts.
        row.appendChild(dl.cloneNode(true));
        if (bookmark) {
            row.classList.add('ivh-bookmark-row');
            row.querySelector('dd.mark').remove();
            for (const name of ['posts', 'views']) {
                if (row.querySelector('dd.' + name)) continue;
                const column = document.createElement('dd');
                column.className = name;
                column.textContent = '—';
                row.querySelector('dd.lastpost').before(column);
            }
        }
        row.querySelectorAll('.ivh-follow-topic').forEach(button => button.remove());
        [...row.querySelectorAll('*')].forEach(element => {
            if (!TAGS.has(element.tagName)) { element.remove(); return; }
            [...element.attributes].forEach(attribute => {
                if (!['class', 'title', 'aria-hidden', 'aria-label', 'datetime', 'dir', 'href', 'src', 'alt', 'style'].includes(attribute.name))
                    element.removeAttribute(attribute.name);
            });
            if (element.hasAttribute('style')) {
                const color = element.style.color;
                const hidden = element.style.display === 'none';
                element.removeAttribute('style');
                if (color) element.style.color = color;
                if (hidden) element.style.display = 'none';
            }
            ['href', 'src'].forEach(attribute => {
                if (!element.hasAttribute(attribute)) return;
                try {
                    const url = new URL(element.getAttribute(attribute), base);
                    if (!/^https?:$/.test(url.protocol) || url.origin !== new URL(base).origin ||
                        (attribute === 'href' && !['/forum/viewtopic.php', '/forum/viewforum.php', '/forum/memberlist.php'].includes(url.pathname)) ||
                        (attribute === 'src' && !/^\/forum\/(?:images|styles)\//.test(url.pathname)) ||
                        (url.searchParams.has('mode') && url.searchParams.get('mode') !== 'viewprofile') ||
                        ['mark', 'watch', 'unwatch', 'bookmark', 'hash'].some(key => url.searchParams.has(key))) {
                        element.removeAttribute(attribute);
                    } else {
                        url.searchParams.delete('sid');
                        element.setAttribute(attribute, url.href);
                    }
                } catch (e) { element.removeAttribute(attribute); }
            });
        });
        const cleanTitle = row.querySelector('a.topictitle');
        // The separate titleOpensUnread script may already have changed live titles.
        cleanTitle.href = new URL('/forum/viewtopic.php?t=' + id, base).href;
        row.querySelectorAll('a.unread').forEach(link => {
            link.title = link.getAttribute('aria-label') || 'גיי צו דער ערשטער אומגעליינטער תגובה';
            link.setAttribute('aria-label', link.title);
        });
        if (row.outerHTML.length > 50000) return null;
        return { id, row, title: cleanTitle.textContent.trim() };
    }

    // Some forum configurations reject fetch requests while accepting normal
    // document navigation. Read the server-rendered list in a same-origin frame;
    // scripts stay disabled and no topic is opened (or marked read).
    function navigateList(url, signal) {
        return new Promise((resolve, reject) => {
            if (signal.aborted) { reject(new Error('Cancelled')); return; }
            const frame = document.createElement('iframe');
            frame.hidden = true;
            frame.setAttribute('aria-hidden', 'true');
            frame.setAttribute('sandbox', 'allow-same-origin');
            const cleanup = () => {
                clearTimeout(timeout);
                signal.removeEventListener('abort', abort);
                frame.remove();
            };
            const fail = () => { cleanup(); reject(new Error('List navigation unavailable')); };
            const abort = () => { cleanup(); reject(new Error('Cancelled')); };
            const timeout = setTimeout(fail, 15000);
            signal.addEventListener('abort', abort, { once: true });
            frame.addEventListener('error', fail, { once: true });
            frame.addEventListener('load', () => {
                try {
                    const doc = frame.contentDocument;
                    if (!doc?.getElementById('page-body')) { fail(); return; }
                    const copy = new DOMParser().parseFromString(doc.documentElement.outerHTML, 'text/html');
                    cleanup();
                    resolve(copy);
                } catch (e) { fail(); }
            }, { once: true });
            frame.src = url;
            document.body.appendChild(frame);
        });
    }

    function create({ onUpdate }) {
        const base = /^https?:$/.test(location.protocol) ? location.href : 'https://www.ivelt.com/forum/';
        const records = new Map(), live = new Map();
        const currentList = listUrl(location.href, base);
        document.querySelectorAll('#page-body .topiclist.topics > li.row, #page-body .topiclist.cplist > li.row').forEach(row => {
            const parsed = safeRow(row, base);
            if (parsed) live.set(parsed.id, { ...parsed, source: currentList, updatedAt: Date.now() });
        });
        const breadcrumbs = [...document.querySelectorAll('#nav-breadcrumbs a[href*="viewforum.php"]')];
        const topicForum = listUrl(breadcrumbs.at(-1)?.href, base);
        const currentTopic = store.topicId(document.querySelector('h2.topic-title a')?.href, base);
        let followed = new Map(), controller, run = 0, useNavigation = false;
        let confirmed = new Set(live.keys());
        const state = { loading: false, unavailable: 0, partial: 0 };

        function save(record) {
            chrome.storage.local.set({ [CACHE_PREFIX + record.id]: {
                html: record.row?.outerHTML || '', source: record.source, updatedAt: record.updatedAt || 0
            } }).catch(() => {}); // A cache failure must not prevent following or reading.
        }

        function observe(topics, items) {
            followed = topics;
            topics.forEach((topic, id) => {
                if (records.has(id)) return;
                if (live.has(id)) {
                    records.set(id, live.get(id));
                    save(live.get(id));
                    return;
                }
                const cached = items[CACHE_PREFIX + id];
                // A topic page's breadcrumb describes only that topic, not every
                // other saved topic. Never assign its forum to unrelated topics.
                const source = listUrl(cached?.source, base) || (id === currentTopic ? topicForum : null);
                let parsed;
                if (cached?.html) {
                    const doc = new DOMParser().parseFromString(cached.html, 'text/html');
                    const row = doc.querySelector('li.row');
                    parsed = row && safeRow(row, base);
                }
                if (parsed?.id === id) records.set(id, { ...parsed, source, updatedAt: cached.updatedAt });
                else if (source) {
                    records.set(id, { id, source });
                    save(records.get(id));
                }
            });
            records.forEach((record, id) => {
                if (!topics.has(id)) {
                    records.delete(id);
                    chrome.storage.local.remove(CACHE_PREFIX + id).catch(() => {});
                }
            });
        }

        function cancel() {
            run++;
            controller?.abort();
            state.loading = false;
        }

        async function load(force = false) {
            cancel();
            const activeRun = run;
            controller = new AbortController();
            const activeController = controller;
            const signal = activeController.signal;
            const wanted = new Set(followed.keys());
            const fresh = new Set(force ? [] : [...live.keys()].filter(id => wanted.has(id)));
            confirmed = fresh;
            state.loading = wanted.size > fresh.size;
            state.unavailable = 0;
            state.partial = 0;
            onUpdate();
            const sources = new Set([...wanted].map(id => records.get(id)?.source).filter(Boolean));
            if (currentList) sources.add(currentList);
            sources.add(new URL('/forum/search.php?search_id=active_topics&st=0', base).href);
            sources.add(new URL('/forum/ucp.php?i=ucp_main&mode=bookmarks', base).href);
            const visited = new Set();

            async function read(url) {
                const timeout = setTimeout(() => activeController.abort(), 30000);
                try {
                    let doc;
                    if (!useNavigation) {
                        try {
                            const response = await fetch(url, { credentials: 'same-origin', signal });
                            if (!response.ok) throw new Error('List unavailable');
                            doc = new DOMParser().parseFromString(await response.text(), 'text/html');
                            if (!doc.getElementById('page-body')) throw new Error('Not a forum list');
                        } catch (e) {
                            if (signal.aborted) throw e;
                            useNavigation = true;
                        }
                    }
                    if (!doc) doc = await navigateList(url, signal);
                    if (signal.aborted || activeRun !== run) return;
                    if (!doc.getElementById('page-body')) throw new Error('Not a forum list');
                    let found = 0;
                    doc.querySelectorAll('.topiclist.topics > li.row, .topiclist.cplist > li.row').forEach(row => {
                        const parsed = safeRow(row, url);
                        if (!parsed || !wanted.has(parsed.id) || !followed.has(parsed.id)) return;
                        // Bookmark rows have current unread/last-post data but
                        // phpBB omits reply/view counts. Keep any previously
                        // observed counts, without claiming they were refreshed.
                        if (parsed.row.classList.contains('ivh-bookmark-row')) {
                            if (fresh.has(parsed.id)) return;
                            const previous = records.get(parsed.id)?.row;
                            for (const name of ['posts', 'views']) {
                                const count = previous?.querySelector('dd.' + name);
                                if (!count) continue;
                                const column = count.cloneNode(true);
                                column.title = 'די צאל איז פון א פריערדיגן פארום בלאט';
                                parsed.row.querySelector('dd.' + name).replaceWith(column);
                            }
                        }
                        const record = { ...parsed, source: listUrl(url, base) || records.get(parsed.id)?.source, updatedAt: Date.now() };
                        records.set(parsed.id, record);
                        fresh.add(parsed.id);
                        save(record);
                        found++;
                    });
                    onUpdate();
                    return { doc, found };
                } finally { clearTimeout(timeout); }
            }

            async function readPages(url, limit) {
                let result;
                for (let page = 0; url && page < limit && !signal.aborted; page++) {
                    if (visited.has(url)) break;
                    visited.add(url);
                    result = await read(url);
                    if (fresh.size === wanted.size) break;
                    url = result && nextPage(result.doc, url);
                }
                return result;
            }

            try {
                // Prefer full forum rows before falling back to bookmark rows.
                const orderedSources = [...sources].sort((a, b) =>
                    Number(new URL(a).pathname.endsWith('/ucp.php')) - Number(new URL(b).pathname.endsWith('/ucp.php')));
                for (const url of orderedSources) {
                    if (fresh.size === wanted.size || signal.aborted) break;
                    try { await readPages(url, 2); } catch (e) { if (signal.aborted) break; }
                }
            } finally {
                if (activeRun === run) {
                    state.loading = false;
                    state.unavailable = [...wanted].filter(id => !fresh.has(id)).length;
                    state.partial = [...wanted].filter(id => records.get(id)?.row?.classList.contains('ivh-bookmark-row')).length;
                    onUpdate();
                }
            }
        }

        function row(id, openUnread) {
            const record = records.get(id);
            if (!record?.row) return null;
            const clone = record.row.cloneNode(true);
            if (!confirmed.has(id)) {
                // A cached folder icon is not authoritative for the user's
                // current reading position, especially after using another tab
                // or device. Show an unknown state until a native row refreshes.
                clone.querySelectorAll('a.unread, a.row-item-link').forEach(link => link.remove());
                clone.querySelector('dl.row-item').classList.add('ivh-topic-state-unknown');
                clone.querySelector('dt').title = 'דער אומגעליינט סטאטוס איז נאך נישט געפרישט';
            }
            return withReadingLinks(clone, id, openUnread);
        }

        function withReadingLinks(row, id, openUnread) {
            const firstPage = new URL('/forum/viewtopic.php?t=' + id, base);
            const unread = new URL(firstPage);
            unread.searchParams.set('view', 'unread');
            unread.hash = 'unread';
            const title = row.querySelector('a.topictitle');
            // Resolve the reading position on the forum at click time. Never
            // use a cached post ID, page number or cached read/unread flag.
            title.href = openUnread ? unread.href : firstPage.href;
            row.querySelectorAll('a.unread, a.row-item-link').forEach(link => { link.href = unread.href; });
            if (!row.querySelector('a.unread')) {
                const action = document.createElement('a');
                action.className = 'ivh-followed-unread';
                action.href = unread.href;
                action.title = 'גיי צו דער ערשטער אומגעליינטער תגובה, אדער צום סוף אויב אלעס איז געליינט';
                action.setAttribute('aria-label', action.title);
                // A neutral navigation icon is an action, not an unread badge.
                action.innerHTML = '<i class="icon fa-sign-in fa-fw icon-lightgray" aria-hidden="true"></i>';
                title.before(action, ' ');
            }
            return row;
        }

        return { observe, load, cancel, row, withReadingLinks, state, title: id => records.get(id)?.title };
    }

    globalThis.iveltFollowedTopicRows = { create, safeRow, listUrl, nextPage };
}());
