import cors from 'cors';
import dotenv from 'dotenv';
import express from 'express';
import { isIP } from 'node:net';
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(projectRoot, '.env') });

function readPositiveInteger(value, fallback, name) {
  if (value === undefined || value === '') return fallback;
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) {
    throw new Error(`${name} 必須是大於 0 的整數。`);
  }
  return number;
}

const publicMode = process.env.PUBLIC_MODE === 'true';
const turnstileSiteKey = process.env.TURNSTILE_SITE_KEY?.trim() || '';
const turnstileSecretKey = process.env.TURNSTILE_SECRET_KEY?.trim() || '';
const publicHostname = process.env.PUBLIC_HOSTNAME?.trim().toLowerCase() || '';
const publicDailyGenerationLimit = readPositiveInteger(
  process.env.PUBLIC_DAILY_GENERATION_LIMIT,
  5,
  'PUBLIC_DAILY_GENERATION_LIMIT'
);
const publicGenerationCooldownSeconds = readPositiveInteger(
  process.env.PUBLIC_GENERATION_COOLDOWN_SECONDS,
  60,
  'PUBLIC_GENERATION_COOLDOWN_SECONDS'
);
const publicGalleryEnabled = publicMode
  ? process.env.PUBLIC_GALLERY_ENABLED !== 'false'
  : true;

if (publicMode) {
  if (!turnstileSiteKey || !turnstileSecretKey) {
    throw new Error('公開模式需要設定 TURNSTILE_SITE_KEY 與 TURNSTILE_SECRET_KEY。');
  }
  if (!/^[a-z0-9.-]+$/.test(publicHostname)) {
    throw new Error('公開模式需要在 PUBLIC_HOSTNAME 設定有效的網域名稱。');
  }
}

const app = express();
if (publicMode) app.set('trust proxy', 'loopback');
app.use(cors());
const jsonBodyLimit = publicMode ? '5mb' : '10mb';
app.use(express.json({ limit: jsonBodyLimit }));
app.use(express.static(path.join(projectRoot, 'public')));

app.get('/api/security-config', (req, res) => {
  res.json({
    publicMode,
    turnstileSiteKey: publicMode ? turnstileSiteKey : null,
    dailyGenerationLimit: publicMode ? publicDailyGenerationLimit : null,
    publicGalleryEnabled
  });
});

const DEFAULT_CLOUDFLARE_MODELS = [
  '@cf/black-forest-labs/flux-2-klein-4b',
  '@cf/black-forest-labs/flux-2-klein-9b',
  '@cf/black-forest-labs/flux-2-dev'
];

const MODEL_LABELS = {
  '@cf/black-forest-labs/flux-2-klein-4b': 'FLUX.2 [klein] 4B (快速、固定 4 步)',
  '@cf/black-forest-labs/flux-2-klein-9b': 'FLUX.2 [klein] 9B (較高品質、固定 4 步)',
  '@cf/black-forest-labs/flux-2-dev': 'FLUX.2 [dev] (高細節、多圖參考)'
};

const cloudflareModels = (process.env.CF_MODELS || DEFAULT_CLOUDFLARE_MODELS.join(','))
  .split(',')
  .map((modelId) => modelId.trim())
  .filter(Boolean);

if (cloudflareModels.length === 0 || cloudflareModels.some((modelId) => !modelId.startsWith('@cf/'))) {
  throw new Error('CF_MODELS 必須是逗號分隔且以 @cf/ 開頭的 Workers AI 模型 ID。');
}

