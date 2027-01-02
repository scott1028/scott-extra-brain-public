import { decryptPage } from './crypto.js';
import { getRoute, getRouteHash, loadIndex, takeApiKey } from './reader.js';
import { getHighlightedHtml, searchNotes } from './search.js';

let notes = [];
let notesByStem = new Map();
let keys = null;

const searchDialog = document.querySelector('#search-dialog');
const searchInput = document.querySelector('#search-input');
const searchResults = document.querySelector('#search-results');
const searchStatus = document.querySelector('#search-status');
const openFirstResultButton = document.querySelector('#open-first-result');
const copyCurrentButton = document.querySelector('#copy-current');
const currentCopyStatus = document.querySelector('#current-copy-status');
const menuButton = document.querySelector('.menu-button');
const sidebarResizer = document.querySelector('.sidebar-resizer');
const mobileQuery = matchMedia('(max-width: 760px)');

let isCopyingMarkdown = false;
let displayedNote = null;
let copyNoticeTimer;
let renderSeq = 0;

const renderSidebar = () => {
  const list = document.createElement('ul');
  for (const note of notes) {
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.href = getRouteHash({ stem: note.stem });
    link.dataset.stem = note.stem;
    link.title = note.title;
    const title = document.createElement('span');
    title.className = 'item-title';
    title.textContent = note.title;
    link.append(title);
    item.append(link);
    list.append(item);
  }
  document.querySelector('#sidebar').replaceChildren(list);
};

const buildNoteHeader = (note) => {
  const header = document.createElement('header');
  header.className = 'note-header markdown-body';
  const title = document.createElement('h1');
  title.textContent = note.title;
  const meta = document.createElement('p');
  meta.className = 'note-meta';
  meta.textContent = note.date;
  header.append(title, meta);
  if (note.summary) {
    const summary = document.createElement('p');
    summary.className = 'note-summary';
    summary.textContent = note.summary;
    header.append(summary);
  }
  if (note.keywords?.length > 0) {
    const keywords = document.createElement('div');
    keywords.className = 'note-keywords';
    for (const keyword of note.keywords) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'keyword';
      button.textContent = keyword;
      button.addEventListener('click', () => openSearch(keyword));
      keywords.append(button);
    }
    header.append(keywords);
  }
  return header;
};

