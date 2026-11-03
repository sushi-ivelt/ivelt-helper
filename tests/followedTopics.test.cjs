// Run with: node --test tests/followedTopics.test.cjs
// Browser checks use a temporary headless Chrome profile (CHROME_PATH can override its location).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { spawn } = require('node:child_process');
const { once } = require('node:events');

const root = path.resolve(__dirname, '..');
const source = file => fs.readFileSync(path.join(root, 'extension', file), 'utf8');
const mockStorage = `
    globalThis.__data = {};
    globalThis.__failWrite = false;
    globalThis.__listeners = [];
    globalThis.__messages = [];
    globalThis.__fetches = [];
    globalThis.__frames = [];
    // Offline fixtures must settle document-navigation failures without making
    // real requests. Individual tests supply native documents for the fallback.
    if (typeof document !== 'undefined') {
        const createElement = document.createElement.bind(document);
        document.createElement = (tag, ...args) => {
            const element = createElement(tag, ...args);
            if (tag === 'iframe') {
                let url;
                Object.defineProperty(element, 'src', { set(value) { url = value; __frames.push(value); }, get() { return url; } });
                Object.defineProperty(element, 'contentDocument', { get() {
                    const html = globalThis.__frameResponse?.(url);
                    return html ? new DOMParser().parseFromString(html, 'text/html') : null;
                } });
            }
            return element;
        };
    }
    globalThis.fetch = async url => { __fetches.push(String(url)); throw new Error('Offline fixture'); };
    globalThis.chrome = {
        runtime: {
            getURL: file => 'chrome-extension://test/' + file,
            async sendMessage(message) { __messages.push(message); return { ok: true }; }
        },
        storage: {
            local: {
                async get(keys) {
                    return structuredClone(keys === null ? __data : Object.fromEntries(
                        (Array.isArray(keys) ? keys : [keys]).filter(key => key in __data).map(key => [key, __data[key]])
                    ));
                },
                async set(values) {
                    if (__failWrite) { __failWrite = false; throw new Error('Storage unavailable'); }
                    const changes = {};
                    for (const [key, value] of Object.entries(values)) {
                        if (JSON.stringify(value) === JSON.stringify(__data[key])) continue;
                        changes[key] = { oldValue: __data[key], newValue: value };
                        __data[key] = structuredClone(value);
                    }
                    if (Object.keys(changes).length) __listeners.forEach(listener => listener(changes, 'local'));
                },
                async remove(key) {
                    if (__failWrite) { __failWrite = false; throw new Error('Storage unavailable'); }
                    const oldValue = __data[key];
                    delete __data[key];
                    __listeners.forEach(listener => listener({ [key]: { oldValue } }, 'local'));
                }
            },
            onChanged: { addListener: listener => __listeners.push(listener) }
        }
    };
`;

function storeContext() {
    const context = vm.createContext({ URL, structuredClone });
    vm.runInContext(mockStorage + source('js/followedTopicsStore.js'), context);
    return context;
}

test('topic URLs accept supported forum aliases and reject unsafe or ambiguous URLs', () => {
    const store = storeContext().iveltFollowedTopics;
    for (const host of ['www.ivelt.com', 'ivelt.com', 'www.yiddishworld.com', '198.153.76.147']) {
        assert.equal(store.topicId(`https://${host}/forum/viewtopic.php?f=1&t=48&start=20#p12`), '48');
    }
    assert.equal(store.topicId('./viewtopic.php?t=48', 'https://www.ivelt.com/forum/'), '48');
    for (const url of [
        'https://ivelt.com.evil.example/forum/viewtopic.php?t=48',
        'https://evilivelt.com/forum/viewtopic.php?t=48',
        'javascript:alert(1)', 'https://www.ivelt.com/forum/viewtopic.php?p=48',
        'https://www.ivelt.com/forum/viewtopic.php?t=0',
        'https://www.ivelt.com/forum/viewtopic.php?t=0048',
        'https://www.ivelt.com/forum/viewtopic.php?t=9007199254740992',
        'https://www.ivelt.com/forum/posting.php?t=48'
    ]) assert.equal(store.topicId(url), null, url);
    assert.equal(store.topicUrl('48'), 'https://www.ivelt.com/forum/viewtopic.php?t=48&view=unread');
    assert.equal(store.topicUrl('48', false), 'https://www.ivelt.com/forum/viewtopic.php?t=48');
    assert.throws(() => store.topicUrl('48&watch=topic'));
});

test('following persists, deduplicates, preserves other topics and rejects corrupt entries', async () => {
    const context = storeContext();
    const store = context.iveltFollowedTopics;
    await Promise.all([store.follow('48', 'First topic'), store.follow('49', 'Second topic')]);
    const addedAt = context.__data['followedTopic:48'].addedAt;
    await store.follow('48', 'Updated name');
    assert.equal(store.read(context.__data).size, 2);
    assert.equal(context.__data['followedTopic:48'].addedAt, addedAt);
    assert.equal(store.read(context.__data).get('48').title, 'Updated name');
    const restored = storeContext();
    restored.__data = structuredClone(context.__data);
    assert.equal(restored.iveltFollowedTopics.read(restored.__data).size, 2);
    await store.unfollow('48');
    assert.equal(store.read(context.__data).size, 1);
    assert.equal(store.read({ 'followedTopic:bad': { title: 'bad' }, 'followedTopic:3': null }).size, 0);
    context.__failWrite = true;
    await assert.rejects(store.follow('50', 'Failed save'));
    assert.equal(store.read(context.__data).size, 1);
});