const defaultCloudflareModel = process.env.CF_DEFAULT_MODEL?.trim() || cloudflareModels[0];
if (!cloudflareModels.includes(defaultCloudflareModel)) {
  throw new Error('CF_DEFAULT_MODEL 必須包含在 CF_MODELS 清單中。');
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function requireSameOrigin(req, res, next) {
  const requestOrigin = req.get('origin');
  const appOrigin = `${req.protocol}://${req.get('host')}`;
  if (requestOrigin && requestOrigin !== appOrigin) {
    return res.status(403).json({ error: '此功能只接受同源請求。' });
  }
  return next();
}

const generationCooldowns = new Map();
const challengeAttemptWindows = new Map();
const generationUsageFile = path.join(projectRoot, '.public-generation-usage.json');
let generationUsageState;
let generationUsageQueue = Promise.resolve();

function getPublicClientIp(req) {
  const remoteAddress = req.socket.remoteAddress || '';
  const isLoopback = remoteAddress === '127.0.0.1'
    || remoteAddress === '::1'
    || remoteAddress === '::ffff:127.0.0.1';
  const cloudflareAddress = req.get('cf-connecting-ip');
  if (publicMode && isLoopback && isIP(cloudflareAddress)) return cloudflareAddress;
  return remoteAddress || 'unknown';
}

function enforceChallengeAttemptLimit(clientIp, res) {
  const now = Date.now();
  const windowMilliseconds = 60 * 1000;
  let window = challengeAttemptWindows.get(clientIp);

  if (!window || now - window.startedAt >= windowMilliseconds) {
    if (challengeAttemptWindows.size >= 10000) {
      for (const [ip, attemptWindow] of challengeAttemptWindows) {
        if (now - attemptWindow.startedAt >= windowMilliseconds) {
          challengeAttemptWindows.delete(ip);
        }
      }
    }
    if (!window && challengeAttemptWindows.size >= 10000) {
      throw new HttpError(503, '目前請求量較大，請稍後再試。');
    }
    window = { startedAt: now, count: 0 };
  }

  if (window.count >= 10) {
    const retryAfter = Math.ceil((windowMilliseconds - (now - window.startedAt)) / 1000);
    res.set('Retry-After', String(retryAfter));
    throw new HttpError(429, '安全驗證嘗試次數過多，請稍後再試。');
  }

  window.count += 1;
  challengeAttemptWindows.set(clientIp, window);
}

function recordGenerationCooldown(clientIp, res) {
  const now = Date.now();
  const cooldownMilliseconds = publicGenerationCooldownSeconds * 1000;
  const previousRequestAt = generationCooldowns.get(clientIp);
  if (previousRequestAt && now - previousRequestAt < cooldownMilliseconds) {
    const retryAfter = Math.ceil((cooldownMilliseconds - (now - previousRequestAt)) / 1000);
    res.set('Retry-After', String(retryAfter));
    throw new HttpError(429, `請稍候 ${retryAfter} 秒後再生圖。`);
  }

  if (generationCooldowns.size >= 10000) {
    for (const [ip, requestedAt] of generationCooldowns) {
      if (now - requestedAt >= cooldownMilliseconds) generationCooldowns.delete(ip);
    }
    if (generationCooldowns.size >= 10000) {
      throw new HttpError(503, '目前請求量較大，請稍後再試。');
    }
  }
  generationCooldowns.set(clientIp, now);
}

async function verifyTurnstileToken(token, clientIp) {
  if (!publicMode) return;
  if (typeof token !== 'string' || token.length === 0 || token.length > 2048) {
    throw new HttpError(403, '請先完成安全驗證。');
  }

  const formData = new URLSearchParams({
    secret: turnstileSecretKey,
    response: token
  });
  if (isIP(clientIp)) formData.set('remoteip', clientIp);

  let response;
  try {
    response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: formData,
      signal: AbortSignal.timeout(5000)
    });
  } catch (error) {
    throw new HttpError(502, `目前無法連線至安全驗證服務：${error.message}`);
  }

  if (!response.ok) {
    throw new HttpError(502, '安全驗證服務目前無法使用，請稍後再試。');
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new HttpError(502, '安全驗證服務回傳了無法解析的資料。');
  }

  if (!result.success
    || result.action !== 'mouseterpiece'
    || typeof result.hostname !== 'string'
    || result.hostname.toLowerCase() !== publicHostname) {
    throw new HttpError(403, '安全驗證失敗或已過期，請重新完成驗證。');
  }
}

