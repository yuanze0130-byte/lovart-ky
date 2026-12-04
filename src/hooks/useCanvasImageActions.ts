import { useCallback, useRef, type Dispatch, type SetStateAction } from 'react';
import { v4 as uuidv4 } from 'uuid';
import type { CanvasElement } from '@/components/lovart/CanvasArea';
import type { ImageLayerProject } from '@/components/lovart/ImageLayerEditor';
import { getImageDimensions, getSmartDisplaySize } from '@/lib/imageSizing';
import { authedFetch } from '@/lib/authed-fetch';
import { displayedImageVersionId, groupNewImageEdits, isImportedImage, replaceImageWithVersion, saveImageLayerProject } from '@/lib/image-versions';
import { cropImageOutline, type ImageSelectionPoint } from '@/lib/image-selection-mask';
import { getImageGridCells, type ImageGridOptions } from '@/lib/image-grid';
import { importRemoteCanvasAsset } from '@/lib/canvas-asset-upload';
import { CREDIT_COSTS, getUpscaleCreditCost } from '@/lib/credits';
import { IMAGE_REMOVE_BACKGROUND_ACTION, IMAGE_UPSCALE_ACTION, type ImageCutoutQuote } from '@/lib/image-cutout';
import { isLayerDecompositionQuote, LayerCanvasSubmissionError, type DecomposeImageLayersOptions } from '@/lib/image-layer-task';

interface UseCanvasImageActionsParams {
  projectId?: string | null;
  setElements: Dispatch<SetStateAction<CanvasElement[]>>;
  setSelectedIds: Dispatch<SetStateAction<string[]>>;
}

interface CropOptions {
  x: number;
  y: number;
  width: number;
  height: number;
}

function loadEditableImage(imageSrc: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片加载失败，无法裁切'));
    img.src = imageSrc;
  });
}

function cropImageWithCanvas(image: HTMLImageElement, options: CropOptions) {
  const naturalWidth = image.naturalWidth || image.width;
  const naturalHeight = image.naturalHeight || image.height;

  const cropX = Math.min(Math.max(0, Math.round(options.x)), Math.max(0, naturalWidth - 1));
  const cropY = Math.min(Math.max(0, Math.round(options.y)), Math.max(0, naturalHeight - 1));
  const cropWidth = Math.min(Math.max(1, Math.round(options.width)), Math.max(1, naturalWidth - cropX));
  const cropHeight = Math.min(Math.max(1, Math.round(options.height)), Math.max(1, naturalHeight - cropY));

  const canvas = document.createElement('canvas');
  canvas.width = cropWidth;
  canvas.height = cropHeight;

  const context = canvas.getContext('2d');
  if (!context) {
    throw new Error('浏览器不支持裁切画布');
  }

  context.drawImage(
    image,
    cropX,
    cropY,
    cropWidth,
    cropHeight,
    0,
    0,
    cropWidth,
    cropHeight
  );

  return {
    imageData: encodeCrop(canvas),
    width: cropWidth,
    height: cropHeight,
  };
}

function encodeCrop(canvas: HTMLCanvasElement) {
  const png = canvas.toDataURL('image/png');
  if (!png.startsWith('data:image/png;base64,')) throw new Error('图片尺寸超出浏览器导出限制');
  return png;
}

type ImageActionKind = 'remove-background' | 'upscale' | 'crop' | 'layer-export' | 'grid-split' | 'free-crop' | 'color-grade' | 'lut-grade' | 'annotation' | 'artboard' | 'depth' | 'panorama-capture';

interface ImageActionBranchInput {
  resultId: string;
  connectorId: string;
  source: CanvasElement;
  imageData: string;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  actionKind: ImageActionKind;
  actionLabel: string;
  position?: { x: number; y: number };
}