test('manifest resources, settings and popup point to packaged files', () => {
    const manifest = JSON.parse(source('manifest.json'));
    for (const content of manifest.content_scripts) {
        for (const file of [...(content.js || []), ...(content.css || [])])
            assert.ok(fs.existsSync(path.join(root, 'extension', file)), file);
    }
    assert.ok(manifest.content_scripts.some(content => content.js?.includes('js/followedTopics.js')));
    assert.match(source('settings.html'), /id='followedTopicsEnabled'/);
    assert.match(source('popup.html'), /id="open_followed_topics"/);
    for (const [, file] of source('followed.html').matchAll(/(?:src|href)="((?:js|css)\/[^\"]+)"/g))
        assert.ok(fs.existsSync(path.join(root, 'extension', file)), file);
});

const chromePath = [process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome', '/usr/bin/chromium'
].find(file => file && fs.existsSync(file));

async function browser(t) {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ivelt-followed-test-'));
    const child = spawn(chromePath, ['--headless=new', '--no-first-run', '--no-default-browser-check',
        '--disable-background-networking', '--disable-component-update', '--disable-sync',
        '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'], { windowsHide: true });
    let socket;
    t.after(async () => {
        // Close Chrome gracefully so its subprocesses release profile files on
        // Windows before the temporary directory is removed.
        if (socket?.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ id: ++nextId, method: 'Browser.close' }));
            if (child.exitCode === null)
                await Promise.race([once(child, 'exit'), new Promise(resolve => setTimeout(resolve, 3000))]);
        }
        socket?.close();
        if (child.exitCode === null) child.kill();
        if (child.exitCode === null) await Promise.race([once(child, 'exit'), new Promise(resolve => setTimeout(resolve, 3000))]);
        // The path is created above under the OS temp directory; never remove a caller-supplied directory.
        if (path.dirname(profile) === path.resolve(os.tmpdir()) && path.basename(profile).startsWith('ivelt-followed-test-'))
            await fs.promises.rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });
    const endpoint = await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Chrome startup timed out')), 15000);
        let output = '';
        child.stderr.on('data', data => {
            output += data;
            const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/);
            if (match) { clearTimeout(timeout); resolve(match[1]); }
        });
        child.once('error', error => { clearTimeout(timeout); reject(error); });
        child.once('exit', code => { clearTimeout(timeout); reject(new Error('Chrome exited: ' + code + '\n' + output)); });
    });
    socket = new WebSocket(endpoint);
    await once(socket, 'open');
    let nextId = 0;
    const pending = new Map();
    socket.addEventListener('message', event => {
        const result = JSON.parse(event.data);
        if (!result.id) return;
        const callback = pending.get(result.id);
        pending.delete(result.id);
        if (!callback) return; // The final Browser.close command has no waiter.
        if (result.error) callback.reject(new Error(result.error.message));
        else callback.resolve(result.result);
    });
    function send(method, params = {}, sessionId) {
        return new Promise((resolve, reject) => {
            const id = ++nextId;
            pending.set(id, { resolve, reject });
            socket.send(JSON.stringify({ id, method, params, sessionId }));
        });
    }
    async function page(html, scripts, data = {}, hash = '', setup = '') {
        const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
        const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
        async function evaluate(expression) {
            const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
            if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
            return result.result.value;
        }
        await evaluate(`document.body.innerHTML = ${JSON.stringify(html)}; ${mockStorage}
            globalThis.__data = ${JSON.stringify(data)};`);
        if (hash) await evaluate(`history.replaceState(null, '', ${JSON.stringify(hash)});`);
        if (setup) await evaluate(setup);
        const styles = scripts.includes('js/followedTopics.js') ? ['css/followedTopics.css'] : ['css/style.css', 'css/followedPage.css'];
        await evaluate(`const style = document.createElement('style'); style.textContent = ${JSON.stringify(styles.map(source).join('\n'))}; document.head.appendChild(style);`);
        for (const script of scripts) {
            if (script === 'js/followedTopics.js') await evaluate(source('js/followedTopicRows.js'));
            await evaluate(source(script));
        }
        await evaluate('new Promise(resolve => setTimeout(resolve, 30))');
        return async expression => {
            const result = await evaluate(expression);
            await evaluate('new Promise(resolve => setTimeout(resolve, 30))');
            return result;
        };
    }
    return page;
}

