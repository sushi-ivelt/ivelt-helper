// Personal following is separate from phpBB's subscriptions and notifications.
(function () {
    'use strict';

    const page = document.getElementById('page-body');
    if (!page) return;
    const LIST_HASH = '#ivh-followed-topics';
    const navigation = document.getElementById('nav-main');
    const store = globalThis.iveltFollowedTopics;
    const rowLoader = globalThis.iveltFollowedTopicRows.create({ onUpdate: renderInlineList });
    const listTitles = [...page.querySelectorAll('.topiclist.topics a.topictitle, .topiclist.cplist a.topictitle')];
    const heading = page.querySelector('h2.topic-title a');
    const titles = [...listTitles, ...(heading ? [heading] : [])];
    const entries = titles.map(title => ({
        id: store.topicId(title.href, location.href),
        title: title.textContent.trim(),
        anchor: title,
        row: listTitles.includes(title) ? title.closest('li.row') : null,
        heading: title === heading
    })).filter(entry => entry.id);
    if (!entries.length && !navigation && location.hash !== LIST_HASH) return;

    let items = {}, topics = new Map(), toolbar, listButton, filter, note, status;
    let navItem, navButton, navStatus;
    let panel, inlineList, inlineSearch, inlineStatus, inlineCount, inlineEmpty, loadStatus, reloadButton;
    let loadedIds;
    let hiddenContent = [], returnHash = '', originalTitle, returnFocus;
    let buttons = [];
    let generation = 0;

    function showError() {
        if (inlineStatus) inlineStatus.textContent = 'מען האט נישט געקענט סעיוון. פרובירט נאכאמאל.';
        else if (status) status.textContent = 'מען האט נישט געקענט סעיוון. פרובירט נאכאמאל.';
        else if (navStatus) navStatus.textContent = 'מען האט נישט געקענט עפענען די ליסטע. פרובירט נאכאמאל.';
    }

    function openList() {
        if (location.hash !== LIST_HASH) {
            returnHash = location.hash;
            history.pushState(null, '', LIST_HASH);
        }
        syncList();
    }

    function closeList() {
        const url = new URL(location.href);
        url.hash = returnHash;
        history.replaceState(null, '', url.href);
        syncList();
    }

    function syncList() {
        if (location.hash !== LIST_HASH) {
            if (!panel) return;
            rowLoader.cancel();
            panel.remove();
            hiddenContent.forEach(element => element.classList.remove('ivh-followed-background'));
            hiddenContent = [];
            panel = inlineList = inlineSearch = inlineStatus = inlineCount = inlineEmpty = loadStatus = reloadButton = null;
            loadedIds = undefined;
            document.title = originalTitle;
            navButton?.removeAttribute('aria-current');
            if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
            return;
        }
        if (!panel) {
            originalTitle = document.title;
            returnFocus = document.activeElement;
            panel = document.createElement('section');
            panel.id = 'ivh-followed-topics';
            panel.dir = 'rtl';
            panel.setAttribute('aria-labelledby', 'ivh-followed-heading');
            // Static markup only; saved topic names are inserted with textContent below.
            panel.innerHTML = `
                <h2 id="ivh-followed-heading" tabindex="-1">מיינע אשכולות</h2>
                <div class="action-bar ivh-followed-actions">
                    <button type="button" class="button ivh-followed-back">צוריק צום בלאט</button>
                    <button type="button" class="button ivh-followed-reload">פריש די ליסטע</button>
                    <label>זוך אין מיין ליסטע <input type="search" class="inputbox" dir="auto"></label>
                    <span class="ivh-followed-count" role="status"></span>
                </div>
                <p class="ivh-followed-status" role="status"></p>
                <p class="ivh-followed-load-status" role="status"></p>
                <p class="ivh-followed-empty" hidden></p>
                <div class="forumbg"><div class="inner">
                    <ul class="topiclist"><li class="header"><dl class="row-item">
                        <dt><div class="list-inner">אשכולות</div></dt>
                        <dd class="posts">תגובות</dd><dd class="views">געזען</dd>
                        <dd class="lastpost"><span>לעצטע תגובה</span></dd>
                    </dl></li></ul>
                    <ul class="topiclist topics ivh-personal-topics"></ul>
                </div></div>`;
            inlineList = panel.querySelector('.ivh-personal-topics');
            inlineSearch = panel.querySelector('input');
            inlineStatus = panel.querySelector('.ivh-followed-status');
            inlineCount = panel.querySelector('.ivh-followed-count');
            inlineEmpty = panel.querySelector('.ivh-followed-empty');
            loadStatus = panel.querySelector('.ivh-followed-load-status');
            reloadButton = panel.querySelector('.ivh-followed-reload');
            reloadButton.addEventListener('click', () => rowLoader.load(true).catch(showError));
            inlineSearch.addEventListener('input', renderInlineList);
            panel.querySelector('.ivh-followed-back').addEventListener('click', closeList);
            page.appendChild(panel);
            document.title = 'מיינע אשכולות | ' + originalTitle;
            panel.querySelector('h2').focus({ preventScroll: true });
        }
        // Keep the original DOM and reply forms intact so returning restores them.
        [...page.children].filter(element => element !== panel).forEach(element => {
            if (!hiddenContent.includes(element)) hiddenContent.push(element);
            element.classList.add('ivh-followed-background');
        });
        navButton?.setAttribute('aria-current', 'page');
        renderInlineList();
        const ids = [...topics.keys()].sort().join(',');
        if (loadedIds !== ids) {
            loadedIds = ids;
            rowLoader.load().catch(showError);
        }
    }

    function renderInlineList() {
        if (!panel) return;
        const query = inlineSearch.value.trim().toLocaleLowerCase();
        const visible = [...topics.values()]
            .filter(topic => (rowLoader.title(topic.id) || topic.title).toLocaleLowerCase().includes(query) || topic.id.includes(query))
            .sort((a, b) => b.addedAt - a.addedAt || a.title.localeCompare(b.title));
        inlineList.replaceChildren();
        visible.forEach((topic, index) => {
            const row = rowLoader.row(topic.id, items.titleOpensUnread !== false) || pendingRow(topic);
            row.classList.toggle('bg1', index % 2 === 0);
            row.classList.toggle('bg2', index % 2 !== 0);
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'ivh-follow-topic';
            remove.textContent = '★';
            remove.setAttribute('aria-pressed', 'true');
            remove.title = 'נעם אראפ פון מיין ליסטע: ' + topic.title;
            remove.setAttribute('aria-label', remove.title);
            remove.addEventListener('click', async () => {
                remove.disabled = true;
                inlineStatus.textContent = '';
                try {
                    await store.unfollow(topic.id);
                    await refresh();
                    inlineSearch?.focus({ preventScroll: true });
                } catch (e) {
                    remove.disabled = false;
                    showError();
                }
            });
            row.querySelector('a.topictitle').after(remove);
            inlineList.appendChild(row);
        });
        inlineCount.textContent = query ? visible.length + ' פון ' + topics.size + ' אשכולות' : topics.size + ' אשכולות';
        inlineEmpty.hidden = visible.length > 0;
        inlineEmpty.textContent = topics.size ? 'קיין אשכולות שטימען נישט מיט דער זוכעניש.' :
            'די ליסטע איז נאך ליידיג. דריקט אויפן ☆ נעבן אן אשכול אים צוצולייגן.';
        panel.querySelector('.forumbg').hidden = !visible.length;
        reloadButton.disabled = rowLoader.state.loading;
        loadStatus.textContent = rowLoader.state.loading ? 'די פרישע אשכולות דעטאלן לאדן זיך…' :
            (rowLoader.state.unavailable ? 'מען האט נישט געקענט פרישן די דעטאלן פון ' + rowLoader.state.unavailable +
                ' אשכולות. דריקט "פריש די ליסטע" צו פרובירן נאכאמאל.' : '');
        if (!rowLoader.state.loading && rowLoader.state.partial)
            loadStatus.textContent += ' די פארום בוקמארקס שטעלן נישט צו פרישע תגובות און געזען צאלן.';
    }

    function pendingRow(topic) {
        const row = document.createElement('li');
        row.className = 'row';
        // Do not invent a read/unread icon, counts or dates before the native row loads.
        row.innerHTML = `<dl class="row-item"><dt><div class="list-inner">
            <a class="topictitle"></a><br><span class="ivh-topic-details-pending"></span>
            </div></dt><dd class="posts">—</dd><dd class="views">—</dd><dd class="lastpost"><span>—</span></dd></dl>`;
        const link = row.querySelector('.topictitle');
        link.textContent = topic.title;
        row.querySelector('.ivh-topic-details-pending').textContent = rowLoader.state.loading ? 'די דעטאלן לאדן זיך…' : 'די פרישע דעטאלן זענען נישט פאראן';
        return rowLoader.withReadingLinks(row, topic.id, items.titleOpensUnread !== false);
    }

    function setupNavigation() {
        navItem = document.createElement('li');
        navItem.id = 'ivh-followed-nav';
        navItem.dataset.skipResponsive = 'true';
        navButton = document.createElement('button');
        navButton.type = 'button';
        navButton.className = 'ivh-followed-open';
        navButton.setAttribute('role', 'menuitem');
        navButton.title = 'עפן די גאנצע פערזענליכע אשכולות ליסטע';
        navButton.addEventListener('click', openList);
        navStatus = document.createElement('span');
        navStatus.setAttribute('role', 'status');
        navItem.append(navButton, navStatus);
        const quickLinks = navigation.querySelector(':scope > #quick-links');
        if (quickLinks) quickLinks.after(navItem);
        else navigation.prepend(navItem);
    }

    function setup() {
        toolbar = document.createElement('div');
        toolbar.className = 'ivh-followed-toolbar';
        toolbar.dir = 'rtl';
        listButton = document.createElement('button');
        listButton.type = 'button';
        listButton.className = 'ivh-followed-open';
        listButton.addEventListener('click', openList);
        toolbar.appendChild(listButton);

        if (entries.some(entry => entry.row)) {
            const label = document.createElement('label');
            filter = document.createElement('input');
            filter.type = 'checkbox';
            label.append(filter, ' ווייז נאר אשכולות פון מיין ליסטע');
            toolbar.appendChild(label);
            note = document.createElement('span');
            note.className = 'ivh-followed-note';
            note.setAttribute('role', 'status');
            toolbar.appendChild(note);
            filter.addEventListener('change', async () => {
                filter.disabled = true;
                try {
                    await chrome.storage.local.set({ followedTopicsOnly: filter.checked });
                    await refresh();
                } catch (e) {
                    render();
                    showError();
                } finally {
                    if (filter) filter.disabled = false;
                }
            });
        }
        status = document.createElement('span');
        status.setAttribute('role', 'status');
        toolbar.appendChild(status);
        const firstList = entries.find(entry => entry.row)?.row.closest('.forumbg');
        if (firstList) firstList.before(toolbar);
        else page.prepend(toolbar);

        buttons = entries.map(entry => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'ivh-follow-topic' + (entry.heading ? ' ivh-follow-topic-heading' : '');
            button.dir = 'rtl';
            entry.anchor.after(button);
            button.addEventListener('click', async event => {
                event.preventDefault();
                event.stopPropagation();
                button.disabled = true;
                status.textContent = '';
                try {
                    if (topics.has(entry.id)) await store.unfollow(entry.id);
                    else await store.follow(entry.id, entry.title);
                    await refresh();
                } catch (e) {
                    showError();
                } finally {
                    button.disabled = false;
                }
            });
            return { entry, button };
        });
    }

    function render() {
        const label = 'מיינע אשכולות (' + topics.size + ')';
        if (listButton) listButton.textContent = label;
        if (navButton) navButton.textContent = '★ ' + label;
        buttons.forEach(({ entry, button }) => {
            const followed = topics.has(entry.id);
            button.textContent = entry.heading ? (followed ? '★ אין מיין ליסטע' : '☆ לייג צו מיין ליסטע') : (followed ? '★' : '☆');
            button.setAttribute('aria-pressed', String(followed));
            button.title = (followed ? 'נעם אראפ פון מיין ליסטע: ' : 'לייג צו מיין ליסטע: ') + entry.title;
            button.setAttribute('aria-label', button.title);
            if (entry.row) entry.row.classList.toggle('ivh-unfollowed-topic', !!items.followedTopicsOnly && !followed);
        });
        if (filter) {
            filter.checked = !!items.followedTopicsOnly;
            const visible = new Set(entries.filter(entry => entry.row && topics.has(entry.id)).map(entry => entry.id)).size;
            note.hidden = !filter.checked;
            note.textContent = (visible ? visible + ' פון אייערע אשכולות אויף דעם בלאט. ' : 'קיין אשכולות פון אייער ליסטע אויף דעם בלאט. ') +
                'דער פילטער איז נאר פאר דעם בלאט; די גאנצע ליסטע איז ביי "מיינע אשכולות".';
        }
        syncList();
    }

    async function refresh() {
        const current = ++generation;
        const saved = await chrome.storage.local.get(null);
        if (current !== generation) return;
        items = saved;
        topics = store.read(items);
        rowLoader.observe(topics, items);
        if (items.followedTopicsEnabled === false) {
            toolbar?.remove();
            navItem?.remove();
            buttons.forEach(({ entry, button }) => {
                button.remove();
                entry.row?.classList.remove('ivh-unfollowed-topic');
            });
            toolbar = listButton = filter = status = null;
            navItem = navButton = navStatus = null;
            buttons = [];
            syncList();
            return;
        }
        if (navigation && !navItem) setupNavigation();
        if (entries.length && !toolbar) setup();
        render();
    }

    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && (store.hasChanges(changes) || changes.followedTopicsEnabled || changes.followedTopicsOnly || changes.titleOpensUnread))
            refresh().catch(showError);
    });
    window.addEventListener('hashchange', syncList);
    window.addEventListener('popstate', syncList);
    refresh().catch(showError);
}());