async function reserveDailyGeneration() {
  const reservation = generationUsageQueue.then(async () => {
    const today = new Date().toISOString().slice(0, 10);
    if (!generationUsageState) {
      try {
        const savedState = JSON.parse(await readFile(generationUsageFile, 'utf8'));
        if (!/^\d{4}-\d{2}-\d{2}$/.test(savedState.date)
          || !Number.isSafeInteger(savedState.count)
          || savedState.count < 0) {
          throw new Error('公開生圖額度紀錄格式無效。');
        }
        generationUsageState = savedState.date === today
          ? savedState
          : { date: today, count: 0 };
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        generationUsageState = { date: today, count: 0 };
      }
    }

    const currentCount = generationUsageState.date === today
      ? generationUsageState.count
      : 0;
    if (currentCount >= publicDailyGenerationLimit) {
      throw new HttpError(429, '今日公開生圖額度已用完，請明天再試。');
    }

    const nextState = { date: today, count: currentCount + 1 };
    const temporaryFile = `${generationUsageFile}.${process.pid}.tmp`;
    await writeFile(temporaryFile, `${JSON.stringify(nextState)}\n`);
    await rename(temporaryFile, generationUsageFile);
    generationUsageState = nextState;
  });
  generationUsageQueue = reservation.catch(() => {});
  await reservation;
}

function parseImage(imageBase64) {
  if (typeof imageBase64 !== 'string' || !imageBase64.trim()) {
    throw new HttpError(400, 'imageBase64 必須是非空的 Base64 圖片資料。');
  }

  const dataUrlMatch = imageBase64.match(/^data:(image\/[^;]+);base64,([\s\S]+)$/i);
  const base64 = dataUrlMatch ? dataUrlMatch[2] : imageBase64;
  const mimeType = dataUrlMatch ? dataUrlMatch[1] : 'image/png';

  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw new HttpError(400, 'imageBase64 格式無效。');
  }

  const buffer = Buffer.from(base64, 'base64');
  if (buffer.length === 0) {
    throw new HttpError(400, 'imageBase64 不包含有效圖片資料。');
  }

  return { buffer, mimeType, base64 };
}

function getExportRoot() {
  const exportPath = (process.env.EXPORT_DIR?.trim() || 'exports')
    .replaceAll('\\', path.sep);
  const exportRoot = path.resolve(projectRoot, exportPath);
  if (exportRoot === path.parse(exportRoot).root) {
    throw new HttpError(400, 'EXPORT_DIR 不可設定為磁碟根目錄，請指定一個資料夾。');
  }
  return exportRoot;
}

async function createNumberedExportFolder(exportRoot) {
  await mkdir(exportRoot, { recursive: true });
  const entries = await readdir(exportRoot, { withFileTypes: true });
  let nextNumber = entries.reduce((highest, entry) => {
    if (!entry.isDirectory() || !/^\d+$/.test(entry.name)) return highest;
    const number = BigInt(entry.name);
    return number > highest ? number : highest;
  }, 0n) + 1n;

  while (true) {
    const folderName = nextNumber.toString().padStart(2, '0');
    const folderPath = path.join(exportRoot, folderName);
    try {
      await mkdir(folderPath);
      return { folderName, folderPath };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      nextNumber += 1n;
    }
  }
}

function readNumber(value, fallback, name) {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) {
    throw new HttpError(400, `${name} 必須是有效數字。`);
  }
  return number;
}

app.get('/api/models', (req, res) => {
  res.json({
    defaultModel: defaultCloudflareModel,
    models: cloudflareModels.map((id) => ({
      id,
      label: MODEL_LABELS[id] || id
    }))
  });
});