const postProcessArticle = (article) => {
  if (article.firstElementChild?.tagName === 'H1') article.firstElementChild.remove();
  article.querySelectorAll('h2, h3').forEach((heading, index) => {
    heading.id = `heading-${index}`;
  });
  for (const link of article.querySelectorAll('a[href]')) {
    const href = link.getAttribute('href') ?? '';
    const markdownLink = href.match(/^(?:\.\/)?([^/#?]+)\.md$/);
    if (markdownLink) {
      const stem = decodeURIComponent(markdownLink[1]);
      if (notesByStem.has(stem)) link.href = getRouteHash({ stem });
    } else if (href.startsWith('#') && href.length > 1) {
      const target = article.querySelector(`#${CSS.escape(href.slice(1))}`);
      if (target) {
        link.addEventListener('click', (event) => {
          event.preventDefault();
          (target.closest('h2, h3') ?? target).scrollIntoView({ block: 'start' });
        });
      }
    } else if (href.startsWith('http://') || href.startsWith('https://')) {
      link.target = '_blank';
      link.rel = 'noopener';
    }
  }
  for (const block of article.querySelectorAll('pre code[class*="language-"]')) {
    const language = [...block.classList].find((name) => name.startsWith('language-'))?.slice('language-'.length);
    if (language && hljs.getLanguage(language)) hljs.highlightElement(block);
  }
};

const renderToc = (article) => {
  const toc = document.querySelector('#toc');
  const headings = [...article.querySelectorAll('h2, h3')];
  if (headings.length < 2) {
    toc.replaceChildren();
    toc.hidden = true;
    return;
  }
  toc.hidden = false;
  const title = document.createElement('p');
  title.className = 'toc-title';
  title.textContent = '本頁目錄';
  const list = document.createElement('ul');
  for (const heading of headings) {
    const item = document.createElement('li');
    item.className = heading.tagName === 'H2' ? 'toc-h2' : 'toc-h3';
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = heading.textContent;
    button.addEventListener('click', () => heading.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    item.append(button);
    list.append(item);
  }
  toc.replaceChildren(title, list);
};

const readNoteMarkdown = async (note) => {
  const bytes = await fetchBytes(`p/${note.id}.bin`);
  return decryptPage({ id: note.id, bytes, keys });
};

const renderNote = async (note) => {
  const seq = ++renderSeq;
  for (const link of document.querySelectorAll('#sidebar a')) {
    link.classList.toggle('is-active', link.dataset.stem === note.stem);
  }
  const activeLink = document.querySelector(`#sidebar a[data-stem="${CSS.escape(note.stem)}"]`);
  if (activeLink) {
    activeLink.scrollIntoView({ block: 'nearest' });
  }
  document.title = `${note.title} · Scott Extra Brain`;
  document.body.classList.remove('is-sidebar-open');
  window.scrollTo(0, 0);

  const content = document.querySelector('#content');
  let markdown;
  try {
    markdown = await readNoteMarkdown(note);
  } catch {
    if (seq !== renderSeq) return;
    const status = document.createElement('p');
    status.className = 'status';
    status.textContent = `讀取失敗：${note.title}`;
    content.replaceChildren(status);
    displayedNote = null;
    copyCurrentButton.disabled = true;
    return;
  }
  if (seq !== renderSeq) return;

  const article = document.createElement('article');
  article.className = 'markdown-body';
  article.innerHTML = DOMPurify.sanitize(marked.parse(markdown.replace(/^\uFEFF/, '')));
  postProcessArticle(article);
  content.replaceChildren(buildNoteHeader(note), article);
  displayedNote = { note, markdown };
  copyCurrentButton.disabled = false;
  renderToc(article);
};

const route = () => {
  const stem = getRoute(location.hash).stem;
  let note = notesByStem.get(stem);
  if (!note) {
    note = notes[0];
    history.replaceState(null, '', getRouteHash({ stem: note.stem }));
  }
  renderNote(note);
};

const handleCopyCurrent = async () => {
  if (!displayedNote || isCopyingMarkdown) return;
  clearTimeout(copyNoticeTimer);
  const { note, markdown } = displayedNote;
  isCopyingMarkdown = true;
  try {
    if (!navigator.clipboard?.writeText) {
      currentCopyStatus.textContent = '此瀏覽器環境無法寫入剪貼簿';
      return;
    }
    await navigator.clipboard.writeText(markdown);
    currentCopyStatus.textContent = `已複製「${note.title}」的 Markdown`;
  } catch {
    currentCopyStatus.textContent = '複製 Markdown 失敗，請再試一次';
  } finally {
    isCopyingMarkdown = false;
    copyNoticeTimer = setTimeout(() => { currentCopyStatus.textContent = ''; }, 4000);
  }
};

const renderSearchResults = () => {
  if (searchInput.disabled) return;
  const query = searchInput.value.trim();
  if (!query) {
    searchResults.replaceChildren();
    openFirstResultButton.hidden = true;
    searchStatus.textContent = '用簡短的主題或關鍵字開始搜尋';
    return;
  }
  const results = searchNotes(notes, query);
  openFirstResultButton.hidden = results.length === 0;
  searchStatus.textContent = results.length
    ? `顯示 ${results.length} 筆筆記`
    : '找不到符合的筆記。試試較短的關鍵字或同義詞。';
  const items = results.map(({ note }) => {
    const item = document.createElement('li');
    const link = document.createElement('a');
    link.href = getRouteHash({ stem: note.stem });
    const title = document.createElement('span');
    title.className = 'result-title';
    title.innerHTML = getHighlightedHtml(note.title, query);
    const date = document.createElement('span');
    date.className = 'result-meta';
    date.textContent = note.date;
    link.append(title, date);
    if (note.summary) {
      const summary = document.createElement('span');
      summary.className = 'result-meta';
      summary.innerHTML = getHighlightedHtml(note.summary, query);
      link.append(summary);
    }
    if (note.keywords?.length > 0) {
      const keywords = document.createElement('span');
      keywords.className = 'result-meta';
      keywords.innerHTML = getHighlightedHtml(note.keywords.join(' · '), query);
      link.append(keywords);
    }
    item.append(link);
    return item;
  });
  searchResults.replaceChildren(...items);
};

const openSearch = (query = '') => {
  if (!searchDialog.open) {
    searchInput.value = query;
    renderSearchResults();
    searchDialog.showModal();
  }
  if (!searchInput.disabled) searchInput.focus();
};

document.querySelector('#open-search').addEventListener('click', () => openSearch());
openFirstResultButton.addEventListener('click', () => searchResults.querySelector('a')?.click());
copyCurrentButton.addEventListener('click', handleCopyCurrent);
searchInput.addEventListener('input', renderSearchResults);

searchDialog.addEventListener('keydown', (event) => {
  if (event.isComposing) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    searchDialog.close();
    return;
  }
  if (!['Enter', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
  const links = [...searchResults.querySelectorAll('a')];
  if (!links.length) return;
  const isSearchInput = event.target === searchInput;
  if (event.key === 'Enter') {
    if (isSearchInput) {
      event.preventDefault();
      openFirstResultButton.click();
    }
    return;
  }
  const currentIndex = links.indexOf(event.target);
  if (!isSearchInput && currentIndex === -1) return;
  event.preventDefault();
  const nextIndex = event.key === 'ArrowDown' ? currentIndex + 1 : (isSearchInput ? links.length - 1 : currentIndex - 1);
  (links[nextIndex] ?? searchInput).focus();
});

searchResults.addEventListener('click', (event) => {
  if (event.target.closest('a')) searchDialog.close();
});

document.addEventListener('keydown', (event) => {
  if (event.isComposing || event.defaultPrevented) return;
  const isTextTarget = event.target instanceof HTMLElement
    && (event.target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName));
  const hasModifier = event.ctrlKey || event.metaKey;
  const key = event.key.toLowerCase();
  if (event.altKey) {
    if (key === 's' && !hasModifier && !event.shiftKey && !isTextTarget && !searchDialog.open) {
      event.preventDefault();
      if (!event.repeat) menuButton.click();
    }
    return;
  }
  const isCopyShortcut = hasModifier && !event.shiftKey && key === 'c';
  const hasSelection = document.getSelection()?.isCollapsed === false;
  if (isCopyShortcut && displayedNote && !searchDialog.open && !isTextTarget && !hasSelection) {
    event.preventDefault();
    if (!event.repeat) handleCopyCurrent();
    return;
  }
  const isSearchShortcut = hasModifier && !event.shiftKey && ['p', 'k'].includes(key);
  if (isSearchShortcut || (key === '/' && !hasModifier && !isTextTarget)) {
    event.preventDefault();
    openSearch();
  }
});

// Desktop collapses the sidebar column; mobile opens the off-canvas drawer
menuButton.setAttribute('aria-expanded', String(!mobileQuery.matches));
menuButton.addEventListener('click', () => {
  const isMobile = mobileQuery.matches;
  const isToggled = document.body.classList.toggle(isMobile ? 'is-sidebar-open' : 'is-sidebar-collapsed');
  menuButton.setAttribute('aria-expanded', String(isMobile ? isToggled : !isToggled));
});

sidebarResizer.addEventListener('pointerdown', (event) => {
  event.preventDefault();
  sidebarResizer.setPointerCapture(event.pointerId);
  document.body.classList.add('is-resizing');
});

sidebarResizer.addEventListener('pointermove', (event) => {
  if (!sidebarResizer.hasPointerCapture(event.pointerId)) return;
  const width = Math.min(Math.max(event.clientX, 200), window.innerWidth * 0.6);
  document.documentElement.style.setProperty('--sidebar-width', `${Math.round(width)}px`);
});

sidebarResizer.addEventListener('lostpointercapture', () => {
  document.body.classList.remove('is-resizing');
});

// Reading the sessionStorage property itself can throw in some browsers
const getStorage = () => {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
};

const fetchBytes = async (path) => {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`Could not load ${path}`);
  return response.arrayBuffer();
};

const init = async () => {
  window.addEventListener('hashchange', () => {
    if (getRoute(location.hash).apiKey) {
      location.reload(); // pasted key URL: store and strip the key from scratch
      return;
    }
    if (!keys) return; // locked: routing stays off
    searchDialog.close();
    route();
  });
  const storage = getStorage();
  const isKeyInHash = Boolean(getRoute(location.hash).apiKey);
  const { apiKey, cleanHash } = takeApiKey(location.hash, storage);
  if (isKeyInHash) history.replaceState(null, '', cleanHash);
  try {
    const result = await loadIndex(apiKey, fetchBytes);
    keys = result.keys;
    notes = result.notes;
  } catch {
    try {
      storage?.removeItem('api-key');
    } catch {}
    const status = document.createElement('p');
    status.className = 'status';
    status.textContent = '需要有效的 api-key 才能閱讀';
    document.querySelector('#content').replaceChildren(status);
    searchStatus.textContent = '需要有效的 api-key 才能搜尋筆記';
    return;
  }
  notesByStem = new Map(notes.map((note) => [note.stem, note]));
  searchInput.disabled = false;
  renderSearchResults();
  renderSidebar();
  route();
};

init();