function appendImageActionBranch(prev: CanvasElement[], input: ImageActionBranchInput) {
  const sourceWidth = input.source.width || input.width || 320;
  const independent = ['grid-split', 'layer-export', 'free-crop', 'color-grade', 'lut-grade', 'annotation', 'artboard', 'depth', 'panorama-capture'].includes(input.actionKind);

  const resultElement: CanvasElement = {
    id: input.resultId,
    type: 'image',
    x: input.position?.x ?? input.source.x + sourceWidth + 96,
    y: input.position?.y ?? input.source.y,
    width: input.width,
    height: input.height,
    originalWidth: input.originalWidth,
    originalHeight: input.originalHeight,
    requestedAspectRatio: input.source.requestedAspectRatio,
    requestedResolution: input.source.requestedResolution,
    prompt: input.source.prompt,
    content: input.imageData,
    previousContent: independent ? undefined : input.source.content,
    sourceImageId: independent ? undefined : input.source.id,
    linkedElements: [input.source.id, input.connectorId],
    generationMetadata: {
      ...(input.actionKind === 'artboard' ? {} : input.source.generationMetadata || {}),
      assetKind: independent ? 'image' : input.source.generationMetadata?.assetKind || 'image',
      sourceElementId: input.source.id,
      ...(input.actionKind === 'artboard' ? { sourceImageVersionId: displayedImageVersionId(input.source) } : {}),
      imageActionKind: input.actionKind,
      imageActionLabel: input.actionLabel,
      branchedFromCanvasAction: true,
    },
  };

  const connectorElement: CanvasElement = {
    id: input.connectorId,
    type: 'connector',
    x: 0,
    y: 0,
    connectorFrom: input.source.id,
    connectorTo: input.resultId,
    connectorFromVersionId: independent ? displayedImageVersionId(input.source) : undefined,
    connectorStyle: 'dashed',
    color: '#94A3B8',
    strokeWidth: 2,
  };

  const next = [...prev, connectorElement, resultElement];
  return independent ? next : groupNewImageEdits(prev, next);
}