test('browser: follow controls, filtering, storage events, failures and disabling', { skip: !chromePath, timeout: 30000 }, async t => {
    const page = await browser(t);
    const evaluate = await page(`<main id="page-body"><div class="forumbg"><ul class="topiclist topics">
        <li class="row" id="one"><dl><dt><a class="topictitle" href="https://www.ivelt.com/forum/viewtopic.php?t=48">First topic</a></dt></dl></li>
        <li class="row" id="two"><dl><dt><a class="topictitle" href="https://www.yiddishworld.com/forum/viewtopic.php?t=49">Second topic</a></dt></dl></li>
        </ul></div><a id="pagination" href="#next">Next page</a></main>`, ['js/followedTopicsStore.js', 'js/followedTopics.js']);
    assert.equal(await evaluate('document.querySelectorAll(".ivh-follow-topic").length'), 2);
    await evaluate('document.querySelector(".ivh-followed-open").click()');
    assert.equal(await evaluate('document.querySelectorAll("#ivh-followed-topics").length'), 1);
    assert.equal(await evaluate('__messages.length'), 0);
    await evaluate('document.querySelector(".ivh-followed-back").click()');
    await evaluate('document.querySelector("#one button").click()');
    assert.equal(await evaluate('document.querySelector("#one button").getAttribute("aria-pressed")'), 'true');
    assert.equal(await evaluate('__data["followedTopic:48"].title'), 'First topic');
    await evaluate('const filter = document.querySelector(".ivh-followed-toolbar input"); filter.click()');
    assert.equal(await evaluate('document.querySelector("#one").classList.contains("ivh-unfollowed-topic")'), false);
    assert.equal(await evaluate('document.querySelector("#two").classList.contains("ivh-unfollowed-topic")'), true);
    assert.equal(await evaluate('getComputedStyle(document.querySelector("#two")).display'), 'none');
    assert.equal(await evaluate('document.getElementById("pagination").hidden'), false);
    await evaluate('chrome.storage.local.set({ "followedTopic:49": { title: "Saved in another tab", addedAt: 2 } })');
    assert.equal(await evaluate('document.querySelector("#two").classList.contains("ivh-unfollowed-topic")'), false);
    await evaluate('__failWrite = true; document.querySelector("#one button").click()');
    assert.equal(await evaluate('document.querySelector("#one button").getAttribute("aria-pressed")'), 'true');
    assert.ok(await evaluate('document.querySelector(".ivh-followed-toolbar").textContent.includes("פרובירט נאכאמאל")'));
    await evaluate('document.querySelector("#one button").click()');
    assert.equal(await evaluate('document.querySelector("#one").classList.contains("ivh-unfollowed-topic")'), true);
    await evaluate('chrome.storage.local.set({ followedTopicsEnabled: false })');
    assert.equal(await evaluate('document.querySelectorAll(".ivh-follow-topic, .ivh-unfollowed-topic, .ivh-followed-toolbar").length'), 0);
    assert.notEqual(await evaluate('getComputedStyle(document.querySelector("#two")).display'), 'none');
    assert.equal(await evaluate('Object.keys(__data).filter(key => key.startsWith("followedTopic:")).length'), 1);
    await evaluate('chrome.storage.local.set({ followedTopicsEnabled: true })');
    assert.equal(await evaluate('document.querySelectorAll(".ivh-follow-topic").length'), 2);
    const restored = await page('<main id="page-body"><h2 class="topic-title"><a href="https://www.ivelt.com/forum/viewtopic.php?t=49&start=20">Second topic</a></h2></main>',
        ['js/followedTopicsStore.js', 'js/followedTopics.js'], await evaluate('structuredClone(__data)'));
    assert.equal(await restored('document.querySelector(".ivh-follow-topic").getAttribute("aria-pressed")'), 'true');
    assert.equal(await restored('document.querySelector(".ivh-followed-toolbar input")'), null);
});

test('browser: site navigation opens the complete list even on pages without topics', { skip: !chromePath, timeout: 30000 }, async t => {
    const page = await browser(t);
    const evaluate = await page('<nav><ul id="nav-main"><li id="quick-links">Quick links</li><li>Other navigation</li></ul></nav><main id="page-body"><div id="home-content">Forum home</div></main>',
        ['js/followedTopicsStore.js', 'js/followedTopics.js']);
    assert.equal(await evaluate('document.querySelectorAll("#ivh-followed-nav").length'), 1);
    assert.equal(await evaluate('document.querySelector("#quick-links").nextElementSibling.id'), 'ivh-followed-nav');
    assert.equal(await evaluate('document.querySelector(".ivh-followed-toolbar")'), null);
    assert.equal(await evaluate('document.querySelector("#ivh-followed-nav button").textContent'), '★ מיינע אשכולות (0)');
    await evaluate('document.querySelector("#ivh-followed-nav button").click()');
    assert.equal(await evaluate('__messages.length'), 0);
    assert.equal(await evaluate('location.hash'), '#ivh-followed-topics');
    assert.equal(await evaluate('document.querySelectorAll("#page-body > #ivh-followed-topics").length'), 1);
    assert.equal(await evaluate('getComputedStyle(document.querySelector("#home-content")).display'), 'none');
    assert.equal(await evaluate('getComputedStyle(document.querySelector("#nav-main")).display === "none"'), false);
    await evaluate('chrome.storage.local.set({ "followedTopic:48": { title: "Saved topic", addedAt: 1 } })');
    assert.equal(await evaluate('document.querySelector("#ivh-followed-nav button").textContent'), '★ מיינע אשכולות (1)');
    assert.equal(await evaluate('document.querySelectorAll(".ivh-personal-topics > li").length'), 1);
    await evaluate('chrome.storage.local.set({ followedTopicsEnabled: false })');
    assert.equal(await evaluate('document.querySelector("#ivh-followed-nav")'), null);
    assert.equal(await evaluate('__data["followedTopic:48"].title'), 'Saved topic');
    await evaluate('chrome.storage.local.set({ followedTopicsEnabled: true })');
    assert.equal(await evaluate('document.querySelectorAll("#ivh-followed-nav").length'), 1);
    assert.equal(await evaluate('document.querySelector("#ivh-followed-nav button").textContent'), '★ מיינע אשכולות (1)');
});

