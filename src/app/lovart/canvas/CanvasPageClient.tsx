"use client";
import { useImageRunRecovery } from '@/hooks/useImageRunRecovery';
import { imageNodeBusy } from '@/lib/image-submission';
import { runQueuedImageRequest } from '@/lib/image-request-queue';
import { useVideoRunRecovery } from '@/hooks/useVideoRunRecovery';
import { LocalProjectRecovery } from '@/components/lovart/LocalProjectRecovery';
import { CanvasWorkspaceSidebar } from '@/components/lovart/CanvasWorkspaceSidebar';
import { CanvasImageChat } from '@/components/lovart/CanvasImageChat';
import { CanvasImageBatch } from '@/components/lovart/CanvasImageBatch';
import { writeImageBatchOutputs } from '@/lib/image-batch-output';
import { agentDraftMetadata, agentDraftHistory } from '@/lib/agent/draft-provenance';
import { isImageModelId } from '@/lib/image-models';
import { CanvasImageVersions } from '@/components/lovart/CanvasImageVersions';
import { containsImageResult, displayedImageVersionId, groupNewImageEdits, isDisplayedImageResult, replaceImageWithVersion, resolveImageReference, selectImageVersion, uniqueImageForContent } from '@/lib/image-versions';
import type { ImageTextEdit } from '@/components/lovart/ImageTextEditor';
import type { ImageMove } from '@/components/lovart/ImageMoveEditor';
import type { ImageExpansion } from '@/components/lovart/ImageExpansionEditor';
import { backgroundFillPrompt } from '@/lib/image-background-fill';
import type { ExpectedGenerationPrice } from '@/lib/generation-contract';
import { AgentPlanProgress } from '@/components/lovart/AgentPlanProgress';
import { AgentPlanEditor } from '@/components/lovart/AgentPlanEditor';
import { excludeAgentReferences } from '@/lib/agent/context-controls';

import React, { useMemo, useState, Suspense, useRef, useCallback, useEffect } from 'react';
import { Plus, Minus, ChevronDown, Cloud, CloudOff, LoaderCircle, Map as MapIcon } from 'lucide-react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useAuth } from '@/hooks/useAuth';
import { useSupabase } from '@/hooks/useSupabase';
import { useSearchParams } from 'next/navigation';
import { FloatingToolbar } from '@/components/lovart/FloatingToolbar';
import { CanvasArea, type CanvasElement, type CanvasNodeCreationRequest, type GenerationMetadata } from '@/components/lovart/CanvasArea';
import { CanvasFeaturesMenu } from '@/components/lovart/CanvasFeaturesMenu';
import { CanvasQuickHelp } from '@/components/lovart/CanvasQuickHelp';
import { NodeAlignmentPanel } from '@/components/lovart/NodeAlignmentPanel';
import { RhaiLibraryPanel } from '@/components/lovart/RhaiLibraryPanel';
import { ImageGeneratorPanel } from '@/components/lovart/ImageGeneratorPanel';
import { getVideoGenerationStatus, type VideoModelMode } from '@/components/lovart/VideoGeneratorPanel';
import type { RelightConfig } from '@/components/lovart/RelightStudioModal';
import { AngleAdjustPanel, type MultiAngleGenerateItem } from '@/components/lovart/AngleAdjustPanel';
import { GenerationHistoryPanel } from '@/components/lovart/GenerationHistoryPanel';
import { CanvasTaskLogPanel } from '@/components/lovart/CanvasTaskLogPanel';
import { AgentPanel } from '@/components/lovart/AgentPanel';
import { ThemeToggle } from '@/components/theme/ThemeToggle';
import { useCanvasViewport } from '@/hooks/useCanvasViewport';
import { useProjectPersistence } from '@/hooks/useProjectPersistence';
import { useCanvasElements } from '@/hooks/useCanvasElements';
import { useCanvasMediaOptimization } from '@/hooks/useCanvasMediaOptimization';
import { useProjectAssets, type ProjectAsset, type StoryboardItem, type StoryboardAspectRatio, type StoryboardLayoutMode, type StoryboardVideoSize, inferStoryboardAspectRatio, normalizeStoryboardItems, getStoryboardAspectMeta, inferStoryboardAspectRatioFromVideoSize, getStoryboardRenderProfile, formatStoryboardMeta, getStoryboardBoardMode, getStoryboardSequenceHint, getStoryboardFrameDeltaLabel, summarizeProductionBoard } from '@/hooks/useProjectAssets';
import { useCanvasGeneration, requestImageGeneration, ImageGenerationRequestError, type Resolution, type AspectRatio } from '@/hooks/useCanvasGeneration';
import { getImageDimensions, getSmartDisplaySize } from '@/lib/imageSizing';
import { useCanvasImageActions } from '@/hooks/useCanvasImageActions';
import { useObjectAnnotation } from '@/hooks/useObjectAnnotation';
import { useAgentRunner } from '@/hooks/useAgentRunner';
import { useAgentContext } from '@/hooks/useAgentContext';
import { useAgentPanelController } from '@/hooks/useAgentPanelController';
import { useViewportSize } from '@/hooks/useViewportSize';
import { useCanvasHistory } from '@/hooks/useCanvasHistory';
import { useCanvasTaskLog } from '@/hooks/useCanvasTaskLog';
import { useStoryboardManager } from '@/hooks/useStoryboardManager';
import type { DraftCanvasElement, AgentChatTurn, AgentMode, AgentPanelResponse, AgentActionResult, AgentImageLayout } from '@/lib/agent/actions';
import { v4 as uuidv4 } from 'uuid';
import { authedFetch } from '@/lib/authed-fetch';
import { dispatchCanvasTaskRetry, type CanvasTaskLogEntry } from '@/lib/canvas-task-log';
import {
    PORT_COLORS,
    connectionKindForPorts,
    getNodePorts,
    getPreferredCompatibleInputPort,
    normalizeCanvasConnections,
} from '@/lib/canvas-connections';
import type { ImageModelId } from '@/lib/image-models';
import type { PromptLibraryItem } from '@/lib/prompt-library';
import { alignCanvasElements, type NodeAlignmentAction } from '@/lib/node-alignment';
import type { ExtractedVideoFrame } from '@/lib/video-frame-extraction';
import { addGenerationHistoryItem, type GenerationHistoryItem } from '@/lib/generation-history';
import { importRemoteCanvasAsset, importRemoteCanvasVideo } from '@/lib/canvas-asset-upload';
import { isFeatureEnabled } from '@/lib/feature-flags';
import { persistProjectThumbnail } from '@/lib/project-thumbnail';
import {
    DEFAULT_CANVAS_FEATURE_SETTINGS,
    getCanvasFeatureStorageKey,
    loadCanvasFeatureSettings,
    saveCanvasFeatureSettings,
    type CanvasFeatureSettings,
} from '@/lib/canvas-feature-settings';

const RelightStudioPanel = dynamic(
    () => import('@/components/lovart/RelightStudioModal').then((module) => module.RelightStudioPanel),
    { ssr: false }
);

const AssetsPanel = dynamic(
    () => import('@/components/lovart/AssetsPanel').then((module) => module.AssetsPanel),
    { ssr: false }
);

const ThreeDDirectorModal = dynamic(
    () => import('@/components/lovart/ThreeDDirectorModal').then((module) => module.ThreeDDirectorModal),
    { ssr: false }
);

function buildCanvasElementBase(input: {
    id: string;
    type: CanvasElement['type'];
    x: number;
    y: number;
    width?: number;
    height?: number;
    content?: string;
    prompt?: string;
}): CanvasElement {
    return {
        id: input.id,
        type: input.type,
        x: input.x,
        y: input.y,
        width: input.width,
        height: input.height,
        originalWidth: input.width,
        originalHeight: input.height,
        content: input.content,
        prompt: input.prompt,
    };
}

