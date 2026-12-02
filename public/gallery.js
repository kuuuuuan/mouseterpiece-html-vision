const styleLabels = {
  monet: '莫內印象派',
  vangogh: '梵谷厚塗風格',
  ukiyoe: '浮世繪版畫',
  bauhaus: '包浩斯幾何',
  inkCyberpunk: '水墨賽博龐克',
  handPaintedAnime: '手繪動畫背景風'
};

const themeLabels = {
  landscape: '風景畫',
  portrait: '肖像畫',
  stillLife: '靜物畫',
  architecture: '超現實建築',
  abstract: '抽象表現'
};

const modelLabels = {
  '@cf/black-forest-labs/flux-2-klein-4b': 'FLUX.2 Klein 4B',
  '@cf/black-forest-labs/flux-2-klein-9b': 'FLUX.2 Klein 9B',
  '@cf/black-forest-labs/flux-2-dev': 'FLUX.2 Dev'
};

const motifLabels = {
  'intricate sparkling starlight and tiny constellations': '星點與微光星芒',
  'shattered geometric glass fragments and floating shards': '幾何碎片與晶體',
  'dense intricate ornamental details and baroque patterns': '繁複紋理與細密裝飾',
  'swirling autumn leaves and fluttering paper notes': '飛舞紙片與落葉'
};

const styleFilter = document.getElementById('style-filter');
const themeFilter = document.getElementById('theme-filter');
const filterAllButton = document.getElementById('filter-all');
const galleryGrid = document.getElementById('gallery-grid');
const galleryMessage = document.getElementById('gallery-message');
const resultCount = document.getElementById('result-count');
const modal = document.getElementById('artwork-modal');
const modalImage = document.getElementById('modal-image');
const modalTitle = document.getElementById('modal-title');
const modalDetails = document.getElementById('modal-details');
const modalCloseButton = document.getElementById('modal-close');

let galleryItems = [];
let previousFocus = null;

function labelFor(labels, value, fallback) {
  return labels[value] || (value ? fallback : '未記錄');
}

function formatDate(value) {
  if (!value) return '未記錄';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? '未記錄'
    : date.toLocaleString('zh-TW', { hour12: false });
}

function formatDistance(value) {
  return `${Number(value || 0).toLocaleString('zh-TW')} px`;
}

function addDetail(label, value, className = '') {
  const item = document.createElement('div');
  item.className = `detail ${className}`.trim();
  const title = document.createElement('dt');
  title.textContent = label;
  const content = document.createElement('dd');
  content.textContent = value || '未記錄';
  item.append(title, content);
  modalDetails.append(item);
}

function addFilterOptions(select, values, labels, fallback) {
  const selectedValue = select.value;
  select.replaceChildren(new Option(select === styleFilter ? '全部風格' : '全部主題', ''));
  for (const value of values) {
    select.add(new Option(labelFor(labels, value, fallback), value));
  }
  if (values.includes(selectedValue)) select.value = selectedValue;
}

function filteredItems() {
  return galleryItems.filter((item) =>
    (!styleFilter.value || item.style === styleFilter.value)
    && (!themeFilter.value || item.theme === themeFilter.value)
  );
}

function updateGallery() {
  const visibleItems = filteredItems();
  galleryGrid.replaceChildren();
  resultCount.textContent = `顯示 ${visibleItems.length} / ${galleryItems.length} 件作品`;
  filterAllButton.setAttribute(
    'aria-pressed',
    String(!styleFilter.value && !themeFilter.value)
  );

  if (visibleItems.length === 0) {
    galleryMessage.hidden = false;
    galleryMessage.className = 'message';
    galleryMessage.textContent = galleryItems.length
      ? '這個篩選條件目前沒有作品，試試其他風格或主題。'
      : '畫廊目前還沒有作品。回到創作工作室完成一次匯出，作品就會掛上牆。';
    return;
  }

  galleryMessage.hidden = true;
  for (const item of visibleItems) {
    const article = document.createElement('article');
    article.className = 'art-card';
    const button = document.createElement('button');
    button.className = 'artwork-open';
    button.type = 'button';
    button.setAttribute('aria-label', `開啟第 ${item.folderName} 號作品資訊`);

    const mat = document.createElement('span');
    mat.className = 'mat';
    const image = document.createElement('img');
    image.src = item.imageUrl;
    image.alt = `${labelFor(themeLabels, item.theme, '其他主題')}作品`;
    image.loading = 'lazy';
    mat.append(image);

    const caption = document.createElement('span');
    caption.className = 'card-caption';
    const title = document.createElement('span');
    title.className = 'card-title';
    title.textContent = labelFor(themeLabels, item.theme, '其他主題');
    const number = document.createElement('span');
    number.className = 'card-number';
    number.textContent = `NO. ${item.folderName.padStart(2, '0')}`;
    caption.append(title, number);

    const metadata = document.createElement('span');
    metadata.className = 'card-meta';
    const styleTag = document.createElement('span');
    styleTag.className = 'tag';
    styleTag.textContent = labelFor(styleLabels, item.style, '其他風格');
    const typeTag = document.createElement('span');
    typeTag.className = 'tag';
    typeTag.textContent = item.imageFilename.includes('_trajectory')
      ? '滑鼠軌跡'
      : `${item.iterationCount} 次生成`;
    metadata.append(styleTag, typeTag);
    button.append(mat, caption, metadata);
    button.addEventListener('click', () => openArtwork(item, button));
    article.append(button);
    galleryGrid.append(article);
  }
}