test('browser: inline list includes off-page topics and supports direct links, search and history', { skip: !chromePath, timeout: 30000 }, async t => {
    const page = await browser(t);
    const html = '<nav><ul id="nav-main"></ul></nav><main id="page-body"><h2 class="topic-title"><a href="https://www.ivelt.com/forum/viewtopic.php?t=48">On this page</a></h2><form id="reply"><textarea>Unsent reply</textarea><button type="button">Original button</button></form></main>';
    const evaluate = await page(html, ['js/followedTopicsStore.js', 'js/followedTopics.js'], {
        'followedTopic:48': { title: 'On this page', addedAt: 1 },
        'followedTopic:49': { title: 'Off-page אשכול', addedAt: 2 },
        'followedTopic:50': { title: '<img src=x onerror=alert(1)>', addedAt: 3 },
        followedTopicsOnly: true
    }, '#original-anchor');
    await evaluate('document.querySelector("#reply button").addEventListener("click", () => { window.originalClicked = true; }); document.querySelector("#ivh-followed-nav button").click()');
    assert.equal(await evaluate('document.querySelectorAll(".ivh-personal-topics > li").length'), 3);
    assert.equal(await evaluate('document.querySelectorAll(".ivh-personal-topics img").length'), 0);
    assert.ok(await evaluate('[...document.querySelectorAll(".ivh-personal-topics a")].some(a => a.href.includes("t=49"))'));
    assert.ok(await evaluate('[...document.querySelectorAll(".ivh-personal-topics a.topictitle")].every(a => !a.target)'));
    await evaluate('document.querySelector("#ivh-followed-topics input").value = "אשכול"; document.querySelector("#ivh-followed-topics input").dispatchEvent(new Event("input"))');
    assert.equal(await evaluate('document.querySelectorAll(".ivh-personal-topics > li").length'), 1);
    await evaluate('__failWrite = true; document.querySelector(".ivh-personal-topics button").click()');
    assert.ok(await evaluate('document.querySelector(".ivh-followed-status").textContent.includes("פרובירט נאכאמאל")'));
    assert.equal(await evaluate('document.querySelectorAll(".ivh-personal-topics > li").length'), 1);
    await evaluate('document.querySelector(".ivh-personal-topics button").click()');
    assert.equal(await evaluate('document.querySelectorAll(".ivh-personal-topics > li").length'), 0);
    await evaluate('history.back()');
    assert.equal(await evaluate('document.querySelector("#ivh-followed-topics")'), null);
    assert.equal(await evaluate('location.hash'), '#original-anchor');
    assert.notEqual(await evaluate('getComputedStyle(document.querySelector("#reply")).display'), 'none');
    assert.equal(await evaluate('document.querySelector("#reply textarea").value'), 'Unsent reply');
    await evaluate('document.querySelector("#reply button").click()');
    assert.equal(await evaluate('window.originalClicked'), true);
    await evaluate('history.forward()');
    assert.equal(await evaluate('document.querySelectorAll(".ivh-personal-topics > li").length'), 2);
    await evaluate('document.querySelector(".ivh-followed-back").click()');
    assert.equal(await evaluate('location.hash'), '#original-anchor');
    const direct = await page(html, ['js/followedTopicsStore.js', 'js/followedTopics.js'], await evaluate('structuredClone(__data)'), '#ivh-followed-topics');
    assert.equal(await direct('document.querySelectorAll(".ivh-personal-topics > li").length'), 2);
    await direct('chrome.storage.local.set({ titleOpensUnread: false })');
    assert.ok(await direct('[...document.querySelectorAll(".ivh-personal-topics a.topictitle")].every(a => !a.href.includes("view=unread"))'));
});