app.get('/api/gallery', requireSameOrigin, async (req, res) => {
  if (publicMode && !publicGalleryEnabled) {
    return res.status(404).json({ error: '公開模式尚未開放作品畫廊。' });
  }
  try {
    const exportRoot = getExportRoot();
    await mkdir(exportRoot, { recursive: true });
    const folders = (await readdir(exportRoot, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && /^\d+$/.test(entry.name))
      .sort((left, right) => {
        const leftNumber = BigInt(left.name);
        const rightNumber = BigInt(right.name);
        return leftNumber < rightNumber ? -1 : leftNumber > rightNumber ? 1 : 0;
      });
    const items = [];
    const warnings = [];

    for (const folder of folders) {
      try {
        const folderPath = path.join(exportRoot, folder.name);
        const recordFiles = (await readdir(folderPath))
          .filter((name) => /^mouseterpiece_record_.*\.json$/.test(name))
          .sort();
        const recordFilename = recordFiles[recordFiles.length - 1];
        if (!recordFilename) {
          warnings.push(`${folder.name}: 找不到實驗紀錄 JSON。`);
          continue;
        }

        const recordPath = path.join(folderPath, recordFilename);
        if (!(await lstat(recordPath)).isFile()) {
          warnings.push(`${folder.name}: 實驗紀錄不是一般檔案。`);
          continue;
        }
        const record = JSON.parse(await readFile(recordPath, 'utf8'));
        const imageFilename = record.imageFilename;
        if (typeof imageFilename !== 'string'
          || !/^mouseterpiece_(?:ai_pass\d+|trajectory)\.png$/.test(imageFilename)) {
          warnings.push(`${folder.name}: 紀錄中的圖片檔名無效。`);
          continue;
        }
        if (!(await lstat(path.join(folderPath, imageFilename))).isFile()) {
          warnings.push(`${folder.name}: 圖片不是一般檔案。`);
          continue;
        }

        const history = Array.isArray(record.generationHistory) ? record.generationHistory : [];
        const latestGeneration = history[history.length - 1] || null;
        const isGeneratedImage = imageFilename.startsWith('mouseterpiece_ai_pass');
        const settings = isGeneratedImage
          ? latestGeneration?.parameters || record.currentSettings || {}
          : record.currentSettings || latestGeneration?.parameters || {};
        const metrics = isGeneratedImage
          ? latestGeneration?.metrics || record.metrics || {}
          : record.metrics || latestGeneration?.metrics || {};
        items.push({
          folderName: folder.name,
          imageFilename,
          imageUrl: `/api/gallery/${encodeURIComponent(folder.name)}/${encodeURIComponent(imageFilename)}`,
          exportedAt: record.exportedAt || latestGeneration?.completedAt || null,
          generatedAt: latestGeneration?.completedAt || latestGeneration?.requestedAt || null,
          style: typeof settings.style === 'string' ? settings.style : '',
          theme: typeof settings.theme === 'string' ? settings.theme : '',
          provider: isGeneratedImage
            ? latestGeneration?.provider || settings.provider || ''
            : settings.provider || '',
          modelId: isGeneratedImage
            ? latestGeneration?.modelId || settings.cloudflareModel || ''
            : settings.cloudflareModel || '',
          guidance: isGeneratedImage
            && typeof latestGeneration?.guidance === 'number'
            && Number.isFinite(latestGeneration.guidance)
            ? latestGeneration.guidance
            : null,
          iterationCount: history.length,
          metrics: {
            totalDistancePx: Number(metrics.totalDistancePx) || 0,
            clickCount: Number(metrics.clickCount) || 0,
            fastWheelCount: Number(metrics.fastWheelCount) || 0,
            slowWheelCount: Number(metrics.slowWheelCount) || 0,
            wheelMood: typeof metrics.wheelMood === 'string' ? metrics.wheelMood : '',
            maxDwellTimeSeconds: Number(metrics.maxDwellTimeSeconds) || 0,
            dwellHotspots: Number(metrics.dwellHotspots) || 0,
            currentHue: Number(metrics.currentHue) || 0
          },
          parameters: {
            maxDistancePx: Number(settings.maxDistancePx) || 0,
            hueMin: Number(settings.hueMin) || 0,
            hueMax: Number(settings.hueMax) || 0,
            clickThreshold: Number(settings.clickThreshold) || 0,
            clickMotif: typeof settings.clickMotif === 'string' ? settings.clickMotif : '',
            wheelThreshold: Number(settings.wheelThreshold) || 0,
            dwellThresholdSeconds: Number(settings.dwellThresholdSeconds) || 0
          },
          prompt: isGeneratedImage
            ? latestGeneration?.prompt || record.prompt?.usedForLatestImage || ''
            : record.prompt?.currentText || '',
          recording: isGeneratedImage
            ? latestGeneration?.recording || record.recording || null
            : record.recording || null
        });
      } catch (error) {
        warnings.push(`${folder.name}: 無法讀取實驗資料（${error.message}）。`);
      }
    }

    return res.json({ items, warnings });
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 500;
    const message = error instanceof HttpError ? error.message : `無法讀取畫廊資料：${error.message}`;
    return res.status(status).json({ error: message });
  }
});

app.get('/api/gallery/:folderName/:fileName', requireSameOrigin, async (req, res) => {
  if (publicMode && !publicGalleryEnabled) {
    return res.status(404).json({ error: '公開模式尚未開放作品畫廊。' });
  }
  const { folderName, fileName } = req.params;
  if (!/^\d+$/.test(folderName)
    || !/^mouseterpiece_(?:ai_pass\d+|trajectory)\.png$/.test(fileName)) {
    return res.status(400).json({ error: '畫廊圖片路徑格式無效。' });
  }

  try {
    const imagePath = path.join(getExportRoot(), folderName, fileName);
    if (!(await lstat(imagePath)).isFile()) {
      return res.status(404).json({ error: '找不到這張畫廊作品。' });
    }
    const image = await readFile(imagePath);
    return res.type('png').set('Cache-Control', 'no-store').send(image);
  } catch (error) {
    if (error.code === 'ENOENT') {
      return res.status(404).json({ error: '找不到這張畫廊作品。' });
    }
    const status = error instanceof HttpError ? error.status : 500;
    const message = error instanceof HttpError ? error.message : `無法讀取畫廊圖片：${error.message}`;
    return res.status(status).json({ error: message });
  }
});

app.post('/api/export', requireSameOrigin, async (req, res) => {
  if (publicMode) {
    return res.status(403).json({ error: '公開模式不允許寫入伺服器端作品資料。' });
  }
  let folderPath;
  try {
    const exportRoot = getExportRoot();

    const { record, imageDataUrl } = req.body ?? {};
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      throw new HttpError(400, 'record 必須是實驗紀錄物件。');
    }
    if (typeof record.imageFilename !== 'string'
      || !/^mouseterpiece_(?:ai_pass\d+|trajectory)\.png$/.test(record.imageFilename)) {
      throw new HttpError(400, 'record.imageFilename 格式無效。');
    }

    const { buffer: image, mimeType } = parseImage(imageDataUrl);
    if (mimeType !== 'image/png') {
      throw new HttpError(400, '匯出圖片必須是 PNG 格式。');
    }

    const { folderName, folderPath: createdFolderPath } = await createNumberedExportFolder(exportRoot);
    folderPath = createdFolderPath;
    const recordFilename = `mouseterpiece_record_${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    const exportRecord = {
      ...record,
      exportFolder: folderName,
      exportPath: folderPath
    };

    try {
      await writeFile(path.join(folderPath, record.imageFilename), image, { flag: 'wx' });
      await writeFile(path.join(folderPath, recordFilename), `${JSON.stringify(exportRecord, null, 2)}\n`, { flag: 'wx' });
    } catch (error) {
      try {
        await rm(folderPath, { recursive: true, force: true });
      } catch (cleanupError) {
        console.error(`Could not clean incomplete experiment export ${folderPath}:`, cleanupError);
      }
      throw error;
    }

    return res.status(201).json({
      folderName,
      folderPath,
      imageFilename: record.imageFilename,
      recordFilename
    });
  } catch (error) {
    if (folderPath && !(error instanceof HttpError)) {
      console.error(`Experiment export failed in ${folderPath}:`, error);
    }
    const status = error instanceof HttpError ? error.status : 500;
    const message = error instanceof HttpError
      ? error.message
      : `無法建立或寫入實驗結果資料夾：${error.message}`;
    return res.status(status).json({ error: message });
  }
});

async function getProviderError(response) {
  const text = await response.text();
  if (!text) return `${response.status} ${response.statusText}`;

  try {
    const body = JSON.parse(text);
    const messages = body.errors?.map((error) => error.message).filter(Boolean);
    return messages?.join('; ') || body.error?.message || body.error || text;
  } catch {
    return text.slice(0, 1000);
  }
}

async function getCloudflareImageUrl(response) {
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    let result;
    try {
      result = await response.json();
    } catch {
      throw new HttpError(502, 'Cloudflare Workers AI 回傳了無法解析的 JSON。');
    }

    const imageBase64 = result.result?.image || result.image;
    if (typeof imageBase64 !== 'string' || !imageBase64) {
      throw new HttpError(502, 'Cloudflare Workers AI 的 JSON 回應中沒有圖片資料。');
    }
    return imageBase64.startsWith('data:image/')
      ? imageBase64
      : `data:image/png;base64,${imageBase64}`;
  }

  const imageBuffer = Buffer.from(await response.arrayBuffer());
  if (!imageBuffer.length) {
    throw new HttpError(502, 'Cloudflare Workers AI 回傳了空白圖片。');
  }
  const mimeType = contentType.startsWith('image/') ? contentType.split(';')[0] : 'image/png';
  return `data:${mimeType};base64,${imageBuffer.toString('base64')}`;
}

async function requestProvider(url, options, providerName) {
  try {
    return await fetch(url, options);
  } catch (error) {
    throw new HttpError(502, `${providerName} 連線失敗：${error.message}`);
  }
}

app.post('/api/generate', async (req, res) => {
  try {
    const clientIp = publicMode ? getPublicClientIp(req) : null;
    if (publicMode) {
      enforceChallengeAttemptLimit(clientIp, res);
      await verifyTurnstileToken(req.body?.turnstileToken, clientIp);
    }

    const {
      provider,
      modelId: requestedModelId,
      imageBase64,
      prompt,
      negativePrompt = '',
      guidance: requestedGuidance
    } = req.body ?? {};

    if (provider !== 'cloudflare' && provider !== 'gemini') {
      throw new HttpError(400, 'provider 必須是 cloudflare 或 gemini。');
    }
    if (typeof prompt !== 'string' || !prompt.trim()) {
      throw new HttpError(400, 'prompt 不可為空。');
    }
    if (typeof negativePrompt !== 'string') {
      throw new HttpError(400, 'negativePrompt 必須是文字。');
    }

    const { buffer: image, mimeType, base64 } = parseImage(imageBase64);
    const guidance = readNumber(requestedGuidance, 7.5, 'guidance');

    if (provider === 'cloudflare') {
      const { CF_ACCOUNT_ID, CF_API_TOKEN } = process.env;
      if (!CF_ACCOUNT_ID || !CF_API_TOKEN) {
        throw new HttpError(500, 'Cloudflare 尚未設定，請在 .env 設定 CF_ACCOUNT_ID 與 CF_API_TOKEN。');
      }

      const modelId = requestedModelId || defaultCloudflareModel;
      if (typeof modelId !== 'string' || !cloudflareModels.includes(modelId)) {
        throw new HttpError(400, '所選 Cloudflare 模型未列於 CF_MODELS 設定中。');
      }

      const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(CF_ACCOUNT_ID)}/ai/run/${modelId}`;
      const formData = new FormData();
      formData.set('prompt', prompt.trim());
      formData.set('input_image_0', new Blob([image], { type: mimeType }), 'input.png');
      formData.set('guidance', String(guidance));

      if (publicMode) {
        recordGenerationCooldown(clientIp, res);
        await reserveDailyGeneration();
      }
      const response = await requestProvider(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${CF_API_TOKEN}`
        },
        body: formData
      });

      if (!response.ok) {
        const detail = await getProviderError(response);
        const status = response.status >= 400 && response.status <= 599 ? response.status : 502;
        throw new HttpError(status, `Cloudflare Workers AI 回應錯誤：${detail}`);
      }

      return res.json({ imageUrl: await getCloudflareImageUrl(response) });
    }

    const { GEMINI_API_KEY } = process.env;
    if (!GEMINI_API_KEY) {
      throw new HttpError(500, 'Gemini 尚未設定，請在 .env 設定 GEMINI_API_KEY。');
    }

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-image:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
    const instruction = [
      'Interpret the image as the compositional skeleton and energy flow of an artwork. Transform and refine it into a cohesive, richly detailed visual artwork.',
      `Style and theme: ${prompt.trim()}`,
      negativePrompt.trim() ? `Avoid: ${negativePrompt.trim()}` : ''
    ].filter(Boolean).join(' ');
    if (publicMode) {
      recordGenerationCooldown(clientIp, res);
      await reserveDailyGeneration();
    }
    const response = await requestProvider(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{
          role: 'user',
          parts: [
            { text: instruction },
            { inlineData: { mimeType, data: base64 } }
          ]
        }],
        generationConfig: { responseModalities: ['IMAGE'] }
      })
    });

    if (!response.ok) {
      const detail = await getProviderError(response);
      const status = response.status >= 400 && response.status <= 599 ? response.status : 502;
      throw new HttpError(status, `Gemini 回應錯誤：${detail}`);
    }

    let result;
    try {
      result = await response.json();
    } catch {
      throw new HttpError(502, 'Gemini 回傳了無法解析的 JSON。');
    }
    const imagePart = result.candidates?.[0]?.content?.parts?.find((part) => part.inlineData?.data);
    if (!imagePart) {
      throw new HttpError(502, 'Gemini 未回傳圖片資料。');
    }
    const outputMimeType = imagePart.inlineData.mimeType || 'image/png';
    return res.json({
      imageUrl: `data:${outputMimeType};base64,${imagePart.inlineData.data}`
    });
  } catch (error) {
    const status = error instanceof HttpError ? error.status : 500;
    const message = error instanceof HttpError ? error.message : '生圖服務發生未預期錯誤。';
    if (!(error instanceof HttpError)) console.error('Image generation failed:', error);
    return res.status(status).json({ error: message });
  }
});

app.use((error, req, res, next) => {
  if (error.type === 'entity.too.large') {
    const bodyLimit = publicMode ? '5MB' : '10MB';
    return res.status(413).json({ error: `請求內容過大，JSON body 上限為 ${bodyLimit}。` });
  }
  if (error instanceof SyntaxError && 'body' in error) {
    return res.status(400).json({ error: '請求內容不是有效的 JSON。' });
  }
  console.error('Request failed:', error);
  return res.status(500).json({ error: '伺服器處理請求時發生錯誤。' });
});

const port = Number(process.env.PORT) || 3000;
const listenHost = publicMode ? '127.0.0.1' : undefined;
app.listen(port, listenHost, () => {
  console.log(`Mouseterpiece Lab listening on http://localhost:${port}`);
});
