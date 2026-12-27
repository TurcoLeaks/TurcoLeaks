// TurcoLeaks Araçlar — Hide Link
// Forum hide etiketi üretir. Saf mantık üstte export edilir (testler için),
// DOM bağlantısı yalnızca tarayıcıda çalışır.

// Yeni forum eklemek için tek yapman gereken buraya bir satır eklemek:
//   x: { label: 'X Forum', open: '[HIDE]', close: '[/HIDE]' },
export const FORUMS = {
  a: { label: 'A Forum', open: '[HIDE]', close: '[/HIDE]' },
  b: { label: 'B Forum', open: '[hide]', close: '[/hide]' },
};

export const GO_TO_LINK_LABEL = 'GO TO LINK';
export const STORAGE_KEY_GO_TO_LINK = 'turcoleaks.hideLink.goToLink';

// Spec: /^https?:\/\/\S+$/i
export function isValidLink(value) {
  return /^https?:\/\/\S+$/i.test(String(value).trim());
}

export function resolveLabel(link, goToLink) {
  return goToLink ? GO_TO_LINK_LABEL : String(link).trim();
}

// Çıktı biçimi: [HIDE][url=LINK]ETİKET[/url][/HIDE]
export function buildHiddenLink(forumKey, link, label) {
  const forum = FORUMS[forumKey];
  if (!forum) throw new Error(`Bilinmeyen forum: ${forumKey}`);
  const clean = String(link).trim();
  return `${forum.open}[url=${clean}]${label}[/url]${forum.close}`;
}

function $(id) {
  return document.getElementById(id);
}

function setFeedback(el, message, ok) {
  el.textContent = message; // innerHTML yerine textContent — kullanıcı girdisi asla HTML'e basılmaz
  el.classList.toggle('ok', ok);
  el.classList.toggle('fail', !ok);
}

// Safari / iOS uyumlu kopyalama:
// 1) Tıklama anında SENKRON execCommand("copy") dene,
// 2) Olmazsa ve isSecureContext ise navigator.clipboard.writeText dene,
// 3) O da olmazsa dürüstçe "Kopyalanamadı, metni elle seç" yaz.
// Başarısızken ASLA "Kopyalandı" yazılmaz.
async function copyToClipboard(textarea, feedbackEl) {
  const text = textarea.value;

  textarea.focus();
  textarea.select();
  try {
    textarea.setSelectionRange(0, text.length);
  } catch {
    /* bazı eski tarayıcılarda setSelectionRange yoksa sessiz geç */
  }

  let copied = false;
  try {
    copied = document.execCommand && document.execCommand('copy');
  } catch {
    copied = false;
  }

  if (!copied && window.isSecureContext) {
    try {
      const clipboard = navigator.clipboard; // erişim bile hata fırlatabilir
      if (clipboard && clipboard.writeText) {
        await clipboard.writeText(text);
        copied = true;
      }
    } catch {
      copied = false;
    }
  }

  setFeedback(
    feedbackEl,
    copied ? 'Kopyalandı ✓' : 'Kopyalanamadı, metni elle seç',
    copied
  );
}

function initHideLink() {
  const linkInput = $('linkInput');
  const linkError = $('linkError');
  const goToLink = $('goToLink');
  const outA = $('outA');
  const outB = $('outB');
  if (!linkInput || !goToLink || !outA || !outB) return; // panel yok (ör. test ortamı)

  // localStorage'dan önceki tercihi geri yükle
  try {
    goToLink.checked = window.localStorage.getItem(STORAGE_KEY_GO_TO_LINK) === '1';
  } catch {
    goToLink.checked = false; // gizli mod vb. — sessizce varsayılana dön
  }

  const update = () => {
    const raw = linkInput.value;
    const trimmed = raw.trim();

    if (trimmed === '') {
      // Boş girdi geçersiz sayılmaz; çıktılar temizlenir, hata gösterilmez
      linkError.hidden = true;
      outA.value = '';
      outB.value = '';
      return;
    }

    if (!isValidLink(trimmed)) {
      linkError.hidden = false;
      outA.value = '';
      outB.value = '';
      return;
    }

    linkError.hidden = true;
    const label = resolveLabel(trimmed, goToLink.checked);
    for (const key of Object.keys(FORUMS)) {
      const target = key === 'a' ? outA : key === 'b' ? outB : null;
      if (target) target.value = buildHiddenLink(key, trimmed, label);
    }
  };

  linkInput.addEventListener('input', update);
  goToLink.addEventListener('change', () => {
    try {
      window.localStorage.setItem(STORAGE_KEY_GO_TO_LINK, goToLink.checked ? '1' : '0');
    } catch {
      /* depolama kapalı — sessiz geç */
    }
    update();
  });

  document.querySelectorAll('.copy-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = $(btn.dataset.target || '');
      const feedback = $(`feedback-${btn.dataset.target || ''}`);
      if (!target || !feedback || !target.value) {
        if (feedback && !target?.value) setFeedback(feedback, 'Önce geçerli bir link yaz', false);
        return;
      }
      copyToClipboard(target, feedback); // async ama tıklama anında SENKRON başlar (execCommand yolu)
    });
  });

  update();
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initHideLink);
  } else {
    initHideLink();
  }
}