test('browser: native rows preserve unread state, columns, authors and page/last-post links', { skip: !chromePath, timeout: 30000 }, async t => {
    const page = await browser(t);
    const fixture = fs.readFileSync(path.join(__dirname, 'fixtures/topic-list.html'), 'utf8');
    const evaluate = await page('<nav><ul id="nav-main"></ul></nav>' + fixture,
        ['js/followedTopicsStore.js', 'js/followedTopics.js'], {
            'followedTopic:48': { title: 'Native unread topic', addedAt: 1 },
            'followedTopic:49': { title: 'Native read topic', addedAt: 2 }
        }, '#ivh-followed-topics');
    assert.equal(await evaluate('__fetches.length'), 0, 'Reuse the fresh native rows already on the page');
    assert.equal(await evaluate('document.querySelectorAll(".ivh-personal-topics a.unread").length'), 1);
    assert.equal(await evaluate('document.querySelector(".ivh-personal-topics .sticky_unread .topictitle").href'), 'https://www.ivelt.com/forum/viewtopic.php?t=48&view=unread#unread');
    assert.equal(await evaluate('document.querySelector(".ivh-personal-topics .topic_read .topictitle").href'), 'https://www.ivelt.com/forum/viewtopic.php?t=49&view=unread#unread');
    assert.equal(await evaluate('document.querySelector(".ivh-personal-topics .sticky_unread dd.posts").textContent.trim()'), '51 תגובות');
    assert.equal(await evaluate('document.querySelector(".ivh-personal-topics .sticky_unread dd.views").textContent.trim()'), '1250 געזען');
    assert.equal(await evaluate('document.querySelectorAll(".ivh-personal-topics .sticky_unread .pagination a").length'), 3);
    assert.equal(await evaluate('document.querySelector(".ivh-personal-topics .sticky_unread .pagination li:last-child a").href'), 'https://www.ivelt.com/forum/viewtopic.php?t=48&start=50');
    assert.equal(await evaluate('document.querySelector(".ivh-personal-topics .sticky_unread dd.lastpost a[title]").href'), 'https://www.ivelt.com/forum/viewtopic.php?p=1234#p1234');
    assert.equal(await evaluate('document.querySelector(".ivh-personal-topics .topic-poster .username").textContent'), 'Topic author');
    assert.equal(await evaluate('document.querySelectorAll("#ivh-followed-topics li.header dd").length'), 3);
    await evaluate('chrome.storage.local.set({ titleOpensUnread: false })');
    assert.equal(await evaluate('document.querySelector(".ivh-personal-topics .sticky_unread .topictitle").href'), 'https://www.ivelt.com/forum/viewtopic.php?t=48');
    assert.equal(await evaluate('document.querySelector(".ivh-personal-topics a.unread").href'), 'https://www.ivelt.com/forum/viewtopic.php?t=48&view=unread#unread');
    assert.ok(await evaluate('!!__data["followedTopicRow:48"].html'));
    assert.equal(await evaluate('iveltFollowedTopicRows.listUrl("https://evil.example/forum/viewforum.php?f=6", "https://www.ivelt.com/forum/")'), null);
    assert.equal(await evaluate('iveltFollowedTopicRows.listUrl("./viewforum.php?f=6&mark=topics&hash=private", "https://www.ivelt.com/forum/")'), 'https://www.ivelt.com/forum/viewforum.php?f=6');
});

test('browser: fetch native lists without reading topics and keep unavailable/cached data honest', { skip: !chromePath, timeout: 30000 }, async t => {
    const page = await browser(t);
    const fixture = fs.readFileSync(path.join(__dirname, 'fixtures/topic-list.html'), 'utf8');
    const setup = `globalThis.__responseHTML = ${JSON.stringify(fixture)};
        globalThis.fetch = async (url, options) => {
            __fetches.push(String(url));
            if (options.credentials !== 'same-origin') throw new Error('Missing login credentials');
            return { ok: true, text: async () => String(url).includes('keywords=') ? '<main id="page-body">Search unavailable</main>' : __responseHTML };
        };`;
    const evaluate = await page('<nav><ul id="nav-main"></ul></nav><main id="page-body"><div>Original page</div></main>',
        ['js/followedTopicsStore.js', 'js/followedTopics.js'], {
            'followedTopic:48': { title: 'Old title', addedAt: 1 },
            'followedTopic:49': { title: 'Native read topic', addedAt: 2 },
            'followedTopic:50': { title: 'Unavailable topic', addedAt: 3 }
        }, '#ivh-followed-topics', setup);
    assert.equal(await evaluate('document.querySelectorAll(".ivh-personal-topics > li").length'), 3);
    assert.equal(await evaluate('document.querySelectorAll(".ivh-personal-topics a.unread").length'), 1);
    assert.ok(await evaluate('[...document.querySelectorAll(".ivh-personal-topics a.topictitle")].some(a => a.textContent === "Native unread topic")'));
    assert.ok(await evaluate('__fetches.every(url => ["/forum/search.php", "/forum/ucp.php"].includes(new URL(url).pathname) && !new URL(url).searchParams.has("keywords"))'));
    assert.ok(await evaluate('document.querySelector(".ivh-followed-load-status").textContent.includes("1 אשכולות")'));
    assert.equal(await evaluate('document.querySelector(".ivh-topic-details-pending").closest("dl").querySelector("dd.posts").textContent'), '—');
    await evaluate(`__responseHTML = __responseHTML.replace('sticky_unread', 'sticky_read').replace(/<a class="unread"[\\s\\S]*?<\\/a>/, '').replace(/<a href="[^\"]*" class="row-item-link"><\\/a>/, ''); document.querySelector('.ivh-followed-reload').click();`);
    assert.equal(await evaluate('document.querySelectorAll(".ivh-personal-topics a.unread").length'), 0);
    assert.equal(await evaluate('document.querySelector(".ivh-personal-topics .sticky_read .topictitle").href'), 'https://www.ivelt.com/forum/viewtopic.php?t=48&view=unread#unread');
    const cachedData = await evaluate('structuredClone(__data)');
    const cached = await page('<nav><ul id="nav-main"></ul></nav><main id="page-body"></main>',
        ['js/followedTopicsStore.js', 'js/followedTopics.js'], cachedData, '#ivh-followed-topics');
    assert.equal(await cached('document.querySelector(".ivh-personal-topics .sticky_read dd.posts").textContent.trim()'), '51 תגובות');
    assert.ok(await cached('document.querySelector(".ivh-followed-load-status").textContent.includes("פרובירן נאכאמאל")'));
    // A row's saved HTML must not be able to execute code or introduce action URLs.
    const malicious = fixture.replace('class="username">Topic author', 'onclick="window.injected=true" class="username">Topic author')
        .replace('<div class="list-inner">', '<div class="list-inner"><script>window.injected=true</script><a href="./ucp.php?mode=logout">Bad action</a>');
    assert.ok(await cached(`(() => { const doc = new DOMParser().parseFromString(${JSON.stringify(malicious)}, 'text/html'); const row = iveltFollowedTopicRows.safeRow(doc.querySelector('li.row'), 'https://www.ivelt.com/forum/'); return !row.row.querySelector('script, [onclick], a[href*="logout"]'); })()`));
});