function LovartCanvasContent() {
    const agentPanelEnabled = isFeatureEnabled('agentPanel');
    const buildAgentActionMeta = useCallback((result: AgentActionResult): Array<{ label: string; value: string }> => {
        switch (result.kind) {
            case 'storyboard_created':
                return [
                    { label: '动作', value: '创建分镜' },
                    { label: '数量', value: `${result.count} 镜` },
                ];
            case 'storyboard_board_requested':
                return [
                    { label: '动作', value: '生成制作板' },
                    { label: '数量', value: `${result.count} 项` },
                ];
            case 'images_generated':
                return [
                    { label: '动作', value: '批量生图' },
                    { label: '数量', value: `${result.count} 张` },
                ];
            case 'storyboard_image_generation_requested':
                return [
                    { label: '动作', value: '分镜出图' },
                    { label: '镜头', value: `第 ${result.storyboardOrder} 镜` },
                    { label: '比例', value: result.aspectRatio },
                    { label: '清晰度', value: result.resolution },
                ];
            case 'storyboard_video_generation_requested':
                return [
                    { label: '动作', value: '分镜视频' },
                    { label: '镜头', value: `第 ${result.storyboardOrder} 镜` },
                    { label: '尺寸', value: result.size },
                    { label: '时长', value: `${result.durationSeconds}s` },
                ];
            case 'video_started':
                return [
                    { label: '动作', value: '视频任务' },
                    { label: 'Task', value: result.taskId },
                    ...(result.status ? [{ label: '状态', value: result.status }] : []),
                ];
            case 'canvas_update_planned':
                return [
                    { label: '动作', value: '加入画布' },
                    { label: '目标', value: result.target },
                    { label: '元素', value: `${result.elementDrafts.length} 个` },
                ];
            case 'image_edited':
                return [
                    { label: '动作', value: '编辑图片' },
                    { label: '资源', value: result.assetId.slice(0, 8) },
                ];
            default:
                return [];
        }
    }, []);
    const { user, loading: isAuthLoading } = useAuth();
    const supabase = useSupabase();
    const searchParams = useSearchParams();
    const projectId = searchParams.get('id');
    const { entries: taskLogEntries, recordTask, clearTasks: clearTaskLogs, syncState: taskLogSyncState } = useCanvasTaskLog(projectId, user?.id, supabase);
    const updateProjectThumbnail = useCallback(async (thumbnail: string) => {
        if (!supabase || !projectId || !thumbnail) return;

        try {
            await persistProjectThumbnail(supabase, projectId, thumbnail);
        } catch (error) {
            console.warn('Failed to update project thumbnail:', error);
        }
    }, [projectId, supabase]);

    const { scale, pan, setPan, setScale, zoomIn, zoomOut, zoomTo } = useCanvasViewport();
    const [elements, setElements] = useState<CanvasElement[]>([]);
    const [selectedIds, setSelectedIds] = useState<string[]>([]);
    useEffect(()=>{
        const mapped=selectedIds.map(id=>elements.some(item=>item.id===id)?id:elements.find(item=>containsImageResult(item,id))?.id || id);
        const unique=[...new Set(mapped)];
        if(unique.length!==selectedIds.length || unique.some((id,index)=>id!==selectedIds[index]))setSelectedIds(unique);
    },[elements,selectedIds]);
    const [activeTool, setActiveTool] = useState('select');
    const [title, setTitle] = useState('Untitled');
    const [isGenerating, setIsGenerating] = useState(false);
    const [isRelightSubmitting, setIsRelightSubmitting] = useState(false);
    const [relightTargetId, setRelightTargetId] = useState<string | null>(null);
    const [isAngleSubmitting, setIsAngleSubmitting] = useState(false);
    const [angleTargetId, setAngleTargetId] = useState<string | null>(null);
    const [angleBatchProgress, setAngleBatchProgress] = useState<{ current: number; total: number } | undefined>(undefined);
    const [isDraggingElement, setIsDraggingElement] = useState(false);
    const [showChat, setShowChat] = useState(false);
    const [assetsCollapsed, setAssetsCollapsed] = useState(false);
    const [canvasFeatures, setCanvasFeatures] = useState<CanvasFeatureSettings>(DEFAULT_CANVAS_FEATURE_SETTINGS);
    const skipCanvasFeatureSaveRef = useRef(true);
    const [isMiniMapDragging, setIsMiniMapDragging] = useState(false);
    const [miniMapHoveredId, setMiniMapHoveredId] = useState<string | null>(null);
    const [relightRestoreSelection, setRelightRestoreSelection] = useState<string[] | null>(null);
    const [relightRestoreAssetsCollapsed, setRelightRestoreAssetsCollapsed] = useState<boolean | null>(null);
    const viewportSize = useViewportSize();
    const [canvasBackground, setCanvasBackground] = useState('#F4F4F5');
    const [annotationSubject, setAnnotationSubject] = useState('');
    const [objectEditPrompt, setObjectEditPrompt] = useState('');
    const miniMapRef = useRef<HTMLDivElement | null>(null);
    const lastFocusedRelightTargetRef = useRef<string | null>(null);
    const [showGenerationHistory, setShowGenerationHistory] = useState(false);
    const [showImageChat, setShowImageChat] = useState(false);
    const [showImageBatch, setShowImageBatch] = useState(false);
    const [showTaskLog, setShowTaskLog] = useState(false);
    const [show3DDirector, setShow3DDirector] = useState(false);
    const [showNodeAlignment, setShowNodeAlignment] = useState(false);
    const [showRhaiLibrary, setShowRhaiLibrary] = useState(false);
    const canvasFeatureStorageKey = useMemo(() => getCanvasFeatureStorageKey(projectId), [projectId]);
    const showMiniMap = canvasFeatures.navigator;

    useEffect(() => {
        skipCanvasFeatureSaveRef.current = true;
        setCanvasFeatures({ ...loadCanvasFeatureSettings(canvasFeatureStorageKey) });
    }, [canvasFeatureStorageKey]);

    useEffect(() => {
        if (skipCanvasFeatureSaveRef.current) {
            skipCanvasFeatureSaveRef.current = false;
            return;
        }
        saveCanvasFeatureSettings(canvasFeatureStorageKey, canvasFeatures);
    }, [canvasFeatureStorageKey, canvasFeatures]);

    const updateCanvasFeature = useCallback(<K extends keyof CanvasFeatureSettings,>(key: K, value: CanvasFeatureSettings[K]) => {
        setCanvasFeatures((current) => ({ ...current, [key]: value }));
    }, []);
    const handleProjectLoaded = useCallback(({ title: loadedTitle, elements: loadedElements, append, viewport }: {
        title: string;
        elements: CanvasElement[];
        append?: boolean;
        viewport?: { x: number; y: number; scale: number };
    }) => {
        setTitle(loadedTitle);
        setElements((currentElements) => append ? normalizeCanvasConnections([...currentElements, ...loadedElements]) : loadedElements);
        if (viewport && [viewport.x, viewport.y, viewport.scale].every(Number.isFinite)) { setPan({ x: viewport.x, y: viewport.y }); setScale(Math.max(0.2, Math.min(3, viewport.scale))); }
    }, [setPan, setScale]);
    const handleAssetsPersisted = useCallback((persistedElements: CanvasElement[], originalElements?: CanvasElement[]) => {
        const originals = new Map(originalElements?.map(e => [e.id, e]));
        const persistedById = new Map(persistedElements.map((element) => [element.id, element]));
        setElements((currentElements) => currentElements.map(
            (element) => (!originalElements || originals.get(element.id) === element) ? persistedById.get(element.id) || element : element
        ));
    }, []);

    const projectViewport = useMemo(() => ({ x: pan.x, y: pan.y, scale }), [pan.x, pan.y, scale]);
    const {
        currentProjectId, loadProject,
        saveStatus,
        isLoading,
        isHydrating,
        saveProject,
    } = useProjectPersistence({
        user: isAuthLoading ? undefined : user,
        initialProjectId: projectId,
        viewport: projectViewport,
        elements,
        title,
        isInteractionActive: isDraggingElement,
        onProjectLoaded: handleProjectLoaded,
        onAssetsPersisted: handleAssetsPersisted,
    });
    const imageEditScopeKey = `${user?.id || ''}:${currentProjectId || ''}`;
    const imageEditScope = useRef(imageEditScopeKey);
    imageEditScope.current = imageEditScopeKey;

    useEffect(() => () => {
        if (currentProjectId) runQueuedImageRequest.cancelProject(currentProjectId);
    }, [currentProjectId, user?.id]);


    const {
        appendElement,
        handleAddImage,
        handleAddVideo,
        handleAddText,
        handleAddShape,
        handleElementChange,
        handleElementsChange,
        handleOpenImageGenerator,
        handleOpenImageCompare,
        handleOpenGlobalView,
        handleOpenMotionTransfer,
        handleOpenTableEditor,
        handleOpenVideoFrames,
        handleOpenVideoBreakdown,
        handleOpenScriptWriter,
        handleOpenInpaint,
        handleOpenVideoGenerator,
        createImageGeneratorElement,
        createPanoramaGeneratorElement,
        createVideoGeneratorElement,
        createImageCompareElement,
        createGlobalViewElement,
        createMotionTransferElement,
        createTableEditorElement,
        createVideoFramesElement,
        createVideoBreakdownElement,
        createScriptWriterElement,
        createInpaintElement,
    } = useCanvasElements({
        pan,
        scale,
        elements,
        setElements,
        setSelectedIds,
        setActiveTool,
    });

    const handleCreateNodeAt = useCallback((request: CanvasNodeCreationRequest) => {
        if (request.action === 'draw') {
            setActiveTool('draw');
            return;
        }
        if (request.action === 'agent') {
            if (agentPanelEnabled) setShowChat(true);
            return;
        }
        if (request.action === 'rhai-library') {
            setShowRhaiLibrary(true);
            return;
        }

        let createdElement: CanvasElement | null = null;
        switch (request.action) {
            case 'ai-text':
            case 'ai-agent':
                createdElement = {
                    id: uuidv4(), type: request.action, x: request.x, y: request.y,
                    width: 440, height: request.action === 'ai-agent' ? 520 : 460,
                    content: '', aiInstruction: '',
                };
                break;
            case 'text':
                createdElement = {
                    id: uuidv4(),
                    type: 'text',
                    x: request.x,
                    y: request.y,
                    width: 240,
                    height: 100,
                    content: '双击编辑文本',
                };
                break;
            case 'image-generator':
                createdElement = createImageGeneratorElement();
                break;
            case 'video-generator':
                createdElement = createVideoGeneratorElement();
                break;
            case 'speech-generator':
                createdElement = { id: uuidv4(), type: 'speech-generator', x: request.x, y: request.y, width: 430, height: 520, speechModel: 'minimax/speech-02-turbo', speechSpeed: 1, speechPitch: 0, speechAudioFormat: 'mp3', prompt: '' };
                break;
            case 'music-generator':
                createdElement = { id: uuidv4(), type: 'music-generator', x: request.x, y: request.y, width: 440, height: 610, musicMode: 'inspiration', musicVersion: 'chirp-fenix', musicInstrumental: false, prompt: '' };
                break;
            case 'image-compare':
                createdElement = createImageCompareElement();
                break;
            case 'global-view':
                createdElement = createGlobalViewElement();
                break;
            case 'motion-transfer':
                createdElement = createMotionTransferElement();
                break;
            case 'table-editor':
                createdElement = createTableEditorElement();
                break;
            case 'video-frames':
                createdElement = createVideoFramesElement();
                break;
            case 'video-breakdown':
                createdElement = createVideoBreakdownElement();
                break;
            case 'script-writer':
                createdElement = createScriptWriterElement();
                break;
            case 'inpaint':
                createdElement = createInpaintElement();
                break;
        }
        if (!createdElement) return;

        const placedElement: CanvasElement = {
            ...createdElement,
            x: request.x,
            y: request.y,
        };

        setElements((currentElements) => {
            const nextElements = [...currentElements, placedElement];
            if (!request.source) return nextElements;

            const sourceElement = currentElements.find((element) => element.id === request.source?.nodeId);
            const sourcePort = sourceElement
                ? getNodePorts(sourceElement).find((port) => port.direction === 'output' && port.id === request.source?.port.id)
                : undefined;
            const targetPort = sourcePort ? getPreferredCompatibleInputPort(placedElement, sourcePort) : undefined;
            if (!sourceElement || !sourcePort || !targetPort) return nextElements;

            nextElements.push({
                id: uuidv4(),
                type: 'connector',
                x: 0,
                y: 0,
                connectorFrom: sourceElement.id,
                connectorTo: placedElement.id,
                connectorSourcePort: sourcePort.id,
                connectorTargetPort: targetPort.id,
                connectorDataKind: sourcePort.kind,
                connectorKind: connectionKindForPorts(sourcePort, targetPort),
                connectorOrder: 0,
                connectorStyle: targetPort.multiple ? 'dashed' : 'solid',
                color: PORT_COLORS[sourcePort.kind],
            });
            return nextElements;
        });
        setSelectedIds([placedElement.id]);
        setActiveTool('select');
    }, [
        agentPanelEnabled,
        createGlobalViewElement,
        createImageCompareElement,
        createImageGeneratorElement,
        createInpaintElement,
        createMotionTransferElement,
        createScriptWriterElement,
        createTableEditorElement,
        createVideoBreakdownElement,
        createVideoFramesElement,
        createVideoGeneratorElement,
    ]);

    useCanvasMediaOptimization({
        elements,
        setElements,
        pan,
        scale,
        viewportWidth: viewportSize.width,
        viewportHeight: viewportSize.height,
        priorityElementIds: selectedIds,
        enabled: !isHydrating && Boolean(user),
    });

    const selectedRhaiElements = useMemo(() => {
        if (!showRhaiLibrary) return [];
        const selectedSet = new Set(selectedIds);
        return elements.filter((element) => selectedSet.has(element.id) || (
            element.type === 'connector'
            && Boolean(element.connectorFrom && selectedSet.has(element.connectorFrom))
            && Boolean(element.connectorTo && selectedSet.has(element.connectorTo))
        ));
    }, [elements, selectedIds, showRhaiLibrary]);

    const handleFillRhaiWorkflow = useCallback((templateElements: CanvasElement[]) => {
        const idMap = new Map(templateElements.map((element) => [element.id, uuidv4()]));
        const groupIdMap = new Map<string, string>();
        const baseX = (140 - pan.x) / scale;
        const baseY = (120 - pan.y) / scale;
        const filled = templateElements.map((element): CanvasElement => {
            const nextGroupId = element.groupId
                ? groupIdMap.get(element.groupId) || (() => {
                    const id = uuidv4();
                    groupIdMap.set(element.groupId as string, id);
                    return id;
                })()
                : undefined;
            return {
                ...element,
                id: idMap.get(element.id) || uuidv4(),
                x: element.type === 'connector' ? 0 : baseX + element.x,
                y: element.type === 'connector' ? 0 : baseY + element.y,
                groupId: nextGroupId,
                linkedElements: element.linkedElements
                    ?.map((id) => idMap.get(id))
                    .filter((id): id is string => Boolean(id)),
                connectorFrom: element.connectorFrom ? idMap.get(element.connectorFrom) : undefined,
                connectorTo: element.connectorTo ? idMap.get(element.connectorTo) : undefined,
                referenceImageId: element.referenceImageId ? idMap.get(element.referenceImageId) : undefined,
                assetReferenceIds: element.assetReferenceIds
                    ?.map((id) => idMap.get(id))
                    .filter((id): id is string => Boolean(id)),
                hotspotTargetId: element.hotspotTargetId ? idMap.get(element.hotspotTargetId) : undefined,
            };
        });
        setElements((current) => [...current, ...filled]);
        setSelectedIds(filled.filter((element) => element.type !== 'connector').map((element) => element.id));
        setActiveTool('select');
    }, [pan.x, pan.y, scale, setActiveTool, setElements, setSelectedIds]);

    const handleApplyNodeAlignment = useCallback((action: NodeAlignmentAction) => {
        setElements((current) => alignCanvasElements(current, selectedIds, action));
    }, [selectedIds, setElements]);

    useEffect(() => {
        if (!showNodeAlignment) return;
        const closeOnEscape = (event: KeyboardEvent) => {
            if (event.key === 'Escape') setShowNodeAlignment(false);
        };
        window.addEventListener('keydown', closeOnEscape);
        return () => window.removeEventListener('keydown', closeOnEscape);
    }, [showNodeAlignment]);

    const handleVideoFramesComplete = useCallback((sourceElement: CanvasElement, frames: ExtractedVideoFrame[]) => {
        const groupId = uuidv4();
        const columns = Math.min(3, Math.max(1, frames.length));
        const created: CanvasElement[] = [];
        frames.forEach((frame, index) => {
            const imageId = uuidv4();
            created.push({
                id: imageId,
                type: 'image',
                x: sourceElement.x + (sourceElement.width || 440) + 100 + (index % columns) * 280,
                y: sourceElement.y + Math.floor(index / columns) * 200,
                width: 240,
                height: 135,
                originalWidth: frame.width,
                originalHeight: frame.height,
                content: frame.dataUrl,
                annotationLabel: `抽帧 ${index + 1} · ${frame.label}`,
                groupId,
            });
            created.push({
                id: uuidv4(),
                type: 'connector',
                x: 0,
                y: 0,
                connectorFrom: sourceElement.id,
                connectorTo: imageId,
                connectorSourcePort: 'image-out',
                connectorTargetPort: 'image-in',
                connectorDataKind: 'image',
                connectorKind: 'result',
                connectorOrder: index,
                connectorStyle: 'solid',
                color: '#10b981',
            });
        });
        setElements((current) => current.some((element) => element.id === sourceElement.id)
            ? [...current, ...created]
            : current);
        setSelectedIds(created.filter((element) => element.type === 'image').map((element) => element.id));
    }, [setElements, setSelectedIds]);

    const handleInsertDirectorCapture = useCallback(async (dataUrl: string) => {
        const response = await fetch(dataUrl);
        const blob = await response.blob();
        handleAddImage(new File([blob], `director-shot-${Date.now()}.png`, { type: 'image/png' }));
        setShow3DDirector(false);
    }, [handleAddImage]);

    const handleInsertPromptLibraryItem = useCallback((generatorId: string, item: PromptLibraryItem) => {
        setElements((previousElements) => {
            const generator = previousElements.find((element) => element.id === generatorId && element.type === 'image-generator');
            if (!generator) return previousElements;

            const incomingPromptCount = previousElements.filter((element) => (
                element.type === 'connector'
                && element.connectorTo === generatorId
                && element.connectorTargetPort === 'prompt-in'
            )).length;
            const column = Math.floor(incomingPromptCount / 3);
            const row = incomingPromptCount % 3;
            const promptNodeId = uuidv4();
            const connectorId = uuidv4();
            const promptNode: CanvasElement = {
                id: promptNodeId,
                type: 'text',
                x: generator.x - 360 - column * 340,
                y: generator.y + row * 200,
                width: 320,
                height: 180,
                content: item.prompt,
                fontSize: 14,
                color: '#78350f',
                promptLibraryId: item.id,
                promptLibraryLabel: item.label,
                promptLibraryCategory: item.category,
            };
            const connector: CanvasElement = {
                id: connectorId,
                type: 'connector',
                x: 0,
                y: 0,
                connectorFrom: promptNodeId,
                connectorTo: generatorId,
                connectorSourcePort: 'prompt-out',
                connectorTargetPort: 'prompt-in',
                connectorDataKind: 'prompt',
                connectorKind: 'prompt',
                connectorStyle: 'solid',
                connectorOrder: incomingPromptCount,
                color: '#f59e0b',
                strokeWidth: 2,
            };

            return [...previousElements, promptNode, connector];
        });
    }, [setElements]);

    const {
        handleConnectFlow,
        handleGenerateFromImage,
        handleGenerateImage,
        handleGenerateSelectedImages,
    } = useCanvasGeneration({
        projectId: currentProjectId,
        owner: user?.id,
        pan,
        elements,
        selectedIds,
        setElements,
        setSelectedIds,
        setActiveTool,
        setIsGenerating,
        onThumbnailGenerated: updateProjectThumbnail,
        onTaskUpdate: recordTask,
    });

    const { handleRemoveBackground, handleDecomposeImageLayers, handleUpscale, handleCrop, handleExportImageLayer, handleSplitImageGrid, handleFreeCrop, handleReplaceImage, handleSaveImageLayerProject, handleCreateImageArtboard } = useCanvasImageActions({
        projectId: currentProjectId,
        setElements,
        setSelectedIds,
    });

    const {
        activeImageId: annotationImageId,
        selectedObject: annotationObject,
        isDetecting: isDetectingObject,
        isEditing: isEditingObject,
        enterAnnotationMode,
        exitAnnotationMode,
        detectObject,
        editObject,
        setSelectedObject,
    } = useObjectAnnotation();

    const applyAgentPlanToCanvas = useCallback((input: {
        prompt: string;
        mode: AgentMode;
        reply: string;
        summary?: string;
        plan?: Record<string, unknown>;
    }) => {
        const resolvedMode = input.mode;
        const plan = input.plan || {};

        if (plan.recommendedTitle && typeof plan.recommendedTitle === 'string') {
            setTitle(plan.recommendedTitle);
        }

        const existingPlacedElements = elements.filter((element) => element.type !== 'connector');
        const offsetY = existingPlacedElements.length > 0
            ? Math.max(...existingPlacedElements.map((element) => element.y + (element.height || 120))) + 120
            : 140 - pan.y;
        const baseX = 140 - pan.x;
        const baseY = offsetY;
        const workspaceGroupId = uuidv4();
        const nextNodes: CanvasElement[] = [];
        const layoutPresets = {
            design: { textX: baseX, textY: baseY + 120, cardWidth: 440, cardGapY: 126, generatorX: baseX + 620, generatorY: baseY + 80, boardWidth: 1160, boardHeight: 760 },
            branding: { textX: baseX, textY: baseY + 120, cardWidth: 460, cardGapY: 126, generatorX: baseX + 640, generatorY: baseY + 100, boardWidth: 1180, boardHeight: 760 },
            'image-editing': { textX: baseX, textY: baseY + 120, cardWidth: 420, cardGapY: 120, generatorX: baseX + 560, generatorY: baseY + 100, boardWidth: 1080, boardHeight: 720 },
            research: { textX: baseX, textY: baseY + 140, cardWidth: 320, cardGapY: 190, generatorX: baseX + 760, generatorY: baseY + 420, boardWidth: 1260, boardHeight: 900 },
        } as const;
        const preset = layoutPresets[resolvedMode];

        nextNodes.push({
            id: uuidv4(),
            type: 'shape',
            shapeType: 'square',
            x: baseX - 56,
            y: baseY - 72,
            width: preset.boardWidth,
            height: preset.boardHeight,
            color: resolvedMode === 'branding' ? '#FFFBEB' : resolvedMode === 'image-editing' ? '#F0FDF4' : resolvedMode === 'research' ? '#F8FAFC' : '#F8FBFF',
        });
        nextNodes.push({
            id: uuidv4(),
            type: 'text',
            x: baseX - 24,
            y: baseY - 48,
            width: 280,
            content: resolvedMode === 'branding' ? 'Brand Agent · Strategy Lane' : resolvedMode === 'image-editing' ? 'Editing Agent · Edit Lane' : resolvedMode === 'research' ? 'Research Agent · Research Lane' : 'Design Agent · Concept Lane',
            fontSize: 14,
            color: '#64748B',
        });
        nextNodes.push({
            id: uuidv4(),
            type: 'text',
            x: preset.generatorX,
            y: baseY - 48,
            width: 260,
            content: resolvedMode === 'branding' ? 'Visual Direction Lane' : resolvedMode === 'image-editing' ? 'Output Lane' : resolvedMode === 'research' ? 'Exploration Lane' : 'Generation Lane',
            fontSize: 14,
            color: '#64748B',
        });

        const sectionCards = Array.isArray(plan.sections)
            ? plan.sections.slice(0, 8).flatMap((section, index) => {
                const cardX = resolvedMode === 'research' ? preset.textX + (index % 2) * 360 : preset.textX;
                const cardY = resolvedMode === 'research' ? preset.textY + Math.floor(index / 2) * preset.cardGapY : preset.textY + index * preset.cardGapY;
                return [
                    {
                        id: uuidv4(),
                        type: 'text' as const,
                        x: cardX,
                        y: cardY - 44,
                        width: preset.cardWidth - 36,
                        content: resolvedMode === 'branding'
                            ? index === 0 ? '品牌定位' : index === 1 ? '语气与调性' : index === 2 ? '视觉系统' : '品牌延展'
                            : resolvedMode === 'image-editing'
                                ? index === 0 ? '编辑目标' : index === 1 ? '问题诊断' : index === 2 ? '修改策略' : '输出建议'
                                : resolvedMode === 'research'
                                    ? index === 0 ? '参考样本' : index === 1 ? '风格关键词' : index === 2 ? '竞品观察' : '可借鉴方向'
                                    : index === 0 ? '核心概念' : index === 1 ? '视觉语言' : index === 2 ? '版式建议' : '执行建议',
                        fontSize: 14,
                        color: '#6B7280',
                    },
                    {
                        id: uuidv4(),
                        type: 'shape' as const,
                        shapeType: 'square' as const,
                        x: cardX - 18,
                        y: cardY - 18,
                        width: preset.cardWidth,
                        height: resolvedMode === 'research' ? 150 : 96,
                        color: resolvedMode === 'branding' ? '#FEF3C7' : resolvedMode === 'image-editing' ? '#DCFCE7' : resolvedMode === 'research' ? '#E0E7FF' : '#EFF6FF',
                    },
                    {
                        id: uuidv4(),
                        type: 'text' as const,
                        x: cardX,
                        y: cardY,
                        width: preset.cardWidth - 36,
                        content: `${typeof section?.title === 'string' ? section.title.slice(0, 120) : `Section ${index + 1}`}\n${typeof section?.body === 'string' ? section.body.slice(0, 1500) : ''}`,
                        fontSize: 16,
                    },
                ];
            })
            : [];

        if (sectionCards.length > 0) {
            nextNodes.push({
                id: uuidv4(),
                type: 'shape',
                shapeType: 'square',
                x: baseX - 28,
                y: baseY - 28,
                width: resolvedMode === 'research' ? 760 : 520,
                height: 92,
                color: resolvedMode === 'branding' ? '#FFF7ED' : resolvedMode === 'image-editing' ? '#ECFDF5' : resolvedMode === 'research' ? '#F5F3FF' : '#F8FAFC',
            });
            nextNodes.push({
                id: uuidv4(),
                type: 'text',
                x: baseX,
                y: baseY,
                width: 560,
                content: typeof plan.recommendedTitle === 'string' ? plan.recommendedTitle : input.prompt,
                fontSize: 34,
            });
            nextNodes.push({
                id: uuidv4(),
                type: 'text',
                x: baseX,
                y: baseY + 56,
                width: 620,
                content: resolvedMode === 'branding'
                    ? `品牌工作区 · 从定位、调性到视觉方向\n${typeof input.summary === 'string' ? input.summary : input.reply}`
                    : resolvedMode === 'image-editing'
                        ? `图像编辑工作区 · 从问题诊断到修改执行\n${typeof input.summary === 'string' ? input.summary : input.reply}`
                        : resolvedMode === 'research'
                            ? `研究工作区 · 从参考采样到创意线索\n${typeof input.summary === 'string' ? input.summary : input.reply}`
                            : `设计工作区 · 从概念到生成执行\n${typeof input.summary === 'string' ? input.summary : input.reply}`,
                fontSize: 18,
                color: '#6B7280',
            });
            nextNodes.push(...sectionCards);
        } else if (Array.isArray(plan.createTextNodes)) {
            nextNodes.push(...plan.createTextNodes.slice(0, 12).map((item, index) => ({
                id: uuidv4(),
                type: 'text' as const,
                x: typeof item?.x === 'number' && Number.isFinite(item.x) && Math.abs(item.x) <= 100_000 ? item.x : baseX,
                y: typeof item?.y === 'number' && Number.isFinite(item.y) && Math.abs(item.y) <= 100_000 ? item.y : baseY + index * 120,
                content: typeof item?.content === 'string' ? item.content.slice(0, 2000) : 'New text',
                fontSize: typeof item?.fontSize === 'number' && Number.isFinite(item.fontSize) ? Math.max(8, Math.min(72, item.fontSize)) : index === 0 ? 32 : 18,
            })));
        }

        let imageGeneratorId: string | null = null;
        if (plan.createImageGenerator || resolvedMode === 'design' || resolvedMode === 'image-editing') {
            const imageNode = createImageGeneratorElement();
            imageGeneratorId = imageNode.id;
            nextNodes.push({
                ...imageNode,
                x: preset.generatorX,
                y: preset.generatorY,
                initialPrompt: input.prompt,
                prompt: input.prompt,
            });
        }

        let videoGeneratorId: string | null = null;
        if (plan.createVideoGenerator || resolvedMode === 'research') {
            const videoNode = createVideoGeneratorElement();
            videoGeneratorId = videoNode.id;
            nextNodes.push({
                ...videoNode,
                x: preset.generatorX,
                y: resolvedMode === 'research' ? preset.generatorY : preset.generatorY + 360,
                initialPrompt: input.prompt,
                prompt: input.prompt,
            });
        }

        if (resolvedMode === 'branding' && !nextNodes.some((node) => node.type === 'image-generator')) {
            const imageNode = createImageGeneratorElement();
            imageGeneratorId = imageNode.id;
            nextNodes.push({
                ...imageNode,
                x: preset.generatorX,
                y: preset.generatorY,
                initialPrompt: input.prompt,
                prompt: input.prompt,
            });
        }

        const firstTextNode = nextNodes.find((node) => node.type === 'text');
        const sectionTextNodes = nextNodes.filter((node) => node.type === 'text').slice(2);
        if (firstTextNode && sectionTextNodes.length > 0) {
            nextNodes.push({
                id: uuidv4(),
                type: 'connector',
                x: 0,
                y: 0,
                connectorFrom: firstTextNode.id,
                connectorTo: sectionTextNodes[0].id,
                connectorStyle: 'dashed',
                color: '#94A3B8',
            });
        }
        if (sectionTextNodes.length > 0 && imageGeneratorId) {
            nextNodes.push({
                id: uuidv4(),
                type: 'connector',
                x: 0,
                y: 0,
                connectorFrom: sectionTextNodes[Math.min(1, sectionTextNodes.length - 1)].id,
                connectorTo: imageGeneratorId,
                connectorStyle: 'dashed',
                color: '#94A3B8',
            });
        }
        if (sectionTextNodes.length > 0 && videoGeneratorId) {
            nextNodes.push({
                id: uuidv4(),
                type: 'connector',
                x: 0,
                y: 0,
                connectorFrom: sectionTextNodes[sectionTextNodes.length - 1].id,
                connectorTo: videoGeneratorId,
                connectorStyle: 'dashed',
                color: '#94A3B8',
            });
        }

        if (nextNodes.length > 0) {
            const groupedNodes = nextNodes.map((node) => node.type === 'connector' ? node : { ...node, groupId: workspaceGroupId });
            setElements((prev) => [...prev, ...groupedNodes]);
            const preferredSelection = groupedNodes.find((node) => node.type !== 'shape' && node.type !== 'connector') || groupedNodes[0];
            setSelectedIds([preferredSelection.id]);

            const placedNodes = groupedNodes.filter((node) => node.type !== 'connector');
            const left = Math.min(...placedNodes.map((node) => node.x));
            const top = Math.min(...placedNodes.map((node) => node.y));
            const right = Math.max(...placedNodes.map((node) => node.x + (node.width || 180)));
            const bottom = Math.max(...placedNodes.map((node) => node.y + (node.height || 100)));
            const centerX = (left + right) / 2;
            const centerY = (top + bottom) / 2;
            setPan({
                x: viewportSize.width / 2 - centerX * scale,
                y: viewportSize.height / 2 - centerY * scale,
            });
        }
    }, [createImageGeneratorElement, createVideoGeneratorElement, elements, pan.x, pan.y, scale, setElements, setPan, setSelectedIds, setTitle, viewportSize.height, viewportSize.width]);

    const handleDetectObjectAt = useCallback((element: CanvasElement, point: { x: number; y: number }) => {
        void detectObject({ image: element, point })
            .then((detected) => {
                if (detected?.label) {
                    setAnnotationSubject(detected.label);
                }
            })
            .catch((error) => {
                setAnnotationSubject('');
                const message = error instanceof Error ? error.message : '对象识别失败';
                alert(message === 'NOT_AUTHENTICATED' ? '当前未登录或登录状态已过期，请先登录后再使用标记编辑。' : message);
            });
    }, [detectObject]);

    const handleAnnotateRegion = useCallback((element: CanvasElement, region: { x: number; y: number; width: number; height: number }) => {
        enterAnnotationMode(element);
        setSelectedObject({
            id: `manual-${Date.now()}`,
            label: annotationSubject.trim() || '已标记区域',
            score: 1,
            bbox: region,
        });
    }, [annotationSubject, enterAnnotationMode, setSelectedObject]);

    const handleApplyObjectEdit = useCallback(async () => {
        if (!annotationImageId || !annotationObject || !objectEditPrompt.trim()) return;
        const imageElement = elements.find((element) => element.id === annotationImageId);
        if (!imageElement) return;

        try {
            const result = await editObject({
                image: imageElement,
                object: {
                    ...annotationObject,
                    label: annotationSubject.trim() || annotationObject.label || '已标记区域',
                },
                prompt: objectEditPrompt.trim(),
            });

            if (typeof result.imageData === 'string') {
                const versionId=uuidv4();
                const metadata:GenerationMetadata={...imageElement.generationMetadata,recoveryRequestId:undefined,sourcePrompt:objectEditPrompt.trim(),finalPrompt:typeof result.finalPrompt==='string'?result.finalPrompt:objectEditPrompt.trim(),modelVariant:isImageModelId(result.modelVariant)?result.modelVariant:'pro',model:typeof result.model==='string'?result.model:undefined,imageActionKind:'object-edit'};
                void addGenerationHistoryItem({id:versionId,kind:'image',content:result.imageData,prompt:metadata.finalPrompt,model:metadata.model || metadata.modelVariant,createdAt:new Date().toISOString(),origin:{ownerId:user?.id,projectId:currentProjectId || undefined,projectTitle:title,nodeId:imageElement.id,sourceNodeId:imageElement.id},metadata});
                setElements((prev) => prev.map((element) => element.id === imageElement.id ? replaceImageWithVersion(element,{
                    previousContent: element.content,
                    content: result.imageData,
                    prompt:objectEditPrompt.trim(),
                    generationMetadata:metadata,
                    annotationLabel: annotationObject.label,
                    annotationScore: annotationObject.score,
                    annotationPolygon: annotationObject.polygon,
                    annotationMaskUrl: annotationObject.maskUrl,
                },versionId) : element));
            }

            setObjectEditPrompt('');
        } catch (error) {
            const message = error instanceof Error ? error.message : '对象编辑失败';
            alert(message === 'NOT_AUTHENTICATED' ? '当前未登录或登录状态已过期，请先登录后再使用标记编辑。' : message);
        }
    }, [annotationImageId, annotationObject, annotationSubject, editObject, elements, objectEditPrompt, setElements,user?.id,currentProjectId,title]);

    const handleRevertObjectEdit = useCallback(() => {
        if (!annotationImageId) return;
        setElements((prev) => prev.map((element) => {
            if (element.id !== annotationImageId || !element.previousContent) return element;
            const original=Array.isArray(element.imageVersions)?element.imageVersions[0]:undefined;
            if(original && typeof original==='object' && !Array.isArray(original) && typeof original.id==='string')return {...selectImageVersion(element,original.id),previousContent:undefined};
            return {
                ...element,
                content: element.previousContent,
                previousContent: undefined,
            };
        }));
    }, [annotationImageId, setElements]);

    const handleInpaintGenerate = useCallback(async (
        element: CanvasElement,
        input: { image: string; mask: string; prompt: string; expectedPrice?: ExpectedGenerationPrice },
    ) => {
        const scopeKey = `${user?.id || ''}:${currentProjectId || ''}`;
        const isCurrent = () => imageEditScope.current === scopeKey;
        const checkScope = () => {
            if (!isCurrent()) throw new ImageGenerationRequestError('项目已切换，本次未提交编辑任务或扣费', 'IMAGE_NOT_SUBMITTED', 'not_charged', 'failed');
        };
        checkScope();
        const backgroundSource = element.inpaintBackgroundFill
            ? elements.find((item) => item.type === 'connector' && item.connectorTo === element.id
                && item.connectorTargetPort === 'image-in' && item.connectorFromVersionId
                && resolveImageReference(elements, item.connectorFrom, item.connectorFromVersionId)?.content === input.image)
            : undefined;
        const action = element.inpaintOutpaint ? 'expand' : element.inpaintMove ? 'move' : element.inpaintText ? 'text' : element.inpaintErase ? 'erase' : element.inpaintEdit ? 'inpaint' : undefined;
        setIsGenerating(true);
        try {
            if (element.inpaintBackgroundFill) {
                if (!backgroundSource?.connectorFrom || !backgroundSource.connectorFromVersionId || !currentProjectId || !input.expectedPrice) {
                    throw new Error('请保存项目，再从原图图层打开背景补全');
                }
                const [source, mask] = await Promise.all([
                    importRemoteCanvasAsset(input.image, 'image'), importRemoteCanvasAsset(input.mask, 'image'),
                ]);
                const requestId = uuidv4();
                checkScope();
                try {
                    await requestImageGeneration({
                        beforeDispatch: () => {
                            checkScope();
                            setElements((previous) => !isCurrent() || previous.some((node) => containsImageResult(node, requestId)) ? previous
                                : previous.map((node) => node.id === element.id ? { ...node, inpaintRequestId: requestId } : node));
                        },
                        requestId, projectId: currentProjectId, generatorId: element.id,
                        modelVariant: 'nano-banana-pro', resolution: '1K', aspectRatio: element.inpaintOutpaint ? element.requestedAspectRatio ?? 'auto' : 'auto',
                        prompt: backgroundFillPrompt([element.inpaintMove || element.inpaintText, input.prompt].filter(Boolean).join('\n'), action), referenceImages: [input.image, input.mask],
                        expectedPrice: input.expectedPrice,
                        backgroundFill: {
                            source: new URL(source, window.location.origin).pathname,
                            mask: new URL(mask, window.location.origin).pathname,
                            sourceNodeId: backgroundSource.connectorFrom, sourceVersionId: backgroundSource.connectorFromVersionId, action,
                        },
                    });
                } catch (error) {
                    if (error instanceof ImageGenerationRequestError && error.outcome === 'failed') {
                        setElements(previous => !isCurrent() ? previous : previous.map(node => node.id === element.id && node.inpaintRequestId === requestId
                            ? { ...node, inpaintRequestId: undefined } : node));
                    }
                    throw error;
                }
                return;
            }
            const response = await authedFetch('/api/inpaint-image', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    ...input,
                    modelVariant: element.imageModelId || 'nano-banana-pro',
                }),
            });
            const data = await response.json();
            if (!response.ok) throw new Error(data.details || data.error || '局部重绘失败');
            if (typeof data.imageData !== 'string' || !data.imageData) throw new Error('局部重绘未返回图片');

            const completedImage = data.imageData;
            const dimensions = await getImageDimensions(completedImage);
            if (!isCurrent()) return;
            const displaySize = getSmartDisplaySize(dimensions);
            const resultId = uuidv4();
            const connectorId = uuidv4();
            const resultElement: CanvasElement = {
                id: resultId,
                type: 'image',
                sourceImageId: uniqueImageForContent(elements,input.image)?.id,
                x: element.x + (element.width || 440) + 96,
                y: element.y,
                width: displaySize.width,
                height: displaySize.height,
                originalWidth: displaySize.originalWidth,
                originalHeight: displaySize.originalHeight,
                content: completedImage,
                prompt: input.prompt,
                generationMetadata: {
                    sourcePrompt: input.prompt,
                    finalPrompt: input.prompt,
                    imageEditMode: 'generate',
                    modelVariant: element.imageModelId || 'nano-banana-pro',
                    provider: data.provider === 'official' ? 'official' : 'proxy',
                    model: typeof data.model === 'string' ? data.model : undefined,
                    generatedFromNode: true,
                    generatorElementId: element.id,
                },
                linkedElements: [element.id, connectorId],
            };
            const connector: CanvasElement = {
                id: connectorId,
                type: 'connector',
                x: 0,
                y: 0,
                connectorFrom: element.id,
                connectorTo: resultId,
                connectorSourcePort: 'image-out',
                connectorTargetPort: 'image-in',
                connectorDataKind: 'image',
                connectorKind: 'result',
                connectorStyle: 'solid',
                color: '#f43f5e',
            };
            void addGenerationHistoryItem({
 origin: {ownerId:user?.id,projectId:currentProjectId || undefined,projectTitle:title},
                id: resultId,
                kind: 'image',
                content: completedImage,
                prompt: input.prompt,
                model: typeof data.model === 'string' ? data.model : element.imageModelId,
                createdAt: new Date().toISOString(),
                width: displaySize.originalWidth,
                height: displaySize.originalHeight,
                metadata: resultElement.generationMetadata,
            });
            setElements((previous) => !isCurrent() ? previous : groupNewImageEdits(previous,[
                ...previous.map((item) => item.id === element.id ? { ...item, prompt: input.prompt } : item),
                connector,
                resultElement,
            ]));
            setSelectedIds([resultId]);
        } catch (error) {
            if (isCurrent()) throw error;
        } finally {
            if (isCurrent()) setIsGenerating(false);
        }
    }, [setElements, setSelectedIds, currentProjectId, title, user?.id, elements]);

    const handleGlobalViewCapture = useCallback((
        element: CanvasElement,
        images: Array<{ content: string; label: string }>,
    ) => {
        if (images.length === 0) return;
        const resultIds: string[] = [];
        const additions: CanvasElement[] = [];
        images.forEach((image, index) => {
            const resultId = uuidv4();
            const connectorId = uuidv4();
            resultIds.push(resultId);
            const resultElement: CanvasElement = {
                id: resultId,
                type: 'image',
                x: element.x + (element.width || 420) + 90 + (images.length > 1 ? (index % 2) * 390 : 0),
                y: element.y + (images.length > 1 ? Math.floor(index / 2) * 315 : 0),
                width: 360,
                height: 270,
                originalWidth: 1024,
                originalHeight: 768,
                content: image.content,
                generationMetadata: {
                    assetKind: 'image',
                    layoutRole: images.length > 1 ? 'grid-item' : undefined,
                    layoutLabel: image.label,
                    generatedFromNode: true,
                    generatorElementId: element.id,
                },
                linkedElements: [element.id, connectorId],
            };
            additions.push({
                id: connectorId,
                type: 'connector',
                x: 0,
                y: 0,
                connectorFrom: element.id,
                connectorTo: resultId,
                connectorSourcePort: 'image-out',
                connectorTargetPort: 'image-in',
                connectorDataKind: 'image',
                connectorKind: 'result',
                connectorOrder: index,
                connectorStyle: 'solid',
                color: '#10b981',
            }, resultElement);
            void addGenerationHistoryItem({
 origin: {ownerId:user?.id,projectId:currentProjectId || undefined,projectTitle:title},
                id: resultId,
                kind: 'image',
                content: image.content,
                createdAt: new Date().toISOString(),
                width: 1024,
                height: 768,
                metadata: resultElement.generationMetadata,
            });
        });
        setElements((previous) => [...previous, ...additions]);
        setSelectedIds(resultIds);
    }, [setElements, setSelectedIds, currentProjectId, title, user?.id]);

    const handleMotionTransferComplete = useCallback(async (element: CanvasElement, videoUrl: string) => {
        const persistedVideoUrl = await importRemoteCanvasVideo(videoUrl);
        const resultId = uuidv4();
        const connectorId = uuidv4();
        const resultElement: CanvasElement = {
            id: resultId,
            type: 'video',
            x: element.x + (element.width || 420) + 90,
            y: element.y,
            width: 400,
            height: 300,
            originalWidth: 400,
            originalHeight: 300,
            content: persistedVideoUrl,
            prompt: element.prompt,
            generationMetadata: {
                sourcePrompt: element.prompt,
                model: `${element.motionModel || 'kling-2.6'}-${element.motionMode || 'std'}`,
                generatedFromNode: true,
                generatorElementId: element.id,
            },
            linkedElements: [element.id, connectorId],
        };
        const connector: CanvasElement = {
            id: connectorId,
            type: 'connector',
            x: 0,
            y: 0,
            connectorFrom: element.id,
            connectorTo: resultId,
            connectorSourcePort: 'video-out',
            connectorTargetPort: 'video-in',
            connectorDataKind: 'video',
            connectorKind: 'result',
            connectorStyle: 'solid',
            color: '#8b5cf6',
        };
        setElements((previous) => previous.some((candidate) => candidate.id === element.id)
            ? [...previous, connector, resultElement]
            : previous);
        setSelectedIds([resultId]);
        void addGenerationHistoryItem({
 origin: {ownerId:user?.id,projectId:currentProjectId || undefined,projectTitle:title},
            id: resultId,
            kind: 'video',
            content: persistedVideoUrl,
            prompt: element.prompt,
            model: resultElement.generationMetadata?.model,
            createdAt: new Date().toISOString(),
            width: 400,
            height: 300,
            metadata: resultElement.generationMetadata,
        });
    }, [setElements, setSelectedIds, currentProjectId, title, user?.id]);

    const handleInsertHistoryItem = useCallback(async (item: GenerationHistoryItem) => {
        const metadata = {...item.metadata,recoveryRequestId:item.metadata?.recoveryRequestId || item.id,origin:item.origin || item.metadata?.origin};
        if (item.kind === 'image') {
            const dimensions = item.width && item.height
                ? { width: item.width, height: item.height }
                : await getImageDimensions(item.content);
            const displaySize = getSmartDisplaySize(dimensions);
            appendElement({
                id: uuidv4(),
                type: 'image',
                x: 300 - pan.x,
                y: 220 - pan.y,
                width: displaySize.width,
                height: displaySize.height,
                originalWidth: displaySize.originalWidth,
                originalHeight: displaySize.originalHeight,
                content: item.content,
                previewUrl: item.previewUrl,
                thumbnailUrl: item.thumbnailUrl,
                prompt: item.prompt,
                generationMetadata: metadata,
            });
            return;
        }
        appendElement({
            id: uuidv4(),
            type: 'video',
            x: 300 - pan.x,
            y: 220 - pan.y,
            width: 400,
            height: 300,
            content: item.content,
            posterUrl: item.posterUrl,
            prompt: item.prompt,
            generationMetadata: metadata,
        });
    }, [appendElement, pan.x, pan.y]);

    const handleDropImages = useCallback((files: File[], point: { x: number; y: number }) => {
        files.forEach((file, index) => {
            handleAddImage(file, {
                x: point.x + index * 28,
                y: point.y + index * 28,
            });
        });
    }, [handleAddImage]);

    const handleOpenImageEditMode = useCallback((element: CanvasElement, mode: 'generate' | 'relight' | 'restyle' | 'background' | 'enhance' | 'angle', prompt?: string) => {
        if (!element.content) return;

        if (mode === 'relight') {
            setRelightRestoreSelection(selectedIds);
            setRelightRestoreAssetsCollapsed(assetsCollapsed);
            setAssetsCollapsed(true);
            setRelightTargetId(element.id);
            setSelectedIds([element.id]);
            setActiveTool('select');
            return;
        }

        if (mode === 'angle') {
            setAngleTargetId(element.id);
            setSelectedIds([element.id]);
            setActiveTool('select');
            return;
        }

        const generatorElement = createImageGeneratorElement();
        const nextGenerator: CanvasElement = {
            ...generatorElement,
            x: element.x + (element.width || 400) + 120,
            y: element.y,
            width: element.width || generatorElement.width,
            height: element.height || generatorElement.height,
            referenceImageId: element.id,
            referenceImageVersionId: displayedImageVersionId(element),
            initialEditMode: mode,
            initialPrompt: prompt || element.prompt || '',
        };

        setElements((prev) => [...prev, nextGenerator]);
        setSelectedIds([nextGenerator.id]);
        setActiveTool('select');
    }, [assetsCollapsed, createImageGeneratorElement, selectedIds, setActiveTool, setElements, setSelectedIds]);

    const handleCreateImageJson = useCallback((source: CanvasElement) => {
        if (!source.content) return;
        const nodeId = uuidv4();
        const textNode: CanvasElement = {
            id: nodeId,
            type: 'ai-text',
            x: source.x + (source.width || 400) + 100,
            y: source.y,
            width: 440,
            height: 500,
            aiTextOutputFormat: 'json',
            aiInstruction: '分析连接的参考图片，只返回一个合法 JSON 对象，不要 Markdown 代码块或额外说明。字段包括 scene（整体画面描述）、environment（周边环境）、lighting（光线和色温）、objects（数组，每项含 name、material、bbox，bbox 是 0–1000 范围的 [x1,y1,x2,y2]）、surfaces（吊顶、墙面、地面的材质说明）。无法判断的内容使用空字符串或空数组，不要编造。',
        };
        const connector: CanvasElement = {
            id: uuidv4(), type: 'connector', x: 0, y: 0,
            connectorFrom: source.id, connectorTo: nodeId,
            connectorSourcePort: 'image-out', connectorTargetPort: 'reference-in',
            connectorDataKind: 'image', connectorKind: 'reference', connectorStyle: 'solid',
        };
        setElements((current) => [...current, textNode, connector]);
        setSelectedIds([nodeId]);
        setActiveTool('select');
    }, [setActiveTool, setElements, setSelectedIds]);

    const handleGeneratePanorama = useCallback((sourceImage: CanvasElement) => {
        if (!sourceImage.content) return;

        const generatorElement = createPanoramaGeneratorElement();
        const nextGenerator: CanvasElement = {
            ...generatorElement,
            x: sourceImage.x + (sourceImage.width || 400) + 120,
            y: sourceImage.y,
            referenceImageId: sourceImage.id,
            initialEditMode: 'generate',
            initialPrompt: `以这张图为参考，生成一张 720° 全景图，保持场景主体、空间关系和氛围连续，画面适合左右无缝环绕展开。\n\n参考图：当前已生成图片`,
            linkedElements: [sourceImage.id],
        };

        setElements((prev) => [...prev, nextGenerator]);
        setSelectedIds([nextGenerator.id]);
        setActiveTool('select');
    }, [createPanoramaGeneratorElement, setElements, setSelectedIds, setActiveTool]);

    const relightTargetElement = useMemo(
        () => (relightTargetId ? elements.find((element) => element.id === relightTargetId) : undefined),
        [elements, relightTargetId]
    );
    const closeRelightWorkspace = useCallback((options?: { restoreSelection?: boolean; restoreAssetsPanel?: boolean }) => {
        setRelightTargetId(null);
        lastFocusedRelightTargetRef.current = null;

        if (options?.restoreSelection !== false) {
            setSelectedIds((current) => {
                if (current.length > 0 && (!relightTargetId || current[0] !== relightTargetId)) {
                    return current;
                }
                if (relightRestoreSelection && relightRestoreSelection.length > 0) {
                    return relightRestoreSelection;
                }
                return current;
            });
        }

        if (options?.restoreAssetsPanel !== false && relightRestoreAssetsCollapsed !== null) {
            setAssetsCollapsed(relightRestoreAssetsCollapsed);
        }

        setRelightRestoreSelection(null);
        setRelightRestoreAssetsCollapsed(null);
    }, [relightRestoreAssetsCollapsed, relightRestoreSelection, relightTargetId]);
    const isRelightWorkspaceOpen = Boolean(relightTargetElement?.content);
    const shouldShowAssetsPanel = !isRelightWorkspaceOpen;
    const relightFloatingStyle = useMemo(() => {
        if (!relightTargetElement) return null;

        const reservedRight = showChat ? 420 + 16 : 16;
        const availableWidth = Math.max(360, viewportSize.width - reservedRight - 32);
        const minPanelWidth = Math.min(620, availableWidth);
        const maxPanelWidth = 860;
        const panelWidth = Math.min(maxPanelWidth, Math.max(minPanelWidth, availableWidth));
        const targetLeft = relightTargetElement.x * scale + pan.x;
        const targetTop = relightTargetElement.y * scale + pan.y;
        const targetWidth = (relightTargetElement.width || 300) * scale;
        const targetHeight = (relightTargetElement.height || 220) * scale;
        const panelLeft = Math.min(
            Math.max(16, targetLeft + targetWidth / 2 - panelWidth / 2),
            Math.max(16, viewportSize.width - reservedRight - panelWidth)
        );
        const preferredTop = targetTop + targetHeight + 16;
        const top = Math.max(84, preferredTop);
        const maxHeight = Math.max(320, viewportSize.height - top - 16);

        return {
            left: `${panelLeft}px`,
            top: `${top}px`,
            width: `${panelWidth}px`,
            maxHeight: `${maxHeight}px`,
        } as const;
    }, [pan.x, pan.y, relightTargetElement, scale, showChat, viewportSize.height, viewportSize.width]);

    const handleApplyRelight = useCallback(async (config: RelightConfig) => {
        if (!relightTargetElement?.content) return;

        const sourcePrompt = (typeof relightTargetElement.prompt === 'string'
            ? relightTargetElement.prompt.trim()
            : '') || 'Preserve the source image subject and composition while applying the requested relighting controls.';

        setIsRelightSubmitting(true);
        setIsGenerating(true);
        try {
            const relightPayload = {
                viewMode: config.viewMode,
                lightType: 'main' as const,
                presetDirection: config.mainLight.elevation >= 65
                    ? 'top' as const
                    : config.mainLight.elevation <= -65
                        ? 'bottom' as const
                        : (() => {
                            const normalized = ((config.mainLight.azimuth % 360) + 360) % 360;
                            if (normalized < 45 || normalized >= 315) return 'front' as const;
                            if (normalized < 135) return 'right' as const;
                            if (normalized < 225) return 'back' as const;
                            return 'left' as const;
                        })(),
            };

            const result = await requestImageGeneration({
                prompt: sourcePrompt,
                resolution: '2K',
                aspectRatio: (relightTargetElement.requestedAspectRatio as AspectRatio) || 'auto',
                referenceImages: [relightTargetElement.content],
                modelVariant: 'pro',
                editMode: 'relight',
                promptPresetId: 'relight-studio',
                promptPresetLabel: '重打光',
                promptDebug: JSON.stringify({
                    nodeId: relightTargetElement.id,
                    imageUrl: relightTargetElement.content,
                    relight: {
                        ...relightPayload,
                        azimuth: config.mainLight.azimuth,
                        elevation: config.mainLight.elevation,
                        intensity: Number((config.mainLight.intensity / 100).toFixed(2)),
                        color: config.mainLight.color,
                    },
                }),
                relight: {
                    ...relightPayload,
                    azimuth: config.mainLight.azimuth,
                    elevation: config.mainLight.elevation,
                    intensity: Number((config.mainLight.intensity / 100).toFixed(2)),
                    color: config.mainLight.color,
                },
            });

            if (!result.imageData) {
                throw new Error('重打光生成失败');
            }

            const dimensions = await getImageDimensions(result.imageData);
            const displaySize = getSmartDisplaySize(dimensions);

            const newElement: CanvasElement = {
                id: uuidv4(),
                type: 'image',
                x: relightTargetElement.x + (relightTargetElement.width || 400) + 120,
                y: relightTargetElement.y,
                width: displaySize.width,
                height: displaySize.height,
                originalWidth: displaySize.originalWidth,
                originalHeight: displaySize.originalHeight,
                requestedAspectRatio: result.requestedAspectRatio,
                requestedResolution: result.requestedResolution,
                prompt: result.finalPrompt,
                generationMetadata: {
                    ...result.generationMetadata,
                    resolution: result.requestedResolution,
                    aspectRatio: result.requestedAspectRatio,
                    modelVariant: result.returnedModelVariant,
                    provider: result.returnedProvider,
                    providerMode: result.returnedProviderMode,
                    providerFallbackUsed: result.providerFallbackUsed,
                    fallbackFrom: result.fallbackFrom,
                    fallbackReason: result.fallbackReason,
                    model: result.returnedModel,
                    taskId: result.returnedTaskId,
                    proxyTarget: result.returnedProxyTarget,
                    taskStatus: result.returnedTaskStatus,
                    taskPollIntervalMs: result.returnedTaskPollIntervalMs,
                    taskPollTimeoutMs: result.returnedTaskPollTimeoutMs,
                    taskPollAttemptCount: result.returnedTaskPollAttemptCount,
                    taskDurationMs: result.returnedTaskDurationMs,
                    taskCompletedAt: result.returnedTaskCompletedAt,
                    taskPayload: result.returnedTaskPayload as GenerationMetadata['taskPayload'],
                },
                content: result.imageData,
            };

            setElements((prev) => [...prev, newElement]);
            setSelectedIds([newElement.id]);
            void updateProjectThumbnail(result.imageData);
            closeRelightWorkspace({ restoreSelection: false });
        } catch (error) {
            const message = error instanceof Error ? error.message : '重打光失败';
            alert(message);
            throw error;
        } finally {
            setIsGenerating(false);
            setIsRelightSubmitting(false);
        }
    }, [closeRelightWorkspace, relightTargetElement, setElements, setSelectedIds, updateProjectThumbnail]);

    // ── Angle Adjust Panel state & handlers ──────────────────────────────────
    const angleTargetElement = useMemo(
        () => (angleTargetId ? elements.find((el) => el.id === angleTargetId) : undefined),
        [elements, angleTargetId]
    );

    const isAnglePanelOpen = Boolean(angleTargetElement?.content);

    const closeAnglePanel = useCallback(() => {
        setAngleTargetId(null);
    }, []);

    const angleFloatingStyle = useMemo(() => {
        if (!angleTargetElement) return null;

        const reservedRight = showChat ? 420 + 16 : 16;
        const panelWidth = 680;
        const targetLeft = angleTargetElement.x * scale + pan.x;
        const targetTop = angleTargetElement.y * scale + pan.y;
        const targetWidth = (angleTargetElement.width || 300) * scale;
        const targetHeight = (angleTargetElement.height || 220) * scale;

        const panelLeft = Math.min(
            Math.max(16, targetLeft + targetWidth / 2 - panelWidth / 2),
            Math.max(16, viewportSize.width - reservedRight - panelWidth)
        );
        const preferredTop = targetTop + targetHeight + 16;
        const top = Math.max(84, preferredTop);

        return {
            left: `${panelLeft}px`,
            top: `${top}px`,
            width: `${panelWidth}px`,
        } as const;
    }, [angleTargetElement, pan.x, pan.y, scale, showChat, viewportSize.width]);

    const handleApplyAngle = useCallback(async (items: MultiAngleGenerateItem[]) => {
        if (!angleTargetElement?.content || items.length === 0) return;

        setIsAngleSubmitting(true);
        setIsGenerating(true);
        setAngleBatchProgress({ current: 0, total: items.length });

        const basePrompt = angleTargetElement.prompt || '保留主体身份与材质，仅调整视角与透视关系。';
        const sourceX = angleTargetElement.x;
        const sourceY = angleTargetElement.y;
        const sourceWidth = angleTargetElement.width || 400;

        // Start X position: right of source image, offset by index
        const GAP = 24;
        let nextX = sourceX + sourceWidth + 40;

        const generatedIds: string[] = [];

        try {
            for (let i = 0; i < items.length; i++) {
                // Update progress before each generation (1-based)
                setAngleBatchProgress({ current: i + 1, total: items.length });
                const item = items[i];
                const result = await requestImageGeneration({
                    prompt: basePrompt,
                    resolution: '1K',
                    aspectRatio: 'auto',
                    referenceImages: [angleTargetElement.content],
                    modelVariant: 'pro',
                    editMode: 'angle',
                    promptPatch: item.promptPatch,
                });

                if (!result.imageData) continue;

                const dimensions = await getImageDimensions(result.imageData);
                const displaySize = getSmartDisplaySize(dimensions);

                const newElement: CanvasElement = {
                    id: uuidv4(),
                    type: 'image',
                    x: nextX,
                    y: sourceY,
                    width: displaySize.width,
                    height: displaySize.height,
                    originalWidth: displaySize.originalWidth,
                    originalHeight: displaySize.originalHeight,
                    prompt: result.finalPrompt,
                    generationMetadata: {
                        ...result.generationMetadata,
                        resolution: result.requestedResolution,
                        aspectRatio: result.requestedAspectRatio,
                        modelVariant: result.returnedModelVariant,
                        provider: result.returnedProvider,
                    },
                    content: result.imageData,
                };

                setElements((prev) => [...prev, newElement]);
                generatedIds.push(newElement.id);
                nextX += displaySize.width + GAP;
            }

            if (generatedIds.length > 0) {
                setSelectedIds(generatedIds);
            }
            closeAnglePanel();
        } catch (error) {
            const message = error instanceof Error ? error.message : '角度调整失败';
            alert(message);
            throw error;
        } finally {
            setIsGenerating(false);
            setIsAngleSubmitting(false);
            setAngleBatchProgress(undefined);
        }
    }, [angleTargetElement, closeAnglePanel, setElements, setSelectedIds]);
    // ── end Angle Adjust Panel ───────────────────────────────────────────────

    const projectAssets = useProjectAssets(elements);
    const {
        storyboard,
        setStoryboard,
        selectedStoryboardItemId,
        setSelectedStoryboardItemId,
        storyboardLayout,
        setStoryboardLayout,
        handleDeleteElement,
        handleDeleteElements,
        handleAddToStoryboard,
        handleMoveStoryboardItem,
        handleRemoveStoryboardItem,
        handleRenameStoryboardItem,
        handleUpdateStoryboardBrief,
        handleUpdateStoryboardDuration,
        handleUpdateAllStoryboardDurations,
        handleUpdateStoryboardAspectRatio,
        handleUpdateStoryboardOutputSize,
        handleUpdateAllStoryboardRenderProfiles,
        handleNormalizeAllStoryboardOutputSizes,
        handleApplyStoryboardBoardPreset,
        handleAutoStoryboardLayout,
        handleResetStoryboardAspectRatioFromAsset,
        handleUpdateAllStoryboardAspectRatios,
        handleResetAllStoryboardAspectRatiosFromAssets,
        handleStoryboardLayoutChange,
        buildStoryboardLinkedElementPatch,
        getStoryboardNodeSize,
    } = useStoryboardManager({
        projectId,
        elements,
        setElements,
        setSelectedIds,
        projectAssets,
    });
    const handleClearCanvas = useCallback(() => {
        if (elements.length === 0) return;
        if (!window.confirm(`确定清空当前画布的 ${elements.filter((element) => element.type !== 'connector').length} 个节点吗？此操作可以使用 Ctrl+Z 撤销。`)) return;
        handleDeleteElements(elements.map((element) => element.id));
        setSelectedIds([]);
    }, [elements, handleDeleteElements, setSelectedIds]);
    const agentContext = useAgentContext({
        page: 'canvas',
        projectId,
        selectedIds,
        elements,
        assetIds: projectAssets.map((asset) => asset.id),
        selectedObject: annotationObject,
        selectedStoryboardItemId,
        storyboardCount: storyboard.length,
        storyboardItems: storyboard.map((item) => ({
            id: item.id,
            order: item.order,
            title: item.title,
            sourcePrompt: item.sourcePrompt,
            aspectRatio: item.aspectRatio,
            outputSize: item.outputSize,
            thumbnailUrl: item.thumbnailUrl,
        })),
    });
    const { runAgent, isRunning: isAgentRunning, cancelAgent, dismissPlan, activePlan, planApproval, repricePlan, confirmPlan, result: agentLatestResult } = useAgentRunner(user?.id, currentProjectId);
    const agentCanvasScope = useRef({ projectId: currentProjectId, owner: user?.id });
    agentCanvasScope.current = { projectId: currentProjectId, owner: user?.id };

    const handleInsertAsset = useCallback((asset: ProjectAsset) => {
        const resolvedAspectRatio = asset.aspectRatio ?? inferStoryboardAspectRatio(asset.width, asset.height);
        const aspectMeta = getStoryboardAspectMeta(resolvedAspectRatio);
        const width = asset.width || aspectMeta.canvasWidth;
        const height = asset.height || aspectMeta.canvasHeight;
        const x = (window.innerWidth / 2 - pan.x) / scale - width / 2;
        const y = (window.innerHeight / 2 - 56 - pan.y) / scale - height / 2;

        appendElement(buildCanvasElementBase({
            id: uuidv4(),
            type: asset.type,
            x,
            y,
            width,
            height,
            content: asset.url,
            prompt: asset.prompt,
        }));
    }, [appendElement, pan.x, pan.y, scale]);

    const centerPanForElement = useCallback((element: { x: number; y: number; width?: number; height?: number }, options?: { chromeOffset?: number; viewportWidth?: number; viewportHeight?: number }) => ({
        x: (options?.viewportWidth ?? window.innerWidth) / 2 - ((element.x + (element.width || 300) / 2) * scale),
        y: (options?.viewportHeight ?? window.innerHeight) / 2 - (options?.chromeOffset ?? 56) - ((element.y + (element.height || 200) / 2) * scale),
    }), [scale]);

    const handleLocateTaskNode = useCallback((nodeId: string) => {
        const source = elements.find((element) => containsImageResult(element,nodeId));
        if (!source) return;
        setSelectedIds([source.id]);
        setPan(centerPanForElement(source));
    }, [centerPanForElement, elements, setPan]);
    const focusedSourceLink = useRef('');
    const requestedSourceNode = searchParams.get('focusNode');
    useEffect(()=>{
        if(isHydrating || !requestedSourceNode || !currentProjectId || currentProjectId!==projectId)return;
        const key=`${currentProjectId}:${requestedSourceNode}`;
        if(focusedSourceLink.current===key || !elements.some(element=>containsImageResult(element,requestedSourceNode)))return;
        focusedSourceLink.current=key;
        handleLocateTaskNode(requestedSourceNode);
    },[isHydrating,requestedSourceNode,currentProjectId,projectId,elements,handleLocateTaskNode]);

    const handleRetryTask = useCallback((entry: CanvasTaskLogEntry) => {
        const source = entry.nodeId ? elements.find((element) => element.id === entry.nodeId) : undefined;
        if (!source || (source.type !== 'image-generator' && source.type !== 'video-generator')) {
            recordTask({
                id: entry.id,
                nodeId: entry.nodeId,
                taskId: entry.taskId,
                kind: entry.kind,
                status: 'failed',
                progress: entry.progress,
                message: '无法重试：原始生成节点已不存在',
                provider: entry.provider,
                model: entry.model,
                error: '请在画布中新建生成节点后重新提交。',
            });
            return;
        }

        setSelectedIds([source.id]);
        setPan(centerPanForElement(source));
        window.setTimeout(() => dispatchCanvasTaskRetry(source.id), 80);
    }, [centerPanForElement, elements, recordTask, setPan]);

    useEffect(() => {
        if (!relightTargetId) {
            lastFocusedRelightTargetRef.current = null;
            return;
        }

        if (!relightTargetElement || relightTargetElement.type !== 'image' || !relightTargetElement.content) {
            closeRelightWorkspace();
            return;
        }

        if (lastFocusedRelightTargetRef.current === relightTargetId) {
            return;
        }

        setSelectedIds((prev) => (prev.length === 1 && prev[0] === relightTargetId ? prev : [relightTargetId]));
        setPan(centerPanForElement(relightTargetElement, {
            viewportWidth: Math.max(0, viewportSize.width - (showChat ? 420 : 0)),
            viewportHeight: viewportSize.height,
        }));
        lastFocusedRelightTargetRef.current = relightTargetId;
    }, [centerPanForElement, closeRelightWorkspace, relightTargetElement, relightTargetId, setPan, showChat, viewportSize.height, viewportSize.width]);

    const handleLocateAsset = useCallback((asset: ProjectAsset) => {
        const source = elements.find((element) => element.id === asset.elementId);
        if (!source) return;

        setSelectedIds([source.id]);
        setPan(centerPanForElement(source));
    }, [centerPanForElement, elements, setPan]);

    const handleLocateStoryboardItem = useCallback((item: StoryboardItem) => {
        setSelectedStoryboardItemId(item.id);
        const asset = projectAssets.find((entry) => entry.id === item.assetId);
        if (asset) {
            handleLocateAsset(asset);
            return;
        }

        const source = elements.find((element) => element.id === item.elementId);
        if (!source) return;
        setSelectedIds([source.id]);
        setPan(centerPanForElement(source));
    }, [centerPanForElement, elements, handleLocateAsset, projectAssets, setPan, setSelectedStoryboardItemId]);

    const miniMapData = useMemo(() => {
        const drawableElements = elements.filter((element) => element.type !== 'connector');
        if (drawableElements.length === 0) {
            return {
                bounds: { left: -800, top: -600, right: 800, bottom: 600 },
                viewport: {
                    left: -viewportSize.width / 2,
                    top: -viewportSize.height / 2,
                    right: viewportSize.width / 2,
                    bottom: viewportSize.height / 2,
                },
                nodes: [] as typeof drawableElements,
            };
        }

        const left = Math.min(...drawableElements.map((el) => el.x));
        const top = Math.min(...drawableElements.map((el) => el.y));
        const right = Math.max(...drawableElements.map((el) => el.x + (el.width || 120)));
        const bottom = Math.max(...drawableElements.map((el) => el.y + (el.height || 120)));
        const padding = 240;
        return {
            bounds: { left: left - padding, top: top - padding, right: right + padding, bottom: bottom + padding },
            viewport: {
                left: -pan.x / scale,
                top: -pan.y / scale,
                right: (viewportSize.width - pan.x) / scale,
                bottom: (viewportSize.height - pan.y) / scale,
            },
            nodes: drawableElements,
        };
    }, [elements, pan.x, pan.y, scale, viewportSize.height, viewportSize.width]);

    const handleUseAsVideoReference = useCallback((asset: ProjectAsset) => {
        const activeGenerator = elements.find((element) => selectedIds.length === 1 && element.id === selectedIds[0] && element.type === 'video-generator');
        if (activeGenerator) {
            handleElementChange(activeGenerator.id, { referenceImageId: asset.elementId });
            setSelectedIds([activeGenerator.id]);
            return;
        }

        const sourceElement = elements.find((element) => element.id === asset.elementId);
        if (!sourceElement) return;

        const baseGenerator = createVideoGeneratorElement();
        const generatorElement: CanvasElement = {
            ...baseGenerator,
            x: sourceElement.x + (sourceElement.width || 400) + 120,
            y: sourceElement.y,
            referenceImageId: sourceElement.id,
        };

        setElements((prev) => [...prev, generatorElement]);
        setSelectedIds([generatorElement.id]);
        setActiveTool('select');
    }, [createVideoGeneratorElement, elements, handleElementChange, selectedIds, setActiveTool, setElements, setSelectedIds]);

    const handleMiniMapNavigate = useCallback((clientX: number, clientY: number, rect: DOMRect) => {
        const { bounds, viewport } = miniMapData;
        const width = Math.max(1, bounds.right - bounds.left);
        const height = Math.max(1, bounds.bottom - bounds.top);
        const relativeX = Math.min(Math.max(0, clientX - rect.left), rect.width) / rect.width;
        const relativeY = Math.min(Math.max(0, clientY - rect.top), rect.height) / rect.height;

        const viewportWidth = viewport.right - viewport.left;
        const viewportHeight = viewport.bottom - viewport.top;
        const targetCenterX = bounds.left + relativeX * width;
        const targetCenterY = bounds.top + relativeY * height;
        const unclampedLeft = targetCenterX - viewportWidth / 2;
        const unclampedTop = targetCenterY - viewportHeight / 2;
        const minLeft = bounds.left;
        const maxLeft = Math.max(bounds.left, bounds.right - viewportWidth);
        const minTop = bounds.top;
        const maxTop = Math.max(bounds.top, bounds.bottom - viewportHeight);
        const targetLeft = Math.min(Math.max(unclampedLeft, minLeft), maxLeft);
        const targetTop = Math.min(Math.max(unclampedTop, minTop), maxTop);

        setPan({
            x: -targetLeft * scale,
            y: -targetTop * scale,
        });
    }, [miniMapData, scale, setPan]);

    const handleMiniMapFocusElement = useCallback((element: CanvasElement) => {
        const centerX = element.x + (element.width || 120) / 2;
        const centerY = element.y + (element.height || 90) / 2;
        setSelectedIds([element.id]);
        setPan({
            x: viewportSize.width / 2 - centerX * scale,
            y: viewportSize.height / 2 - centerY * scale,
        });
    }, [scale, setPan, viewportSize.height, viewportSize.width]);

    const handleFitCanvas = useCallback(() => {
        const { bounds } = miniMapData;
        const contentWidth = Math.max(1, bounds.right - bounds.left);
        const contentHeight = Math.max(1, bounds.bottom - bounds.top);
        const padding = 96;
        const nextScale = Math.min(
            3,
            Math.max(
                0.2,
                Math.min(
                    (viewportSize.width - padding * 2) / contentWidth,
                    (viewportSize.height - padding * 2) / contentHeight,
                ),
            ),
        );

        const centerX = (bounds.left + bounds.right) / 2;
        const centerY = (bounds.top + bounds.bottom) / 2;
        zoomTo(nextScale, { x: viewportSize.width / 2, y: viewportSize.height / 2 });
        window.setTimeout(() => {
            setPan({
                x: viewportSize.width / 2 - centerX * nextScale,
                y: viewportSize.height / 2 - centerY * nextScale,
            });
        }, 0);
    }, [miniMapData, setPan, viewportSize.height, viewportSize.width, zoomTo]);


    // eslint-disable-next-line react-hooks/exhaustive-deps -- This builder intentionally reads current canvas/storyboard state; refactoring this fragile file is higher risk than the lint warning.
    function buildStoryboardVideoFlow(item: StoryboardItem, options?: { x?: number; y?: number; forceStandalone?: boolean; shotIndex?: number; sequenceState?: 'single' | 'first' | 'middle' | 'last'; layoutMode?: StoryboardLayoutMode }) {
        const source = elements.find((element) => element.id === item.elementId);
        const resolvedAspectRatio = item.aspectRatio ?? '9:16';
        const fallbackMeta = getStoryboardAspectMeta(resolvedAspectRatio);
        const resolvedOutputSize = item.outputSize ?? fallbackMeta.videoSize;
        const { width, height, videoSize, orientation, label, shortLabel, displaySize, renderProfile } = getStoryboardNodeSize(resolvedAspectRatio, resolvedOutputSize);
        const resolvedOrientation = item.orientation ?? fallbackMeta.orientation;
        const spacing = 120;

        const fallbackX = options?.x ?? ((window.innerWidth / 2 - pan.x) / scale - width / 2);
        const fallbackY = options?.y ?? ((window.innerHeight / 2 - 56 - pan.y) / scale - height / 2);

        const shotIndex = (options?.shotIndex ?? item.order) + 1;
        const shotCount = storyboard.length;
        const shotLabel = `Shot ${String(shotIndex).padStart(2, '0')}`;
        const durationLabel = `${item.durationSec ?? 5}s`;
        const sequenceState = options?.sequenceState ?? 'single';
        const layoutMode = options?.layoutMode ?? storyboardLayout;
        const boardMode = getStoryboardBoardMode(layoutMode, sequenceState);
        const sequenceHint = getStoryboardSequenceHint(layoutMode, sequenceState);
        const frameDeltaLabel = getStoryboardFrameDeltaLabel(item.sourceAspectRatio ?? resolvedAspectRatio, resolvedAspectRatio);
        const draftPrompt = [
            shotLabel,
            item.title,
            `${resolvedAspectRatio} · ${label} · ${durationLabel}`,
            item.sourcePrompt,
            `输出画幅请保持 ${resolvedAspectRatio}（${resolvedOrientation} / ${resolvedOutputSize}）。`,
            `分镜画幅映射：${frameDeltaLabel}。`,
            item.type === 'image' ? '请基于这张分镜参考图生成一个具有镜头运动与主体动作的视频镜头。' : '请基于这个分镜片段继续生成风格一致、运动自然的视频镜头。',
        ].filter(Boolean).join('｜');

        if (!source || options?.forceStandalone) {
            const standaloneId = uuidv4();
            const standaloneElement: CanvasElement = {
                ...createVideoGeneratorElement(),
                id: standaloneId,
                x: fallbackX,
                y: fallbackY,
                width,
                height,
                prompt: draftPrompt,
                content: resolvedOutputSize,
                originalWidth: width,
                originalHeight: height,
                storyboardItemId: item.id,
                storyboardShotLabel: shotLabel,
                storyboardTitle: item.title,
                storyboardMeta: formatStoryboardMeta(resolvedAspectRatio, item.durationSec ?? 5, item.renderProfile ?? renderProfile),
                storyboardBrief: item.sourcePrompt,
                storyboardAspectRatio: resolvedAspectRatio,
                storyboardVideoSize: resolvedOutputSize,
                storyboardOrientation: resolvedOrientation,
                storyboardSourceAspectRatio: item.sourceAspectRatio ?? resolvedAspectRatio,
                storyboardSourceVideoSize: item.sourceOutputSize ?? resolvedOutputSize,
                storyboardSourceOrientation: item.sourceOrientation ?? resolvedOrientation,
                storyboardRenderProfile: item.renderProfile ?? renderProfile,
                storyboardDurationSec: item.durationSec ?? 5,
                storyboardShotIndex: shotIndex,
                storyboardShotCount: shotCount,
                storyboardSequenceState: sequenceState,
                storyboardSequenceHint: sequenceHint,
                storyboardBoardMode: boardMode,
            };
            return {
                sourceId: undefined,
                generatorId: standaloneId,
                elementsToAdd: [standaloneElement],
                selectedId: standaloneId,
                updateSource: false,
            };
        }

        const connectorId = uuidv4();
        const generatorId = uuidv4();

        const generatorElement: CanvasElement = {
            ...createVideoGeneratorElement(),
            id: generatorId,
            x: options?.x ?? (source.x + (source.width || width) + spacing),
            y: options?.y ?? source.y,
            width,
            height,
            originalWidth: width,
            originalHeight: height,
            referenceImageId: source.type === 'image' ? source.id : undefined,
            prompt: draftPrompt,
            content: resolvedOutputSize,
            linkedElements: [source.id, connectorId],
            storyboardItemId: item.id,
            storyboardShotLabel: shotLabel,
            storyboardTitle: item.title,
            storyboardMeta: formatStoryboardMeta(resolvedAspectRatio, item.durationSec ?? 5, item.renderProfile ?? renderProfile),
            storyboardBrief: item.sourcePrompt,
            storyboardAspectRatio: resolvedAspectRatio,
            storyboardVideoSize: resolvedOutputSize,
            storyboardOrientation: resolvedOrientation,
            storyboardSourceAspectRatio: item.sourceAspectRatio ?? resolvedAspectRatio,
            storyboardSourceVideoSize: item.sourceOutputSize ?? resolvedOutputSize,
            storyboardSourceOrientation: item.sourceOrientation ?? resolvedOrientation,
            storyboardRenderProfile: item.renderProfile ?? renderProfile,
            storyboardDurationSec: item.durationSec ?? 5,
            storyboardShotIndex: shotIndex,
            storyboardShotCount: shotCount,
            storyboardSequenceState: sequenceState,
            storyboardSequenceHint: sequenceHint,
            storyboardBoardMode: boardMode,
        };

        const connectorElement: CanvasElement = {
            id: connectorId,
            type: 'connector',
            x: 0,
            y: 0,
            connectorFrom: source.id,
            connectorTo: generatorId,
            connectorStyle: 'dashed',
            color: '#6B7280',
            strokeWidth: 2,
        };

        return {
            sourceId: source.id,
            generatorId,
            elementsToAdd: [connectorElement, generatorElement],
            selectedId: generatorId,
            updateSource: true,
            connectorId,
            meta: {
                aspectRatio: item.aspectRatio ?? '9:16',
                orientation,
                label,
                shortLabel,
                videoSize,
                displaySize,
                durationLabel,
            },
        };
    }

    const handleCreateVideoFromStoryboard = useCallback((item: StoryboardItem) => {
        const flow = buildStoryboardVideoFlow(item, { shotIndex: item.order, sequenceState: 'single', layoutMode: storyboardLayout });

        setElements((prev) => {
            if (!flow.updateSource || !flow.sourceId || !flow.connectorId) {
                return [...prev, ...flow.elementsToAdd];
            }

            const updatedPrev = prev.map((el) => {
                if (el.id === flow.sourceId) {
                    return {
                        ...el,
                        linkedElements: Array.from(new Set([...(el.linkedElements || []), flow.connectorId, flow.generatorId])),
                    };
                }
                return el;
            });
            return [...updatedPrev, ...flow.elementsToAdd];
        });

        setSelectedIds([flow.selectedId]);
        setActiveTool('select');
    }, [buildStoryboardVideoFlow, setActiveTool, setElements, setSelectedIds, storyboardLayout]);

    const handleCreateStoryboardFlow = useCallback(() => {
        if (storyboard.length === 0) return;

        const nodeSizes = storyboard.map((item) => getStoryboardNodeSize(item.aspectRatio, item.outputSize));
        const orientationMix = storyboard.reduce((acc, item) => {
            const orientation = getStoryboardAspectMeta(item.aspectRatio ?? '9:16').orientation;
            acc[orientation] += 1;
            return acc;
        }, { portrait: 0, landscape: 0, square: 0 });
        const hasMixedFrames = [orientationMix.portrait, orientationMix.landscape, orientationMix.square].filter((count) => count > 0).length > 1;
        const maxWidth = nodeSizes.reduce((max, size) => Math.max(max, size.width), 320);
        const maxHeight = nodeSizes.reduce((max, size) => Math.max(max, size.height), 320);
        const horizontalGap = hasMixedFrames ? 128 : 112;
        const verticalGap = hasMixedFrames ? 96 : 84;
        const boardPaddingX = storyboardLayout === 'horizontal' ? (hasMixedFrames ? 84 : 64) : (hasMixedFrames ? 64 : 48);
        const boardPaddingY = storyboardLayout === 'horizontal' ? (hasMixedFrames ? 64 : 52) : (hasMixedFrames ? 52 : 40);
        const orientationLaneMap = hasMixedFrames
            ? storyboard.reduce((acc, item) => {
                const orientation = getStoryboardAspectMeta(item.aspectRatio ?? '9:16').orientation;
                if (!(orientation in acc)) {
                    acc[orientation] = Object.keys(acc).length;
                }
                return acc;
            }, {} as Partial<Record<'portrait' | 'landscape' | 'square', number>>)
            : {};
        const boardMetrics = storyboardLayout === 'horizontal'
            ? {
                width: nodeSizes.reduce((sum, size, index) => {
                    const gap = index === 0 ? 0 : (nodeSizes[index - 1].width >= 380 || size.width >= 380 ? horizontalGap + 16 : size.width <= 280 ? horizontalGap - 10 : horizontalGap);
                    return sum + size.width + gap;
                }, 0),
                height: maxHeight,
            }
            : {
                width: maxWidth,
                height: nodeSizes.reduce((sum, size) => sum + size.height, 0) + Math.max(0, storyboard.length - 1) * verticalGap,
            };

        const boardBaseX = (window.innerWidth / 2 - pan.x) / scale - (boardMetrics.width + boardPaddingX * 2) / 2;
        const boardBaseY = (window.innerHeight / 2 - 56 - pan.y) / scale - (boardMetrics.height + boardPaddingY * 2) / 2;
        const baseX = boardBaseX + boardPaddingX;
        const baseY = boardBaseY + boardPaddingY;
        const boardSummary = summarizeProductionBoard(storyboard);
        const recommendedLayout = boardSummary.recommendedLayout;
        const layoutBiasX = storyboardLayout === 'horizontal' && recommendedLayout !== 'horizontal' ? 12 : 0;
        const layoutBiasY = storyboardLayout === 'vertical' && recommendedLayout !== 'vertical' ? 12 : 0;
        const boardOrientationSummary = [
            orientationMix.portrait > 0 ? `Portrait × ${orientationMix.portrait}` : null,
            orientationMix.landscape > 0 ? `Landscape × ${orientationMix.landscape}` : null,
            orientationMix.square > 0 ? `Square × ${orientationMix.square}` : null,
        ].filter(Boolean).join(' · ');
        const boardSurfaceElement: CanvasElement = {
            id: uuidv4(),
            type: 'shape',
            shapeType: 'square',
            storyboardElementRole: 'board-surface',
            x: boardBaseX - 16,
            y: boardBaseY - 20,
            width: boardMetrics.width + boardPaddingX * 2 + 32,
            height: boardMetrics.height + boardPaddingY * 2 + 40,
            color: '#f8fafc',
            borderRadius: 30,
        };

        const boardAccentElement: CanvasElement = {
            id: uuidv4(),
            type: 'text',
            storyboardElementRole: 'board-header',
            x: boardBaseX,
            y: boardBaseY - 84,
            width: Math.max(360, Math.min(boardMetrics.width + boardPaddingX * 2, 760)),
            height: 88,
            content: `${boardSummary.boardTitle}｜${storyboard.length} 个镜头｜${recommendedLayout === storyboardLayout ? '布局已对齐' : `建议切换${recommendedLayout === 'horizontal' ? '横向流程' : '纵向队列'}`}｜${hasMixedFrames ? '自适应画幅' : '统一画幅'}｜${boardOrientationSummary || '竖版 × 0'}｜${boardSummary.laneSummary}｜${boardSummary.reviewRailSummary}｜${boardSummary.coverageSummary}｜${boardSummary.renderSummary}｜${boardSummary.durationSummary}｜${boardSummary.frameSummary}｜${boardSummary.boardSubtitle}`,
            fontSize: 14,
            color: '#0f172a',
            backgroundColor: '#ffffff',
            borderRadius: 18,
            strokeWidth: 1,
            strokeStyle: 'solid',
            borderColor: recommendedLayout === storyboardLayout ? '#86efac' : '#fcd34d',
        };

        const laneCount = Math.max(1, Object.keys(orientationLaneMap).length);
        const laneElements: CanvasElement[] = hasMixedFrames
            ? (Object.entries(orientationLaneMap) as Array<["portrait" | "landscape" | "square", number | undefined]>)
                .filter(([, laneIndex]) => typeof laneIndex === 'number')
                .flatMap(([orientation, laneIndex]) => {
                    const lane = laneIndex ?? 0;
                    const horizontalLaneHeight = Math.max(140, (boardMetrics.height + boardPaddingY * 2 - 48 - (laneCount - 1) * 16) / laneCount);
                    const verticalLaneWidth = Math.max(220, (boardMetrics.width + boardPaddingX * 2 - 48 - (laneCount - 1) * 18) / laneCount);
                    const laneX = storyboardLayout === 'horizontal'
                        ? boardBaseX + 18
                        : boardBaseX + 20 + lane * (verticalLaneWidth + 18);
                    const laneY = storyboardLayout === 'horizontal'
                        ? boardBaseY + 24 + lane * (horizontalLaneHeight + 16)
                        : boardBaseY + 22;
                    const laneWidth = storyboardLayout === 'horizontal'
                        ? boardMetrics.width + boardPaddingX * 2 - 36
                        : verticalLaneWidth;
                    const laneHeight = storyboardLayout === 'horizontal'
                        ? horizontalLaneHeight
                        : boardMetrics.height + boardPaddingY * 2 - 44;
                    return [
                        {
                            id: uuidv4(),
                            type: 'shape',
                            shapeType: 'square',
                            storyboardElementRole: 'board-lane',
                            storyboardLaneOrientation: orientation,
                            x: laneX,
                            y: laneY,
                            width: laneWidth,
                            height: laneHeight,
                            color: '#ffffff',
                        },
                        {
                            id: uuidv4(),
                            type: 'text',
                            storyboardElementRole: 'board-lane-label',
                            storyboardLaneOrientation: orientation,
                            x: laneX + 12,
                            y: laneY + 10,
                            width: 180,
                            height: 24,
                            content: `${orientation.toUpperCase()} LANE`,
                            fontSize: 11,
                            color: orientation === 'landscape' ? '#7c3aed' : orientation === 'square' ? '#059669' : '#0284c7',
                        },
                    ] as CanvasElement[];
                })
            : [];

        let cursorX = baseX;
        let cursorY = baseY;
        const flows = storyboard.map((item, index) => {
            const nodeSize = nodeSizes[index];
            const itemOrientation = getStoryboardAspectMeta(item.aspectRatio ?? '9:16').orientation;
            const laneIndex = orientationLaneMap[itemOrientation] ?? 0;
            const laneTrackOffsetX = hasMixedFrames && storyboardLayout !== 'horizontal'
                ? laneIndex * Math.max(220, (boardMetrics.width + boardPaddingX * 2 - 48 - (laneCount - 1) * 18) / laneCount + 18)
                : 0;
            const laneTrackOffsetY = hasMixedFrames && storyboardLayout === 'horizontal'
                ? laneIndex * Math.max(140, (boardMetrics.height + boardPaddingY * 2 - 48 - (laneCount - 1) * 16) / laneCount + 16)
                : 0;
            const laneOffsetX = storyboardLayout === 'horizontal'
                ? (hasMixedFrames ? (itemOrientation === 'portrait' ? 24 : itemOrientation === 'square' ? 12 : 0) : 0)
                : laneTrackOffsetX + (hasMixedFrames ? 12 : 0);
            const laneOffsetY = storyboardLayout === 'horizontal'
                ? laneTrackOffsetY + (hasMixedFrames ? 18 : 0)
                : (hasMixedFrames ? (itemOrientation === 'landscape' ? 14 : itemOrientation === 'square' ? 8 : 0) : 0);
            const x = storyboardLayout === 'horizontal'
                ? cursorX + laneOffsetX + layoutBiasX
                : boardBaseX + 30 + laneOffsetX + layoutBiasX;
            const y = storyboardLayout === 'horizontal'
                ? boardBaseY + 42 + laneOffsetY + layoutBiasY
                : cursorY + laneOffsetY + layoutBiasY;

            if (storyboardLayout === 'horizontal') {
                const adaptiveGap = nodeSize.width >= 380 ? horizontalGap + 16 : nodeSize.width <= 280 ? horizontalGap - 10 : horizontalGap;
                cursorX += nodeSize.width + adaptiveGap;
            } else {
                cursorY += nodeSize.height + verticalGap;
            }

            return buildStoryboardVideoFlow(item, {
                x,
                y,
                forceStandalone: true,
                shotIndex: index,
                sequenceState: storyboard.length === 1 ? 'single' : index === 0 ? 'first' : index === storyboard.length - 1 ? 'last' : 'middle',
                layoutMode: storyboardLayout,
            });
        });

        setElements((prev) => [boardSurfaceElement, ...prev, ...laneElements, boardAccentElement, ...flows.flatMap((flow) => flow.elementsToAdd)]);
        setSelectedIds([boardAccentElement.id, ...flows.map((flow) => flow.selectedId)]);
        setActiveTool('select');
    }, [buildStoryboardVideoFlow, getStoryboardNodeSize, pan.x, pan.y, scale, setActiveTool, setElements, setSelectedIds, storyboard, storyboardLayout]);

    const { beginOperation } = useCanvasHistory({
        elements,
        storyboard,
        storyboardLayout,
        selectedStoryboardItemId,
        isLoading: isHydrating,
        selectedIds,
        setElements,
        setStoryboard,
        setStoryboardLayout,
        setSelectedIds,
        setSelectedStoryboardItemId,
        deleteElements: handleDeleteElements,
        saveProject,
    });

    const handleVideoGeneratorNodeComplete = useCallback(async (generator: CanvasElement, remoteVideoUrl: string) => {
        const opening = agentCanvasScope.current;
        const videoUrl = await importRemoteCanvasVideo(remoteVideoUrl);
        if (opening.projectId !== agentCanvasScope.current.projectId || opening.owner !== agentCanvasScope.current.owner) return;
        const resultId = typeof generator.generationMetadata?.recoveryRequestId === 'string' ? generator.generationMetadata.recoveryRequestId : uuidv4();
        const connectorId = uuidv4();
        const resultWidth = Math.max(320, generator.width || 430);
        const resultHeight = Math.max(240, Math.round(resultWidth * 9 / 16));
        const videoElement: CanvasElement = {
            id: resultId,
            type: 'video',
            x: generator.x + (generator.width || 430) + 96,
            y: generator.y,
            width: resultWidth,
            height: resultHeight,
            originalWidth: resultWidth,
            originalHeight: resultHeight,
            content: videoUrl,
            prompt: generator.prompt,
            videoModelId: generator.videoModelId,
            videoAspectRatio: generator.videoAspectRatio,
            videoDuration: generator.videoDuration,
            videoResolution: generator.videoResolution,
            generationMetadata: generator.generationMetadata,
            linkedElements: [generator.id, connectorId],
        };
        const connector: CanvasElement = {
            id: connectorId,
            type: 'connector',
            x: 0,
            y: 0,
            connectorFrom: generator.id,
            connectorTo: resultId,
            connectorSourcePort: 'video-out',
            connectorTargetPort: 'video-in',
            connectorDataKind: 'video',
            connectorKind: 'result',
            connectorStyle: 'dashed',
            connectorOrder: 0,
            color: '#8b5cf6',
            strokeWidth: 2,
        };

        beginOperation();
        setElements((previous) => previous.some(e => e.id === resultId || (generator.generationMetadata?.taskId && e.type === 'video' && e.generationMetadata?.taskId === generator.generationMetadata.taskId)) ? previous : [...previous, videoElement, connector]);
        setSelectedIds([resultId]);
        void addGenerationHistoryItem({
 origin: {ownerId:user?.id,projectId:currentProjectId || undefined,projectTitle:title},
            id: resultId,
            kind: 'video',
            content: videoUrl,
            prompt: generator.prompt,
            model: generator.videoModelId,
            createdAt: new Date().toISOString(),
            width: resultWidth,
            height: resultHeight,
            metadata: generator.generationMetadata,
        });
    }, [beginOperation, setElements, setSelectedIds, currentProjectId, title, user?.id]);

    const handleCreateInpaintSelection = useCallback((source: CanvasElement, mask: string, backgroundFill = false, edit?: ImageExpansion | ImageMove | ImageTextEdit | { kind: 'erase' }) => {
        if (source.type !== 'image' || !source.content) return;
        const expansion = edit && 'image' in edit ? edit : undefined;
        const move = edit && 'kind' in edit && edit.kind === 'move' ? edit : undefined;
        const textEdit = edit && 'kind' in edit && edit.kind === 'text' ? edit : undefined;
        const inputImage: CanvasElement = expansion ? {
            id: uuidv4(), type: 'image', x: source.x + (source.width || 320) + 96, y: source.y,
            ...getSmartDisplaySize(expansion), content: expansion.image,
            originalWidth: expansion.width, originalHeight: expansion.height,
            generationMetadata: { assetKind: 'image', imageActionKind: 'outpaint-input', imageActionLabel: '扩图底图', branchedFromCanvasAction: true },
        } : source;
        const sourcePort = getNodePorts(inputImage).find((port) => port.id === 'image-out' && port.direction === 'output');
        const ratio = (inputImage.originalWidth || inputImage.width || 440) / (inputImage.originalHeight || inputImage.height || 360);
        const width = Math.min(560, 440 * ratio);
        const target = {
            ...createInpaintElement(),
            x: inputImage.x + (inputImage.width || 320) + 96,
            y: inputImage.y,
            width,
            height: width / ratio,
            inpaintMask: mask,
            inpaintBackgroundFill: true,
            inpaintEdit: !backgroundFill && !edit ? true : undefined,
            inpaintErase: edit && 'kind' in edit && edit.kind === 'erase' ? true : undefined,
            ...(expansion ? { inpaintOutpaint: true, requestedAspectRatio: expansion.ratio, prompt: '自然延展白色蒙版覆盖的新增区域，使构图、透视与光照衔接一致。' } : move ? { inpaintMove: move.prompt, prompt: '保持主体外观，让移动后的光照和背景自然衔接。' } : textEdit ? { inpaintText: textEdit.prompt, prompt: '保持文字与原图的排版一致。' } : backgroundFill ? { prompt: '移除白色蒙版内的主体，延续周边的背景结构、材质和光照，补全被遮挡的区域。' } : {}),
        };
        const targetPort = sourcePort && getPreferredCompatibleInputPort(target, sourcePort);
        if (!sourcePort || !targetPort) return;
        const connection: CanvasElement = {
            id: uuidv4(),
            type: 'connector',
            x: 0,
            y: 0,
            connectorFrom: inputImage.id,
            connectorTo: target.id,
            connectorFromVersionId: displayedImageVersionId(inputImage),
            connectorSourcePort: sourcePort.id,
            connectorTargetPort: targetPort.id,
            connectorDataKind: sourcePort.kind,
            connectorKind: connectionKindForPorts(sourcePort, targetPort),
            connectorStyle: 'solid',
            color: PORT_COLORS[sourcePort.kind],
        };
        beginOperation();
        const expandedNodes: CanvasElement[] = expansion ? [inputImage, {
            id: uuidv4(), type: 'connector', x: 0, y: 0, connectorFrom: source.id, connectorTo: inputImage.id,
            connectorFromVersionId: displayedImageVersionId(source), connectorStyle: 'dashed', color: '#94A3B8',
        }] : [];
        setElements((current) => [...current, ...expandedNodes, target, connection]);
        setSelectedIds([target.id]);
        setActiveTool('select');
    }, [beginOperation, createInpaintElement, setActiveTool, setElements, setSelectedIds]);

    const imageRecovery = useImageRunRecovery(currentProjectId, !isHydrating && !isLoading && Boolean(user) && saveStatus !== 'load-error', setElements, beginOperation, user?.id);
    const recoveryMessage = imageRecovery.message;
    const videoRecoveryMessage = useVideoRunRecovery(currentProjectId, !isHydrating && !isLoading && Boolean(user) && saveStatus !== 'load-error', setElements, beginOperation, user?.id, agentLatestResult?.kind === 'video_started' ? agentLatestResult.taskId : undefined);

    const applyAgentCanvasDrafts = useCallback((drafts: DraftCanvasElement[]) => {
        for(const draft of drafts)void addGenerationHistoryItem(agentDraftHistory(draft,{ownerId:user?.id,projectId:currentProjectId || undefined,projectTitle:title})).catch(()=>console.error('Agent 结果已保留在画布，素材历史暂未保存'));
        beginOperation();
        setElements((prev) => groupNewImageEdits(prev,[
            ...prev.map(element => {
                const draft = drafts.find(item => item.id === element.id || (item.recoveryRequestId && item.recoveryRequestId === element.generationMetadata?.recoveryRequestId));
                if(draft && Array.isArray(element.imageVersions) && !isDisplayedImageResult(element,draft.recoveryRequestId || draft.id))return element;
                return draft && (draft.agentBatchId || draft.sourceImageId) ? { ...element,generationMetadata:{...element.generationMetadata,...agentDraftMetadata(draft)}, agentBatchId:draft.agentBatchId || element.agentBatchId, agentStep:draft.agentStep ?? element.agentStep, sourceImageId:draft.sourceImageId ? prev.find(source=>containsImageResult(source,draft.sourceImageId!))?.id || draft.sourceImageId : element.sourceImageId } : element;
            }),
            ...drafts.filter(draft => !prev.some(e => containsImageResult(e,draft.recoveryRequestId || draft.id))).map((draft): CanvasElement => ({
                ...buildCanvasElementBase({
                    id: draft.id,
                    type: draft.type,
                    x: draft.x,
                    y: draft.y,
                    width: draft.width,
                    height: draft.height,
                    content: draft.content,
                    prompt: draft.prompt,
                }),
                groupId: draft.groupId,
                agentBatchId:draft.agentBatchId,
                agentStep:draft.agentStep,
                sourceImageId:draft.sourceImageId ? prev.find(source=>containsImageResult(source,draft.sourceImageId!))?.id || draft.sourceImageId : undefined,
                generationMetadata: agentDraftMetadata(draft),
            })),
        ]));
    }, [setElements, beginOperation, user?.id, currentProjectId, title]);

    const buildAgentImageDrafts = useCallback((
        images: Array<{ imageData: string; prompt: string; recoveryRequestId?: string }>,
        layout?: AgentImageLayout,
    ): DraftCanvasElement[] => {
        const timestamp = Date.now();
        const columns = layout?.columns || images.length;
        const gap = layout?.gap ?? 24;
        const groupId = layout ? `agent-layout-${layout.kind}-${timestamp}` : undefined;
        const cellSize = layout?.kind === 'grid' && images.length >= 25 ? 168 : layout ? 240 : 260;
        const baseX = 120;
        const baseY = 120;

        if (layout) {
            return images.map((image, index) => {
                const col = index % columns;
                const row = Math.floor(index / columns);
                const label = layout.labels?.[index];
                return {
                    id: image.recoveryRequestId || `agent-image-draft-${index}-${timestamp}`,
                    recoveryRequestId: image.recoveryRequestId,
                    type: 'image' as const,
                    x: baseX + col * (cellSize + gap),
                    y: baseY + row * (cellSize + gap + (layout.kind === 'character_three_view' ? 22 : 0)),
                    width: cellSize,
                    height: cellSize,
                    content: image.imageData,
                    prompt: image.prompt,
                    title: label || `Agent Image ${index + 1}`,
                    groupId,
                    layoutRole: layout.kind === 'character_three_view' ? 'character-view' as const : 'grid-item' as const,
                    layoutLabel: label,
                };
            });
        }

        return images.map((image, index) => ({
            id: image.recoveryRequestId || `agent-image-draft-${index}-${timestamp}`,
            recoveryRequestId: image.recoveryRequestId,
            type: 'image',
            x: 120 + index * 284,
            y: 120,
            width: 260,
            height: 260,
            content: image.imageData,
            prompt: image.prompt,
            title: `Agent Image ${index + 1}`,
        }));
    }, []);

    const buildEditedImageDraft = useCallback((imageData: string, prompt: string): DraftCanvasElement => ({
        id: `agent-edited-draft-${Date.now()}`,
        type: 'image',
        x: 120,
        y: 120,
        width: 260,
        height: 260,
        content: imageData,
        prompt,
        title: 'Edited Image',
    }), []);

    const buildStoryboardSequenceState = useCallback((storyboardOrder: number) => {
        if (storyboard.length <= 1) return 'single' as const;
        if (storyboardOrder === 1) return 'first' as const;
        if (storyboardOrder === storyboard.length) return 'last' as const;
        return 'middle' as const;
    }, [storyboard.length]);

    const buildStoryboardGeneratorElement = useCallback((input: {
        id: string;
        type: 'image-generator' | 'video-generator';
        title: string;
        prompt: string;
        storyboardItemId: string;
        storyboardOrder: number;
        aspectRatio: StoryboardAspectRatio;
        outputSize: StoryboardVideoSize;
        width: number;
        height: number;
        renderProfile: ReturnType<typeof getStoryboardRenderProfile>;
        durationSec: number;
        orientation: ReturnType<typeof getStoryboardAspectMeta>['orientation'];
        sourceAspectRatio: StoryboardAspectRatio;
        sourceOutputSize: StoryboardVideoSize;
        sourceOrientation: ReturnType<typeof getStoryboardAspectMeta>['orientation'];
        content?: string;
        videoModelMode?: VideoModelMode;
    }): CanvasElement => {
        const sequenceState = buildStoryboardSequenceState(input.storyboardOrder);
        const linkedPatch = buildStoryboardLinkedElementPatch({
            id: input.storyboardItemId,
            assetId: '',
            elementId: input.id,
            title: input.title,
            type: input.type === 'video-generator' ? 'video' : 'image',
            thumbnailUrl: '',
            order: input.storyboardOrder - 1,
            sourcePrompt: input.prompt,
            durationSec: input.durationSec,
            aspectRatio: input.aspectRatio,
            orientation: input.orientation,
            outputSize: input.outputSize,
            renderProfile: input.renderProfile,
            sourceAspectRatio: input.sourceAspectRatio,
            sourceOrientation: input.sourceOrientation,
            sourceOutputSize: input.sourceOutputSize,
            createdAt: new Date().toISOString(),
        }, input.storyboardOrder - 1, storyboard.length, storyboardLayout);

        return {
            id: input.id,
            type: input.type,
            x: 120,
            y: 120,
            width: input.width,
            height: input.height,
            originalWidth: input.width,
            originalHeight: input.height,
            content: input.content,
            prompt: input.prompt,
            ...linkedPatch,
            storyboardItemId: input.storyboardItemId,
            storyboardTitle: input.title,
            storyboardBrief: input.prompt,
            storyboardAspectRatio: input.aspectRatio,
            storyboardVideoSize: input.outputSize,
            storyboardOrientation: input.orientation,
            storyboardSourceAspectRatio: input.sourceAspectRatio,
            storyboardSourceVideoSize: input.sourceOutputSize,
            storyboardSourceOrientation: input.sourceOrientation,
            storyboardRenderProfile: input.renderProfile,
            storyboardDurationSec: input.durationSec,
            storyboardShotIndex: input.storyboardOrder,
            storyboardShotCount: storyboard.length,
            storyboardSequenceState: sequenceState,
            storyboardSequenceHint: getStoryboardSequenceHint(storyboardLayout, sequenceState),
            storyboardBoardMode: getStoryboardBoardMode(storyboardLayout, sequenceState),
            videoModelMode: input.videoModelMode,
        };
    }, [buildStoryboardLinkedElementPatch, buildStoryboardSequenceState, storyboard.length, storyboardLayout]);

    const buildStoryboardAssetId = useCallback((kind: 'image' | 'video', storyboardItemId: string) => `agent-storyboard-${kind}-${storyboardItemId}-${Date.now()}`, []);

    const buildStoryboardItemResultPatch = useCallback((input: {
        item: StoryboardItem;
        elementId: string;
        assetId: string;
        thumbnailUrl: string;
        type: 'image' | 'video';
        sourcePrompt: string;
        aspectRatio: StoryboardAspectRatio;
        orientation: ReturnType<typeof getStoryboardAspectMeta>['orientation'];
        outputSize: StoryboardVideoSize;
        renderProfile: ReturnType<typeof getStoryboardRenderProfile>;
        sourceAspectRatio: StoryboardAspectRatio;
        sourceOrientation: ReturnType<typeof getStoryboardAspectMeta>['orientation'];
        sourceOutputSize: StoryboardVideoSize;
        durationSec?: number;
    }) => ({
        ...input.item,
        elementId: input.elementId,
        assetId: input.assetId,
        thumbnailUrl: input.thumbnailUrl,
        type: input.type,
        sourcePrompt: input.item.sourcePrompt || input.sourcePrompt,
        durationSec: input.durationSec ?? input.item.durationSec,
        aspectRatio: input.item.aspectRatio || input.aspectRatio,
        orientation: input.item.orientation || input.orientation,
        outputSize: input.item.outputSize || input.outputSize,
        renderProfile: input.item.renderProfile || input.renderProfile,
        sourceAspectRatio: input.item.sourceAspectRatio || input.sourceAspectRatio,
        sourceOrientation: input.item.sourceOrientation || input.sourceOrientation,
        sourceOutputSize: input.item.sourceOutputSize || input.sourceOutputSize,
    }), []);

    const buildStoryboardImageElementPatch = useCallback((input: {
        imageData: string;
        finalPrompt: string;
        displaySize: ReturnType<typeof getSmartDisplaySize>;
        generationMetadata: Record<string, unknown> | undefined;
        requestedResolution: Resolution;
        requestedAspectRatio: AspectRatio;
        returnedModelVariant?: ImageModelId;
        returnedProvider?: GenerationMetadata['provider'];
        returnedProviderMode?: GenerationMetadata['providerMode'];
        providerFallbackUsed?: boolean;
        fallbackFrom?: GenerationMetadata['fallbackFrom'];
        fallbackReason?: string;
        returnedModel?: string;
    }): Pick<CanvasElement, 'type' | 'content' | 'width' | 'height' | 'originalWidth' | 'originalHeight' | 'prompt' | 'generationMetadata' | 'requestedAspectRatio' | 'requestedResolution'> => ({
        type: 'image' as const,
        content: input.imageData,
        width: input.displaySize.width,
        height: input.displaySize.height,
        originalWidth: input.displaySize.originalWidth,
        originalHeight: input.displaySize.originalHeight,
        prompt: input.finalPrompt,
        generationMetadata: {
            ...input.generationMetadata,
            resolution: input.requestedResolution,
            aspectRatio: input.requestedAspectRatio,
            modelVariant: input.returnedModelVariant,
            provider: input.returnedProvider,
            providerMode: input.returnedProviderMode,
            providerFallbackUsed: input.providerFallbackUsed,
            fallbackFrom: input.fallbackFrom,
            fallbackReason: input.fallbackReason,
            model: input.returnedModel,
        },
        requestedAspectRatio: input.requestedAspectRatio,
        requestedResolution: input.requestedResolution,
    }), []);

    const buildStoryboardVideoProgressPatch = useCallback((input: {
        existingGenerationMetadata: CanvasElement['generationMetadata'];
        taskId: string;
        videoStatus?: string;
        progress?: number;
        model?: string;
        videoModelMode?: VideoModelMode;
    }) => ({
        generationMetadata: {
            ...(input.existingGenerationMetadata || {}),
            taskId: input.taskId,
            videoStatus: input.videoStatus ?? 'processing',
            progress: input.progress ?? 0,
            model: input.model,
            videoModelMode: input.videoModelMode,
        },
    }), []);

    const buildStoryboardVideoElementPatch = useCallback((input: {
        videoUrl: string;
        width?: number;
        height?: number;
        originalWidth?: number;
        originalHeight?: number;
        prompt: string;
        existingGenerationMetadata: CanvasElement['generationMetadata'];
        taskId: string;
        videoStatus: string;
        progress: number;
        model?: string;
        videoModelMode?: VideoModelMode;
    }) => ({
        type: 'video' as const,
        content: input.videoUrl,
        width: input.width,
        height: input.height,
        originalWidth: input.originalWidth,
        originalHeight: input.originalHeight,
        prompt: input.prompt,
        ...buildStoryboardVideoProgressPatch({
            existingGenerationMetadata: input.existingGenerationMetadata,
            taskId: input.taskId,
            videoStatus: input.videoStatus,
            progress: input.progress,
            model: input.model,
            videoModelMode: input.videoModelMode,
        }),
    }), [buildStoryboardVideoProgressPatch]);

    const handleAgentGenerateStoryboardImage = useCallback(async (input: {
        imageData?: string;
        recoveryRequestId?: string;
        storyboardItemId: string;
        storyboardOrder: number;
        title: string;
        prompt: string;
        aspectRatio: AspectRatio;
        resolution: Resolution;
        modelVariant: ImageModelId;
    }) => {
        if (!input.imageData || !input.recoveryRequestId) throw new Error('分镜图片尚未完成，请从任务记录核对结果');
        const opening = agentCanvasScope.current;
        const targetStoryboardItem = storyboard.find((item) => item.id === input.storyboardItemId);
        const aspectMeta = getStoryboardAspectMeta(input.aspectRatio as StoryboardAspectRatio);
        const nextElementId = input.recoveryRequestId;

        const generatorElement = buildStoryboardGeneratorElement({
            id: nextElementId,
            type: 'image-generator',
            title: input.title,
            prompt: targetStoryboardItem?.sourcePrompt || input.prompt,
            storyboardItemId: input.storyboardItemId,
            storyboardOrder: input.storyboardOrder,
            aspectRatio: input.aspectRatio as StoryboardAspectRatio,
            outputSize: targetStoryboardItem?.outputSize || aspectMeta.videoSize,
            width: aspectMeta.canvasWidth,
            height: aspectMeta.canvasHeight,
            renderProfile: targetStoryboardItem?.renderProfile || getStoryboardRenderProfile(targetStoryboardItem?.outputSize || aspectMeta.videoSize),
            durationSec: targetStoryboardItem?.durationSec || 5,
            orientation: aspectMeta.orientation,
            sourceAspectRatio: targetStoryboardItem?.sourceAspectRatio || input.aspectRatio as StoryboardAspectRatio,
            sourceOutputSize: targetStoryboardItem?.sourceOutputSize || targetStoryboardItem?.outputSize || aspectMeta.videoSize,
            sourceOrientation: targetStoryboardItem?.sourceOrientation || aspectMeta.orientation,
        });

        const logEntryId = `storyboard-image-${generatorElement.id}`;
        recordTask({
            id: logEntryId,
            nodeId: generatorElement.id,
            kind: 'image',
            status: 'running',
            progress: 10,
            message: `分镜图片「${input.title}」已提交`,
            model: input.modelVariant,
            promptPreview: input.prompt,
            referenceCount: 0,
        });

        try {
            const result: Partial<Awaited<ReturnType<typeof requestImageGeneration>>> & {finalPrompt: string; requestedResolution: Resolution; requestedAspectRatio: AspectRatio} = {
                imageData: input.imageData,
                finalPrompt: input.prompt,
                requestedResolution: input.resolution,
                requestedAspectRatio: input.aspectRatio,
                generationMetadata: { recoveryRequestId: input.recoveryRequestId },
            };

            if (!result.imageData) {
                throw new Error('镜头出图失败');
            }

            const imageData = result.imageData;
            const dimensions = await getImageDimensions(imageData);
            const displaySize = getSmartDisplaySize(dimensions);
            if (opening.projectId !== agentCanvasScope.current.projectId || opening.owner !== agentCanvasScope.current.owner) return;
            beginOperation();
            setSelectedIds([generatorElement.id]);
            setSelectedStoryboardItemId(input.storyboardItemId);

            setElements((prev) => prev.some(el => el.id === nextElementId || el.generationMetadata?.recoveryRequestId === nextElementId) ? prev : [...prev, {
                ...generatorElement,
                ...buildStoryboardImageElementPatch({
                    imageData,
                    finalPrompt: result.finalPrompt,
                    displaySize,
                    generationMetadata: result.generationMetadata,
                    requestedResolution: result.requestedResolution,
                    requestedAspectRatio: result.requestedAspectRatio,
                    returnedModelVariant: result.returnedModelVariant,
                    returnedProvider: result.returnedProvider,
                    returnedProviderMode: result.returnedProviderMode,
                    providerFallbackUsed: result.providerFallbackUsed,
                    fallbackFrom: result.fallbackFrom,
                    fallbackReason: result.fallbackReason,
                    returnedModel: result.returnedModel,
                }),
            }]);

            setStoryboard((prev) => prev.map((item) => item.id === input.storyboardItemId
                ? buildStoryboardItemResultPatch({
                    item,
                    elementId: generatorElement.id,
                    assetId: buildStoryboardAssetId('image', input.storyboardItemId),
                    thumbnailUrl: imageData,
                    type: 'image',
                    sourcePrompt: result.finalPrompt,
                    aspectRatio: input.aspectRatio as StoryboardAspectRatio,
                    orientation: aspectMeta.orientation,
                    outputSize: aspectMeta.videoSize,
                    renderProfile: getStoryboardRenderProfile(item.outputSize || aspectMeta.videoSize),
                    sourceAspectRatio: input.aspectRatio as StoryboardAspectRatio,
                    sourceOrientation: aspectMeta.orientation,
                    sourceOutputSize: item.outputSize || aspectMeta.videoSize,
                })
                : item));
            recordTask({
                id: logEntryId,
                nodeId: generatorElement.id,
                taskId: result.returnedTaskId,
                kind: 'image',
                status: 'succeeded',
                progress: 100,
                message: `分镜图片「${input.title}」生成完成`,
                provider: result.returnedProvider,
                model: result.returnedModel || result.returnedModelVariant,
            });
        } catch (error) {
            recordTask({
                id: logEntryId,
                nodeId: generatorElement.id,
                kind: 'image',
                status: 'failed',
                progress: 0,
                message: `分镜图片「${input.title}」生成失败`,
                model: input.modelVariant,
                error: error instanceof Error ? error.message : '未知错误',
            });
            throw error;
        }
    }, [beginOperation, buildStoryboardAssetId, buildStoryboardGeneratorElement, buildStoryboardImageElementPatch, buildStoryboardItemResultPatch, recordTask, setElements, setSelectedIds, setSelectedStoryboardItemId, setStoryboard, storyboard]);

    const handleAgentGenerateStoryboardVideo = useCallback(async (input: {
        taskId?: string;
        requestId?: string;
        storyboardItemId: string;
        storyboardOrder: number;
        title: string;
        prompt: string;
        size: StoryboardVideoSize;
        durationSeconds: number;
        mode: VideoModelMode;
    }) => {
        if (!input.taskId || !input.requestId) throw new Error('分镜视频任务未登记，请核对任务记录');
        const opening = agentCanvasScope.current;
        const isCurrent = () => opening.projectId === agentCanvasScope.current.projectId && opening.owner === agentCanvasScope.current.owner;
        const targetStoryboardItem = storyboard.find((item) => item.id === input.storyboardItemId);
        const aspectRatio = inferStoryboardAspectRatioFromVideoSize(input.size) ?? targetStoryboardItem?.aspectRatio ?? '9:16';
        const aspectMeta = getStoryboardAspectMeta(aspectRatio);
        const nodeSize = getStoryboardNodeSize(aspectRatio, input.size);
        const nextElementId = input.requestId;

        const generatorElement = buildStoryboardGeneratorElement({
            id: nextElementId,
            type: 'video-generator',
            title: input.title,
            prompt: targetStoryboardItem?.sourcePrompt || input.prompt,
            storyboardItemId: input.storyboardItemId,
            storyboardOrder: input.storyboardOrder,
            aspectRatio,
            outputSize: input.size,
            width: nodeSize.width,
            height: nodeSize.height,
            renderProfile: targetStoryboardItem?.renderProfile || getStoryboardRenderProfile(input.size),
            durationSec: input.durationSeconds,
            orientation: aspectMeta.orientation,
            sourceAspectRatio: targetStoryboardItem?.sourceAspectRatio || aspectRatio,
            sourceOutputSize: targetStoryboardItem?.sourceOutputSize || targetStoryboardItem?.outputSize || input.size,
            sourceOrientation: targetStoryboardItem?.sourceOrientation || aspectMeta.orientation,
            content: input.size,
            videoModelMode: input.mode,
        });

        generatorElement.generationMetadata = {...generatorElement.generationMetadata,taskId:input.taskId,recoveryRequestId:input.requestId};
        beginOperation();
        setElements((prev) => prev.some(e=>e.id===nextElementId || e.generationMetadata?.recoveryRequestId===nextElementId) ? prev : [...prev, generatorElement]);
        setSelectedIds([generatorElement.id]);
        setSelectedStoryboardItemId(input.storyboardItemId);
        const logEntryId = `storyboard-video-${generatorElement.id}`;
        recordTask({
            id: logEntryId,
            nodeId: generatorElement.id,
            kind: 'video',
            status: 'queued',
            progress: 0,
            message: `分镜视频「${input.title}」等待提交`,
            model: input.mode,
            promptPreview: input.prompt,
            referenceCount: 0,
        });

        try {
            const startResult = {taskId:input.taskId,model:undefined as string|undefined,modelMode:input.mode};
            recordTask({
                id: logEntryId,
                nodeId: generatorElement.id,
                taskId: startResult.taskId,
                kind: 'video',
                status: 'running',
                progress: 5,
                message: `分镜视频「${input.title}」已提交`,
                model: startResult.model || startResult.modelMode || input.mode,
            });

            const startedAt = Date.now();
            const timeoutMs = 10 * 60 * 1000;

            while (true) {
                if (Date.now() - startedAt > timeoutMs) {
                    throw new Error('镜头视频生成超时');
                }

                await new Promise((resolve) => setTimeout(resolve, 3000));
                if (!isCurrent()) return;
                const status = await getVideoGenerationStatus(startResult.taskId);
                if (!isCurrent()) return;

                const videoStatus = status.status ?? 'processing';
                const progress = status.progress ?? 0;
                recordTask({
                    id: logEntryId,
                    nodeId: generatorElement.id,
                    taskId: startResult.taskId,
                    kind: 'video',
                    status: 'running',
                    progress,
                    message: `分镜视频「${input.title}」生成中`,
                    model: status.model || startResult.model || input.mode,
                });

                setElements((prev) => prev.map((el) => el.id === generatorElement.id ? {
                    ...el,
                    ...buildStoryboardVideoProgressPatch({
                        existingGenerationMetadata: el.generationMetadata,
                        taskId: startResult.taskId,
                        videoStatus,
                        progress,
                        model: status.model || startResult.model,
                        videoModelMode: startResult.modelMode || input.mode,
                    }),
                } : el));

                if (videoStatus === 'failed') {
                    throw new Error('镜头视频生成失败');
                }

                if (progress === 100 && status.videoUrl) {
                    const videoUrl = await importRemoteCanvasVideo(status.videoUrl);
                    if (!isCurrent()) return;
                    setElements((prev) => prev.map((el) => el.id === generatorElement.id ? {
                        ...el,
                        ...buildStoryboardVideoElementPatch({
                            videoUrl,
                            width: generatorElement.width,
                            height: generatorElement.height,
                            originalWidth: generatorElement.originalWidth,
                            originalHeight: generatorElement.originalHeight,
                            prompt: input.prompt,
                            existingGenerationMetadata: el.generationMetadata,
                            taskId: startResult.taskId,
                            videoStatus,
                            progress,
                            model: status.model || startResult.model,
                            videoModelMode: startResult.modelMode || input.mode,
                        }),
                    } : el));

                    setStoryboard((prev) => prev.map((item) => item.id === input.storyboardItemId
                        ? buildStoryboardItemResultPatch({
                            item,
                            elementId: generatorElement.id,
                            assetId: buildStoryboardAssetId('video', input.storyboardItemId),
                            thumbnailUrl: videoUrl,
                            type: 'video',
                            sourcePrompt: input.prompt,
                            aspectRatio,
                            orientation: aspectMeta.orientation,
                            outputSize: input.size,
                            renderProfile: getStoryboardRenderProfile(input.size),
                            sourceAspectRatio: aspectRatio,
                            sourceOrientation: aspectMeta.orientation,
                            sourceOutputSize: item.outputSize || input.size,
                            durationSec: input.durationSeconds,
                        })
                        : item));
                    recordTask({
                        id: logEntryId,
                        nodeId: generatorElement.id,
                        taskId: startResult.taskId,
                        kind: 'video',
                        status: 'succeeded',
                        progress: 100,
                        message: `分镜视频「${input.title}」生成完成`,
                        model: status.model || startResult.model || input.mode,
                    });
                    return;
                }
            }
        } catch (error) {
            recordTask({
                id: logEntryId,
                nodeId: generatorElement.id,
                kind: 'video',
                status: 'failed',
                progress: 0,
                message: `分镜视频「${input.title}」生成失败`,
                model: input.mode,
                error: error instanceof Error ? error.message : '未知错误',
            });
            throw error;
        }
    }, [beginOperation, buildStoryboardAssetId, buildStoryboardGeneratorElement, buildStoryboardItemResultPatch, buildStoryboardVideoElementPatch, buildStoryboardVideoProgressPatch, getStoryboardNodeSize, recordTask, setElements, setSelectedIds, setSelectedStoryboardItemId, setStoryboard, storyboard]);

    const buildAgentFollowUps = useCallback((result: AgentActionResult): string[] => {
        switch (result.kind) {
            case 'storyboard_created':
                return [
                    '把这个分镜扩展成 6 镜头，并补每镜头的画面描述',
                    '基于这套分镜，继续为每个镜头生成出图提示词',
                    '把这套分镜整理成更偏商业广告的节奏',
                ];
            case 'storyboard_board_requested':
                return [
                    '继续生成 4 镜头品牌短片分镜',
                    '给这个制作板补一版更电影感的镜头语言',
                    '把这个方向改成更适合竖屏短视频',
                ];
            case 'images_generated':
                return [
                    '把这组图统一成同一视觉风格',
                    '基于这组图继续生成一版更高级冷调的变体',
                    '从这组图里挑一个方向继续做成视频分镜',
                ];
            case 'storyboard_image_generation_requested':
                return [
                    '继续为剩下镜头批量生成图片',
                    '把这一镜改成更强对比和更电影感的光影',
                    '基于当前镜头继续生成对应的视频提示词',
                ];
            case 'storyboard_video_generation_requested':
            case 'video_started':
                return [
                    '继续为下一镜生成视频',
                    '把这个视频方向改得更适合品牌广告',
                    '基于这个视频镜头补一版配套封面图',
                ];
            case 'canvas_update_planned':
                return [
                    '继续把这些内容整理成更清晰的版式层级',
                    '在当前画布上补一套标题和卖点文案',
                    '把当前画布延展成一页完整提案',
                ];
            case 'image_edited':
                return [
                    '继续把这张图统一成更高级的商业质感',
                    '保持主体不变，再给我一版更简洁的背景',
                    '基于这张图继续扩展两版不同风格变体',
                ];
            default:
                return [];
        }
    }, []);

    const buildStoryboardItemsFromAgentResult = useCallback((items: Array<{
        id: string;
        title: string;
        sourcePrompt: string;
        durationSec: number;
        aspectRatio: StoryboardAspectRatio;
        outputSize: StoryboardVideoSize;
        renderProfile: ReturnType<typeof getStoryboardRenderProfile>;
        createdAt?: string;
    }>) => normalizeStoryboardItems(items.map((item, index) => ({
        id: item.id,
        assetId: `draft-storyboard-${item.id}`,
        elementId: '',
        title: item.title,
        type: 'image',
        thumbnailUrl: '',
        order: index,
        sourcePrompt: item.sourcePrompt,
        durationSec: item.durationSec,
        aspectRatio: item.aspectRatio,
        orientation: getStoryboardAspectMeta(item.aspectRatio).orientation,
        outputSize: item.outputSize,
        renderProfile: item.renderProfile,
        sourceAspectRatio: item.aspectRatio,
        sourceOrientation: getStoryboardAspectMeta(item.aspectRatio).orientation,
        sourceOutputSize: item.outputSize,
        createdAt: item.createdAt || new Date().toISOString(),
    }))), []);

    const handleAgentRun = useCallback(async (message: string, options?: { mode?: AgentMode; history?: AgentChatTurn[]; resume?: boolean; excludedReferenceIds?: string[] }): Promise<AgentPanelResponse> => {
        const response = await runAgent(message, excludeAgentReferences(agentContext, options?.excludedReferenceIds), options);
        const nextResult = response.result;
        const chat = response.chat;

        if (chat) {
            await response.acknowledgeApplied();
            return {
                kind: 'chat',
                reply: chat.reply,
                summary: chat.summary,
                plan: chat.plan || {},
                meta: [{label:'图片上下文',value:chat.inspectedImages ? `已读取 ${chat.inspectedImages} 张画面` : '仅文字与节点信息'}],
                followUps: [
                    '基于这个思路继续给我 3 个不同风格方向',
                    '把执行步骤写得更具体',
                ],
            };
        }

        if (!nextResult) {
            return {
                kind: 'action',
                reply: 'Agent 已执行，但没有返回结果。',
                summary: 'Agent 已执行，但没有返回结果。',
                plan: {},
                actionKind: undefined,
                meta: [{ label: '动作', value: '未知执行' }],
            };
        }

        if (nextResult.kind === 'storyboard_created') {
            setStoryboard(buildStoryboardItemsFromAgentResult(nextResult.items));
            setStoryboardLayout('vertical');
        }

        if (nextResult.kind === 'storyboard_board_requested') {
            handleCreateStoryboardFlow();
        }

        if (nextResult.kind === 'canvas_update_planned') {
            applyAgentCanvasDrafts(nextResult.elementDrafts);
        }

        if (nextResult.kind === 'images_generated') {
            applyAgentCanvasDrafts(buildAgentImageDrafts(nextResult.images, nextResult.layout).map((draft,index)=>({...draft,modelId:nextResult.images[index].modelId,resolution:nextResult.images[index].resolution,agentBatchId:response.runId,agentStep:nextResult.images[index].agentStep || index+1,sourceImageId:response.sourceImageId})));
            const lastImage = nextResult.images.at(-1)?.imageData;
            if (lastImage) {
                void updateProjectThumbnail(lastImage);
            }
        }

        if (nextResult.kind === 'storyboard_image_generation_requested') {
            await handleAgentGenerateStoryboardImage({
                imageData: nextResult.imageData,
                recoveryRequestId: nextResult.recoveryRequestId,
                storyboardItemId: nextResult.storyboardItemId,
                storyboardOrder: nextResult.storyboardOrder,
                title: nextResult.title,
                prompt: nextResult.prompt,
                aspectRatio: nextResult.aspectRatio as AspectRatio,
                resolution: nextResult.resolution,
                modelVariant: nextResult.modelVariant,
            });
        }

        if (nextResult.kind === 'storyboard_video_generation_requested') {
            await handleAgentGenerateStoryboardVideo({
                taskId: nextResult.taskId,
                requestId: nextResult.requestId,
                storyboardItemId: nextResult.storyboardItemId,
                storyboardOrder: nextResult.storyboardOrder,
                title: nextResult.title,
                prompt: nextResult.prompt,
                size: nextResult.size,
                durationSeconds: nextResult.durationSeconds,
                mode: nextResult.mode,
            });
        }

        if (nextResult.kind === 'image_edited') {
            applyAgentCanvasDrafts([
                { ...buildEditedImageDraft(nextResult.imageData, nextResult.prompt || message),
                  modelId:nextResult.modelId,resolution:nextResult.resolution,agentBatchId:response.runId,agentStep:1,sourceImageId:response.sourceImageId,
                  ...(nextResult.recoveryRequestId ? { id:nextResult.recoveryRequestId, recoveryRequestId:nextResult.recoveryRequestId } : {}),
                },
            ]);
        }

        await response.acknowledgeApplied();
        const reply = nextResult.message;
        return {
            kind: 'action',
            actionKind: nextResult.kind,
            incomplete: nextResult.kind === 'images_generated' && nextResult.incomplete,
            reply,
            summary: reply,
            plan: {},
            meta: buildAgentActionMeta(nextResult),
            followUps: nextResult.kind === 'images_generated' && nextResult.incomplete ? [message] : buildAgentFollowUps(nextResult),
        };
    }, [agentContext, applyAgentCanvasDrafts, buildAgentActionMeta, buildAgentFollowUps, buildAgentImageDrafts, buildEditedImageDraft, buildStoryboardItemsFromAgentResult, handleAgentGenerateStoryboardImage, handleAgentGenerateStoryboardVideo, handleCreateStoryboardFlow, runAgent, setStoryboard, setStoryboardLayout, updateProjectThumbnail]);
    const { agentStage, submit: handleUnifiedAgentSubmit } = useAgentPanelController(handleAgentRun);
    if (isLoading) {
        return (
            <div className="h-screen w-full bg-[radial-gradient(circle_at_top,_#13233f_0%,_#0b1220_34%,_#070b14_100%)] flex items-center justify-center">
                <div className="text-center rounded-3xl border border-white/10 bg-slate-950/50 px-8 py-7 shadow-[0_24px_80px_rgba(2,6,23,0.45)] backdrop-blur-xl">
                    <div className="w-16 h-16 border-4 border-slate-700 border-t-sky-400 rounded-full animate-spin mx-auto mb-4"></div>
                    <p className="font-medium text-slate-100">加载画布中...</p>
                    <p className="text-sm mt-2 text-slate-400">正在从云端获取数据</p>
                </div>
            </div>
        );
    }

    if (saveStatus === 'load-error') {
        return (
            <div className="flex h-screen w-full items-center justify-center bg-slate-950 px-6 text-center text-white">
                <div className="max-w-sm rounded-3xl border border-white/10 bg-white/5 p-8 shadow-2xl">
                    <CloudOff size={28} className="mx-auto text-rose-300" />
                    <h1 className="mt-4 text-lg font-semibold">画布载入失败</h1>
                    <p className="mt-2 text-sm text-slate-300">项目尚未完整载入，先重新载入，避免在空画布上覆盖原内容。</p>
                    <button type="button" onClick={() => window.location.reload()} className="mt-5 rounded-xl bg-white px-5 py-2 text-sm font-medium text-slate-900 hover:bg-slate-200">重新载入</button>
                    {user && <div className="mt-4"><LocalProjectRecovery key={`${user.id}:${projectId}`} userId={user.id} projectId={projectId} /></div>}
                </div>
            </div>
        );
    }

    return (
        <div className="h-screen w-full relative overflow-hidden bg-[#F5F5F5] dark:bg-[#0F1115]">
            <header className="absolute top-0 left-0 z-[180] flex h-14 w-full items-center justify-between px-4 pointer-events-none border-b border-transparent bg-transparent dark:border-white/8 dark:bg-black/28 dark:shadow-[0_12px_40px_rgba(0,0,0,0.22)] dark:backdrop-blur-xl">
                <div className="flex items-center gap-2 pointer-events-auto">
                    <Link href="/" onClick={(event) => {
                        if (['pending', 'saving', 'offline', 'conflict'].includes(saveStatus) && !window.confirm('画布还有未保存的修改，确定离开吗？')) event.preventDefault();
                    }} className="flex items-center gap-1 rounded-lg p-1 transition-colors hover:bg-gray-100 dark:hover:bg-white/8">
                        <div className="w-8 h-8 bg-black rounded-full flex items-center justify-center text-white text-xs font-bold dark:bg-gradient-to-br dark:from-sky-400 dark:via-blue-500 dark:to-indigo-500">D</div>
                        <ChevronDown size={16} className="text-gray-500 dark:text-gray-400" />
                    </Link>
                    <input
                        type="text"
                        value={title}
                        onChange={(e) => setTitle(e.target.value)}
                        className="w-40 rounded px-2 py-1 text-sm font-medium text-gray-700 bg-transparent border-none outline-none transition-colors hover:bg-gray-50 focus:bg-gray-50 dark:text-gray-100 dark:hover:bg-white/8 dark:focus:bg-white/8"
                        placeholder="Untitled"
                        disabled={isLoading}
                    />
                    <div className="flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400">
                        {isHydrating && (
                            <>
                                <LoaderCircle size={14} className="animate-spin text-sky-400" />
                                <span className="text-sky-300">正在载入画布...</span>
                            </>
                        )}
                        {!isHydrating && saveStatus === 'saving' && (
                            <>
                                <Cloud size={14} className="animate-pulse" />
                                <span>保存中...</span>
                            </>
                        )}
                        {!isHydrating && saveStatus === 'pending' && (
                            <>
                                <Cloud size={14} className="text-amber-500" />
                                <span className="text-amber-600 dark:text-amber-300">待保存...</span>
                            </>
                        )}
                        {!isHydrating && saveStatus === 'saved' && user && (
                            <>
                                <Cloud size={14} className="text-emerald-400" />
                                <span className="text-emerald-300">已保存</span>
                            </>
                        )}
                        {!isHydrating && saveStatus === 'local' && !user && (
                            <>
                                <Cloud size={14} className="text-sky-500" />
                                <span className="text-sky-600 dark:text-sky-300">已保存到本机</span>
                            </>
                        )}
                        {recoveryMessage && <span role="status" className="text-xs text-amber-600">{recoveryMessage}</span>}
                        {videoRecoveryMessage && <span role="status" className="text-xs text-amber-600">{videoRecoveryMessage}</span>}
                        {!isHydrating && activePlan?.projectId === currentProjectId && <AgentPlanProgress key={activePlan.runId} plan={activePlan} isRunning={isAgentRunning} onStop={cancelAgent} onDismiss={dismissPlan} onResume={() => handleAgentRun(activePlan.payload.message, {resume:true})} />}
                        {saveStatus === 'conflict' && <span role="alert" className="text-xs text-amber-600">其他窗口已更新。
                          <button type="button" className="underline" onClick={() => { const url = URL.createObjectURL(new Blob([JSON.stringify({ title, elements, viewport: projectViewport })], { type: 'application/json' })); const a = document.createElement('a'); a.href = url; a.download = 'canvas-unsaved-backup.json'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }}>导出本地修改</button>
                          <button type="button" className="ml-2 underline" onClick={() => { if (currentProjectId && window.confirm('重新加载会替换当前未保存修改，请先导出备份。')) void loadProject(currentProjectId); }}>重新加载</button>
                        </span>}
                        {!isHydrating && saveStatus === 'offline' && (
                            <>
                                <CloudOff size={14} className="text-red-500" />
                                <span className="text-red-600 dark:text-red-300">保存失败，正在重试</span>
                                <button type="button" onClick={() => void saveProject()} className="pointer-events-auto rounded-md px-1.5 py-0.5 font-medium text-red-700 underline hover:bg-red-50 dark:text-red-200 dark:hover:bg-red-500/10">立即重试</button>
                            </>
                        )}
                        {!user && saveStatus !== 'local' && <span className="text-amber-600">未登录</span>}
                    </div>
                </div>

                <div className="pointer-events-auto">
                    <CanvasWorkspaceSidebar
                        activePanel={showImageBatch ? 'image-batch' : showImageChat ? 'image-chat' : showChat ? 'agent' : showGenerationHistory ? 'history' : showTaskLog ? 'tasks' : showRhaiLibrary ? 'tools' : null}
                        agentEnabled={agentPanelEnabled}
                        hasFailedTasks={taskLogEntries.some(entry => entry.status === 'failed')}
                        onLeave={event => {
                            if (['pending', 'saving', 'offline', 'conflict'].includes(saveStatus) && !window.confirm('画布还有未保存的修改，确定离开吗？')) event.preventDefault();
                        }}
                        onSelect={panel => {
                            setShowImageBatch(panel === 'image-batch' && !showImageBatch);
                            setShowImageChat(panel === 'image-chat' && !showImageChat);
                            setShowChat(panel === 'agent' && !showChat);
                            setShowGenerationHistory(panel === 'history' && !showGenerationHistory);
                            setShowTaskLog(panel === 'tasks' && !showTaskLog);
                            setShowRhaiLibrary(panel === 'tools' && !showRhaiLibrary);
                        }}
                    >
                        <CanvasFeaturesMenu placement="sidebar" settings={canvasFeatures} onChange={updateCanvasFeature} onReset={() => setCanvasFeatures(DEFAULT_CANVAS_FEATURE_SETTINGS)} onClear={handleClearCanvas} />
                        <ThemeToggle />
                    </CanvasWorkspaceSidebar>
                </div>
            </header>

            {planApproval && <AgentPlanEditor {...planApproval} onReprice={repricePlan} onConfirm={confirmPlan} onCancel={cancelAgent} />}
            <CanvasImageChat key={`image-chat:${user?.id || 'guest'}:${currentProjectId || 'local'}`} visible={showImageChat} projectId={currentProjectId} userId={user?.id} elements={elements} selectedIds={selectedIds} onClose={() => setShowImageChat(false)} onInsert={handleInsertHistoryItem} />
            <CanvasImageBatch key={`image-batch:${user?.id || 'guest'}:${currentProjectId || 'local'}`} visible={showImageBatch} projectId={currentProjectId} userId={user?.id} elements={elements} onClose={() => setShowImageBatch(false)} onInsert={handleInsertHistoryItem} onWriteOutputs={batch=>{writeImageBatchOutputs(elements,batch);beginOperation();setElements(current=>{try{return writeImageBatchOutputs(current,batch);}catch{return current;}});}} />
            <CanvasImageVersions key={`versions:${currentProjectId}:${selectedIds.join(',')}`} elements={elements} selectedIds={selectedIds} onSelect={id=>setSelectedIds([id])} onUpdate={change=>{beginOperation();setElements(change);}} />

            {showGenerationHistory && (
                <GenerationHistoryPanel
                    key={`history:${user?.id || 'guest'}:${currentProjectId || 'local'}`}
                    projectId={currentProjectId}
                    ownerId={user?.id}
                    elements={elements}
                    onLocateNode={handleLocateTaskNode}
                    onClose={() => setShowGenerationHistory(false)}
                    onInsert={(item) => {
                        void handleInsertHistoryItem(item);
                        setShowGenerationHistory(false);
                    }}
                />
            )}

            {showTaskLog && (
                <CanvasTaskLogPanel
                    key={`tasks:${user?.id || 'guest'}:${currentProjectId || 'local'}`}
                    projectId={currentProjectId}
                    userId={user?.id}
                    entries={taskLogEntries}
                    elements={elements}
                    syncState={taskLogSyncState}
                    onClose={() => setShowTaskLog(false)}
                    onClear={clearTaskLogs}
                    onLocateNode={handleLocateTaskNode}
                    onRetryTask={handleRetryTask}
                />
            )}

            {showRhaiLibrary && (
                <RhaiLibraryPanel
                    key={`rhai-${user?.id || 'guest'}`}
                    userId={user?.id}
                    selectedElements={selectedRhaiElements}
                    onFillWorkflow={handleFillRhaiWorkflow}
                    onCreateScriptWriter={handleOpenScriptWriter}
                    onCreateVideoBreakdown={handleOpenVideoBreakdown}
                    onClose={() => setShowRhaiLibrary(false)}
                />
            )}

            {showNodeAlignment && (
                <NodeAlignmentPanel
                    selectedCount={selectedIds.filter((id) => elements.find((element) => element.id === id)?.type !== 'connector').length}
                    onApply={handleApplyNodeAlignment}
                    onClose={() => setShowNodeAlignment(false)}
                />
            )}

            {show3DDirector && (
                <ThreeDDirectorModal
                    onClose={() => setShow3DDirector(false)}
                    onInsertCapture={handleInsertDirectorCapture}
                />
            )}

            {agentPanelEnabled && (
                <AgentPanel
                    key={`${user?.id || 'anonymous'}:${currentProjectId || 'unscoped-canvas'}`}
                    context={agentContext}
                    owner={user?.id}
                    onWorkflowInsert={(artifacts,sourceId)=>applyAgentCanvasDrafts(artifacts.flatMap(artifact=>artifact.kind==='image'?[{
                        ...buildEditedImageDraft(artifact.url,artifact.prompt || '工作流结果'),id:artifact.id,recoveryRequestId:artifact.id,modelId:artifact.modelId,resolution:artifact.resolution,agentBatchId:artifact.workflowId,workflowStepId:artifact.workflowStepId,
                        sourceImageId:sourceId,agentStep:artifact.ordinal,
                    }]:[]))}
                    visible={showChat}
                    onClose={() => setShowChat(false)}
                    onSubmit={handleUnifiedAgentSubmit}
                    onApplyPlan={applyAgentPlanToCanvas}
                    isRunning={isAgentRunning}
                    onCancel={cancelAgent}
                />
            )}

            {agentStage !== 'idle' && (
                <div className="absolute top-16 left-1/2 z-50 -translate-x-1/2 rounded-full border border-sky-200 bg-white/92 px-4 py-2 text-sm font-medium text-sky-700 shadow-[0_14px_34px_rgba(14,165,233,0.14)] backdrop-blur-xl dark:border-sky-400/20 dark:bg-slate-950/86 dark:text-sky-200">
                    {agentStage === 'running' ? 'Agent 正在处理任务…' : agentStage === 'partial' ? 'Agent 部分完成，已保留成功结果；请查看对话中的重试说明' : agentStage === 'failed' ? 'Agent 未完成，请查看对话中的错误说明' : 'Agent 本次任务已完成'}
                </div>
            )}


            {isRelightWorkspaceOpen && relightFloatingStyle && (
                <div
                    className="absolute z-40 pointer-events-auto animate-in fade-in slide-in-from-bottom-2 duration-300"
                    style={relightFloatingStyle}
                >
                    <RelightStudioPanel
                        key={relightTargetId ?? 'relight-closed'}
                        imageUrl={relightTargetElement?.content}
                        isSubmitting={isRelightSubmitting}
                        onClose={() => closeRelightWorkspace()}
                        onApply={handleApplyRelight}
                        containerClassName="flex h-full max-h-full flex-col overflow-y-auto rounded-[24px] border border-white/10 bg-[#17181C]/96 shadow-[0_28px_90px_rgba(0,0,0,0.42)] backdrop-blur-xl"
                    />
                </div>
            )}

            {isAnglePanelOpen && angleFloatingStyle && (
                <div
                    className="absolute z-40 pointer-events-auto animate-in fade-in slide-in-from-bottom-2 duration-300"
                    style={angleFloatingStyle}
                >
                    <AngleAdjustPanel
                        key={angleTargetId ?? 'angle-closed'}
                        imageUrl={angleTargetElement?.content}
                        isSubmitting={isAngleSubmitting}
                        batchProgress={angleBatchProgress}
                        onClose={closeAnglePanel}
                        onApplyMulti={handleApplyAngle}
                    />
                </div>
            )}

            <div className="absolute inset-0">
                <CanvasArea
                    imageRuns={imageRecovery}
                    projectId={currentProjectId}
                    scale={scale}
                    pan={pan}
                    viewportWidth={viewportSize.width}
                    viewportHeight={viewportSize.height}
                    onPanChange={setPan}
                    onZoomIn={zoomIn}
                    onZoomOut={zoomOut}
                    onZoomTo={zoomTo}
                    elements={elements}
                    selectedIds={selectedIds}
                    onSelect={(ids) => {
                        setSelectedIds(ids);
                        if (relightTargetId && (ids.length !== 1 || ids[0] !== relightTargetId)) {
                            closeRelightWorkspace({ restoreSelection: false, restoreAssetsPanel: true });
                        }
                        if (angleTargetId && (ids.length !== 1 || ids[0] !== angleTargetId)) {
                            closeAnglePanel();
                        }
                    }}
                    onElementChange={handleElementChange}
                    onElementsChange={handleElementsChange}
                    onDelete={(id) => { beginOperation(); handleDeleteElement(id); }}
                    onDeleteMany={(ids) => { beginOperation(); handleDeleteElements(ids); }}
                    onAddElement={appendElement}
                    backgroundColor={canvasBackground}
                    featureSettings={canvasFeatures}
                    isGenerating={isGenerating}
                    onCreateNodeAt={handleCreateNodeAt}
                    onDropImages={handleDropImages}
                    activeTool={activeTool}
                    onDragStart={() => setIsDraggingElement(true)}
                    onDragEnd={() => setIsDraggingElement(false)}
                    onGenerateFromImage={handleGenerateFromImage}
                    onCreateImageJson={handleCreateImageJson}
                    onOpenImageEditMode={handleOpenImageEditMode}
                    onConnectFlow={handleConnectFlow}
                    onGeneratePanorama={handleGeneratePanorama}
                    onRemoveBackground={handleRemoveBackground}
                    onDecomposeImageLayers={handleDecomposeImageLayers}
                    onUpscale={handleUpscale}
                    onCrop={handleCrop}
                    onReplaceImage={handleReplaceImage}
                    onSaveImageLayerProject={handleSaveImageLayerProject}
                    onCreateImageArtboard={handleCreateImageArtboard}
                    onCreateInpaintSelection={handleCreateInpaintSelection}
                    onExportImageLayer={handleExportImageLayer}
                    onSplitImageGrid={handleSplitImageGrid}
                    onFreeCrop={handleFreeCrop}
                    onInpaintGenerate={handleInpaintGenerate}
                    onGlobalViewCapture={handleGlobalViewCapture}
                    onMotionTransferComplete={handleMotionTransferComplete}
                    onVideoGeneratorComplete={handleVideoGeneratorNodeComplete}
                    onVideoGeneratorTaskUpdate={recordTask}
                    onSpeechGeneratorTaskUpdate={recordTask}
                    onMusicGeneratorTaskUpdate={recordTask}
                    onVideoFramesComplete={handleVideoFramesComplete}
                    annotationImageId={annotationImageId}
                    annotationObject={annotationObject}
                    isDetectingObject={isDetectingObject}
                    onStartObjectAnnotation={enterAnnotationMode}
                    onExitObjectAnnotation={exitAnnotationMode}
                    onDetectObjectAt={handleDetectObjectAt}
                    onAnnotateRegion={handleAnnotateRegion}
                    relightTargetId={relightTargetId}
                />
                {annotationImageId && annotationObject && (() => {
                    const imageElement = elements.find((element) => element.id === annotationImageId);
                    if (!imageElement) return null;
                    return (
                        <div
                            className="absolute z-[90] w-80 rounded-2xl border border-gray-200 bg-white/96 p-4 shadow-[0_24px_70px_rgba(15,23,42,0.18)] backdrop-blur-xl"
                            style={{
                                left: `${(imageElement.x + (imageElement.width || 0)) * scale + pan.x + 18}px`,
                                top: `${imageElement.y * scale + pan.y}px`,
                            }}
                        >
                            <div className="mb-3 flex items-start justify-between gap-3">
                                <div>
                                    <div className="text-sm font-semibold text-gray-900">手动标记编辑</div>
                                    <div className="mt-1 text-xs text-gray-500">先点选一个区域，再自己告诉系统这里是什么</div>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => {
                                        exitAnnotationMode();
                                        setAnnotationSubject('');
                                        setObjectEditPrompt('');
                                    }}
                                    className="rounded-lg px-2 py-1 text-xs text-gray-500 hover:bg-gray-100"
                                >
                                    关闭
                                </button>
                            </div>
                            <div className="mb-3">
                                <div className="mb-1 text-xs font-medium text-gray-600">对象名称</div>
                                <input
                                    value={annotationSubject}
                                    onChange={(event) => setAnnotationSubject(event.target.value)}
                                    placeholder="例如：帽子、logo、包、路牌"
                                    className="w-full rounded-xl border border-gray-200 bg-gray-50 px-3 py-2 text-sm outline-none focus:border-gray-400 focus:bg-white"
                                />
                                <div className="mt-2 flex flex-wrap gap-2">
                                    {['人物', '服饰', 'logo'].map((item) => (
                                        <button
                                            key={item}
                                            type="button"
                                            onClick={() => setAnnotationSubject(item)}
                                            className="rounded-full border border-gray-200 px-3 py-1 text-[11px] text-gray-600 hover:bg-gray-50"
                                        >
                                            {item}
                                        </button>
                                    ))}
                                </div>
                            </div>
                            <textarea
                                value={objectEditPrompt}
                                onChange={(event) => setObjectEditPrompt(event.target.value)}
                                placeholder="描述你想怎么修改这个对象，比如：改成红色帽子、删掉这个 logo、把它换成金属材质"
                                className="h-24 w-full resize-none rounded-xl border border-gray-200 bg-gray-50 px-3 py-2 text-sm outline-none focus:border-gray-400 focus:bg-white"
                            />
                            <div className="mt-2 flex flex-wrap gap-2">
                                {['删除', '换颜色', '替换'].map((item) => (
                                    <button
                                        key={item}
                                        type="button"
                                        onClick={() => setObjectEditPrompt((prev) => prev ? `${prev}，${item}` : item)}
                                        className="rounded-full border border-gray-200 px-3 py-1 text-[11px] text-gray-600 hover:bg-gray-50"
                                    >
                                        {item}
                                    </button>
                                ))}
                            </div>
                            <div className="mt-3 flex items-center justify-between gap-2">
                                <div className="text-[11px] text-gray-400">当前为手动标记版：你定义对象名称，系统只改这块区域</div>
                                <div className="flex items-center gap-2">
                                    {!!imageElement.previousContent && (
                                        <button
                                            type="button"
                                            onClick={handleRevertObjectEdit}
                                            className="rounded-full border border-gray-200 px-4 py-2 text-xs font-medium text-gray-700"
                                        >
                                            回退
                                        </button>
                                    )}
                                    <button
                                        type="button"
                                        onClick={() => void handleApplyObjectEdit()}
                                        disabled={!annotationSubject.trim() || !objectEditPrompt.trim() || isEditingObject}
                                        className="rounded-full bg-black px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-gray-800 disabled:cursor-not-allowed disabled:opacity-50"
                                    >
                                        {isEditingObject ? '处理中...' : '应用修改'}
                                    </button>
                                </div>
                            </div>
                        </div>
                    );
                })()}

                <FloatingToolbar
                    activeTool={activeTool}
                    onToolChange={setActiveTool}
                    onAddImage={handleAddImage}
                    onAddVideo={handleAddVideo}
                    onAddText={handleAddText}
                    onCreateAiNode={(type) => handleCreateNodeAt({ action: type, x: (viewportSize.width / 2 - pan.x) / scale - 220, y: (viewportSize.height / 2 - pan.y) / scale - 230 })}
                    onCreateSpeechNode={() => handleCreateNodeAt({ action: 'speech-generator', x: (viewportSize.width / 2 - pan.x) / scale - 220, y: (viewportSize.height / 2 - pan.y) / scale - 260 })}
                    onCreateMusicNode={() => handleCreateNodeAt({ action: 'music-generator', x: (viewportSize.width / 2 - pan.x) / scale - 220, y: (viewportSize.height / 2 - pan.y) / scale - 305 })}
                    onAddShape={handleAddShape}
                    onOpenImageGenerator={handleOpenImageGenerator}
                    onOpenImageCompare={handleOpenImageCompare}
                    onOpen3DDirector={() => setShow3DDirector(true)}
                    onOpenGlobalView={handleOpenGlobalView}
                    onOpenMotionTransfer={handleOpenMotionTransfer}
                    onOpenTableEditor={handleOpenTableEditor}
                    onOpenVideoFrames={handleOpenVideoFrames}
                    onOpenVideoBreakdown={handleOpenVideoBreakdown}
                    onOpenNodeAlignment={() => setShowNodeAlignment((value) => !value)}
                    onOpenInpaint={handleOpenInpaint}
                    onOpenVideoGenerator={handleOpenVideoGenerator}
                />

                {selectedIds.filter((id) => elements.find((el) => el.id === id)?.type === 'image-generator').length > 1 && !isDraggingElement && (
                    <div className="absolute left-1/2 top-5 z-[110] flex -translate-x-1/2 items-center gap-3 rounded-2xl border border-violet-200 bg-white/95 px-4 py-3 shadow-[0_18px_50px_rgba(15,23,42,0.16)] backdrop-blur-xl dark:border-violet-400/20 dark:bg-black/75">
                        <div>
                            <div className="text-sm font-semibold text-gray-900 dark:text-white">批量图像生成</div>
                            <div className="mt-0.5 text-xs text-gray-500 dark:text-slate-400">
                                已选择 {selectedIds.filter((id) => elements.find((el) => el.id === id)?.type === 'image-generator').length} 个图像生成器
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={() => void handleGenerateSelectedImages()}
                            disabled={selectedIds.some(id => imageNodeBusy(id, imageRecovery, taskLogEntries))}
                            className="inline-flex items-center gap-2 rounded-xl bg-violet-600 px-4 py-2 text-sm font-medium text-white hover:bg-violet-700 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                            {selectedIds.some(id => imageNodeBusy(id, imageRecovery, taskLogEntries)) ? '生成中...' : '同时生成'}
                        </button>
                    </div>
                )}

                {selectedIds.length === 1 && !isDraggingElement && (() => {
                    const selectedEl = elements.find(el => el.id === selectedIds[0]);
                    if (selectedEl?.type === 'image-generator') {
                        const left = (selectedEl.x * scale) + pan.x;
                        const top = ((selectedEl.y + (selectedEl.height || 400)) * scale) + pan.y + 20;

                        return (
                            <ImageGeneratorPanel
                                key={selectedIds[0]}
                                elementId={selectedIds[0]}
                                initialMode={selectedEl.initialEditMode}
                                initialPrompt={selectedEl.initialPrompt}
                                onGenerate={handleGenerateImage}
                                onConfigChange={handleElementChange}
                                onInsertPromptLibraryItem={handleInsertPromptLibraryItem}
                                isGenerating={imageNodeBusy(selectedEl.id, imageRecovery, taskLogEntries)}
                                canvasElements={elements}
                                style={{
                                    left: `${left}px`,
                                    top: `${top}px`,
                                }}
                            />
                        );
                    }
                    return null;
                })()}

                {shouldShowAssetsPanel && (
                    <div className={`absolute top-20 bottom-4 z-30 transition-all duration-300 ${showChat ? 'right-[420px]' : 'right-4'}`}>
                        <AssetsPanel
                        assets={projectAssets}
                        storyboard={storyboard}
                        selectedStoryboardItemId={selectedStoryboardItemId}
                        collapsed={assetsCollapsed}
                        onToggleCollapse={() => setAssetsCollapsed((prev) => !prev)}
                        onInsertAsset={handleInsertAsset}
                        onLocateAsset={handleLocateAsset}
                        onUseAsVideoReference={handleUseAsVideoReference}
                        onAddToStoryboard={handleAddToStoryboard}
                        onSelectStoryboardItem={setSelectedStoryboardItemId}
                        onLocateStoryboardItem={handleLocateStoryboardItem}
                        onMoveStoryboardItem={handleMoveStoryboardItem}
                        onRemoveStoryboardItem={handleRemoveStoryboardItem}
                        onRenameStoryboardItem={handleRenameStoryboardItem}
                        onUpdateStoryboardBrief={handleUpdateStoryboardBrief}
                        onUpdateStoryboardDuration={handleUpdateStoryboardDuration}
                        onUpdateStoryboardAspectRatio={handleUpdateStoryboardAspectRatio}
                        onUpdateStoryboardOutputSize={handleUpdateStoryboardOutputSize}
                        onResetStoryboardAspectRatioFromAsset={handleResetStoryboardAspectRatioFromAsset}
                        onUpdateAllStoryboardDurations={handleUpdateAllStoryboardDurations}
                        onUpdateAllStoryboardRenderProfiles={handleUpdateAllStoryboardRenderProfiles}
                        onNormalizeAllStoryboardOutputSizes={handleNormalizeAllStoryboardOutputSizes}
                        onApplyStoryboardBoardPreset={handleApplyStoryboardBoardPreset}
                        onAutoStoryboardLayout={handleAutoStoryboardLayout}
                        onUpdateAllStoryboardAspectRatios={handleUpdateAllStoryboardAspectRatios}
                        onResetAllStoryboardAspectRatiosFromAssets={handleResetAllStoryboardAspectRatiosFromAssets}
                        storyboardLayout={storyboardLayout}
                        onStoryboardLayoutChange={handleStoryboardLayoutChange}
                        onCreateVideoFromStoryboard={handleCreateVideoFromStoryboard}
                        onCreateStoryboardFlow={handleCreateStoryboardFlow}
                    />
                    </div>
                )}

                <div className="absolute bottom-4 left-4 z-50 flex flex-col gap-3">
                    {showMiniMap && (() => {
                        const { bounds, viewport, nodes } = miniMapData;
                        const mapWidth = 208;
                        const mapHeight = 144;
                        const boundsWidth = Math.max(1, bounds.right - bounds.left);
                        const boundsHeight = Math.max(1, bounds.bottom - bounds.top);
                        const toMapX = (value: number) => ((value - bounds.left) / boundsWidth) * mapWidth;
                        const toMapY = (value: number) => ((value - bounds.top) / boundsHeight) * mapHeight;
                        return (
                            <div className="w-[220px] rounded-[22px] border border-gray-200/90 bg-white/96 p-3 shadow-[0_20px_50px_rgba(15,23,42,0.15)] backdrop-blur-2xl dark:border-white/10 dark:bg-slate-950/82 dark:shadow-[0_28px_70px_rgba(0,0,0,0.5)]">
                                <div className="mb-2 flex items-center justify-between px-1">
                                    <div>
                                        <div className="text-[11px] font-semibold uppercase tracking-[0.16em] text-gray-500 dark:text-slate-400">小地图</div>
                                        <div className="mt-0.5 text-[11px] text-gray-400 dark:text-slate-500">点节点聚焦 · 拖框导航</div>
                                    </div>
                                    <button
                                        onClick={handleFitCanvas}
                                        className="rounded-lg border border-gray-200 bg-white px-2 py-1 text-[11px] font-medium text-gray-600 transition-colors hover:bg-gray-50 hover:text-gray-900 dark:border-white/10 dark:bg-white/6 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white"
                                        title="适配全部内容"
                                    >
                                        Fit
                                    </button>
                                </div>
                                <div
                                    ref={miniMapRef}
                                    className={`relative overflow-hidden rounded-2xl border border-gray-200/90 bg-[radial-gradient(circle_at_top,_rgba(186,230,253,0.28),_rgba(255,255,255,0.98))] shadow-inner transition-all dark:border-white/10 dark:bg-[radial-gradient(circle_at_top,_rgba(30,41,59,0.96),_rgba(2,6,23,0.98))] ${isMiniMapDragging ? 'cursor-grabbing ring-2 ring-sky-300/50 dark:ring-sky-400/30' : 'cursor-pointer hover:border-sky-200 hover:shadow-[inset_0_1px_0_rgba(255,255,255,0.6),0_8px_24px_rgba(14,165,233,0.08)] dark:hover:border-sky-400/20'}`}
                                    style={{ width: mapWidth, height: mapHeight }}
                                    onMouseDown={(e) => {
                                        const rect = e.currentTarget.getBoundingClientRect();
                                        setIsMiniMapDragging(true);
                                        handleMiniMapNavigate(e.clientX, e.clientY, rect);
                                    }}
                                    onMouseMove={(e) => {
                                        if (!isMiniMapDragging) return;
                                        handleMiniMapNavigate(e.clientX, e.clientY, e.currentTarget.getBoundingClientRect());
                                    }}
                                    onMouseUp={() => setIsMiniMapDragging(false)}
                                    onMouseLeave={() => setIsMiniMapDragging(false)}
                                >
                                    {nodes.map((node) => {
                                        const width = Math.max(6, ((node.width || 120) / boundsWidth) * mapWidth);
                                        const height = Math.max(6, ((node.height || 90) / boundsHeight) * mapHeight);
                                        const isSelected = selectedIds.includes(node.id);
                                        const tone = node.type === 'image' || node.type === 'video'
                                            ? 'border-emerald-300/80 bg-emerald-400/22 dark:border-emerald-300/50 dark:bg-emerald-400/16'
                                            : node.type === 'image-generator' || node.type === 'video-generator'
                                                ? 'border-violet-300/80 bg-violet-400/22 dark:border-violet-300/50 dark:bg-violet-400/16'
                                                : 'border-sky-300/80 bg-sky-400/22 dark:border-sky-300/50 dark:bg-sky-400/16';
                                        return (
                                            <button
                                                key={node.id}
                                                type="button"
                                                className={`absolute rounded-[4px] border transition-all hover:z-10 hover:brightness-110 hover:shadow-sm ${tone} ${isSelected ? 'ring-1 ring-blue-500/60 dark:ring-sky-300/60' : ''} ${miniMapHoveredId === node.id ? 'scale-[1.04]' : ''}`}
                                                style={{
                                                    left: toMapX(node.x),
                                                    top: toMapY(node.y),
                                                    width,
                                                    height,
                                                }}
                                                title={node.storyboardTitle || node.prompt || node.type}
                                                onMouseEnter={() => setMiniMapHoveredId(node.id)}
                                                onMouseLeave={() => setMiniMapHoveredId((current) => (current === node.id ? null : current))}
                                                onMouseDown={(e) => {
                                                    e.stopPropagation();
                                                    handleMiniMapFocusElement(node);
                                                }}
                                            />
                                        );
                                    })}
                                    <div
                                        className="absolute rounded-xl border border-blue-500/90 bg-blue-400/10 shadow-[0_0_0_1px_rgba(59,130,246,0.2),0_8px_20px_rgba(59,130,246,0.12)] transition-shadow dark:border-sky-300/90 dark:bg-sky-400/10 dark:shadow-[0_0_0_1px_rgba(56,189,248,0.22),0_10px_24px_rgba(56,189,248,0.12)]"
                                        style={{
                                            left: toMapX(viewport.left),
                                            top: toMapY(viewport.top),
                                            width: Math.max(24, ((viewport.right - viewport.left) / boundsWidth) * mapWidth),
                                            height: Math.max(20, ((viewport.bottom - viewport.top) / boundsHeight) * mapHeight),
                                        }}
                                        onMouseDown={(e) => {
                                            e.stopPropagation();
                                            setIsMiniMapDragging(true);
                                        }}
                                    >
                                        <div className="absolute left-1/2 top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-blue-500/80 bg-white shadow-sm dark:border-sky-300/80 dark:bg-slate-950" />
                                    </div>
                                    {miniMapHoveredId && (() => {
                                        const hoveredNode = nodes.find((node) => node.id === miniMapHoveredId);
                                        if (!hoveredNode) return null;
                                        return (
                                            <div className="absolute left-2 top-2 rounded-lg border border-gray-200/90 bg-white/96 px-2 py-1 text-[10px] text-gray-600 shadow-sm dark:border-white/10 dark:bg-slate-950/92 dark:text-slate-300">
                                                {hoveredNode.storyboardTitle || hoveredNode.prompt || hoveredNode.type}
                                            </div>
                                        );
                                    })()}
                                </div>
                                <div className="mt-2 flex items-center gap-3 px-1 text-[10px] text-gray-400 dark:text-slate-500">
                                    <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-emerald-400" />媒体</span>
                                    <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-violet-400" />生成器</span>
                                    <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-sky-400" />其他</span>
                                </div>
                            </div>
                        );
                    })()}

                    <div className="flex items-center rounded-[20px] border border-gray-200/90 bg-white/94 p-1.5 shadow-[0_14px_34px_rgba(15,23,42,0.14)] backdrop-blur-2xl dark:border-white/10 dark:bg-slate-950/78 dark:shadow-[0_20px_48px_rgba(0,0,0,0.45)]">
                        <label className="ml-1 mr-1 flex items-center gap-2 rounded-xl px-2 py-1 text-xs text-gray-600 dark:text-gray-300">
                            <span>背景</span>
                            <input
                                type="color"
                                value={canvasBackground}
                                onChange={(e) => setCanvasBackground(e.target.value)}
                                className="h-7 w-7 cursor-pointer rounded-md border border-gray-200 bg-transparent p-0 dark:border-white/10"
                                title="设置画布背景色"
                            />
                        </label>
                        <div className="mx-1 h-6 w-px bg-gray-200 dark:bg-white/10" />
                        <button
                            onClick={() => updateCanvasFeature('navigator', !showMiniMap)}
                            className={`rounded-xl p-2 transition-all ${showMiniMap ? 'bg-sky-100 text-sky-700 shadow-[0_0_0_1px_rgba(14,165,233,0.14)] dark:bg-sky-400/14 dark:text-sky-200 dark:shadow-[0_0_0_1px_rgba(56,189,248,0.16)]' : 'text-gray-600 hover:bg-gray-100 hover:text-gray-900 dark:text-gray-300 dark:hover:bg-white/10 dark:hover:text-sky-200'}`}
                            title="切换小地图"
                        >
                            <MapIcon size={16} />
                        </button>
                        <div className="mx-1 h-6 w-px bg-gray-200 dark:bg-white/10" />
                        <button onClick={() => zoomOut()} className="rounded-xl p-2 text-gray-600 transition-colors hover:bg-gray-100 hover:text-gray-900 dark:text-gray-300 dark:hover:bg-white/10 dark:hover:text-sky-200">
                            <Minus size={16} />
                        </button>
                        <button
                            onClick={() => zoomTo(1, { x: viewportSize.width / 2, y: viewportSize.height / 2 })}
                            className="min-w-[3.4rem] rounded-lg px-2 py-1 text-center text-xs font-medium text-gray-700 transition-colors hover:bg-gray-100 hover:text-gray-900 dark:text-gray-200 dark:hover:bg-white/10 dark:hover:text-white"
                            title="回到 100%"
                        >
                            {Math.round(scale * 100)}%
                        </button>
                        <button onClick={() => zoomIn()} className="rounded-xl p-2 text-gray-600 transition-colors hover:bg-gray-100 hover:text-gray-900 dark:text-gray-300 dark:hover:bg-white/10 dark:hover:text-sky-200">
                            <Plus size={16} />
                        </button>
                        <CanvasQuickHelp />
                    </div>
                </div>
            </div>
        </div>
    );
}

export default function LovartCanvas() {
    return (
        <Suspense fallback={
            <div className="min-h-screen bg-[radial-gradient(circle_at_top,_#13233f_0%,_#0b1220_34%,_#070b14_100%)] flex items-center justify-center">
                <div className="text-center rounded-3xl border border-white/10 bg-slate-950/50 px-7 py-6 shadow-[0_24px_80px_rgba(2,6,23,0.45)] backdrop-blur-xl">
                    <div className="mx-auto mb-4 h-12 w-12 animate-spin rounded-full border-b-2 border-sky-400"></div>
                    <p className="text-slate-200">Loading canvas...</p>
                </div>
            </div>
        }>
            <LovartCanvasContent />
        </Suspense>
    );
}
