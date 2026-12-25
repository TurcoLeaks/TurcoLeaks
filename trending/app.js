// Arama + kategori filtresi + "bugün yükselenler" + kurulum komutu kopyalama.
// Framework yok; tüm içerik HTML içinde hazır gelir.
(() => {
  const list = document.getElementById('list');
  const input = document.getElementById('q');
  const chipsBox = document.getElementById('cats');
  const countEl = document.getElementById('count');
  const emptyEl = document.getElementById('empty');
  const risingEl = document.getElementById('rising');

  if (!list || !input || !chipsBox || !countEl) return;

  const cards = Array.from(list.querySelectorAll('.card'));
  const total = cards.length;
  let activeCategory = 'all';

  // Türkçe karakterleri ve büyük/küçük harf farkını eşitleyerek arama yapılır
  const normalize = (value) =>
    (value || '')
      .toLocaleLowerCase('tr')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/ı/g, 'i');

  const searchIndex = new Map(
    cards.map((card) => [card, normalize(card.dataset.search || card.textContent)])
  );

  // Kategori çipleri kartlardan üretilir (sayılarıyla birlikte)
  const categories = new Map();
  cards.forEach((card) => {
    const key = card.dataset.cat || 'other';
    const label = card.dataset.catLabel || 'Diğer';
    if (!categories.has(key)) categories.set(key, { label, count: 0 });
    categories.get(key).count += 1;
  });

  function buildChips() {
    const entries = [...categories.entries()].sort((a, b) => b[1].count - a[1].count);
    chipsBox.innerHTML = '';

    const all = document.createElement('button');
    all.type = 'button';
    all.className = 'chip';
    all.textContent = `Tümü (${total})`;
    all.dataset.key = 'all';
    all.setAttribute('aria-pressed', 'true');
    chipsBox.appendChild(all);

    entries.forEach(([key, info]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'chip';
      button.textContent = `${info.label} (${info.count})`;
      button.dataset.key = key;
      button.setAttribute('aria-pressed', 'false');
      chipsBox.appendChild(button);
    });

    chipsBox.addEventListener('click', (event) => {
      const chip = event.target.closest('.chip');
      if (!chip) return;
      activeCategory = chip.dataset.key;
      [...chipsBox.children].forEach((item) =>
        item.setAttribute('aria-pressed', String(item.dataset.key === activeCategory))
      );
      apply();
    });
  }

  function apply() {
    const query = normalize(input.value.trim());
    const risingOnly = Boolean(risingEl && risingEl.checked);
    let visible = 0;

    cards.forEach((card) => {
      const matchesQuery = !query || (searchIndex.get(card) || '').includes(query);
      const matchesCategory = activeCategory === 'all' || card.dataset.cat === activeCategory;
      const matchesRising = !risingOnly || Number(card.dataset.delta || 0) > 0;
      const show = matchesQuery && matchesCategory && matchesRising;
      card.hidden = !show;
      if (show) visible += 1;
    });

    countEl.textContent = `${visible} / ${total} repo gösteriliyor`;
    if (emptyEl) emptyEl.hidden = visible > 0;
  }

  // Kurulum komutlarını panoya kopyala
  list.addEventListener('click', async (event) => {
    const button = event.target.closest('.copy');
    if (!button) return;
    const text = button.dataset.copy || '';
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const helper = document.createElement('textarea');
        helper.value = text;
        helper.style.position = 'fixed';
        helper.style.opacity = '0';
        document.body.appendChild(helper);
        helper.select();
        document.execCommand('copy');
        helper.remove();
      }
      const original = button.textContent;
      button.textContent = 'Kopyalandı ✓';
      button.classList.add('done');
      setTimeout(() => {
        button.textContent = original;
        button.classList.remove('done');
      }, 1600);
    } catch (error) {
      button.textContent = 'Kopyalanamadı';
      setTimeout(() => {
        button.textContent = 'Kopyala';
      }, 1600);
    }
  });

  input.addEventListener('input', apply);
  if (risingEl) risingEl.addEventListener('change', apply);

  // "/" ile aramaya odaklan, Esc ile temizle
  document.addEventListener('keydown', (event) => {
    if (event.key === '/' && document.activeElement !== input) {
      event.preventDefault();
      input.focus();
    } else if (event.key === 'Escape' && document.activeElement === input) {
      input.value = '';
      apply();
    }
  });

  buildChips();
  apply();
})();