test('browser: reading links use the forum tracker even with stale read flags, fixed post IDs or missing details', { skip: !chromePath, timeout: 30000 }, async t => {
    const page = await browser(t);
    const fixture = fs.readFileSync(path.join(__dirname, 'fixtures/topic-list.html'), 'utf8');
    const setup = `
        const native = new DOMParser().parseFromString(${JSON.stringify(fixture)}, 'text/html');
        native.querySelectorAll('a.unread, a.row-item-link').forEach(link => {
            link.href = 'https://www.ivelt.com/forum/viewtopic.php?t=48&p=111&start=25#p111';
        });
        native.querySelectorAll('li.row').forEach((row, index) => {
            __data['followedTopicRow:' + (48 + index)] = { html: row.outerHTML, source: 'https://www.ivelt.com/forum/search.php?search_id=active_topics&st=0', updatedAt: 1 };
        });
        globalThis.__refreshWorks = false;
        globalThis.__frameResponse = () => __refreshWorks ? native.body.innerHTML : null;
        globalThis.fetch = async url => {
            __fetches.push(String(url));
            return { ok: __refreshWorks, text: async () => native.body.innerHTML };
        };
    `;
    const evaluate = await page('<nav><ul id="nav-main"></ul></nav><main id="page-body"></main>',
        ['js/followedTopicsStore.js', 'js/followedTopics.js'], {
            'followedTopic:48': { title: 'Previously unread', addedAt: 1 },
            'followedTopic:49': { title: 'Previously read', addedAt: 2 },
            'followedTopic:50': { title: 'No details available', addedAt: 3 }
        }, '#ivh-followed-topics', setup);
    assert.equal(await evaluate('document.querySelectorAll(".ivh-personal-topics a.unread").length'), 0, 'Cached unread badges are not current');
    assert.equal(await evaluate('document.querySelectorAll(".ivh-personal-topics .ivh-topic-state-unknown").length'), 2);
    assert.equal(await evaluate('getComputedStyle(document.querySelector(".ivh-topic-state-unknown")).backgroundImage'), 'none');
    const hrefs = await evaluate('[...document.querySelectorAll(".ivh-personal-topics .topictitle")].map(link => link.href).sort()');
    assert.deepEqual(hrefs, ['48', '49', '50'].map(id => 'https://www.ivelt.com/forum/viewtopic.php?t=' + id + '&view=unread#unread'));
    assert.equal(await evaluate('document.querySelectorAll(".ivh-personal-topics .ivh-followed-unread").length'), 3, 'The reading action is available without any row details');
    assert.ok(await evaluate('__fetches.every(url => !url.includes("viewtopic.php"))'), 'Rendering the list does not visit topics or mark them read');
    await evaluate('chrome.storage.local.set({ titleOpensUnread: false })');
    assert.ok(await evaluate('[...document.querySelectorAll(".ivh-personal-topics .topictitle")].every(link => !link.href.includes("view=unread"))'));
    assert.ok(await evaluate('[...document.querySelectorAll(".ivh-followed-unread")].every(link => { const url = new URL(link.href); return url.searchParams.get("view") === "unread" && !url.searchParams.has("p") && !url.searchParams.has("start"); })'));
    // A successful request restores only the status supplied by the current
    // native rows. Even native links containing a fixed post are made dynamic.
    await evaluate('__refreshWorks = true; document.querySelector(".ivh-followed-reload").click()');
    assert.equal(await evaluate('document.querySelectorAll(".ivh-personal-topics .ivh-topic-state-unknown").length'), 0);
    assert.equal(await evaluate('document.querySelectorAll(".ivh-personal-topics a.unread").length'), 1);
    assert.equal(await evaluate('document.querySelector(".ivh-personal-topics a.unread").href'), 'https://www.ivelt.com/forum/viewtopic.php?t=48&view=unread#unread');
});

