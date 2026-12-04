import { getProxyTargets, getImageTaskPollTarget } from '@/lib/image-provider-routing.server';
import { observeImageTask, type ImageTaskBinding } from '@/lib/image-task-result';
import { createServiceRoleSupabaseClient, type Json } from '@/lib/supabase';
import OpenAI from 'openai';
import { GoogleGenAI, Modality } from '@google/genai';
import { createHash, randomUUID } from 'node:crypto';
import { validImageSubmission, type ImageSubmission } from '@/lib/image-submission';
import { NextRequest, NextResponse } from 'next/server';
import { isNotAuthenticatedError, requireUser } from '@/lib/require-user';
import { consumeCredits, refundCredits } from '@/lib/credits';
import { getImageModelDefinition, isImageModelId, type ImageModelId } from '@/lib/image-models';
import { isImageModelResolutionError, resolveImageUpstreamModel } from '@/lib/image-model-routing';
import { imageGenerationContract, matchesGenerationPrice, type ExpectedGenerationPrice } from '@/lib/generation-contract';
import { isImagePriceUnavailableError, type ImagePriceQuote } from '@/lib/image-pricing';
import { gptImageBackupKeyForModel, isDoodleverseGateway, isGatewayPreDispatchFailure } from '@/lib/image-gateway-routing';
import { enforceUserRateLimit, isAiToolRequestError, readLimitedJson } from '@/lib/ai-tool-request-guards';
import { acquireAiExecution, finalizeAiBudget, isAiSafetyError, reserveAiBudget } from '@/lib/ai-safety';
import { collectImageResponseCandidates, detectBase64ImageMimeType } from '@/lib/image-response-candidates';
import { saveCanvasAsset } from '@/lib/canvas-asset-server';
import {
  buildImageApiEndpoint,
  buildNanoBananaGenerationBody,
  resolveImageApiKind,
} from '@/lib/image-upstream-request';

type GeminiProvider = 'proxy' | 'official' | 'auto';
type ModelVariant = ImageModelId;
type ImageEditMode = 'generate' | 'relight' | 'restyle' | 'background' | 'enhance' | 'angle';
type SupportedAspectRatio = 'auto' | '4:3' | '8:1' | '1:1' | '3:2' | '1:8' | '9:16' | '2:3' | '4:1' | '16:9' | '4:5' | '1:4' | '3:4' | '5:4' | '21:9' | '9:21' | '2:1' | '1:2';
type SupportedResolution = '1K' | '2K' | '3K' | '4K';
const GENERATION_DEBUG_LOGS_ENABLED = process.env.GENERATION_DEBUG_LOGS === 'true';

function logGenerationDebug(event: string, details: Record<string, unknown>) {
  if (!GENERATION_DEBUG_LOGS_ENABLED) return;
  console.info(`[generate-image] ${event}`, details);
}

function getSafeErrorLogDetails(error: unknown) {
  if (!error || typeof error !== 'object') return { name: typeof error };
  const candidate = error as { name?: unknown; code?: unknown; status?: unknown };
  return {
    name: typeof candidate.name === 'string' ? candidate.name : 'Error',
    code: typeof candidate.code === 'string' || typeof candidate.code === 'number' ? candidate.code : undefined,
    status: typeof candidate.status === 'number' ? candidate.status : undefined,
  };
}

class KnownUpstreamFailureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KnownUpstreamFailureError';
  }
}

function isKnownUpstreamFailure(error: unknown) {
  if (error instanceof KnownUpstreamFailureError) return true;
  return Boolean(
    error
    && typeof error === 'object'
    && typeof (error as { status?: unknown }).status === 'number'
  );
}

type OfficialImageSizeValidationResult =
  | { ok: true; width: number; height: number; pixels: number }
  | { ok: false; reason: string };

interface GeminiInlineDataPart {
  inlineData?: {
    data?: string;
    mimeType?: string;
  };
  inline_data?: {
    data?: string;
    mime_type?: string;
  };
}

interface GeminiOfficialResponse {
  candidates?: Array<{
    content?: {
      parts?: GeminiInlineDataPart[];
    };
  }>;
  text?: string;
}

interface GeminiMessage {
  content?: string | null;
  parts?: GeminiInlineDataPart[];
}

interface GeminiChatCompletion {
  choices?: Array<{
    message?: GeminiMessage & {
      content?: string | Array<{
        type?: string;
        text?: string;
        image_url?: { url?: string };
        url?: string;
        b64_json?: string;
        image_base64?: string;
      }> | null;
    };
  }>;
  data?: Array<{
    url?: string;
    b64_json?: string;
  }>;
  images?: Array<{
    url?: string;
    b64_json?: string;
  }>;
}

interface GenerateImagePayload {
  backgroundFill?: import('@/lib/image-background-fill').BackgroundFillInput;
  submission?: ImageSubmission;
  expectedPrice?: ExpectedGenerationPrice;
  requestId?: string;
  prompt: string;
  referenceImage?: string;
  referenceImages?: string[];
  resolution?: SupportedResolution;
  aspectRatio?: SupportedAspectRatio;
  modelVariant?: ModelVariant;
  editMode?: ImageEditMode;
  officialOptions?: {
    quality?: 'auto' | 'high' | 'medium' | 'low';
    background?: 'auto' | 'transparent' | 'opaque';
    outputFormat?: 'png' | 'jpeg' | 'webp';
    moderation?: 'auto' | 'low';
  };
  relight?: {
    viewMode?: 'perspective' | 'front';
    lightType?: 'main';
    presetDirection?: 'left' | 'right' | 'top' | 'bottom' | 'front' | 'back';
    azimuth?: number;
    elevation?: number;
    intensity?: number;
    color?: string;
  };
}

interface NormalizedReferenceImage {
  kind: 'url' | 'inline';
  url?: string;
  data?: string;
  mimeType?: string;
}

function getProvider(): GeminiProvider {
  const provider = (process.env.GEMINI_PROVIDER || 'proxy').toLowerCase();
  if (provider === 'official' || provider === 'auto') return provider;
  return 'proxy';
}

function buildRelightPrompt(prompt: string, relight?: GenerateImagePayload['relight']) {
  if (!relight) return prompt;

  const intensity = Math.max(0, Math.min(1, relight.intensity ?? 0.3));
  const color = (relight.color || '#FFFFFF').toUpperCase();

  return [
    prompt,
    '',
    '[Relighting controls]',
    `View: ${relight.viewMode || 'perspective'}.`,
    `Primary light direction: ${relight.presetDirection || 'front'}; azimuth ${relight.azimuth ?? 0} degrees; elevation ${relight.elevation ?? 0} degrees.`,
    `Primary light intensity: ${intensity.toFixed(2)}; color: ${color}.`,
    'Preserve the subject identity, geometry, framing, materials, and composition. Change only lighting direction, illumination color, highlight and shadow balance, and atmosphere.',
  ].join('\n');
}

function buildPrompt(prompt: string, resolution: SupportedResolution, aspectRatio: SupportedAspectRatio) {
  const aspectRatioInstruction = aspectRatio === 'auto'
    ? 'Choose the most suitable aspect ratio automatically based on the prompt and composition.'
    : `Generate the image in ${aspectRatio} aspect ratio.`;
  const resolutionInstruction = resolution === '4K'
    ? 'Target a high-detail 4K-style composition.'
    : resolution === '3K'
      ? 'Target a high-detail 3K-style composition.'
    : resolution === '2K'
      ? 'Target a high-detail 2K-style composition.'
      : 'Target a clear 1K-style composition.';

  return `${prompt}\n\n${aspectRatioInstruction}\n${resolutionInstruction}`;
}

