(function () {
    'use strict';
    const store = globalThis.iveltFollowedTopics;
    const list = document.getElementById('followedList');
    const search = document.getElementById('searchTopics');
    const status = document.getElementById('followedStatus');
    const enabled = document.getElementById('followedTopicsEnabled');
    let topics = new Map(), openUnread = true, generation = 0;

    function showError() {
        status.textContent = 'מען האט נישט געקענט סעיוון די ליסטע. פרובירט נאכאמאל.';
    }

    function render() {
        const query = search.value.trim().toLocaleLowerCase();
        const visible = [...topics.values()].filter(topic => topic.title.toLocaleLowerCase().includes(query) || topic.id.includes(query))
            .sort((a, b) => b.addedAt - a.addedAt || a.title.localeCompare(b.title));
        list.replaceChildren();
        visible.forEach(topic => {
            const row = document.createElement('li');
            const link = document.createElement('a');
            link.href = store.topicUrl(topic.id, openUnread);
            link.textContent = topic.title;
            link.dir = 'auto';
            link.target = '_blank';
            link.rel = 'noopener';
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.textContent = 'נעם אראפ';
            remove.setAttribute('aria-label', 'נעם אראפ פון מיין ליסטע: ' + topic.title);
            remove.addEventListener('click', async () => {
                remove.disabled = true;
                status.textContent = '';
                try {
                    await store.unfollow(topic.id);
                    await refresh();
                    // Keep keyboard users in the list after removing its focused button.
                    (list.querySelector('button') || search).focus();
                } catch (e) {
                    remove.disabled = false;
                    showError();
                }
            });
            row.append(link, remove);
            list.appendChild(row);
        });
        document.getElementById('topicCount').textContent = query ? visible.length + ' פון ' + topics.size + ' אשכולות' : topics.size + ' אשכולות';
        const empty = document.getElementById('emptyTopics');
        empty.hidden = visible.length > 0;
        empty.textContent = topics.size ? 'קיין אשכולות שטימען נישט מיט דער זוכעניש.' : 'די ליסטע איז נאך ליידיג. לייגט צו אן אשכול מיטן ☆ קנעפל אויף אייוועלט, אדער מיט א לינק דא אויבן.';
    }

    async function refresh() {
        const current = ++generation;
        const items = await chrome.storage.local.get(null);
        if (current !== generation) return;
        topics = store.read(items);
        openUnread = items.titleOpensUnread !== false;
        enabled.checked = items.followedTopicsEnabled !== false;
        render();
    }

    enabled.addEventListener('change', async () => {
        enabled.disabled = true;
        try {
            await chrome.storage.local.set({ followedTopicsEnabled: enabled.checked });
        } catch (e) {
            enabled.checked = !enabled.checked;
            showError();
        } finally {
            enabled.disabled = false;
        }
    });
    search.addEventListener('input', render);
    document.getElementById('addTopic').addEventListener('submit', async event => {
        event.preventDefault();
        const url = document.getElementById('topicUrl');
        const name = document.getElementById('topicName');
        const id = store.topicId(url.value.trim());
        if (!id) {
            status.textContent = 'לייגט אריין א לינק צו אן אייוועלט אשכול מיט א t= נומער.';
            url.focus();
            return;
        }
        const submit = event.currentTarget.querySelector('button');
        submit.disabled = true;
        status.textContent = '';
        try {
            const wasFollowing = topics.has(id);
            await store.follow(id, name.value.trim() || topics.get(id)?.title);
            url.value = name.value = search.value = '';
            await refresh();
            status.textContent = wasFollowing ? 'דער אשכול איז שוין אין אייער ליסטע.' : 'דער אשכול איז צוגעלייגט געווארן.';
            url.focus();
        } catch (e) {
            showError();
        } finally {
            submit.disabled = false;
        }
    });
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && (store.hasChanges(changes) || changes.followedTopicsEnabled || changes.titleOpensUnread))
            refresh().catch(showError);
    });
    refresh().catch(showError);
}());
