// Arama + dil filtresi. Framework yok, tüm veri HTML içinde hazır.
(() => {
  const list = document.getElementById('list');
  const input = document.getElementById('q');
  const chipsBox = document.getElementById('langs');
  const countEl = document.getElementById('count');
  const emptyEl = document.getElementById('empty');

  if (!list || !input || !chipsBox || !countEl) return;

  const cards = Array.from(list.querySelectorAll('.card'));
  const total = cards.length;
  let activeLang = 'Tümü';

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

  // Dil çipleri doğrudan kartlardan üretilir
  const languages = [...new Set(cards.map((card) => card.dataset.lang).filter(Boolean))].sort(
    (a, b) => a.localeCompare(b, 'tr')
  );

  function buildChips() {
    const values = ['Tümü', ...languages];
    chipsBox.innerHTML = '';
    values.forEach((lang) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'chip';
      button.textContent = lang;
      button.setAttribute('aria-pressed', String(lang === activeLang));
      button.addEventListener('click', () => {
        activeLang = lang;
        [...chipsBox.children].forEach((chip) =>
          chip.setAttribute('aria-pressed', String(chip.textContent === lang))
        );
        apply();
      });
      chipsBox.appendChild(button);
    });
  }

  function apply() {
    const query = normalize(input.value.trim());
    let visible = 0;

    cards.forEach((card) => {
      const matchesQuery = !query || (searchIndex.get(card) || '').includes(query);
      const matchesLang = activeLang === 'Tümü' || card.dataset.lang === activeLang;
      const show = matchesQuery && matchesLang;
      card.hidden = !show;
      if (show) visible += 1;
    });

    countEl.textContent = `${visible} / ${total} repo gösteriliyor`;
    if (emptyEl) emptyEl.hidden = visible > 0;
  }

  input.addEventListener('input', apply);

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