function normalizeReferenceImage(referenceImage?: string): NormalizedReferenceImage | undefined {
  if (!referenceImage) return undefined;

  const trimmed = referenceImage.trim();
  if (!trimmed) return undefined;

  if (/^https?:\/\//i.test(trimmed)) {
    return {
      kind: 'url',
      url: trimmed,
    };
  }

  const dataUrlMatch = trimmed.match(/^data:(image\/[^;]+);base64,(.+)$/i);
  if (dataUrlMatch) {
    return {
      kind: 'inline',
      mimeType: dataUrlMatch[1],
      data: dataUrlMatch[2],
    };
  }

  return {
    kind: 'inline',
    mimeType: 'image/jpeg',
    data: trimmed,
  };
}

function normalizeReferenceImages(referenceImages?: string[], referenceImage?: string) {
  const normalized = (referenceImages || [])
    .map((image) => normalizeReferenceImage(image))
    .filter(Boolean) as NormalizedReferenceImage[];

  if (normalized.length > 0) return normalized.slice(0, 4);

  const single = normalizeReferenceImage(referenceImage);
  return single ? [single] : [];
}

const GPT_IMAGE_2_DEFAULT_ASPECT_RATIOS: SupportedAspectRatio[] = ['1:1', '4:3', '3:4', '16:9', '9:16', '3:2', '2:3', '21:9'];
const DEFAULT_GPT_IMAGE_2_POLL_INTERVAL_MS = Number(process.env.GEMINI_PROXY_GPT_IMAGE_2_POLL_INTERVAL_MS || 3000);
const DEFAULT_GPT_IMAGE_2_POLL_TIMEOUT_MS = Number(process.env.GEMINI_PROXY_GPT_IMAGE_2_POLL_TIMEOUT_MS || 300000);
const DEFAULT_PROMPT_TRANSLATION_TIMEOUT_MS = Number(process.env.GEMINI_PROXY_PROMPT_TRANSLATION_TIMEOUT_MS || 8000);
// Stay below the production reverse proxy's 600-second timeout so there is
// still time to download and return the generated image to the canvas.
const DEFAULT_PROXY_IMAGE_TIMEOUT_MS = Number(process.env.GEMINI_PROXY_IMAGE_TIMEOUT_MS || 540000);
const DEFAULT_FETCH_IMAGE_TIMEOUT_MS = Number(process.env.GENERATED_IMAGE_FETCH_TIMEOUT_MS || 30000);
const MAX_GENERATED_IMAGE_DOWNLOAD_BYTES = 32 * 1024 * 1024;
const GPT_IMAGE_2_OFFICIAL_SIZE_MAP: Record<string, string> = {
  '1:1|1K': '1024x1024',
  '1:1|2K': '2048x2048',
  '1:1|4K': '2880x2880',
  '16:9|1K': '1280x720',
  '16:9|2K': '2560x1440',
  '16:9|4K': '3840x2160',
  '9:16|1K': '720x1280',
  '9:16|2K': '1440x2560',
  '9:16|4K': '2160x3840',
  '4:3|1K': '1152x864',
  '4:3|2K': '2304x1728',
  '4:3|4K': '3264x2448',
  '3:4|1K': '864x1152',
  '3:4|2K': '1728x2304',
  '3:4|4K': '2448x3264',
  '3:2|1K': '1248x832',
  '3:2|2K': '2496x1664',
  '3:2|4K': '3504x2336',
  '2:3|1K': '832x1248',
  '2:3|2K': '1664x2496',
  '2:3|4K': '2336x3504',
  '5:4|1K': '1120x896',
  '5:4|2K': '2240x1792',
  '5:4|4K': '3200x2560',
  '4:5|1K': '896x1120',
  '4:5|2K': '1792x2240',
  '4:5|4K': '2560x3200',
  '21:9|1K': '1456x624',
  '21:9|2K': '3024x1296',
  '21:9|4K': '3696x1584',
  '9:21|1K': '624x1456',
  '9:21|2K': '1296x3024',
  '9:21|4K': '1584x3696',
  '2:1|1K': '2048x1024',
  '2:1|2K': '2688x1344',
  '2:1|4K': '3840x1920',
  '1:2|1K': '1024x2048',
  '1:2|2K': '1344x2688',
  '1:2|4K': '1920x3840',
};

function buildTimeoutSignal(timeoutMs: number, parentSignal?: AbortSignal) {
  let timeoutSignal: AbortSignal;
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    timeoutSignal = AbortSignal.timeout(timeoutMs);
  } else {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new Error(`Timed out after ${Math.round(timeoutMs / 1000)}s`)), timeoutMs);
    timeoutSignal = controller.signal;
  }
  return parentSignal ? AbortSignal.any([parentSignal, timeoutSignal]) : timeoutSignal;
}

function referenceImagesToApiValues(references: NormalizedReferenceImage[]) {
  return references.map((reference) => reference.kind === 'url'
    ? reference.url!
    : `data:${reference.mimeType || 'image/jpeg'};base64,${reference.data || ''}`);
}

function waitForAbortableDelay(delayMs: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error('Request cancelled'));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, delayMs);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason instanceof Error ? signal.reason : new Error('Request cancelled'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function normalizeAspectRatioForGptImage2(aspectRatio: SupportedAspectRatio | undefined) {
  if (aspectRatio && aspectRatio !== 'auto') {
    return aspectRatio;
  }

  return '1:1';
}

function getOfficialGptImage2Size(
  aspectRatio: SupportedAspectRatio,
  resolution: SupportedResolution,
) {
  return GPT_IMAGE_2_OFFICIAL_SIZE_MAP[`${aspectRatio}|${resolution}`] || '1024x1024';
}

function validateOfficialGptImage2Size(size: string): OfficialImageSizeValidationResult {
  const match = size.match(/^(\d+)x(\d+)$/);
  if (!match) {
    return { ok: false, reason: '官方 gpt-image-2 size 格式无效，必须为 宽x高' };
  }

  const width = Number(match[1]);
  const height = Number(match[2]);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { ok: false, reason: '官方 gpt-image-2 size 宽高必须为正整数' };
  }

  const longEdge = Math.max(width, height);
  const shortEdge = Math.min(width, height);
  const pixels = width * height;

  if (longEdge > 3840) {
    return { ok: false, reason: `官方 gpt-image-2 size 长边超限: ${size} (最大 3840)` };
  }

  if (longEdge / shortEdge > 3) {
    return { ok: false, reason: `官方 gpt-image-2 size 比例超限: ${size} (最大 3:1)` };
  }

  if (pixels < 655360 || pixels > 8294400) {
    return { ok: false, reason: `官方 gpt-image-2 size 像素数超限: ${size} (${pixels})` };
  }

  return { ok: true, width, height, pixels };
}





class GatewayPreDispatchFailureError extends KnownUpstreamFailureError {}



function extractImageFromGeminiResponse(response: GeminiOfficialResponse, baseResult: Record<string, unknown>) {
  const candidates = response?.candidates || [];
  for (const candidate of candidates) {
    const responseParts = candidate?.content?.parts || [];

    for (const part of responseParts) {
      const inlineData = part?.inlineData;
      const inlineDataSnakeCase = part?.inline_data;
      const imageData = inlineData?.data || inlineDataSnakeCase?.data;
      if (imageData) {
        const mimeType = inlineData?.mimeType || inlineDataSnakeCase?.mime_type || 'image/png';
        return {
          imageData: `data:${mimeType};base64,${imageData}`,
          textResponse: '',
          ...baseResult,
        };
      }
    }
  }

  const responseText = typeof response?.text === 'string' ? response.text.trim() : '';
  if (responseText) {
    throw new Error(`Gemini 返回了文字而非图片: ${responseText.slice(0, 300)}`);
  }

  throw new Error('No image data in Gemini response');
}