function openArtwork(item, opener) {
  previousFocus = opener;
  modalTitle.textContent = `作品 ${item.folderName.padStart(2, '0')}`;
  modalImage.src = item.imageUrl;
  modalImage.alt = `${labelFor(themeLabels, item.theme, '其他主題')}作品`;
  modalDetails.replaceChildren();

  const recording = item.recording;
  const metrics = item.metrics;
  const parameters = item.parameters;
  const modelName = item.provider === 'gemini'
    ? 'Gemini Img2Img'
    : labelFor(modelLabels, item.modelId, '其他模型');
  const wheelSummary = [
    metrics.wheelMood || '未記錄',
    `快速 ${metrics.fastWheelCount} 次`,
    `慢速 ${metrics.slowWheelCount} 次`
  ].join(' · ');
  const timeSummary = recording
    ? `${formatDate(recording.startedAt)} → ${formatDate(recording.endedAt)}`
    : '未記錄';

  addDetail('匯出時間', formatDate(item.exportedAt));
  if (item.generatedAt) addDetail('生成時間', formatDate(item.generatedAt));
  addDetail('記錄時段', timeSummary);
  addDetail('藝術家風格', labelFor(styleLabels, item.style, '其他風格'));
  addDetail('主題分類', labelFor(themeLabels, item.theme, '其他主題'));
  addDetail('生圖模型', modelName);
  addDetail('生成階段', item.iterationCount ? `Pass ${item.iterationCount}` : '原始軌跡，尚未生圖');
  addDetail('Guidance', item.guidance === null ? '不適用' : String(item.guidance));
  addDetail('滑鼠移動距離', formatDistance(metrics.totalDistancePx));
  addDetail('點擊次數', `${metrics.clickCount} 次`);
  addDetail('滾輪狀態', wheelSummary);
  addDetail('最長停留與熱點', `${Number(metrics.maxDwellTimeSeconds || 0).toFixed(1)} 秒 · ${metrics.dwellHotspots} 個`);
  addDetail('色相設定', `${parameters.hueMin}° → ${parameters.hueMax}°；${formatDistance(parameters.maxDistancePx)} 達到色相終點`);
  addDetail('互動門檻', `點擊 ${parameters.clickThreshold} 次 · 滾輪 ${parameters.wheelThreshold} · 停留 ${parameters.dwellThresholdSeconds} 秒`);
  addDetail('點擊視覺意象', labelFor(motifLabels, parameters.clickMotif, '其他意象'));
  addDetail('生成提示詞', item.prompt, 'prompt-detail');

  modal.hidden = false;
  modalCloseButton.focus();
}

function closeArtwork() {
  modal.hidden = true;
  modalImage.removeAttribute('src');
  previousFocus?.focus();
}

async function loadGallery() {
  try {
    const securityResponse = await fetch('/api/security-config');
    const securityConfig = await securityResponse.json();
    if (!securityResponse.ok) {
      throw new Error(securityConfig.error || `HTTP ${securityResponse.status}`);
    }
    if (!securityConfig.publicGalleryEnabled) {
      galleryMessage.hidden = false;
      galleryMessage.className = 'message';
      galleryMessage.textContent = '公開模式尚未開放既有作品畫廊。';
      return;
    }

    const response = await fetch('/api/gallery');
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
    if (!Array.isArray(result.items)) throw new Error('畫廊資料格式無效。');

    galleryItems = result.items;
    addFilterOptions(styleFilter, [...new Set(galleryItems.map((item) => item.style).filter(Boolean))], styleLabels, '其他風格');
    addFilterOptions(themeFilter, [...new Set(galleryItems.map((item) => item.theme).filter(Boolean))], themeLabels, '其他主題');
    updateGallery();

    if (result.warnings?.length) {
      galleryMessage.hidden = false;
      galleryMessage.className = 'message error';
      galleryMessage.textContent = `部分資料夾無法顯示：${result.warnings.join(' ')}`;
    }
  } catch (error) {
    console.error('Gallery loading failed:', error);
    galleryMessage.hidden = false;
    galleryMessage.className = 'message error';
    galleryMessage.textContent = `載入畫廊失敗：${error.message}`;
  }
}

styleFilter.addEventListener('change', updateGallery);
themeFilter.addEventListener('change', updateGallery);
filterAllButton.addEventListener('click', () => {
  styleFilter.value = '';
  themeFilter.value = '';
  updateGallery();
});
modalCloseButton.addEventListener('click', closeArtwork);
modal.addEventListener('click', (event) => {
  if (event.target === modal) closeArtwork();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !modal.hidden) closeArtwork();
});

loadGallery();