test('browser: rejected fetch falls back to paginated native lists without title searches', { skip: !chromePath, timeout: 30000 }, async t => {
    const page = await browser(t);
    const fixture = fs.readFileSync(path.join(__dirname, 'fixtures/topic-list.html'), 'utf8');
    const setup = `
        const native = new DOMParser().parseFromString(${JSON.stringify(fixture)}, 'text/html');
        const unread = native.querySelector('li.row').outerHTML;
        const read = native.querySelectorAll('li.row')[1].outerHTML;
        const list = rows => '<main id="page-body"><ul class="topiclist topics">' + rows + '</ul></main>';
        globalThis.fetch = async url => { __fetches.push(String(url)); return { ok: false, status: 403 }; };
        globalThis.__frameResponse = value => {
            const url = new URL(value);
            if (url.searchParams.has('start')) return list(read);
            const next = new URL(url); next.searchParams.set('start', '25');
            return list(unread) + '<div class="pagination"><ul><li class="next"><a href="' + next.href + '">Next</a></li></ul></div>';
        };`;
    const evaluate = await page('<nav><ul id="nav-main"></ul></nav><main id="page-body"></main>',
        ['js/followedTopicsStore.js', 'js/followedTopics.js'], {
            'followedTopic:48': { title: 'Native unread topic', addedAt: 1 },
            'followedTopic:49': { title: 'בילדער וואס רעדן ווערטער אויב מען שרייבט עפעס צו', addedAt: 2 }
        }, '#ivh-followed-topics', setup);
    assert.equal(await evaluate('document.querySelectorAll(".ivh-topic-details-pending").length'), 0);
    assert.equal(await evaluate('document.querySelectorAll(".ivh-personal-topics a.unread").length'), 1);
    assert.equal(await evaluate('document.querySelector(".ivh-personal-topics .topic_read dd.views").textContent.trim()'), '300 געזען');
    assert.equal(await evaluate('__fetches.length'), 1, 'Switch to navigation after a rejected fetch');
    assert.equal(await evaluate('__frames.length'), 2);
    assert.equal(await evaluate('document.querySelectorAll("iframe").length'), 0, 'Remove every temporary document');
    assert.equal(await evaluate('document.querySelector(".ivh-followed-load-status").textContent'), '');
    assert.ok(await evaluate('[...__frames, ...__fetches].every(url => !new URL(url).searchParams.has("keywords"))'));
    assert.ok(await evaluate('__data["followedTopicRow:49"].source.includes("start=25")'), 'Remember the page that actually contains the topic');
    assert.equal(await evaluate('iveltFollowedTopicRows.listUrl("./search.php?keywords=one+two&sf=titleonly&sr=topics&terms=all", "https://www.ivelt.com/forum/")'), null);
});