async function fetchImageUrlAsDataUrl(imageUrl: string, signal?: AbortSignal) {
  const upstreamResponse = await fetch(imageUrl, {
    signal: buildTimeoutSignal(DEFAULT_FETCH_IMAGE_TIMEOUT_MS, signal),
  });
  if (!upstreamResponse.ok) {
    throw new Error(`Failed to fetch generated image URL (${upstreamResponse.status} ${upstreamResponse.statusText})`);
  }

  const declaredLength = Number(upstreamResponse.headers.get('content-length') || 0);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_GENERATED_IMAGE_DOWNLOAD_BYTES) {
    await upstreamResponse.body?.cancel().catch(() => undefined);
    throw new Error('Generated image exceeds the 32 MiB download limit');
  }

  const contentType = (upstreamResponse.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const mayNeedContentSniffing = !contentType || contentType === 'application/octet-stream';
  if (!contentType.startsWith('image/') && !mayNeedContentSniffing) {
    await upstreamResponse.body?.cancel().catch(() => undefined);
    throw new Error(`Generated image URL returned a non-image response (${contentType})`);
  }

  const arrayBuffer = await upstreamResponse.arrayBuffer();
  if (arrayBuffer.byteLength > MAX_GENERATED_IMAGE_DOWNLOAD_BYTES) {
    throw new Error('Generated image exceeds the 32 MiB download limit');
  }
  const bytes = new Uint8Array(arrayBuffer);
  const sniffedContentType = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    ? 'image/png'
    : bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
      ? 'image/jpeg'
      : bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38
        ? 'image/gif'
        : bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
          && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
          ? 'image/webp'
          : undefined;
  const resolvedContentType = contentType.startsWith('image/') ? contentType : sniffedContentType;
  if (!resolvedContentType) {
    throw new Error('Generated image response has an unsupported or invalid file signature');
  }
  const base64Data = Buffer.from(arrayBuffer).toString('base64');
  return `data:${resolvedContentType};base64,${base64Data}`;
}

async function extractImageFromProxyResponse(response: GeminiChatCompletion, baseResult: Record<string, unknown>, signal?: AbortSignal) {
  try {
    logGenerationDebug('proxy response summary', {
      proxyTarget: baseResult.proxyTarget,
      providerMode: baseResult.providerMode,
      model: baseResult.model,
      topLevelKeys: Object.keys((response || {}) as Record<string, unknown>),
      hasChoices: Array.isArray(response?.choices),
      hasData: Array.isArray(response?.data),
      hasImages: Array.isArray(response?.images),
      messageContentType: Array.isArray(response?.choices?.[0]?.message?.content)
        ? 'array'
        : typeof response?.choices?.[0]?.message?.content,
      hasParts: Array.isArray(response?.choices?.[0]?.message?.parts),
    });
  } catch {
    // ignore logging issues
  }
  const responseCandidates = collectImageResponseCandidates(response);
  let lastCandidateDownloadError: unknown;
  for (const candidate of responseCandidates) {
    if (candidate.kind === 'data-url') {
      return { imageData: candidate.value, textResponse: '', ...baseResult };
    }
    if (candidate.kind === 'base64') {
      return {
        imageData: `data:${candidate.mimeType};base64,${candidate.value}`,
        textResponse: '',
        ...baseResult,
      };
    }
    try {
      return {
        imageData: await fetchImageUrlAsDataUrl(candidate.value, signal),
        textResponse: '',
        ...baseResult,
      };
    } catch (error) {
      if (signal?.aborted) throw error;
      lastCandidateDownloadError = error;
    }
  }
  if (lastCandidateDownloadError) {
    throw new Error('Model returned image links, but none could be downloaded', {
      cause: lastCandidateDownloadError,
    });
  }

  const parts = response.choices?.[0]?.message?.parts;
  if (parts && Array.isArray(parts)) {
    for (const part of parts) {
      if (part.inlineData?.data) {
        const mimeType = part.inlineData.mimeType || 'image/png';
        return {
          imageData: `data:${mimeType};base64,${part.inlineData.data}`,
          textResponse: '',
          ...baseResult,
        };
      }
    }
  }

  const directB64 = response.data?.[0]?.b64_json || response.images?.[0]?.b64_json;
  if (directB64) {
    return {
      imageData: `data:${detectBase64ImageMimeType(directB64)};base64,${directB64}`,
      textResponse: '',
      ...baseResult,
    };
  }

  const directUrl = response.data?.[0]?.url || response.images?.[0]?.url;
  if (directUrl) {
    return {
      imageData: await fetchImageUrlAsDataUrl(directUrl, signal),
      textResponse: '',
      ...baseResult,
    };
  }

  const messageContent = response.choices?.[0]?.message?.content;

  if (Array.isArray(messageContent)) {
    for (const item of messageContent) {
      const imageUrl = item?.image_url?.url || item?.url;
      const b64 = item?.b64_json || item?.image_base64;
      if (imageUrl) {
        return {
          imageData: await fetchImageUrlAsDataUrl(imageUrl, signal),
          textResponse: '',
          ...baseResult,
        };
      }
      if (b64) {
        return {
          imageData: `data:${detectBase64ImageMimeType(b64)};base64,${b64}`,
          textResponse: '',
          ...baseResult,
        };
      }
    }
    throw new Error(`模型返回了结构化内容但未找到图片数据: ${JSON.stringify(messageContent).slice(0, 500)}`);
  }

  if (typeof messageContent === 'string' && messageContent) {
    const base64Match = messageContent.match(/data:image\/[^;]+;base64,[A-Za-z0-9+/=]+/);
    if (base64Match) {
      return {
        imageData: base64Match[0],
        textResponse: '',
        ...baseResult,
      };
    }

    const urlMatch = messageContent.match(/https?:\/\/[^\s\)]+\.(jpg|jpeg|png|webp|gif)/i);
    if (urlMatch) {
      return {
        imageData: await fetchImageUrlAsDataUrl(urlMatch[0], signal),
        textResponse: '',
        ...baseResult,
      };
    }

    const trimmed = messageContent.trim();
    if (trimmed.length > 200 && !/\s/.test(trimmed)) {
      return {
        imageData: `data:${detectBase64ImageMimeType(trimmed)};base64,${trimmed}`,
        textResponse: '',
        ...baseResult,
      };
    }

    throw new Error(`模型返回了文字而非图片: ${messageContent.slice(0, 300)}`);
  }

  throw new Error('No image data in proxy response');
}

async function persistGeneratedImageResult(userId: string, result: Record<string, unknown>) {
  const imageData = typeof result.imageData === 'string' ? result.imageData : '';
  const match = /^data:(image\/[\w.+-]+);base64,(.+)$/i.exec(imageData);
  if (!match) return result;

  try {
    const bytes = Uint8Array.from(Buffer.from(match[2], 'base64'));
    const asset = await saveCanvasAsset(userId, bytes);
    return {
      ...result,
      imageData: asset.url,
      imageAsset: {
        contentType: asset.contentType,
        fileName: asset.fileName,
        size: asset.size,
      },
    };
  } catch (error) {
    // Preserve the generated result when local storage is temporarily full or
    // unavailable. The browser can still persist the inline fallback itself.
    console.warn('[generate-image] generated image could not be persisted locally', getSafeErrorLogDetails(error));
    return result;
  }
}

async function maybeTranslatePromptWithProxy(prompt: string, signal: AbortSignal) {
  const hasChinese = /[\u4e00-\u9fff]/.test(prompt);
  const targets = getProxyTargets();

  if (process.env.GEMINI_PROXY_TRANSLATE_PROMPT !== 'true' || !hasChinese || targets.length === 0) {
    return prompt;
  }

  try {
    const client = new OpenAI({ apiKey: targets[0].apiKey, baseURL: targets[0].baseURL });
    const translateRes = await client.chat.completions.create({
        model: process.env.GEMINI_PROXY_PROMPT_TRANSLATION_MODEL || 'gpt-4o',
        messages: [
          {
            role: 'user',
            content: `Translate the following image generation prompt to English. Only return the translated prompt, nothing else:\n${prompt}`,
          },
        ],
      }, { signal: buildTimeoutSignal(DEFAULT_PROMPT_TRANSLATION_TIMEOUT_MS, signal) });
    return translateRes.choices?.[0]?.message?.content?.trim() || prompt;
  } catch (error) {
    if (signal.aborted) throw error;
    logGenerationDebug('prompt translation skipped', getSafeErrorLogDetails(error));
    return prompt;
  }
}