export function useCanvasImageActions({ projectId, setElements, setSelectedIds }: UseCanvasImageActionsParams) {
  const submittingTools = useRef(new Set<string>());
  const currentToolsProject = useRef(projectId);
  currentToolsProject.current = projectId;
  const handleReplaceImage = useCallback(async (source: CanvasElement, file: File, signal: AbortSignal) => {
    if (!isImportedImage(source)) throw new Error('这一入口用于替换导入图片');
    if (!file.type.startsWith('image/')) throw new Error('请选择浏览器支持的图片文件');
    const content = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('无法读取图片'));
      reader.onerror = () => reject(new Error('无法读取图片'));
      reader.readAsDataURL(file);
    });
    const dimensions = await getImageDimensions(content);
    if (!dimensions.width || !dimensions.height) throw new Error('无法读取图片尺寸');
    if (signal.aborted || content === source.content) return;
    const nextVersionId = uuidv4();
    const sourceVersionId = displayedImageVersionId(source);
    setElements((previous) => {
      if (signal.aborted) return previous;
      const current = previous.find((element) => element.id === source.id);
      if (!current || !isImportedImage(current) || displayedImageVersionId(current) !== sourceVersionId) return previous;
      return previous.map((element) => element === current ? replaceImageWithVersion(element, {
        content,
        originalWidth: dimensions.width,
        originalHeight: dimensions.height,
        generationMetadata: undefined,
        prompt: undefined,
        previousContent: undefined,
      }, nextVersionId) : element);
    });
  }, [setElements]);

  const handleSaveImageLayerProject = useCallback((source: CanvasElement, project: ImageLayerProject) => {
    const versionId = displayedImageVersionId(source);
    setElements((previous) => previous.map((element) => element.id === source.id ? saveImageLayerProject(element, versionId, project) : element));
  }, [setElements]);

  const submitImageTool = useCallback(
    async (element: CanvasElement, scale?: 2 | 4) => {
      const label = scale ? '高清放大' : '去背景';
      if (!element.content) throw new Error('当前元素没有图片内容');
      if (!projectId) throw new Error(`请先保存项目，再提交${label}任务`);
      const submissionKey = projectId + ':' + element.id;
      if (element.imageToolRequestId || submittingTools.current.has(submissionKey)) throw new Error('该图片任务正在处理或核对，请勿重复提交');
      submittingTools.current.add(submissionKey);
      const requestId = uuidv4();
      let sent = false;
      const clear = () => setElements(current => currentToolsProject.current !== projectId ? current : current.map(node => node.id === element.id && node.imageToolRequestId === requestId ? { ...node, imageToolRequestId: undefined } : node));
      try {
        const quoteResponse = await authedFetch('/api/image-cutout' + (scale ? `?action=upscale&scale=${scale}` : ''));
        if (!quoteResponse.ok) throw new Error(`暂时无法读取${label}报价`);
        const quote = await quoteResponse.json() as ImageCutoutQuote;
        if (!quote.available) throw new Error(`${label}渠道暂不可用，本次未扣费`);
        if (quote.credits !== (scale ? getUpscaleCreditCost(scale) : CREDIT_COSTS.removeBackground) || typeof quote.priceVersion !== 'string') throw new Error(`${label}报价已变化，请重新核对后提交`);
        const image = await importRemoteCanvasAsset(element.content, 'image');
        if (currentToolsProject.current !== projectId) throw new Error('项目已切换，本次未提交处理任务或扣费');
        setElements(current => currentToolsProject.current !== projectId ? current : current.map(node => node.id === element.id ? { ...node, imageToolRequestId: requestId } : node));
        sent = true;
        const response = await authedFetch('/api/image-cutout', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ requestId, projectId, nodeId: element.id, sourceVersionId: displayedImageVersionId(element), image, imageAction: scale ? IMAGE_UPSCALE_ACTION : IMAGE_REMOVE_BACKGROUND_ACTION, ...(scale ? { scale } : {}), credits: quote.credits, priceVersion: quote.priceVersion }),
        });
        const data = await response.json();
        if (!response.ok || data.status === 'failed') {
          clear();
          throw new Error(data.error || `${label}任务未能启动`);
        }
        // Completion is read by useImageRunRecovery; never submit again to poll.
        if (data.requestId !== requestId) throw new Error(`${label}返回的任务编号不一致，请核对项目任务`);
      } catch (error) {
        if (!sent) clear();
        throw error;
      } finally {
        submittingTools.current.delete(submissionKey);
      }
    },
    [projectId, setElements]
  );

  const handleRemoveBackground = useCallback((element: CanvasElement) => submitImageTool(element), [submitImageTool]);
  const handleDecomposeImageLayers = useCallback(async (element: CanvasElement, options: DecomposeImageLayersOptions) => {
    if (!element.content || !projectId) throw new LayerCanvasSubmissionError('请先保存项目和原图',false);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(options.requestId)
      || !isLayerDecompositionQuote(options.quote) || options.quote.size!==options.size || !options.prompt.trim() || options.prompt.length>8000) throw new LayerCanvasSubmissionError('分层参数或报价无效',false);
    const key=projectId+':'+element.id,requestId=options.requestId;
    if (element.imageToolRequestId || submittingTools.current.has(key)) throw new LayerCanvasSubmissionError('该图片任务正在处理或核对，请勿重复提交',false);
    submittingTools.current.add(key);
    let sent=false,pending=false;
    const clear=()=>setElements(current=>currentToolsProject.current!==projectId?current:current.map(node=>node.id===element.id&&node.imageToolRequestId===requestId?{...node,imageToolRequestId:undefined}:node));
    try {
      const response=await authedFetch(`/api/image-layer-decomposition?size=${options.size}`);
      const quote: unknown=await response.json();
      if (!response.ok || !isLayerDecompositionQuote(quote) || quote.size!==options.size) throw new Error('自动分层暂不可用，本次未扣费');
      if (quote.priceVersion!==options.quote.priceVersion || quote.quotedCredits!==options.quote.quotedCredits || quote.unitCredits!==options.quote.unitCredits) throw new Error('分层报价已变化，请刷新并重新确认');
      const image=await importRemoteCanvasAsset(element.content,'image');
      if (currentToolsProject.current!==projectId) throw new Error('项目已切换，本次未提交或扣费');
      setElements(current=>currentToolsProject.current!==projectId?current:current.map(node=>node.id===element.id?{...node,imageToolRequestId:requestId}:node));
      sent=true;pending=true;
      const submitted=await authedFetch('/api/image-layer-decomposition',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
        requestId,projectId,nodeId:element.id,sourceVersionId:displayedImageVersionId(element),image,
        size:options.size,prompt:options.prompt,credits:quote.quotedCredits,priceVersion:quote.priceVersion,
      })});
      const result=await submitted.json();
      if (['not_charged','refunded'].includes(result.billingState) && (!submitted.ok || result.status==='failed')) {
        pending=false;clear();throw new Error(result.error || '分层未能提交，请查看任务和积分记录');
      }
      if (!submitted.ok || result.requestId!==requestId) throw new Error('分层提交结果待核对，请勿重复生成');
      return requestId;
    } catch (error) {
      if (!sent) clear();
      throw new LayerCanvasSubmissionError(error instanceof Error?error.message:'分层提交结果待核对',pending);
    } finally { submittingTools.current.delete(key); }
  },[projectId,setElements]);
  const handleUpscale = useCallback((element: CanvasElement, scale = 2) => {
    if (scale !== 2 && scale !== 4) return Promise.reject(new Error('请选择 2× 或 4× 放大'));
    return submitImageTool(element, scale);
  }, [submitImageTool]);

  const handleCrop = useCallback(
    async (element: CanvasElement, options: CropOptions) => {
      if (!element.content) {
        throw new Error('当前元素没有图片内容');
      }

      const cropped = cropImageWithCanvas(await loadEditableImage(element.content), options);
      const resultId = uuidv4();
      const connectorId = uuidv4();

      setElements((prev) =>
        appendImageActionBranch(prev, {
          resultId,
          connectorId,
          source: element,
          imageData: cropped.imageData,
          width: cropped.width,
          height: cropped.height,
          originalWidth: cropped.width,
          originalHeight: cropped.height,
          actionKind: 'crop',
          actionLabel: '裁切',
        })
      );
      setSelectedIds([resultId]);
    },
    [setElements, setSelectedIds]
  );

  const handleSplitImageGrid = useCallback(async (source: CanvasElement, rows: number, columns: number, options?: ImageGridOptions) => {
    if (!source.content) throw new Error('当前节点没有原图');
    const image = await loadEditableImage(source.content);
    const cells = getImageGridCells(image.naturalWidth, image.naturalHeight, rows, columns, options);
    const largest = Math.max(...cells.flatMap((cell) => [cell.width, cell.height]));
    const scale = Math.min(1, 280 / largest);
    const strideX = Math.ceil(Math.max(...cells.map((cell) => cell.width)) * scale) + 28;
    const strideY = Math.ceil(Math.max(...cells.map((cell) => cell.height)) * scale) + 28;
    const x = source.x + (source.width || 320) + 96;
    const branches = cells.map((cell): ImageActionBranchInput => {
      const crop = cropImageWithCanvas(image, cell);
      return {
        resultId: uuidv4(), connectorId: uuidv4(), source, imageData: crop.imageData,
        width: Math.max(1, Math.round(crop.width * scale)), height: Math.max(1, Math.round(crop.height * scale)),
        originalWidth: crop.width, originalHeight: crop.height,
        position: { x: x + cell.column * strideX, y: source.y + cell.row * strideY },
        actionKind: 'grid-split', actionLabel: '切分 ' + (cell.row + 1) + '–' + (cell.column + 1),
      };
    });
    setElements((current) => current.some((element) => element.id === source.id && element.content === source.content)
      ? branches.reduce(appendImageActionBranch, current) : current);
  }, [setElements]);

  const handleFreeCrop = useCallback(async (source: CanvasElement, outlines: ImageSelectionPoint[][]) => {
    if (!source.content) throw new Error('当前节点没有原图');
    if (outlines.length < 1 || outlines.length > 8) throw new Error('每次可裁切 1 至 8 个选区');
    const image = await loadEditableImage(source.content);
    let x = source.x + (source.width || 320) + 96;
    const branches = outlines.map((outline, index): ImageActionBranchInput => {
      const crop = cropImageOutline(image, outline);
      const size = getSmartDisplaySize(crop);
      const position = { x, y: source.y };
      x += size.width + 28;
      return {
        resultId: uuidv4(), connectorId: uuidv4(), source, imageData: crop.imageData,
        width: size.width, height: size.height, originalWidth: crop.width, originalHeight: crop.height,
        position, actionKind: 'free-crop', actionLabel: '自由裁切 ' + (index + 1),
      };
    });
    setElements((current) => current.some((node) => node.id === source.id && node.content === source.content)
      ? branches.reduce(appendImageActionBranch, current) : current);
  }, [setElements]);

  const handleCreateImageArtboard = useCallback((source: CanvasElement) => {
    if (source.type !== 'image' || !source.content) return undefined;
    const width = source.width || 400;
    const height = source.height || 400;
    const [connector, board] = appendImageActionBranch([], {
      resultId: uuidv4(), connectorId: uuidv4(), source, imageData: source.content,
      width, height, originalWidth: source.originalWidth || width, originalHeight: source.originalHeight || height,
      actionKind: 'artboard', actionLabel: '画板',
    });
    board.imageLayerProject = { version: 1, layers: [] };
    setElements((previous) => {
      const current = previous.find((node) => node.id === source.id);
      if (!current || current.content !== source.content || displayedImageVersionId(current) !== displayedImageVersionId(source)) return previous;
      return [...previous, connector, board];
    });
    return board;
  }, [setElements]);

  const handleExportImageLayer = useCallback((source: CanvasElement, png: string, width: number, height: number, name: string, action?: 'color-grade' | 'lut-grade' | 'annotation' | 'depth' | 'panorama-capture') => {
    const resultId = uuidv4();
    const display = getSmartDisplaySize({ width, height });
    setElements((previous) => appendImageActionBranch(previous, {
      resultId, connectorId: uuidv4(), source, imageData: png,
      width: display.width, height: display.height, originalWidth: width, originalHeight: height,
      actionKind: action ?? 'layer-export', actionLabel: name,
    }));
    setSelectedIds([resultId]);
  }, [setElements, setSelectedIds]);

  return {
    handleReplaceImage,
    handleCreateImageArtboard,
    handleSaveImageLayerProject,
    handleSplitImageGrid,
    handleFreeCrop,
    handleExportImageLayer,
    handleRemoveBackground,
    handleDecomposeImageLayers,
    handleUpscale,
    handleCrop,
  };
}