test('browser: bookmark rows supply native unread and last-post data without inventing counts or changing bookmarks', { skip: !chromePath, timeout: 30000 }, async t => {
    const page = await browser(t);
    const fixture = fs.readFileSync(path.join(__dirname, 'fixtures/topic-list.html'), 'utf8');
    const setup = `
        const native = new DOMParser().parseFromString(${JSON.stringify(fixture)}, 'text/html');
        globalThis.__oldRow = native.querySelector('li.row').outerHTML;
        native.querySelectorAll('dd.posts, dd.views').forEach(column => column.remove());
        native.querySelectorAll('dl.row-item').forEach(dl => {
            const mark = document.createElement('dd'); mark.className = 'mark';
            mark.innerHTML = '<input type="checkbox" name="t[48]">'; dl.appendChild(mark);
        });
        native.querySelector('.topiclist.topics').className = 'topiclist cplist missing-column';
        native.querySelector('a.topictitle').textContent = 'Current bookmarked title';
        native.querySelector('dd.lastpost a[title]').href = 'https://www.ivelt.com/forum/viewtopic.php?p=9999#p9999';
        const bookmarks = native.body.innerHTML;
        globalThis.fetch = async (value, options) => {
            __fetches.push(String(value));
            if (options.method && options.method !== 'GET') throw new Error('Must be read only');
            return { ok: true, text: async () => new URL(value).pathname.endsWith('ucp.php') ? bookmarks : '<main id="page-body"><ul class="topiclist topics"></ul></main>' };
        };
        __data['followedTopicRow:48'] = { html: __oldRow, source: 'https://www.ivelt.com/forum/search.php?search_id=active_topics&st=0', updatedAt: 1 };
    `;
    const evaluate = await page('<nav><ul id="nav-main"></ul></nav><main id="page-body"></main>',
        ['js/followedTopicsStore.js', 'js/followedTopics.js'], {
            'followedTopic:48': { title: 'Old title', addedAt: 1 },
            'followedTopic:50': { title: 'Still missing', addedAt: 2 }
        }, '#ivh-followed-topics', setup);
    assert.equal(await evaluate('document.querySelector(".ivh-bookmark-row .topictitle").textContent'), 'Current bookmarked title');
    assert.equal(await evaluate('document.querySelector(".ivh-bookmark-row a.unread").href'), 'https://www.ivelt.com/forum/viewtopic.php?t=48&view=unread#unread');
    assert.equal(await evaluate('document.querySelector(".ivh-bookmark-row dd.lastpost a[title]").href'), 'https://www.ivelt.com/forum/viewtopic.php?p=9999#p9999');
    assert.equal(await evaluate('document.querySelector(".ivh-bookmark-row dd.posts").textContent.trim()'), '51 תגובות');
    assert.ok(await evaluate('!!document.querySelector(".ivh-bookmark-row dd.posts").title'), 'Previously observed counts are labelled');
    assert.equal(await evaluate('document.querySelectorAll(".ivh-personal-topics input, .ivh-personal-topics dd.mark").length'), 0);
    assert.equal(await evaluate('Object.keys(__data).filter(key => key.startsWith("followedTopic:")).length'), 2, 'Do not import unrelated bookmarks');
    assert.equal(await evaluate('__messages.length'), 0);
    assert.ok(await evaluate('document.querySelector(".ivh-followed-load-status").textContent.includes("בוקמארקס")'));
    assert.ok(await evaluate('__fetches.every(url => !new URL(url).searchParams.has("keywords"))'));
    assert.equal(await evaluate('iveltFollowedTopicRows.listUrl("./ucp.php?i=ucp_main&mode=bookmarks&unbookmark=1&sid=private", "https://www.ivelt.com/forum/")'), 'https://www.ivelt.com/forum/ucp.php?i=ucp_main&mode=bookmarks');
    const withoutCounts = await evaluate(`(() => {
        const doc = new DOMParser().parseFromString(__oldRow, 'text/html');
        doc.querySelector('li').closest('body').innerHTML = '<ul class="topiclist cplist">' + doc.querySelector('li').outerHTML + '</ul>';
        doc.querySelectorAll('dd.posts, dd.views').forEach(column => column.remove());
        const mark = doc.createElement('dd'); mark.className = 'mark'; doc.querySelector('dl').appendChild(mark);
        const row = iveltFollowedTopicRows.safeRow(doc.querySelector('li'), 'https://www.ivelt.com/forum/').row;
        return [row.querySelector('dd.posts').textContent, row.querySelector('dd.views').textContent];
    })()`);
    assert.deepEqual(withoutCounts, ['—', '—']);
});

test('browser: saved list, safe titles, search, manual add, duplicates and removal', { skip: !chromePath, timeout: 30000 }, async t => {
    const page = await browser(t);
    const html = source('followed.html').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '').replace(/<link\b[^>]*>/g, '');
    const evaluate = await page(html, ['js/followedTopicsStore.js', 'js/followedPage.js'], {
        'followedTopic:48': { title: '<img src=x onerror=alert(1)>', addedAt: 1 },
        'followedTopic:49': { title: 'Interesting אשכול', addedAt: 2 }
    });
    assert.equal(await evaluate('document.querySelectorAll("#followedList li").length'), 2);
    assert.equal(await evaluate('document.querySelectorAll("#followedList img").length'), 0);
    await evaluate('searchTopics.value = "אשכול"; searchTopics.dispatchEvent(new Event("input"))');
    assert.equal(await evaluate('document.querySelectorAll("#followedList li").length'), 1);
    await evaluate('searchTopics.value = "absent"; searchTopics.dispatchEvent(new Event("input"))');
    assert.equal(await evaluate('document.getElementById("emptyTopics").hidden'), false);
    await evaluate('topicUrl.value = "https://evil.example/forum/viewtopic.php?t=50"; addTopic.requestSubmit()');
    assert.equal(await evaluate('Object.keys(__data).length'), 2);
    await evaluate('topicUrl.value = "https://www.yiddishworld.com/forum/viewtopic.php?t=50&start=20"; topicName.value = "New topic"; addTopic.requestSubmit()');
    assert.equal(await evaluate('document.querySelectorAll("#followedList li").length'), 3);
    await evaluate('topicUrl.value = "https://www.ivelt.com/forum/viewtopic.php?t=50"; addTopic.requestSubmit()');
    assert.equal(await evaluate('document.querySelectorAll("#followedList li").length'), 3);
    assert.equal(await evaluate('__data["followedTopic:50"].title'), 'New topic');
    await evaluate('chrome.storage.local.set({ titleOpensUnread: false })');
    assert.ok(await evaluate('[...document.querySelectorAll("#followedList a")].every(a => !a.href.includes("view=unread"))'));
    await evaluate('__failWrite = true; document.querySelector("#followedList button").click()');
    assert.equal(await evaluate('document.querySelectorAll("#followedList li").length'), 3);
    await evaluate('document.querySelector("#followedList button").click()');
    assert.equal(await evaluate('document.querySelectorAll("#followedList li").length'), 2);
    await evaluate('followedTopicsEnabled.click()');
    assert.equal(await evaluate('__data.followedTopicsEnabled'), false);
    assert.equal(await evaluate('document.querySelectorAll("#followedList li").length'), 2);
});