async function pollGptImage2Task(params: {
  baseURL: string;
  apiKey: string;
  model: string;
  taskId: string;
  signal: AbortSignal;
  timeoutMs?: number;
  intervalMs?: number;
}) {
  const {
    baseURL,
    apiKey,
    model,
    taskId,
    signal,
    timeoutMs = DEFAULT_GPT_IMAGE_2_POLL_TIMEOUT_MS,
    intervalMs = DEFAULT_GPT_IMAGE_2_POLL_INTERVAL_MS,
  } = params;
  const queryUrl = `${baseURL.replace(/\/+$/, '')}/images/tasks/${encodeURIComponent(taskId)}`
    + (isDoodleverseGateway(baseURL) ? `?model=${encodeURIComponent(model)}` : '');
  const startedAt = Date.now();
  let attemptCount = 0;
  let lastPayload: unknown = null;

  while (Date.now() - startedAt < timeoutMs) {
    attemptCount += 1;
    await waitForAbortableDelay(intervalMs, signal);

    const statusResponse = await fetch(queryUrl, {
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      cache: 'no-store',
      signal,
    });

    const rawText = await statusResponse.text();
    if (!statusResponse.ok) {
      throw new Error(`gpt-image-2 task poll failed (${statusResponse.status}): ${rawText.slice(0, 500)}`);
    }

    let statusPayload: Record<string, unknown>;
    try {
      statusPayload = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      throw new Error(`gpt-image-2 task poll returned non-JSON: ${rawText.slice(0, 500)}`);
    }

    lastPayload = statusPayload;
    const inner = typeof statusPayload.data === 'object' && statusPayload.data !== null
      ? statusPayload.data as Record<string, unknown>
      : {};
    const status = typeof inner.status === 'string' ? inner.status : '';

    if (status === 'SUCCESS' && observeImageTask(statusPayload).state === 'succeeded') {
      const nested = typeof inner.data === 'object' && inner.data !== null
        ? inner.data as GeminiChatCompletion
        : { data: [] } as GeminiChatCompletion;
      return {
        response: nested,
        taskPayload: statusPayload,
        pollMetadata: {
          taskId,
          status,
          intervalMs,
          timeoutMs,
          attemptCount,
          durationMs: Date.now() - startedAt,
          completedAt: new Date().toISOString(),
        },
      };
    }

    if (status === 'FAILURE') {
      const failReason = typeof inner.fail_reason === 'string' ? inner.fail_reason : 'Unknown error';
      throw new KnownUpstreamFailureError(`gpt-image-2 task failed: ${failReason}`);
    }
  }

  throw new Error(`gpt-image-2 task timed out after ${Math.round(timeoutMs / 1000)}s: ${JSON.stringify(lastPayload).slice(0, 500)}`);
}

async function buildOfficialGptImage2FormData(params: {
  prompt: string;
  references: NormalizedReferenceImage[];
  size: string;
  model: string;
  quality?: 'auto' | 'high' | 'medium' | 'low';
  background?: 'auto' | 'transparent' | 'opaque';
  outputFormat?: 'png' | 'jpeg' | 'webp';
  moderation?: 'auto' | 'low';
  signal: AbortSignal;
}) {
  const formData = new FormData();
  formData.append('prompt', params.prompt);
  formData.append('model', params.model);
  formData.append('n', '1');
  formData.append('quality', params.quality || 'auto');
  formData.append('moderation', params.moderation || 'auto');
  formData.append('size', params.size);

  if (params.background && params.background !== 'auto') {
    formData.append('background', params.background);
  }

  if (params.outputFormat && params.outputFormat !== 'png') {
    formData.append('output_format', params.outputFormat);
  }

  if (params.references.length === 0) {
    throw new Error('GPT Image 2 改图接口缺少参考图');
  }

  for (const [index, reference] of params.references.entries()) {
    let mimeType = reference.mimeType || 'image/png';
    let buffer: Buffer;
    if (reference.data) {
      buffer = Buffer.from(reference.data, 'base64');
    } else if (reference.url) {
      const dataUrl = await fetchImageUrlAsDataUrl(reference.url, params.signal);
      const match = /^data:(image\/[\w.+-]+);base64,(.+)$/i.exec(dataUrl);
      if (!match) throw new Error('GPT Image 2 Official 参考图下载结果无效');
      mimeType = match[1];
      buffer = Buffer.from(match[2], 'base64');
    } else {
      throw new Error('GPT Image 2 Official 参考图内容为空');
    }
    const ext = mimeType.split('/')[1] || 'png';
    formData.append('image', new Blob([Uint8Array.from(buffer)], { type: mimeType }), `reference-${index + 1}.${ext}`);
  }

  return formData;
}

async function generateViaProxy(
  payload: GenerateImagePayload,
  group: ImagePriceQuote['group'],
  signal: AbortSignal,
  onSubmissionStart: () => void,
  onTaskAccepted?: (binding: ImageTaskBinding) => Promise<void>,
) {
  const targets = getProxyTargets(group, payload.modelVariant);

  if (targets.length === 0) {
    throw new Error(`图片分组 ${group} 的中转站密钥未配置`);
  }

  const references = normalizeReferenceImages(payload.referenceImages, payload.referenceImage);
  const translatedPrompt = await maybeTranslatePromptWithProxy(payload.prompt, signal);
  const normalizedAspectRatio = normalizeAspectRatioForGptImage2(payload.aspectRatio);
  const modelDefinition = getImageModelDefinition(payload.modelVariant || 'pro');
  const promptWithEditControls = payload.editMode === 'relight'
    ? buildRelightPrompt(translatedPrompt, payload.relight)
    : translatedPrompt;
  const finalPrompt = modelDefinition.transport === 'image-task'
    ? `${promptWithEditControls}\n纵横比：${normalizedAspectRatio}`
    : buildPrompt(
        promptWithEditControls,
        payload.resolution || '1K',
        normalizedAspectRatio,
      );

  const content: Array<
    | { type: 'text'; text: string }
    | { type: 'image_url'; image_url: { url: string } }
  > = [];

  references.forEach((reference) => {
    const url = reference.kind === 'url'
      ? reference.url!
      : `data:${reference.mimeType || 'image/jpeg'};base64,${reference.data || ''}`;

    content.push({
      type: 'image_url',
      image_url: { url },
    });
  });

  content.push({ type: 'text', text: finalPrompt });

  const proxyModel = resolveImageUpstreamModel({
    modelId: payload.modelVariant || 'pro',
    resolution: payload.resolution || '1K',
  });

  let lastError: unknown = null;

  for (const target of targets) {
    let targetSubmissionStarted = false;
    const markTargetSubmissionStarted = () => {
      signal.throwIfAborted();
      targetSubmissionStarted = true;
      onSubmissionStart();
    };
    try {
      if (modelDefinition.transport === 'image-task' || modelDefinition.transport === 'official-image-task') {
        getImageTaskPollTarget(target); // Validate query credentials before submitting paid work.
      }
      logGenerationDebug('trying proxy target', {
        target: target.label,
        baseURL: target.baseURL,
        model: proxyModel,
        modelVariant: payload.modelVariant || 'pro',
        resolution: payload.resolution || '1K',
        aspectRatio: normalizedAspectRatio,
        referenceCount: references.length,
      });

      let response: GeminiChatCompletion;
      let taskId: string | undefined;
      let taskPayload: Record<string, unknown> | undefined;
      let taskMetadata:
        | {
            taskId: string;
            status: string;
            intervalMs: number;
            timeoutMs: number;
            attemptCount: number;
            durationMs: number;
            completedAt: string;
          }
        | undefined;

      if (modelDefinition.transport === 'image-task') {
        const endpoint = buildImageApiEndpoint(target.baseURL, 'generation', true);
        markTargetSubmissionStarted();
        const imageResponse = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${target.apiKey}`,
          },
          body: JSON.stringify({
            model: proxyModel,
            prompt: finalPrompt,
            aspect_ratio: GPT_IMAGE_2_DEFAULT_ASPECT_RATIOS.includes(normalizedAspectRatio)
              ? normalizedAspectRatio
              : '1:1',
            ...(references.length > 0
              ? {
                  image: referenceImagesToApiValues(references),
                }
              : {}),
          }),
          signal: buildTimeoutSignal(DEFAULT_PROXY_IMAGE_TIMEOUT_MS, signal),
        });

        const rawText = await imageResponse.text();
        if (!imageResponse.ok) {
          const FailureType = isGatewayPreDispatchFailure(rawText) ? GatewayPreDispatchFailureError : KnownUpstreamFailureError;
          throw new FailureType(`${proxyModel} proxy failed (${imageResponse.status}): ${rawText.slice(0, 500)}`);
        }

        let submitPayload: Record<string, unknown>;
        try {
          submitPayload = JSON.parse(rawText) as Record<string, unknown>;
        } catch {
          throw new Error(`${proxyModel} proxy returned non-JSON: ${rawText.slice(0, 500)}`);
        }

        taskId = typeof submitPayload.task_id === 'string'
          ? submitPayload.task_id
          : typeof submitPayload.data === 'string'
            ? submitPayload.data
            : undefined;

        if (!taskId) {
          throw new Error(`${proxyModel} proxy missing task_id: ${rawText.slice(0, 500)}`);
        }

        const pollTarget = getImageTaskPollTarget(target);
        await onTaskAccepted?.({ taskId, upstreamModel: proxyModel, pollBaseURL: pollTarget.baseURL,
          targetLabel: target.label, routeGroup: target.routeGroup });
        const taskResult = await pollGptImage2Task({
          baseURL: pollTarget.baseURL,
          apiKey: pollTarget.apiKey,
          model: proxyModel,
          taskId,
          signal,
        });
        response = taskResult.response;
        taskPayload = taskResult.taskPayload as Record<string, unknown>;
        taskMetadata = taskResult.pollMetadata;
      } else if (modelDefinition.transport === 'image-generation') {
        const endpoint = buildImageApiEndpoint(target.baseURL, 'generation');
        markTargetSubmissionStarted();
        const imageResponse = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${target.apiKey}` },
          body: JSON.stringify(buildNanoBananaGenerationBody({
            model: proxyModel,
            prompt: translatedPrompt,
            aspectRatio: normalizedAspectRatio,
            images: referenceImagesToApiValues(references),
          })),
          signal: buildTimeoutSignal(DEFAULT_PROXY_IMAGE_TIMEOUT_MS, signal),
        });
        const rawText = await imageResponse.text();
        if (!imageResponse.ok) {
          const FailureType = isGatewayPreDispatchFailure(rawText) ? GatewayPreDispatchFailureError : KnownUpstreamFailureError;
          throw new FailureType(`${proxyModel} proxy failed (${imageResponse.status}): ${rawText.slice(0, 500)}`);
        }
        try {
          response = JSON.parse(rawText) as GeminiChatCompletion;
        } catch {
          throw new Error(`${proxyModel} proxy returned non-JSON`);
        }
      } else if (modelDefinition.transport === 'official-image-task') {
        const apiKind = resolveImageApiKind(references.length);
        const endpoint = buildImageApiEndpoint(target.baseURL, apiKind, true);
        const officialSize = getOfficialGptImage2Size(normalizedAspectRatio, payload.resolution || '1K');
        const officialSizeValidation = validateOfficialGptImage2Size(officialSize);
        if (!officialSizeValidation.ok) {
          throw new Error(officialSizeValidation.reason);
        }

        const requestBody = apiKind === 'edit'
          ? await buildOfficialGptImage2FormData({
              prompt: translatedPrompt,
              references,
              size: officialSize,
              model: proxyModel,
              quality: payload.officialOptions?.quality,
              background: payload.officialOptions?.background,
              outputFormat: payload.officialOptions?.outputFormat,
              moderation: payload.officialOptions?.moderation,
              signal,
            })
          : JSON.stringify({
              model: proxyModel,
              prompt: translatedPrompt,
              n: 1,
              quality: payload.officialOptions?.quality || 'auto',
              moderation: payload.officialOptions?.moderation || 'auto',
              size: officialSize,
              ...(payload.officialOptions?.background && payload.officialOptions.background !== 'auto'
                ? { background: payload.officialOptions.background }
                : {}),
              ...(payload.officialOptions?.outputFormat && payload.officialOptions.outputFormat !== 'png'
                ? { output_format: payload.officialOptions.outputFormat }
                : {}),
            });

        markTargetSubmissionStarted();
        const imageResponse = await fetch(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${target.apiKey}`,
            ...(apiKind === 'generation' ? { 'Content-Type': 'application/json' } : {}),
          },
          body: requestBody,
          signal: buildTimeoutSignal(DEFAULT_PROXY_IMAGE_TIMEOUT_MS, signal),
        });

        const rawText = await imageResponse.text();
        if (!imageResponse.ok) {
          const FailureType = isGatewayPreDispatchFailure(rawText) ? GatewayPreDispatchFailureError : KnownUpstreamFailureError;
          throw new FailureType(`${proxyModel} proxy failed (${imageResponse.status}): ${rawText.slice(0, 500)}`);
        }

        let submitPayload: Record<string, unknown>;
        try {
          submitPayload = JSON.parse(rawText) as Record<string, unknown>;
        } catch {
          throw new Error(`${proxyModel} proxy returned non-JSON: ${rawText.slice(0, 500)}`);
        }

        taskId = typeof submitPayload.task_id === 'string'
          ? submitPayload.task_id
          : typeof submitPayload.data === 'string'
            ? submitPayload.data
            : undefined;

        if (!taskId) {
          throw new Error(`${proxyModel} proxy missing task_id: ${rawText.slice(0, 500)}`);
        }

        const pollTarget = getImageTaskPollTarget(target);
        await onTaskAccepted?.({ taskId, upstreamModel: proxyModel, pollBaseURL: pollTarget.baseURL,
          targetLabel: target.label, routeGroup: target.routeGroup });
        const taskResult = await pollGptImage2Task({
          baseURL: pollTarget.baseURL,
          apiKey: pollTarget.apiKey,
          model: proxyModel,
          taskId,
          signal,
        });
        response = taskResult.response;
        taskPayload = taskResult.taskPayload as Record<string, unknown>;
        taskMetadata = taskResult.pollMetadata;
      } else {
        const client = new OpenAI({ apiKey: target.apiKey, baseURL: target.baseURL });
        markTargetSubmissionStarted();
        response = (await client.chat.completions.create({
            model: proxyModel,
            messages: [{ role: 'user', content }],
          }, { signal: buildTimeoutSignal(DEFAULT_PROXY_IMAGE_TIMEOUT_MS, signal) })) as unknown as GeminiChatCompletion;
      }

      const baseResult = {
        requestedAspectRatio: normalizedAspectRatio,
        requestedResolution: payload.resolution || '1K',
        provider: 'proxy' as const,
        providerMode: getProvider(),
        providerFallbackUsed: target.label === 'fallback',
        fallbackFrom: target.label === 'fallback' ? 'primary' : undefined,
        model: proxyModel,
        modelVariant: payload.modelVariant || 'pro',
        editMode: payload.editMode || 'generate',
        referenceCount: references.length,
        proxyTarget: target.label,
        routeGroup: target.routeGroup,
        ...(taskId ? { taskId } : {}),
        ...(taskMetadata ? taskMetadata : {}),
        ...(taskPayload ? { taskPayload } : {}),
      };

      return extractImageFromProxyResponse(response, baseResult, signal);
    } catch (error) {
      if (signal.aborted || (targetSubmissionStarted && !(error instanceof GatewayPreDispatchFailureError))) throw error;
      lastError = targetSubmissionStarted || isKnownUpstreamFailure(error)
        ? error
        : new KnownUpstreamFailureError(error instanceof Error ? error.message : 'Proxy preflight failed');
      console.warn('[generate-image] proxy target failed:', {
        target: target.label,
        ...getSafeErrorLogDetails(lastError),
      });
    }
  }

  throw lastError instanceof Error ? lastError : new Error('All proxy targets failed');
}

function buildGeminiGenerateUrl(baseUrl: string, model: string, apiVersion: string) {
  const normalizedBase = baseUrl.replace(/\/+$/, '');
  const modelPath = model.startsWith('models/') ? model : `models/${model}`;
  const versionPath = apiVersion ? `/${apiVersion.replace(/^\/+|\/+$/g, '')}` : '';

  if (normalizedBase.includes(':generateContent')) {
    return normalizedBase;
  }

  return `${normalizedBase}${versionPath}/${modelPath}:generateContent`;
}

async function generateViaGeminiRest(
  payload: GenerateImagePayload,
  parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }>,
  baseResult: Record<string, unknown>,
  signal: AbortSignal,
  onSubmissionStart: () => void,
) {
  const apiKey = process.env.GOOGLE_GEMINI_API_KEY;
  const model = process.env.GOOGLE_GEMINI_IMAGE_MODEL || 'gemini-2.5-flash-image-preview';
  const geminiBaseUrl = process.env.GOOGLE_GEMINI_BASE_URL;
  const geminiApiVersion = process.env.GOOGLE_GEMINI_API_VERSION ?? 'v1beta';

  if (!apiKey || !geminiBaseUrl) {
    throw new Error('GOOGLE_GEMINI_API_KEY or GOOGLE_GEMINI_BASE_URL not configured');
  }

  const url = new URL(buildGeminiGenerateUrl(geminiBaseUrl, model, geminiApiVersion));
  if (!url.searchParams.has('key')) {
    url.searchParams.set('key', apiKey);
  }

  logGenerationDebug('trying gemini REST target', {
    baseURL: url.origin,
    model,
    modelVariant: payload.modelVariant || 'pro',
    resolution: payload.resolution || '1K',
    aspectRatio: payload.aspectRatio || '1:1',
  });

  signal.throwIfAborted();
  onSubmissionStart();
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({
      contents: [
        {
          role: 'user',
          parts,
        },
      ],
      generationConfig: {
        responseModalities: ['IMAGE'],
        imageConfig: {
          aspectRatio: payload.aspectRatio || '1:1',
          imageSize: payload.resolution || '1K',
        },
      },
    }),
    signal: buildTimeoutSignal(DEFAULT_PROXY_IMAGE_TIMEOUT_MS, signal),
  });

  const contentType = response.headers.get('content-type') || '';
  const responseText = await response.text();

  if (!response.ok) {
    throw new KnownUpstreamFailureError(`Gemini REST failed (${response.status}): ${responseText.slice(0, 500)}`);
  }

  if (!contentType.includes('application/json')) {
    throw new Error(`Gemini REST returned non-JSON (${contentType || 'unknown'}): ${responseText.slice(0, 200)}`);
  }

  return extractImageFromGeminiResponse(JSON.parse(responseText), {
    ...baseResult,
    provider: 'official-rest',
    officialBaseUrl: geminiBaseUrl,
  });
}

async function generateViaOfficial(
  payload: GenerateImagePayload,
  signal: AbortSignal,
  onSubmissionStart: () => void,
) {
  const apiKey = process.env.GOOGLE_GEMINI_API_KEY;
  const selectedModel = getImageModelDefinition(payload.modelVariant || 'pro');
  const model = process.env.GOOGLE_GEMINI_IMAGE_MODEL || selectedModel.proxyModel;
  const geminiBaseUrl = process.env.GOOGLE_GEMINI_BASE_URL;
  const geminiApiVersion = process.env.GOOGLE_GEMINI_API_VERSION;

  if (!apiKey) {
    throw new Error('GOOGLE_GEMINI_API_KEY not configured');
  }

  const ai = new GoogleGenAI({
    apiKey,
    ...(geminiBaseUrl ? { httpOptions: { baseUrl: geminiBaseUrl, ...(geminiApiVersion !== undefined ? { apiVersion: geminiApiVersion } : {}) } } : {}),
  });
  const finalPrompt = payload.editMode === 'relight'
    ? buildRelightPrompt(payload.prompt, payload.relight)
    : payload.prompt;

  const references = normalizeReferenceImages(payload.referenceImages, payload.referenceImage);
  const parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> = [];

  for (const reference of references) {
    if (reference.kind === 'url' && reference.url) {
      const upstreamResponse = await fetch(reference.url, {
        signal: buildTimeoutSignal(DEFAULT_FETCH_IMAGE_TIMEOUT_MS, signal),
      });
      if (!upstreamResponse.ok) {
        throw new Error(`Failed to fetch reference image URL (${upstreamResponse.status} ${upstreamResponse.statusText}): ${reference.url}`);
      }

      const contentType = upstreamResponse.headers.get('content-type') || 'image/jpeg';
      const arrayBuffer = await upstreamResponse.arrayBuffer();
      const base64Data = Buffer.from(arrayBuffer).toString('base64');
      parts.push({
        inlineData: {
          mimeType: contentType,
          data: base64Data,
        },
      });
      continue;
    }

    if (reference.data) {
      parts.push({
        inlineData: {
          mimeType: reference.mimeType || 'image/jpeg',
          data: reference.data,
        },
      });
    }
  }

  parts.push({ text: finalPrompt });

  logGenerationDebug('trying gemini-compatible target', {
    baseURL: geminiBaseUrl || 'google-default',
    model,
    modelVariant: payload.modelVariant || 'pro',
    resolution: payload.resolution || '1K',
    aspectRatio: payload.aspectRatio || '1:1',
    referenceCount: references.length,
  });

  const baseResult = {
    requestedAspectRatio: payload.aspectRatio || '1:1',
    requestedResolution: payload.resolution || '1K',
    provider: 'official' as const,
    providerMode: getProvider(),
    providerFallbackUsed: false,
    officialBaseUrl: geminiBaseUrl || 'google-default',
    model,
    modelVariant: payload.modelVariant || 'pro',
    editMode: payload.editMode || 'generate',
    referenceCount: references.length,
  };

  if (geminiBaseUrl) {
    return generateViaGeminiRest(payload, parts, baseResult, signal, onSubmissionStart);
  }

  signal.throwIfAborted();
  onSubmissionStart();
  const response = await ai.models.generateContent({
    model,
    contents: [
      {
        role: 'user',
        parts,
      },
    ],
    config: {
      responseModalities: [Modality.IMAGE],
      imageConfig: {
        aspectRatio: payload.aspectRatio || '1:1',
        imageSize: payload.resolution || '1K',
      },
      abortSignal: buildTimeoutSignal(DEFAULT_PROXY_IMAGE_TIMEOUT_MS, signal),
    },
  });

  return extractImageFromGeminiResponse(response, baseResult);
}

export async function POST(request: NextRequest) {
  let recoveryRunId: string | null = null;
  let recoveryUserId: string | null = null;
  let recoveryMeta: Record<string, Json | undefined> = {};
  let billingState = 'not_charged';
  // Once paid work starts, a browser navigation must not cancel its server-side result persistence.
  const generationSignal = AbortSignal.timeout(10 * 60_000);
  const recordResult = async (status: string, result?: Json) => {
    if (!recoveryRunId || !recoveryUserId) return;
    for (let attempt = 0; attempt < 3; attempt++) {
      const { error } = await createServiceRoleSupabaseClient().from('canvas_image_runs').update({ status, meta: { ...recoveryMeta, billingState }, ...(result ? { result } : {}), updated_at: new Date().toISOString() }).eq('request_id', recoveryRunId).eq('user_id', recoveryUserId);
      if (!error) return;
      if (attempt === 2) throw new Error('IMAGE_RESULT_RECORD_FAILED');
    }
  };
  let chargedUserId: string | null = null;
  let chargeReferenceId: string | null = null;
  let chargedQuote: ImagePriceQuote | null = null;
  let creditsConsumed = false;
  let chargedAmount = 0;
  let budgetReserved = false;
  let upstreamStarted = false;
  let releaseExecution: (() => Promise<void>) | null = null;

  try {
    const user = await requireUser(request);
    chargedUserId = user.id;
    enforceUserRateLimit(user.id, 'generate-image', { limit: 12, windowMs: 60_000 });

    const body = await readLimitedJson(request, 28 * 1024 * 1024) as GenerateImagePayload;
    const {
      prompt,
      referenceImage,
      referenceImages,
      resolution = '1K',
      aspectRatio = '1:1',
      modelVariant = 'pro',
      editMode = 'generate',
      officialOptions,
      relight,
    } = body;

    if (!prompt || typeof prompt !== 'string' || prompt.length > 10_000) {
      return NextResponse.json({ error: '提示词不能为空且不能超过 10000 个字符', billingState: 'not_charged', outcome: 'failed' }, { status: 400 });
    }

    if (!isImageModelId(modelVariant) || !['1K', '2K', '3K', '4K'].includes(resolution)) {
      return NextResponse.json({ error: '图片模型或分辨率无效', billingState: 'not_charged', outcome: 'failed' }, { status: 400 });
    }

    const requestId = typeof body.requestId === 'string'
      && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.requestId)
      ? body.requestId
      : randomUUID();
    chargeReferenceId = requestId;
    if (body.submission !== undefined && !validImageSubmission(body.submission)) {
      return NextResponse.json({error:'图片批次参数无效',billingState:'not_charged',outcome:'failed'}, {status:400});
    }
    const normalizedReferences = normalizeReferenceImages(referenceImages, referenceImage);
    const upstreamModel = resolveImageUpstreamModel({ modelId: modelVariant, resolution });
    const contract = imageGenerationContract(modelVariant, resolution, normalizedReferences.length);
    const priceQuote = contract.quote;
    if (!matchesGenerationPrice(body.expectedPrice, contract.expectedPrice)) {
      return NextResponse.json({ error: '积分报价已更新，请重新核对后生成。本次未提交上游或扣费。', code: 'IMAGE_PRICE_CHANGED', billingState: 'not_charged', outcome: 'failed' }, { status: 409 });
    }
    const provider = getProvider();
    const modelDefinition = getImageModelDefinition(modelVariant);
    if ((provider === 'proxy' || modelDefinition.category !== 'Google' || modelDefinition.transport !== 'chat')
      && getProxyTargets(priceQuote.group, modelVariant).length === 0) {
      throw new Error(`图片分组 ${priceQuote.group} 的中转站密钥未配置`);
    }
    const recoveryInput = body as GenerateImagePayload & { projectId?: string; generatorId?: string; taskSource?: string; agentRunId?: string; agentStep?: number; agentAttempt?: number };
    const fill = body.backgroundFill;
    if (fill !== undefined) {
      const ownedImagePath = new RegExp('^/media/canvas/' + user.id + '/[0-9a-f]{64}\\.(png|jpg|webp|gif|avif)$', 'i');
      if (!fill || !recoveryInput.projectId || !recoveryInput.generatorId || !body.expectedPrice
        || typeof fill.source !== 'string' || typeof fill.mask !== 'string'
        || !ownedImagePath.test(fill.source) || !ownedImagePath.test(fill.mask)
        || typeof fill.sourceNodeId !== 'string' || !fill.sourceNodeId || fill.sourceNodeId.length > 180
        || (fill.action !== undefined && !['expand', 'move', 'text', 'erase', 'inpaint'].includes(fill.action))
        || typeof fill.sourceVersionId !== 'string' || !fill.sourceVersionId || fill.sourceVersionId.length > 180) {
        return NextResponse.json({ error: '蒙版编辑任务缺少已保存的原图、蒙版或报价', billingState: 'not_charged', outcome: 'failed' }, { status: 400 });
      }
    }
    if (recoveryInput.projectId) {
      const db = createServiceRoleSupabaseClient();
      const { data: project, error: projectError } = await db.from('projects').select('id').eq('id', recoveryInput.projectId).eq('user_id', user.id).single();
      if (projectError || !project) return NextResponse.json({ error: '请先保存项目再生成图片', billingState: 'not_charged', outcome: 'failed' }, { status: 400 });
      recoveryMeta = { prompt, modelVariant, resolution, aspectRatio, generatorId: recoveryInput.generatorId || null,
        source: ['agent','chat','table'].includes(String(recoveryInput.taskSource)) ? String(recoveryInput.taskSource) : 'canvas-image', agentRunId: typeof recoveryInput.agentRunId === 'string' && /^[0-9a-f-]{36}$/i.test(recoveryInput.agentRunId) ? recoveryInput.agentRunId : undefined, agentAttempt: Number.isInteger(recoveryInput.agentAttempt) ? recoveryInput.agentAttempt : undefined, agentStep: Number.isInteger(recoveryInput.agentStep) ? recoveryInput.agentStep : undefined, quotedCredits: priceQuote.credits, priceVersion: priceQuote.priceVersion, priceGroup: priceQuote.group, contract: contract.expectedPrice.contract, billingState };
      if (fill) recoveryMeta.backgroundFill = { source: fill.source, mask: fill.mask, sourceNodeId: fill.sourceNodeId, sourceVersionId: fill.sourceVersionId, ...(fill.action ? { action: fill.action } : {}) };
      if (body.submission) recoveryMeta = { ...recoveryMeta, submissionId:body.submission.id,
        submissionIndex:body.submission.index,submissionCount:body.submission.count,
        submissionDigest:createHash('sha256').update(JSON.stringify([prompt,modelVariant,resolution,aspectRatio,editMode,officialOptions,relight])).digest('hex') };
      const { data: registration, error: runError } = await db.rpc('register_canvas_image_run', {
        p_request_id:requestId,p_user_id:user.id,p_project_id:project.id,p_meta:recoveryMeta,
      });
      if (runError || registration !== 'created') return NextResponse.json({
        error: registration === 'node_busy' ? '该节点仍有任务正在生成或结果待核对，请等待恢复完成；本次未重复扣费。' : '任务已登记或登记失败，请查看项目任务状态；本次未重复扣费。',
        code:registration === 'node_busy' ? 'IMAGE_NODE_BUSY' : 'IMAGE_RUN_NOT_CREATED',
        billingState:'not_charged',outcome:'failed',
      }, { status: 409 });
      recoveryRunId = requestId; recoveryUserId = user.id;
    }
    chargedQuote = priceQuote;
    chargedAmount = priceQuote.credits;
    releaseExecution = await acquireAiExecution({ requestId, userId: user.id, scope: 'generate-image', signal: request.signal });
    await reserveAiBudget({
      requestId,
      userId: user.id,
      scope: 'generate-image',
      estimatedCostMicros: gptImageBackupKeyForModel(modelVariant, priceQuote.group) ? 16_000 : priceQuote.costUnits,
    });
    budgetReserved = true;
    const creditResult = await consumeCredits({
      userId: user.id,
      amount: chargedAmount,
      type: 'generate_image',
      description: `生成图片 (${modelVariant}/${resolution})`,
      referenceId: requestId,
      referenceType: 'image_generation',
      meta: {
        modelId: modelVariant,
        upstreamModel,
        priceGroup: priceQuote.group,
        backupPriceGroup: gptImageBackupKeyForModel(modelVariant, priceQuote.group) ? 'image2-4k' : undefined,
        resolution,
        referenceCount: normalizedReferences.length,
        comflyCost: priceQuote.comflyCost,
        priceVersion: priceQuote.priceVersion,
        markupRate: priceQuote.markupRate,
        breakdown: priceQuote.breakdown,
      },
    });

    if (!creditResult.ok) {
      await finalizeAiBudget(requestId, 'released');
      budgetReserved = false;
      await recordResult('failed');
      return NextResponse.json(
        {
          error: '积分不足',
          details: `当前积分 ${creditResult.currentCredits}，生成图片需 ${creditResult.requiredCredits} 积分`,
          outcome: 'failed',
          billingState: 'not_charged',
        },
        { status: 402 }
      );
    }
    if (creditResult.idempotent) {
      billingState = 'needs_review';
      budgetReserved = false;
      await recordResult('outcome_unknown');
      return NextResponse.json(
        { error: '该图片请求已经处理过，请查询原任务状态，勿重复生成', code: 'IMAGE_REQUEST_ALREADY_USED', billingState, outcome:'unknown' },
        { status: 409 },
      );
    }

    creditsConsumed = true;
    billingState = 'charged';
    await recordResult('running');

    const payload: GenerateImagePayload = {
      requestId,
      prompt,
      referenceImage,
      referenceImages,
      resolution,
      aspectRatio,
      modelVariant,
      editMode,
      officialOptions,
      relight,
    };

    const billing = {
      requestId,
      chargedCredits: priceQuote.credits,
      comflyCost: priceQuote.comflyCost,
      upstreamModel: priceQuote.upstreamModel,
      priceGroup: priceQuote.group,
      priceVersion: priceQuote.priceVersion,
    };
    const respondWithResult = async (result: Record<string, unknown>) => {
      const persistedResult = await persistGeneratedImageResult(user.id, result);
      await finalizeAiBudget(requestId, 'completed').catch((error) => {
        console.error('[generate-image] 无法完成成本预留记录', error);
      });
      budgetReserved = false;
      const usedBackupGroup = result.routeGroup === 'image2-4k';
      const finalResult = { ...persistedResult, billing: {
        ...billing,
        ...(usedBackupGroup ? { priceGroup: 'image2-4k', comflyCost: 0.16 } : {}),
      } };
      await recordResult('succeeded', finalResult as Json);
      return NextResponse.json(finalResult);
    };
    const markUpstreamSubmissionStarted = () => {
      upstreamStarted = true;
    };
    const recordTaskBinding = async (binding: ImageTaskBinding) => {
      recoveryMeta = { ...recoveryMeta, taskId: binding.taskId, upstreamTask: { ...binding }, phase: 'submitted' };
      await recordResult('running');
    };

    if (provider === 'proxy') {
      const result = await generateViaProxy(payload, priceQuote.group, generationSignal, markUpstreamSubmissionStarted, recordTaskBinding);
      return await respondWithResult(result);
    }

    if (provider === 'official') {
      if (modelDefinition.category !== 'Google' || modelDefinition.transport !== 'chat') {
        const result = await generateViaProxy(payload, priceQuote.group, generationSignal, markUpstreamSubmissionStarted, recordTaskBinding);
        return await respondWithResult(result);
      }
      const result = await generateViaOfficial(payload, generationSignal, markUpstreamSubmissionStarted);
      return await respondWithResult(result);
    }

    if (modelDefinition.category !== 'Google' || modelDefinition.transport !== 'chat') {
      const result = await generateViaProxy(payload, priceQuote.group, generationSignal, markUpstreamSubmissionStarted, recordTaskBinding);
      return await respondWithResult(result);
    }

    try {
      const result = await generateViaOfficial(payload, generationSignal, markUpstreamSubmissionStarted);
      return await respondWithResult(result);
    } catch (officialError) {
      if (generationSignal.aborted || (upstreamStarted && !isKnownUpstreamFailure(officialError))) throw officialError;
      console.warn('[generate-image] official provider failed; using proxy fallback', getSafeErrorLogDetails(officialError));
      const result = await generateViaProxy(payload, priceQuote.group, generationSignal, markUpstreamSubmissionStarted, recordTaskBinding);
      return await respondWithResult({
        ...result,
        providerMode: 'auto',
        providerFallbackUsed: true,
        fallbackFrom: 'official',
        fallbackReason: officialError instanceof Error ? officialError.message : String(officialError),
      });
    }
  } catch (error: unknown) {
    if (isNotAuthenticatedError(error)) {
      return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
    }

    const upstreamOutcomeUnknown = upstreamStarted && !isKnownUpstreamFailure(error);
    if (upstreamOutcomeUnknown) billingState = creditsConsumed ? 'charged_pending_review' : 'needs_review';

    if (creditsConsumed && chargedUserId && chargeReferenceId && !upstreamOutcomeUnknown) {
      try {
        const refundResult = await refundCredits({
          userId: chargedUserId,
          amount: chargedAmount,
          type: 'refund',
          description: '图片生成失败，自动退回积分',
          referenceId: chargeReferenceId,
          originalType: 'generate_image',
          meta: chargedQuote ? {
            modelId: chargedQuote.modelId,
            upstreamModel: chargedQuote.upstreamModel,
            resolution: chargedQuote.resolution,
            priceVersion: chargedQuote.priceVersion,
          } : {},
        });
        billingState = refundResult.ok ? 'refunded' : 'refund_pending';
      } catch (refundError) {
        billingState = 'refund_pending';
        console.error('Failed to refund credits after image generation error:', refundError);
      }
    }

    await recordResult(upstreamOutcomeUnknown ? 'outcome_unknown' : 'failed').catch(() => undefined);
    if (budgetReserved && chargeReferenceId) {
      await finalizeAiBudget(chargeReferenceId, upstreamStarted ? 'completed' : 'released').catch((finalizeError) => {
        console.error('[generate-image] 无法释放成本预留记录', finalizeError);
      });
      budgetReserved = false;
    }

    if (isAiSafetyError(error) || isAiToolRequestError(error)) {
      return NextResponse.json(
        { error: error.message, code: error.code, billingState, outcome: upstreamOutcomeUnknown ? 'unknown' : 'failed' },
        { status: error.status, headers: error.retryAfterSeconds ? { 'Retry-After': String(error.retryAfterSeconds) } : undefined },
      );
    }

    if (isImagePriceUnavailableError(error) || isImageModelResolutionError(error)) {
      return NextResponse.json(
        { error: error.message, code: error.code, billingState, outcome: upstreamOutcomeUnknown ? 'unknown' : 'failed' },
        { status: 422 },
      );
    }

    if (upstreamOutcomeUnknown) {
      console.error('[generate-image] upstream outcome unknown after cancellation or timeout', {
        requestId: chargeReferenceId,
        modelId: chargedQuote?.modelId,
        upstreamModel: chargedQuote?.upstreamModel,
        ...getSafeErrorLogDetails(error),
      });
      return NextResponse.json(
        {
          error: '图片任务已提交，但连接在结果返回前中断',
          details: '为避免上游已经计费后重复退款，本次积分暂不自动退回。请保留请求编号并联系管理员核查。',
          code: 'IMAGE_UPSTREAM_OUTCOME_UNKNOWN',
          billingState,
          requestId: chargeReferenceId,
        },
        { status: 504 },
      );
    }

    console.error('[generate-image] generation failed', {
      requestId: chargeReferenceId,
      modelId: chargedQuote?.modelId,
      upstreamModel: chargedQuote?.upstreamModel,
      ...getSafeErrorLogDetails(error),
    });
    const message = error instanceof Error ? error.message : 'Unknown error';

    return NextResponse.json(
      {
        error: 'Failed to generate image',
        details: message,
        code: 'IMAGE_GENERATION_FAILED',
        outcome: 'failed',
        billingState,
      },
      { status: 500 }
    );
  } finally {
    await releaseExecution?.();
  }
}
