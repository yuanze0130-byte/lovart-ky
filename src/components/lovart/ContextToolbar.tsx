/* eslint-disable @next/next/no-img-element -- Toolbar previews render transient data URLs from canvas operations. */
import { displayedImageVersionId, isImportedImage, resolveImageReference } from '@/lib/image-versions';
import { IMAGE_CUTOUT_ACTION } from '@/lib/image-cutout';
import { createImageSelectionMask, type ImageSelectionPoint, type ImageSelectionShape } from '@/lib/image-selection-mask';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Download, Trash2, Wand2, Copy, ArrowRight, X, Sparkles, Loader2, Lightbulb, RotateCcw, Box, Maximize, MoreHorizontal, Tag, Scissors, Replace } from 'lucide-react';
import { CREDIT_COSTS, getUpscaleCreditCost } from '@/lib/credits';
import { CanvasElement } from './CanvasArea';
import { getPromptLibraryItem } from '@/lib/prompt-library';
import { CANVAS_PIN_COLORS } from './CanvasPinBar';
import dynamic from 'next/dynamic';
import type { ImageLayerProject } from './ImageLayerEditor';
import type { DecomposeImageLayersOptions } from '@/lib/image-layer-task';
import { ImageGridEditor } from './ImageGridEditor';
import type { ImageGridOptions } from '@/lib/image-grid';
import { ImageMoodEditor } from './ImageMoodEditor';
import { PortraitTextureEditor } from './PortraitTextureEditor';
import { PortraitRetouchEditor } from './PortraitRetouchEditor';

import { ImageDepthEditor } from './ImageDepthEditor';
import { ImageTextEditor, type ImageTextEdit } from './ImageTextEditor';
import { ImageMoveEditor, type ImageMove } from './ImageMoveEditor';
import { ImageExpansionEditor, type ImageExpansion } from './ImageExpansionEditor';
import { ImageAnnotationEditor } from './ImageAnnotationEditor';
import { ImageMarkerEditor } from './ImageMarkerEditor';
import { ImageColorGrade, type ColorGradeMode } from './ImageColorGrade';

const loadingEditor = () => <p role="status" className="p-4 text-sm">正在加载编辑工具…</p>;
const ImageLayerEditor = dynamic(() => import('./ImageLayerEditor'), { loading: loadingEditor });
const PanoramaCaptureEditor = dynamic(() => import('./PanoramaCaptureEditor').then(module => module.PanoramaCaptureEditor), { loading: loadingEditor });

const IMAGE_TOOL_ORDER_KEY = 'doodleverse:image-tool-order:v1';
const DOWNLOAD_EXTENSIONS: Record<string, string> = {
    'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/avif': 'avif',
    'image/gif': 'gif', 'image/bmp': 'bmp', 'image/svg+xml': 'svg',
    'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov',
};

function readImageToolOrder(): string[] {
    try {
        const order: unknown = JSON.parse(window.localStorage.getItem(IMAGE_TOOL_ORDER_KEY) || '[]');
        return Array.isArray(order) ? [...new Set(order.filter((id): id is string => typeof id === 'string'))] : [];
    } catch {
        return [];
    }
}

interface ContextToolbarProps {
    projectId?: string | null;
    imageRuns?: { ready: boolean; busyNodeIds: string[]; runStates: Record<string, string> };
    element: CanvasElement;
    canvasElements: CanvasElement[];
    imagePanel?: { opensAbove: boolean; maxHeight: number; maxWidth?: number };
    onUpdate: (id: string, updates: Partial<CanvasElement>) => void;
    onDelete: (id: string) => void;
    onGenerateFromImage?: (element: CanvasElement) => void;
    onCreateImageJson?: (element: CanvasElement) => void;
    onOpenImageEditMode?: (element: CanvasElement, mode: 'generate' | 'relight' | 'restyle' | 'background' | 'enhance' | 'angle', prompt?: string) => void;
    onConnectFlow?: (element: CanvasElement) => void;
    onGeneratePanorama?: (element: CanvasElement) => void;
    onDuplicate?: (element: CanvasElement) => void;
    onRemoveBackground?: (element: CanvasElement) => Promise<void>;
    onDecomposeImageLayers?: (element: CanvasElement, options: DecomposeImageLayersOptions) => Promise<string>;
    onUpscale?: (element: CanvasElement, scale?: number) => Promise<void>;
    onCreateInpaintSelection?: (image: CanvasElement, mask: string, backgroundFill?: boolean, edit?: ImageExpansion | ImageMove | ImageTextEdit | { kind: 'erase' }) => void;
    onFreeCrop?: (image: CanvasElement, outlines: ImageSelectionPoint[][]) => Promise<void>;
    onSplitImageGrid?: (image: CanvasElement, rows: number, columns: number, options?: ImageGridOptions) => Promise<void>;
    onReplaceImage?: (image: CanvasElement, file: File, signal: AbortSignal) => Promise<void>;
    onCreateImageArtboard?: (image: CanvasElement) => CanvasElement | undefined;
    onSaveImageLayerProject?: (image: CanvasElement, project: ImageLayerProject) => void;
    onExportImageLayer?: (element: CanvasElement, png: string, width: number, height: number, name: string, action?: ColorGradeMode | 'annotation' | 'depth' | 'panorama-capture') => void;
    onCrop?: (
        element: CanvasElement,
        options: { x: number; y: number; width: number; height: number }
    ) => Promise<void>;
    onStartObjectAnnotation?: (element: CanvasElement) => void;
}

function RemoveBackgroundIcon({ className = 'w-4 h-4' }: { className?: string }) {
    return (
        <svg viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg" className={className} fill="currentColor" aria-hidden="true">
            <path d="M276.245 370.924c-24.994 24.997-24.99 65.524 0.014 90.512l415.208 415.155 0.755 0.742c25.054 24.24 65.005 23.993 89.75-0.737l99.56-99.55 0.022-0.018c0.347-0.302 0.511-0.483 0.786-0.782 24.994-24.997 24.99-65.524-0.014-90.512L467.118 270.579l-0.754-0.742c-25.054-24.24-65.006-23.993-89.75 0.737l-99.583 99.568c-0.346 0.302-0.51 0.483-0.786 0.782z m45.263 45.252L421.86 315.837l0.012 0.005 415.204 415.152-100.351 100.34-0.011-0.006-415.206-415.152z" />
            <path d="M276.252 370.923c-24.994 24.997-24.99 65.524 0.014 90.512l94.525 94.514 190.87-190.846-94.536-94.525-0.755-0.742c-25.054-24.24-65.005-23.993-89.75 0.737l-99.582 99.568c-0.347 0.302-0.511 0.483-0.786 0.782z m45.263 45.252l100.352-100.339 0.011 0.005 49.267 49.262-100.354 100.342-49.276-49.27zM160.773 669.64c17.497 0 31.714 14.042 31.996 31.471l0.004 0.53v195.193l0.117 0.088c0.549 0.387 1.375 0.672 2.402 0.713l0.261 0.006h351.22c17.674 0 32 14.327 32 32 0 17.496-14.041 31.713-31.47 31.995l-0.53 0.005h-351.22c-35.957 0-66.17-27.497-66.77-62.959l-0.01-1.077V701.641c0-17.673 14.327-32 32-32zM892.143 130c35.987 0 66.246 27.486 66.848 62.967l0.009 1.077V450c0 17.673-14.327 32-32 32-17.496 0-31.713-14.042-31.996-31.47L895 450V194.83l-0.124-0.093c-0.563-0.397-1.412-0.69-2.466-0.732l-0.267-0.005H614c-17.673 0-32-14.327-32-32 0-17.496 14.042-31.713 31.47-31.996L614 130h278.143zM166 321c17.673 0 32 14.327 32 32 0 17.496-14.042 31.713-31.47 31.996L166 385H91c-17.673 0-32-14.327-32-32 0-17.496 14.042-31.713 31.47-31.996L91 321h75z m-15.132-215.384l0.376 0.374 96.5 97.5c12.432 12.56 12.328 32.822-0.234 45.254-12.435 12.308-32.417 12.328-44.878 0.14l-0.376-0.374-96.5-97.5c-12.432-12.56-12.328-32.822 0.234-45.254 12.435-12.308 32.417-12.328 44.878-0.14zM355 64c17.496 0 31.713 14.042 31.996 31.47L387 96v75c0 17.496-14.042 31.713-31.47 31.996L355 203c-17.496 0-31.713-14.042-31.996-31.47L323 171V96c0-17.673 14.327-32 32-32z" />
        </svg>
    );
}

/* Legacy reverse-prompt icon retained only for source history.
function ReversePromptIcon({ className = 'w-4 h-4' }: { className?: string }) {
    return (
        <svg viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg" className={className} fill="currentColor" aria-hidden="true">
            <path d="M739.562667 168.533333c64 0 115.904 51.904 115.904 115.904V512l-2.133334 2.133333h-56.896l-2.133333-2.133333V284.437333a54.762667 54.762667 0 0 0-54.741333-54.741333H284.437333a54.762667 54.762667 0 0 0-54.741333 54.741333v455.125334a54.762667 54.762667 0 0 0 54.741333 54.741333H512l2.133333 2.133333V853.333333l-2.133333 2.133334H284.437333c-64 0-115.904-51.904-115.904-115.904V284.437333c0-64 51.904-115.904 115.904-115.904h455.125334z"></path>
            <path d="M568.469333 732.501333a20.48 20.48 0 0 1-5.397333-13.44V708.266667a20.48 20.48 0 0 1 5.397333-13.44l137.664-137.152a13.077333 13.077333 0 0 1 18.901334 0l18.901333 18.837333a12.970667 12.970667 0 0 1 0 18.816l-91.797333 91.434667h236.565333c8.106667 0 13.482667 5.376 13.482667 13.44v26.88c0 8.085333-5.397333 13.44-13.482667 13.44H652.138667L743.936 832c8.106667 5.376 8.106667 16.128 2.688 18.816l-18.901333 18.816a13.077333 13.077333 0 0 1-18.88 0l-140.373334-137.130667z"></path>
            <path d="M688.490667 362.922667v46.933333a10.666667 10.666667 0 0 1-10.666667 10.666667h-341.333333a10.666667 10.666667 0 0 1-10.666667-10.666667v-46.933333a10.666667 10.666667 0 0 1 10.666667-10.666667h341.333333a10.666667 10.666667 0 0 1 10.666667 10.666667zM578.389333 490.922667v46.933333a10.666667 10.666667 0 0 1-10.666666 10.666667h-231.253334a10.666667 10.666667 0 0 1-10.666666-10.666667v-46.933333a10.666667 10.666667 0 0 1 10.666666-10.666667h231.253334a10.666667 10.666667 0 0 1 10.666666 10.666667z"></path>
        </svg>
    );
}
*/

function AnnotationEditIcon({ className = 'w-4 h-4' }: { className?: string }) {
    return (
        <svg viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg" className={className} fill="currentColor" aria-hidden="true">
            <path d="M512.434393 66.861804c-0.054235 0-0.109494 0-0.163729 0l-0.541329 0c-0.056282 0-0.109494 0-0.163729 0-191.363376 0.434905-346.930477 156.1115-346.930477 347.637582 0 188.810227 119.553886 338.510714 326.018192 532.535709 0.325411 0.434905 0.434905 0.977257 0.814552 1.302669 3.042289 3.260254 6.735401 5.432733 10.646478 6.843872 0.923022 0.325411 1.954515 0.325411 2.933819 0.543376 2.226714 0.542352 4.399193 1.412163 6.681166 1.412163 0.107447 0 0.161682-0.10847 0.270153-0.10847 0.109494 0 0.163729 0.10847 0.272199 0.10847 2.281973 0 4.455475-0.86981 6.681166-1.412163 0.977257-0.217964 2.010797-0.217964 2.933819-0.543376 3.90903-1.412163 7.605212-3.584642 10.646478-6.843872 0.379647-0.325411 0.488117-0.868787 0.813528-1.302669 206.464305-194.024995 326.019215-343.725482 326.019215-532.535709C859.364871 222.973304 703.796746 67.296709 512.434393 66.861804zM511.998465 596.247776c-101.193727 0-183.541223-82.347496-183.541223-183.596482 0-101.247962 82.347496-183.486988 183.541223-183.486988 101.195773 0 183.541223 82.238003 183.541223 183.486988C695.539688 513.901303 613.194238 596.247776 511.998465 596.247776z"></path>
        </svg>
    );
}

function PanoramaIcon({ className = 'w-4 h-4' }: { className?: string }) {
    return (
        <svg viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg" className={className} fill="currentColor" aria-hidden="true">
            <path d="M627.565714 163.352381l0.780191 0.073143 18.285714 2.048 17.895619 2.340571c5.90019 0.828952 11.751619 1.706667 17.505524 2.608762l17.066667 2.876953c14.06781 2.511238 27.648 5.315048 40.71619 8.362666l15.457524 3.754667 7.509333 1.974857 14.652953 4.144762 7.143619 2.121143 13.799619 4.461714c76.458667 25.795048 125.001143 61.830095 127.951238 101.863619l0.146285 3.900952v414.476191c0 41.569524-49.152 79.11619-128.097523 105.74019l-13.799619 4.461715-7.143619 2.145524-14.628572 4.12038-7.558095 1.950477-15.408762 3.803428c-13.092571 3.023238-26.672762 5.827048-40.71619 8.338286l-17.091048 2.876952a942.32381 942.32381 0 0 1-17.505524 2.608762l-17.895619 2.340572-18.285714 2.048-18.627048 1.755428a1140.711619 1140.711619 0 0 1-77.628952 3.900953l-20.089905 0.195047a1152.24381 1152.24381 0 0 1-97.718857-4.096l-18.627048-1.755428-18.285714-2.048-17.895619-2.340572a942.32381 942.32381 0 0 1-17.505524-2.608762l-17.066667-2.876952a806.424381 806.424381 0 0 1-40.71619-8.338286l-15.457524-3.779047-7.509333-1.974858-14.652953-4.144761-7.143619-2.121143-13.799619-4.461715c-76.678095-25.86819-125.269333-62.025143-128-102.204952L97.52381 718.360381v-414.476191c0-41.593905 49.152-79.11619 128.097523-105.764571l13.799619-4.461714 7.143619-2.145524 14.628572-4.120381 7.558095-1.950476 15.408762-3.779048c13.092571-3.047619 26.672762-5.851429 40.71619-8.362666l17.091048-2.876953c5.753905-0.926476 11.605333-1.77981 17.505524-2.608762l17.895619-2.340571 18.285714-2.048a17.188571 17.188571 0 0 1 18.748953 15.506286l0.048762 0.804571v192.926476c31.305143 2.852571 64.048762 4.36419 97.54819 4.364191 33.499429 0 66.243048-1.511619 97.54819-4.388572V180.589714c0-9.508571 7.68-17.212952 17.188572-17.212952h0.804571z m225.816381 223.50019c-16.11581 8.240762-34.54781 15.872-55.003428 22.77181l-13.799619 4.461714-7.143619 2.145524-14.628572 4.120381-7.558095 1.950476-15.408762 3.803429c-13.092571 3.023238-26.672762 5.827048-40.71619 8.338285l-17.091048 2.876953a942.32381 942.32381 0 0 1-17.505524 2.608762l-17.895619 2.340571-18.285714 2.048-18.627048 1.755429a1152.24381 1152.24381 0 0 1-97.718857 4.096 1152.24381 1152.24381 0 0 1-97.718857-4.096l-18.627048-1.755429-18.285714-2.048-17.895619-2.340571a942.32381 942.32381 0 0 1-17.505524-2.608762l-17.066667-2.876953a806.424381 806.424381 0 0 1-40.71619-8.338285l-15.457524-3.779048-7.509333-1.974857-14.652953-4.144762-7.143619-2.121143-13.799619-4.461714a407.503238 407.503238 0 0 1-54.979047-22.747429L170.666667 713.094095l1.024 1.145905 3.267047 3.169524 3.510857 2.950095c14.09219 11.215238 37.302857 22.966857 67.632762 33.450667 68.754286 23.722667 163.791238 37.692952 265.898667 37.692952 103.594667 0 199.875048-14.384762 268.726857-38.692571 30.232381-10.654476 52.97981-22.552381 66.316191-33.670096l3.096381-2.730666 1.267809-1.219048 1.926095-2.121143 0.048762-326.217143z" />
        </svg>
    );
}

function UpscaleIcon({ className = 'w-4 h-4' }: { className?: string }) {
    return (
        <svg
            viewBox="0 0 1024 1024"
            xmlns="http://www.w3.org/2000/svg"
            className={className}
            fill="currentColor"
            aria-hidden="true"
        >
            <path d="M825.173333 132.486095l-192.195047 213.967238a51.785143 51.785143 0 1 0 77.043809 69.241905l180.272762-200.655238c2.340571-2.608762 6.436571-1.219048 6.436572 2.267429v189.244952a53.443048 53.443048 0 0 0 106.886095 0V217.307429a192.365714 192.365714 0 0 0-56.636953-136.289524A192.316952 192.316952 0 0 0 811.641905 24.380952h-188.025905a53.443048 53.443048 0 1 0 0 106.910477h187.684571c4.729905 0 9.386667 0.414476 13.970286 1.219047M292.815238 252.635429a102.912 102.912 0 1 1 0 205.848381 102.912 102.912 0 0 1 0-205.848381z m319.73181 750.933333l-0.024381-0.048762H217.33181a192.438857 192.438857 0 0 1-136.289524-56.636952A192.438857 192.438857 0 0 1 24.380952 810.617905V217.307429c0-53.101714 21.723429-101.376 56.636953-136.289524A192.438857 192.438857 0 0 1 217.307429 24.380952h192.341333a53.443048 53.443048 0 1 1 0 106.910477H217.307429c-23.600762 0-45.080381 9.654857-60.757334 25.331809a85.918476 85.918476 0 0 0-25.35619 60.781714V810.666667c0 23.625143 9.654857 45.104762 25.35619 60.781714 15.60381 15.60381 37.156571 25.35619 60.757334 25.35619h593.310476c23.600762 0 45.080381-9.752381 60.757333-25.35619a85.918476 85.918476 0 0 0 25.356191-60.781714v-192.316953a53.443048 53.443048 0 1 1 106.886095 0v192.316953a192.438857 192.438857 0 0 1-56.636953 136.289523 192.438857 192.438857 0 0 1-136.289523 56.636953h-198.070858l-0.048761-0.024381z" />
        </svg>
    );
}

function CropIcon({ className = 'w-4 h-4' }: { className?: string }) {
    return (
        <svg
            viewBox="0 0 1024 1024"
            xmlns="http://www.w3.org/2000/svg"
            className={className}
            fill="currentColor"
            aria-hidden="true"
        >
            <path d="M832.9 672.8h129v95h-129zM63.5 256h129v95h-129zM351 351V98.2h-95v669.6h351.7v-95H351z" />
            <path d="M416 351h256.8v321.8h-0.1v255.4h95.1V256H416z" />
        </svg>
    );
}

export function ContextToolbar({
    projectId,
    imageRuns,
    element,
    canvasElements,
    imagePanel,
    onUpdate,
    onDelete,
    onGenerateFromImage,
    onCreateImageJson,
    onOpenImageEditMode,
    onConnectFlow,
    onGeneratePanorama,
    onDuplicate,
    onRemoveBackground,
    onDecomposeImageLayers,
    onUpscale,
    onCrop,
    onReplaceImage,
    onSaveImageLayerProject,
    onCreateImageArtboard,
    onExportImageLayer,
    onSplitImageGrid,
    onFreeCrop,
    onCreateInpaintSelection,
    onStartObjectAnnotation,
}: ContextToolbarProps) {
    const [showEditPanel, setShowEditPanel] = useState(false);
    const [showUpscalePanel, setShowUpscalePanel] = useState(false);
    const [splitPanel, setSplitPanel] = useState<'custom' | 'quick' | null>(null);
    const [splitError, setSplitError] = useState('');
    const [isSplitting, setIsSplitting] = useState(false);
    const [imageMenu, setImageMenu] = useState<'tools' | 'tags' | null>(null);
    const [imageToolOrder, setImageToolOrder] = useState<string[]>([]);
    const [arrangingImageTools, setArrangingImageTools] = useState(false);
    const [orderSaveError, setOrderSaveError] = useState(false);
    const [cutoutMode, setCutoutMode] = useState(false);
    const [layerEditorImage, setLayerEditorImage] = useState<CanvasElement>();
    const [grading, setGrading] = useState<{ source: CanvasElement; mode: ColorGradeMode }>();
    const markerDirty = useRef(false);
    function closeMarkers() {
        if (markerDirty.current && !window.confirm('放弃本次未保存的标记？')) return;
        markerRef.current?.close();
    }
    const markerRef = useRef<HTMLDialogElement>(null);
    const [markerSource, setMarkerSource] = useState<CanvasElement>();
    const annotationRef = useRef<HTMLDialogElement>(null);
    const [eraseSource, setEraseSource] = useState<CanvasElement>();
    const panoramaRef = useRef<HTMLDialogElement>(null);
    const [panoramaSource, setPanoramaSource] = useState<CanvasElement>();
    const depthRef = useRef<HTMLDialogElement>(null);
    const [depthSource, setDepthSource] = useState<CanvasElement>();
    const moodRef = useRef<HTMLDialogElement>(null);
    const [moodSource, setMoodSource] = useState<CanvasElement>();
    const portraitRef = useRef<HTMLDialogElement>(null);
    const [portrait, setPortrait] = useState<{ source: CanvasElement; tool: 'texture' | 'retouch' }>();
    const portraitTitle = portrait?.tool === 'texture' ? '人像质感调节' : '人像精修';
    const PortraitEditor = portrait?.tool === 'texture' ? PortraitTextureEditor : PortraitRetouchEditor;
    const textEditRef = useRef<HTMLDialogElement>(null);
    const [textEditSource, setTextEditSource] = useState<CanvasElement>();
    const moveRef = useRef<HTMLDialogElement>(null);
    const [moveSource, setMoveSource] = useState<CanvasElement>();
    const expansionRef = useRef<HTMLDialogElement>(null);
    const [expansionSource, setExpansionSource] = useState<CanvasElement>();
    const eraseRef = useRef<HTMLDialogElement>(null);
    const annotationDirty = useRef(false);
    function closeAnnotations() {
        if (annotationDirty.current && !window.confirm('放弃本次未保存的标注？')) return;
        annotationRef.current?.close();
    }
    const [annotationSource, setAnnotationSource] = useState<CanvasElement>();
    function saveImageNotes(source: CanvasElement, notes: Pick<CanvasElement, 'imageMarkers' | 'imageAnnotations'>) {
        const current = canvasElements.find((node) => node.id === source.id);
        if (!current || displayedImageVersionId(current) !== displayedImageVersionId(source) || current.content !== source.content) return false;
        onUpdate(source.id, notes);
        return true;
    }
    const gradeRef = useRef<HTMLDialogElement>(null);
    const layerEditorRef = useRef<HTMLDialogElement>(null);
    const layerEditorDirty = useRef(false);
    const imagePreviewRef = useRef<HTMLDialogElement>(null);
    const imageToolbarRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const protectUnsavedEditor = (event: BeforeUnloadEvent) => {
            const dirty = (layerEditorRef.current?.open && layerEditorDirty.current)
                || (markerRef.current?.open && markerDirty.current)
                || (annotationRef.current?.open && annotationDirty.current);
            if (!dirty) return;
            event.preventDefault();
            event.returnValue = '';
        };
        window.addEventListener('beforeunload', protectUnsavedEditor);
        return () => window.removeEventListener('beforeunload', protectUnsavedEditor);
    }, []);
    const replaceInput = useRef<HTMLInputElement>(null);
    const replaceRequest = useRef<AbortController | null>(null);
    const [replacingImage, setReplacingImage] = useState(false);
    const [replaceError, setReplaceError] = useState('');
    useEffect(() => () => { replaceRequest.current?.abort(); }, []);
    useEffect(() => {
        if (!imageMenu) return;
        const closeOutside = (event: PointerEvent) => {
            if (event.target instanceof Node && !imageToolbarRef.current?.contains(event.target)) setImageMenu(null);
        };
        const closeOnEscape = (event: KeyboardEvent) => {
            if (event.key === "Escape") setImageMenu(null);
        };
        document.addEventListener("pointerdown", closeOutside);
        document.addEventListener("keydown", closeOnEscape);
        return () => {
            document.removeEventListener("pointerdown", closeOutside);
            document.removeEventListener("keydown", closeOnEscape);
        };
    }, [imageMenu]);
    const [showCropPanel, setShowCropPanel] = useState(false);
    const [cropTarget, setCropTarget] = useState<'image' | 'inpaint' | 'free'>('image');
    const [selectionShape, setSelectionShape] = useState<ImageSelectionShape>('rectangle');
    const [selectionPoints, setSelectionPoints] = useState<ImageSelectionPoint[]>([]);
    const [editingCropOutline, setEditingCropOutline] = useState<number | null>(null);
    const [freeCropOutlines, setFreeCropOutlines] = useState<ImageSelectionPoint[][]>([]);
    const drawingPolygon = cropTarget === 'free' || (cropTarget === 'inpaint' && selectionShape === 'polygon');
    const [selectedUpscale, setSelectedUpscale] = useState<2 | 4>(2);
    const [editPrompt, setEditPrompt] = useState('');
    const [isGenerating, setIsGenerating] = useState(false);
    const [isRemovingBg, setIsRemovingBg] = useState(false);
    const [isUpscaling, setIsUpscaling] = useState(false);
    const [isCropping, setIsCropping] = useState(false);
    const [hoveredAction, setHoveredAction] = useState<null | 'remove-bg' | 'annotate' | 'upscale'>(null);
    const [cropX, setCropX] = useState(0);
    const [cropY, setCropY] = useState(0);
    const [cropRatio, setCropRatio] = useState('');
    const [cropWidth, setCropWidth] = useState(Math.round(element.width || 300));
    const [cropHeight, setCropHeight] = useState(Math.round(element.height || 300));
    const [cropInteraction, setCropInteraction] = useState<null | 'move' | 'nw' | 'ne' | 'sw' | 'se'>(null);
    const cropPreviewRef = useRef<HTMLDivElement | null>(null);
    const cropDragStartRef = useRef<{
        clientX: number;
        clientY: number;
        cropX: number;
        cropY: number;
        cropWidth: number;
        cropHeight: number;
    } | null>(null);

    const actionableImage = useMemo(() => {
        if (element.type === 'image') return element;
        if (element.type !== 'image-generator' || !element.referenceImageId) return null;
        const reference = resolveImageReference(canvasElements,element.referenceImageId,element.referenceImageVersionId);
        return reference?.type === 'image' ? reference : null;
    }, [canvasElements, element]);
    const hasActionableImage = Boolean(actionableImage?.content);
    const imageToolStatus = actionableImage?.imageToolRequestId ? imageRuns?.runStates[actionableImage.imageToolRequestId] : undefined;
    const imageToolPending = Boolean(actionableImage?.imageToolRequestId && imageToolStatus !== 'failed' && imageToolStatus !== 'succeeded');
    const imageToolBusy = imageToolPending || Boolean(actionableImage && imageRuns?.busyNodeIds.includes(actionableImage.id));
    const removingBackgroundBusy = isRemovingBg || imageToolBusy;

    const safeWidth = useMemo(
        () => Math.max(1, Math.round(actionableImage?.originalWidth || element.originalWidth || element.width || 300)),
        [actionableImage?.originalWidth, element.originalWidth, element.width]
    );
    const safeHeight = useMemo(
        () => Math.max(1, Math.round(actionableImage?.originalHeight || element.originalHeight || element.height || 300)),
        [actionableImage?.originalHeight, element.originalHeight, element.height]
    );
    const cropScale = useMemo(() => {
        const maxPreviewWidth = 240;
        const maxPreviewHeight = 180;
        return Math.min(maxPreviewWidth / safeWidth, maxPreviewHeight / safeHeight, 1);
    }, [safeWidth, safeHeight]);
    const previewWidth = Math.max(1, Math.round(safeWidth * cropScale));
    const previewHeight = Math.max(1, Math.round(safeHeight * cropScale));

    if (!element) return null;

    const handleCopyContent = async () => {
        try {
            const rawClipboardValue = element.finalPrompt || element.prompt || element.initialPrompt || actionableImage?.prompt || actionableImage?.content || element.content || '';
            const clipboardText = typeof rawClipboardValue === 'string' ? rawClipboardValue : JSON.stringify(rawClipboardValue);
            if (!clipboardText) return;
            await navigator.clipboard.writeText(clipboardText);
        } catch {
            // ignore clipboard failures
        }
    };

    const handleDownload = () => {
        const targetElement = actionableImage ?? element;
        const src = targetElement.content;
        if (!src) return;
        const download = (href: string, contentType?: string) => {
            const extension = DOWNLOAD_EXTENSIONS[contentType?.toLowerCase() || ''];
            const link = document.createElement('a');
            link.href = href;
            link.download = `lovart-${targetElement.id.slice(0, 8)}${extension ? '.' + extension : ''}`;
            link.click();
        };
        if (src.startsWith('data:')) {
            download(src, /^data:([^;,]+)/.exec(src)?.[1]);
        } else {
            fetch(src)
                .then((res) => {
                    if (!res.ok) throw new Error('素材读取失败');
                    return res.blob();
                })
                .then((blob) => {
                    const blobUrl = URL.createObjectURL(blob);
                    download(blobUrl, blob.type);
                    setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
                })
                .catch(() => {
                    window.open(src, '_blank', 'noopener,noreferrer');
                });
        }
    };

    const handleEditConfirm = async () => {
        if (!editPrompt.trim() || !onGenerateFromImage) return;
        const sourceElement = actionableImage ?? element;
        setIsGenerating(true);
        onGenerateFromImage({
            ...sourceElement,
            type: 'image-generator',
            referenceImageId: sourceElement.id,
            content: editPrompt.trim(),
        });
        setShowEditPanel(false);
        setEditPrompt('');
        setIsGenerating(false);
    };

    const handleRemoveBackgroundClick = async () => {
        if (!onRemoveBackground || !actionableImage?.content) return;

        try {
            setIsRemovingBg(true);
            await onRemoveBackground(actionableImage);
        } catch (error) {
            alert(error instanceof Error ? error.message : '去背景失败');
        } finally {
            setIsRemovingBg(false);
        }
    };

    const handleUpscaleConfirm = async (scale?: 2 | 4) => {
        if (!onUpscale || !actionableImage?.content) return;

        try {
            const targetScale = scale ?? selectedUpscale;
            setIsUpscaling(true);
            await onUpscale(actionableImage, targetScale);
            setShowUpscalePanel(false);
        } catch (error) {
            alert(error instanceof Error ? error.message : '超分失败');
        } finally {
            setIsUpscaling(false);
        }
    };

    const handleCropConfirm = async () => {
        if (!actionableImage?.content) return;
        if (cropTarget === 'inpaint') {
            if (!onCreateInpaintSelection || (drawingPolygon && selectionPoints.length < 3)) return;
            try {
                const mask = createImageSelectionMask(safeWidth, safeHeight, {
                    shape: selectionShape,
                    bounds: { x: cropX, y: cropY, width: cropWidth, height: cropHeight },
                    points: selectionPoints,
                });
                onCreateInpaintSelection(actionableImage, mask);
                setShowCropPanel(false);
            } catch (error) {
                alert(error instanceof Error ? error.message : '无法创建选区');
            }
            return;
        }

        if (cropTarget === 'free') {
            if (!onFreeCrop || isCropping || (selectionPoints.length > 0 && selectionPoints.length < 3)) return;
            if (editingCropOutline !== null && selectionPoints.length < 3) return;
            const outlines = editingCropOutline !== null
                ? freeCropOutlines.map((outline, index) => index === editingCropOutline ? selectionPoints : outline)
                : selectionPoints.length ? [...freeCropOutlines, selectionPoints] : freeCropOutlines;
            if (!outlines.length) return;
            setIsCropping(true);
            try {
                await onFreeCrop(actionableImage, outlines);
                setShowCropPanel(false);
            } catch (error) {
                alert(error instanceof Error ? error.message : '自由裁切失败');
            } finally {
                setIsCropping(false);
            }
            return;
        }

        if (!onCrop) return;
        try {
            setIsCropping(true);
            await onCrop(actionableImage, {
                x: cropX,
                y: cropY,
                width: cropWidth,
                height: cropHeight,
            });
            setShowCropPanel(false);
        } catch (error) {
            alert(error instanceof Error ? error.message : '裁切失败');
        } finally {
            setIsCropping(false);
        }
    };

    const updateCropFromPointer = (clientX: number, clientY: number) => {
        const preview = cropPreviewRef.current;
        if (!preview) return;

        const rect = preview.getBoundingClientRect();
        const px = Math.min(Math.max(clientX - rect.left, 0), rect.width);
        const py = Math.min(Math.max(clientY - rect.top, 0), rect.height);

        const nextX = Math.round((px / rect.width) * safeWidth);
        const nextY = Math.round((py / rect.height) * safeHeight);

        const remainingWidth = Math.max(1, safeWidth - nextX);
        const remainingHeight = Math.max(1, safeHeight - nextY);

        setCropX(nextX);
        setCropY(nextY);
        setCropWidth((prev) => Math.min(Math.max(1, prev), remainingWidth));
        setCropHeight((prev) => Math.min(Math.max(1, prev), remainingHeight));
    };

    const beginCropInteraction = (
        mode: 'move' | 'nw' | 'ne' | 'sw' | 'se',
        clientX: number,
        clientY: number
    ) => {
        cropDragStartRef.current = {
            clientX,
            clientY,
            cropX,
            cropY,
            cropWidth,
            cropHeight,
        };
        setCropInteraction(mode);
    };

    function resizeLockedCrop(desiredWidth: number, desiredHeight: number, maxWidth: number, maxHeight: number) {
        const [unitWidth, unitHeight] = cropRatio.split(':').map(Number);
        const maxUnits = Math.floor(Math.min(maxWidth / unitWidth, maxHeight / unitHeight));
        if (!Number.isFinite(maxUnits) || maxUnits < 1) return;
        const scale = Math.max(1, Math.min(maxUnits, Math.round((desiredWidth * unitWidth + desiredHeight * unitHeight) / (unitWidth ** 2 + unitHeight ** 2))));
        return { width: scale * unitWidth, height: scale * unitHeight };
    }

    function changeCropDimension(value: number, axis: 'width' | 'height') {
        const maxWidth = safeWidth - cropX;
        const maxHeight = safeHeight - cropY;
        if (cropTarget === 'image' && cropRatio) {
            const [unitWidth, unitHeight] = cropRatio.split(':').map(Number);
            const scale = value / (axis === 'width' ? unitWidth : unitHeight);
            const fitted = resizeLockedCrop(scale * unitWidth, scale * unitHeight, maxWidth, maxHeight);
            if (fitted) { setCropWidth(fitted.width); setCropHeight(fitted.height); }
        } else if (axis === 'width') setCropWidth(Math.min(maxWidth, value));
        else setCropHeight(Math.min(maxHeight, value));
    }

    const updateCropInteraction = (clientX: number, clientY: number) => {
        const start = cropDragStartRef.current;
        if (!start || !cropInteraction || !cropPreviewRef.current) return;

        const rect = cropPreviewRef.current.getBoundingClientRect();
        const deltaX = Math.round(((clientX - start.clientX) / rect.width) * safeWidth);
        const deltaY = Math.round(((clientY - start.clientY) / rect.height) * safeHeight);

        if (cropInteraction === 'move') {
            const nextX = Math.min(Math.max(0, start.cropX + deltaX), Math.max(0, safeWidth - start.cropWidth));
            const nextY = Math.min(Math.max(0, start.cropY + deltaY), Math.max(0, safeHeight - start.cropHeight));
            setCropX(nextX);
            setCropY(nextY);
            return;
        }

        if (cropTarget === 'image' && cropRatio) {
            const fromLeft = cropInteraction === 'nw' || cropInteraction === 'sw';
            const fromTop = cropInteraction === 'nw' || cropInteraction === 'ne';
            const anchorX = fromLeft ? start.cropX + start.cropWidth : start.cropX;
            const anchorY = fromTop ? start.cropY + start.cropHeight : start.cropY;
            const fitted = resizeLockedCrop(
                start.cropWidth + (fromLeft ? -deltaX : deltaX), start.cropHeight + (fromTop ? -deltaY : deltaY),
                fromLeft ? anchorX : safeWidth - anchorX, fromTop ? anchorY : safeHeight - anchorY,
            );
            if (fitted) {
                setCropX(fromLeft ? anchorX - fitted.width : anchorX);
                setCropY(fromTop ? anchorY - fitted.height : anchorY);
                setCropWidth(fitted.width);
                setCropHeight(fitted.height);
            }
            return;
        }

        let nextX = start.cropX;
        let nextY = start.cropY;
        let nextWidth = start.cropWidth;
        let nextHeight = start.cropHeight;

        if (cropInteraction === 'nw' || cropInteraction === 'sw') {
            nextX = Math.min(Math.max(0, start.cropX + deltaX), start.cropX + start.cropWidth - 1);
            nextWidth = start.cropWidth + (start.cropX - nextX);
        }

        if (cropInteraction === 'ne' || cropInteraction === 'se') {
            nextWidth = Math.min(Math.max(1, start.cropWidth + deltaX), safeWidth - start.cropX);
        }

        if (cropInteraction === 'nw' || cropInteraction === 'ne') {
            nextY = Math.min(Math.max(0, start.cropY + deltaY), start.cropY + start.cropHeight - 1);
            nextHeight = start.cropHeight + (start.cropY - nextY);
        }

        if (cropInteraction === 'sw' || cropInteraction === 'se') {
            nextHeight = Math.min(Math.max(1, start.cropHeight + deltaY), safeHeight - start.cropY);
        }

        setCropX(nextX);
        setCropY(nextY);
        setCropWidth(Math.max(1, nextWidth));
        setCropHeight(Math.max(1, nextHeight));
    };

    if (element.type === 'image' || element.type === 'video' || element.type === 'image-generator') {
        const isImageGenerator = element.type === 'image-generator';
        const canUseImageActions = hasActionableImage;
        const actionClass = "grid h-9 min-w-9 place-items-center rounded-lg px-2 text-gray-700 hover:bg-gray-100 disabled:opacity-40 dark:text-slate-200 dark:hover:bg-white/10";
        const menuClass = "block w-full rounded-md px-3 py-2 text-left text-sm hover:bg-gray-100 focus-visible:bg-gray-100 dark:hover:bg-white/10";
        const panelPosition = `absolute left-1/2 z-50 -translate-x-1/2 max-w-[calc(100vw-1rem)] overflow-auto ${imagePanel?.opensAbove ? 'bottom-full mb-2' : 'top-full mt-2'}`;
        const panelStyle = imagePanel ? { maxHeight: imagePanel.maxHeight, maxWidth: imagePanel.maxWidth } : undefined;
        const openImageTool = (open: () => void) => {
            setImageMenu(null);
            setReplaceError('');
            setSplitPanel(null);
            setShowCropPanel(false);
            setShowUpscalePanel(false);
            setShowEditPanel(false);
            open();
        };
        const openLayerEditor = (image = actionableImage, tool: 'layers' | 'cutout' = 'layers') => image?.content && openImageTool(() => {
            layerEditorDirty.current = false;
            layerEditorRef.current?.showModal();
            setCutoutMode(tool === 'cutout');
            setLayerEditorImage(image);
        });
        const openImageArtboard = () => {
            if (!actionableImage?.content) return;
            if (actionableImage.generationMetadata?.imageActionKind === 'artboard') {
                openLayerEditor(actionableImage);
                return;
            }
            const existing = canvasElements.find((node) => node.type === 'image' && node.content
                && node.generationMetadata?.imageActionKind === 'artboard'
                && node.generationMetadata.sourceElementId === actionableImage.id
                && node.generationMetadata.sourceImageVersionId === displayedImageVersionId(actionableImage));
            const board = existing ?? onCreateImageArtboard?.(actionableImage);
            if (board) openLayerEditor(board);
        };
        const closeLayerEditor = () => {
            if (layerEditorDirty.current && !window.confirm("放弃本次未保存的图层修改？")) return;
            layerEditorRef.current?.close();
        };
        const toggleImageMenu = (menu: "tools" | "tags") => openImageTool(() => {
            setArrangingImageTools(false);
            setOrderSaveError(false);
            if (menu === 'tools') setImageToolOrder(readImageToolOrder());
            setImageMenu(imageMenu === menu ? null : menu);
        });
        const editImage = (mode: "angle" | "relight" | "enhance" | "restyle", prompt?: string) => {
            if (actionableImage) openImageTool(() => onOpenImageEditMode?.(actionableImage, mode, prompt ?? actionableImage.prompt));
        };
        const openCrop = (target: typeof cropTarget) => openImageTool(() => {
            setCropTarget(target);
            setSelectionShape("rectangle");
            setSelectionPoints([]);
            setFreeCropOutlines([]);
            setEditingCropOutline(null);
            setCropX(0);
            setCropY(0);
            setCropRatio('');
            setCropWidth(safeWidth);
            setCropHeight(safeHeight);
            setShowCropPanel(true);
        });
        const togglePin = (color: string) => {
            const pins = new Set(element.colorPins ?? []);
            const labels = { ...element.colorPinLabels };
            if (pins.has(color)) { pins.delete(color); delete labels[color]; }
            else {
                pins.add(color);
                const existing = canvasElements.find((node) => node.colorPins?.includes(color) && node.colorPinLabels?.[color]);
                if (existing?.colorPinLabels?.[color]) labels[color] = existing.colorPinLabels[color];
            }
            onUpdate(element.id, { colorPins: [...pins], colorPinLabels: labels });
        };

        async function replaceImage(file: File) {
            if (!onReplaceImage || replaceRequest.current) return;
            const request = new AbortController();
            replaceRequest.current = request;
            setReplacingImage(true);
            setReplaceError('');
            try {
                await onReplaceImage(element, file, request.signal);
            } catch (error) {
                if (!request.signal.aborted) setReplaceError(error instanceof Error ? error.message : '无法替换图片');
            } finally {
                replaceRequest.current = null;
                if (!request.signal.aborted) setReplacingImage(false);
            }
        }

        function openSplit(panel: 'custom' | 'quick') {
            openImageTool(() => { setSplitError(''); setSplitPanel(panel); });
        }
        async function submitSplit(rows: number, columns: number, options?: ImageGridOptions) {
            if (!actionableImage || !onSplitImageGrid || isSplitting) return;
            setIsSplitting(true);
            setSplitError('');
            try {
                await onSplitImageGrid(actionableImage, rows, columns, options);
                setSplitPanel(null);
            } catch (error) {
                setSplitError(error instanceof Error ? error.message : '图片切分失败');
            } finally {
                setIsSplitting(false);
            }
        }
        const openGrade = (mode: ColorGradeMode) => actionableImage?.content && openImageTool(() => {
            setGrading({ source: actionableImage, mode });
            gradeRef.current?.showModal();
        });
        const openPortrait = (tool: 'texture' | 'retouch') => actionableImage?.content && openImageTool(() => {
            setPortrait({ source: actionableImage, tool });
            portraitRef.current?.showModal();
        });
        const imageTools = [
            { id: 'artboard', label: actionableImage?.generationMetadata?.imageActionKind === 'artboard' ? '打开画板节点' : '创建画板节点',
                available: onCreateImageArtboard && onSaveImageLayerProject && onExportImageLayer && element.type === 'image',
                run: openImageArtboard },
            { id: 'markers', label: '标记模式', available: element.type === 'image', run: () => actionableImage && openImageTool(() => {
                setMarkerSource(actionableImage);
                markerRef.current?.showModal();
            }) },
            { id: 'highlight', label: '高亮显示', available: true, pressed: Boolean(element.imageHighlighted),
                run: () => openImageTool(() => onUpdate(element.id, { imageHighlighted: !element.imageHighlighted })) },
            { id: 'depth', label: '深度提取', available: onExportImageLayer && element.type === 'image', run: () => actionableImage && openImageTool(() => {
                setDepthSource(actionableImage);
                depthRef.current?.showModal();
            }) },
            { id: 'aspect-crop', label: '画幅裁切', available: onCrop, busy: isCropping, run: () => openCrop("image") },
            { id: 'erase', label: '橡皮擦', available: onCreateInpaintSelection && element.type === 'image', run: () => actionableImage && openImageTool(() => {
                setEraseSource(actionableImage);
                eraseRef.current?.showModal();
            }) },
            { id: 'annotation', label: '标注工具', available: onExportImageLayer && element.type === 'image', run: () => actionableImage && openImageTool(() => {
                setAnnotationSource(actionableImage);
                annotationRef.current?.showModal();
            }) },
            { id: 'relight', label: '重打光', available: onOpenImageEditMode, run: () => editImage('relight') },
            { id: 'portrait-texture', label: '人像质感调节', available: onOpenImageEditMode, run: () => openPortrait('texture') },
            { id: 'portrait-retouch', label: '人像精修', available: onOpenImageEditMode, run: () => openPortrait('retouch') },
            { id: 'emotion', label: '情绪调节', available: onOpenImageEditMode, run: () => actionableImage && openImageTool(() => {
                setMoodSource(actionableImage);
                moodRef.current?.showModal();
            }) },
            { id: 'color-grade', label: '调色编辑', available: onExportImageLayer, run: () => openGrade('color-grade') },
            { id: 'lut-grade', label: 'LUT 调色', available: onExportImageLayer, run: () => openGrade('lut-grade') },
            { id: 'panorama', label: '360 全景', available: onExportImageLayer && element.type === 'image', run: () => actionableImage && openImageTool(() => {
                setPanoramaSource(actionableImage);
                panoramaRef.current?.showModal();
            }) },
            { id: 'grid-split', label: '宫格切分', available: onSplitImageGrid, busy: isSplitting, run: () => openSplit('custom') },
            { id: 'free-crop', label: '自由裁切', available: onFreeCrop, busy: isCropping, run: () => openCrop('free') },
            { id: 'layers', label: '图层分解', available: onSaveImageLayerProject && onExportImageLayer, run: () => openLayerEditor() },
            { id: 'outpaint', label: '智能扩图', available: onCreateInpaintSelection && element.type === 'image', run: () => actionableImage && openImageTool(() => {
                setExpansionSource(actionableImage);
                expansionRef.current?.showModal();
            }) },
            { id: 'smart-cutout', label: '智能抠图', available: onSaveImageLayerProject && onExportImageLayer, run: () => openLayerEditor(actionableImage, 'cutout') },
            { id: 'text-edit', label: '文字编辑', available: onCreateInpaintSelection && element.type === 'image', run: () => actionableImage && openImageTool(() => {
                setTextEditSource(actionableImage);
                textEditRef.current?.showModal();
            }) },
            { id: 'move-object', label: '移动对象', available: onCreateInpaintSelection && element.type === 'image', run: () => actionableImage && openImageTool(() => {
                setMoveSource(actionableImage);
                moveRef.current?.showModal();
            }) },
            { id: 'json', label: '转成 JSON', available: onCreateImageJson, run: () => actionableImage && openImageTool(() => onCreateImageJson?.(actionableImage)) },
            { id: 'quick-split', label: '快速切分', available: onSplitImageGrid, busy: isSplitting, run: () => openSplit('quick') },
            { id: 'remove-bg', label: '去除背景', available: onRemoveBackground, busy: removingBackgroundBusy,
                displayLabel: removingBackgroundBusy ? '去背景处理中或待核对…' : '去除背景 · ' + CREDIT_COSTS.removeBackground + ' 积分', run: () => void handleRemoveBackgroundClick() },
        ];
        const toolsById = new Map(imageTools.map((tool) => [tool.id, tool]));
        const orderedImageTools = [...new Set([...imageToolOrder, ...toolsById.keys()])]
            .flatMap((id) => { const tool = toolsById.get(id); return tool && canUseImageActions ? [tool] : []; });
        const visibleToolIds = orderedImageTools.filter((tool) => tool.available).map((tool) => tool.id);
        function storeImageToolOrder(order: string[]) {
            setImageToolOrder(order);
            try {
                window.localStorage.setItem(IMAGE_TOOL_ORDER_KEY, JSON.stringify(order));
                setOrderSaveError(false);
            } catch {
                setOrderSaveError(true);
            }
        }
        function canMoveImageTool(id: string, direction: '顶部' | '上移' | '下移') {
            const index = visibleToolIds.indexOf(id);
            return index >= 0 && (direction === '下移' ? index < visibleToolIds.length - 1 : index > 0);
        }
        function moveImageTool(id: string, direction: '顶部' | '上移' | '下移') {
            if (!canMoveImageTool(id, direction)) return;
            const order = [...visibleToolIds];
            const index = order.indexOf(id);
            order.splice(index, 1);
            order.splice(direction === '顶部' ? 0 : index + (direction === '上移' ? -1 : 1), 0, id);
            let position = 0;
            storeImageToolOrder(orderedImageTools.map((tool) => tool.available ? order[position++] : tool.id));
        }
        return (
            <div ref={imageToolbarRef} className="relative" onMouseDown={(e) => e.stopPropagation()} onWheel={element.type === 'image' ? (event) => event.stopPropagation() : undefined}>
                <div className={`flex items-center gap-1 rounded-2xl border border-gray-200 bg-white/95 p-1.5 shadow-[0_14px_40px_rgba(15,23,42,0.12)] backdrop-blur-xl dark:border-white/10 dark:bg-black/76 dark:shadow-[0_20px_60px_rgba(0,0,0,0.4)] ${element.type === 'image' ? 'w-max max-w-full flex-wrap' : ''}`}>
                    {element.type === 'image' && actionableImage ? (
                        <>
                            {onOpenImageEditMode && <button type="button" className={actionClass} title="角度调整" aria-label="角度调整" disabled={!canUseImageActions} onClick={() => editImage('angle')}><Box size={17} /></button>}
                            {onCreateInpaintSelection && <button type="button" className={actionClass} title="框选裁剪区域" aria-label="框选裁剪区域" disabled={!canUseImageActions} onClick={() => openCrop('inpaint')}><Scissors size={17} /></button>}
                            {onGenerateFromImage && <button type="button" className={actionClass} title="智能改图" aria-label="智能改图" disabled={!canUseImageActions} onClick={() => openImageTool(() => { setEditPrompt(''); setShowEditPanel(!showEditPanel); })}><Wand2 size={17} /></button>}
                            {onSaveImageLayerProject && onExportImageLayer && <button type="button" className={actionClass} aria-label="图层编辑" title="图层编辑" disabled={!canUseImageActions} onClick={() => openLayerEditor()}>Ps</button>}
                            <button type="button" className={actionClass} title="更多图片工具" aria-label="更多图片工具" aria-expanded={imageMenu === 'tools'} onClick={() => toggleImageMenu('tools')}><MoreHorizontal size={18} /></button>
                            {onUpscale && <button type="button" className={actionClass} title={`高清放大 · ${getUpscaleCreditCost(selectedUpscale)} 积分起`} aria-label="高清放大" disabled={!canUseImageActions || isUpscaling || imageToolBusy} onClick={() => openImageTool(() => setShowUpscalePanel(!showUpscalePanel))}>HD</button>}
                            <button type="button" className={actionClass} title="添加标签" aria-label="添加标签" aria-expanded={imageMenu === 'tags'} onClick={() => toggleImageMenu('tags')}><Tag size={17} /></button>
                            {onReplaceImage && isImportedImage(element) && <>
                                <button type="button" className={actionClass} title="替换图片" aria-label="替换图片" disabled={replacingImage} onClick={() => openImageTool(() => replaceInput.current?.click())}>
                                    {replacingImage ? <Loader2 size={17} className="animate-spin" /> : <Replace size={17} />}
                                </button>
                                <input ref={replaceInput} type="file" accept="image/*" hidden onChange={(event) => {
                                    const file = event.currentTarget.files?.[0];
                                    event.currentTarget.value = '';
                                    if (file) void replaceImage(file);
                                }} />
                            </>}
                            <button type="button" className={actionClass} title="下载" aria-label="下载" disabled={!canUseImageActions} onClick={() => openImageTool(handleDownload)}><Download size={17} /></button>
                            <button type="button" className={actionClass} title="全屏" aria-label="全屏" disabled={!canUseImageActions} onClick={() => openImageTool(() => imagePreviewRef.current?.showModal())}><Maximize size={17} /></button>
                            {replaceError && <p role="alert" className={`${panelPosition} w-64 rounded-lg bg-slate-950 px-3 py-2 text-xs text-white shadow-lg`} style={panelStyle}>{replaceError}</p>}
                            {imageMenu && (
                                <div className={`${panelPosition} max-h-[min(55vh,24rem)] w-56 rounded-xl border border-gray-200 bg-white p-1.5 shadow-xl dark:border-white/10 dark:bg-slate-900 dark:text-slate-100`} style={imagePanel ? { ...panelStyle, maxHeight: `min(55vh, 24rem, ${imagePanel.maxHeight}px)` } : undefined} onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); setImageMenu(null); } }}>
                                    {imageMenu === 'tags' ? (
                                        <div className="flex flex-wrap gap-2 p-2">
                                            {CANVAS_PIN_COLORS.map((color) => <button key={color.id} type="button" title={color.name} aria-label={color.name} aria-pressed={element.colorPins?.includes(color.id) ?? false} onClick={() => togglePin(color.id)} style={{ backgroundColor: color.hex }} className="h-6 w-6 rounded-full ring-offset-2 aria-pressed:ring-2 aria-pressed:ring-sky-500" />)}
                                        </div>
                                    ) : (
                                        <>
                                            {orderedImageTools.filter((tool) => tool.available).map((tool) => (
                                                <div key={tool.id}>
                                                    {arrangingImageTools ? (
                                                        <div className="flex flex-wrap items-center gap-1 px-2 py-1.5 text-xs">
                                                            <span className="mr-auto">{tool.label}</span>
                                                            {(['顶部', '上移', '下移'] as const).map((direction) => (
                                                                <button
                                                                    key={direction}
                                                                    type="button"
                                                                    className="rounded px-1.5 py-1 hover:bg-gray-100 disabled:opacity-40 dark:hover:bg-white/10"
                                                                    aria-label={tool.label + ' ' + direction}
                                                                    disabled={canMoveImageTool(tool.id, direction) === false}
                                                                    onClick={() => moveImageTool(tool.id, direction)}
                                                                >{direction}</button>
                                                            ))}
                                                        </div>
                                                    ) : (
                                                        <button type="button" className={menuClass + ' aria-pressed:text-amber-600 dark:aria-pressed:text-amber-400'} disabled={tool.busy} aria-pressed={tool.pressed} onClick={tool.run}>{tool.displayLabel ?? tool.label}</button>
                                                    )}
                                                </div>
                                            ))}
                                            <button type="button" className={menuClass} aria-expanded={arrangingImageTools} onClick={() => setArrangingImageTools(!arrangingImageTools)}>
                                                {arrangingImageTools ? '完成排列' : '排列顺序'}
                                            </button>
                                            {arrangingImageTools && <button type="button" className={menuClass} onClick={() => storeImageToolOrder([])}>恢复默认顺序</button>}
                                            {orderSaveError && <p role="status" className="px-3 text-xs text-red-600">浏览器无法保存顺序，本次仍可调整。</p>}
                                            <div className="my-1 border-t border-gray-200 dark:border-white/10" />
                                            {onStartObjectAnnotation && <button type="button" className={menuClass} onClick={() => openImageTool(() => onStartObjectAnnotation(actionableImage))}>局部编辑</button>}
                                            {onConnectFlow && <button type="button" className={menuClass} onClick={() => openImageTool(() => onConnectFlow(element))}>作为视频参考</button>}
                                            {onDuplicate && <button type="button" className={menuClass} onClick={() => openImageTool(() => onDuplicate(element))}>复制节点</button>}
                                            <button type="button" className={menuClass} onClick={() => openImageTool(() => { void handleCopyContent(); })}>复制内容</button>
                                            <button type="button" className={menuClass} onClick={() => openImageTool(() => onDelete(element.id))}>删除</button>
                                        </>
                                    )}
                                </div>
                            )}
                            <dialog ref={layerEditorRef} aria-label={cutoutMode ? '智能抠图' : '图层编辑'} onClose={() => { setLayerEditorImage(undefined); layerEditorDirty.current = false; }} onCancel={(event) => { event.preventDefault(); closeLayerEditor(); }} onKeyDown={(event) => event.stopPropagation()} className="m-auto max-h-[92vh] w-[min(70rem,95vw)] overflow-auto rounded-xl bg-slate-950 p-4 text-white backdrop:bg-black/80">
                                <header className="sticky top-0 z-10 -mx-4 -mt-4 mb-4 flex items-center justify-between bg-slate-950 px-4 py-4">
                                    <h2 className="font-semibold">{cutoutMode ? '智能抠图' : layerEditorImage?.generationMetadata?.imageActionKind === 'artboard' ? '画板编辑' : '图层编辑'}</h2>
                                    {layerEditorImage?.generationMetadata?.imageActionKind === 'artboard' && <button type="button" className="ml-auto mr-4 text-sm text-sky-300" onClick={() => {
                                        if (layerEditorDirty.current && !window.confirm('切换到文字与标注？未保存的图层修改会丢失。')) return;
                                        const board = canvasElements.find((node) => node.id === layerEditorImage.id);
                                        if (!board) return;
                                        layerEditorRef.current?.close();
                                        setAnnotationSource(board);
                                        annotationRef.current?.showModal();
                                    }}>文字与标注</button>}
                                    <button type="button" aria-label="关闭图层编辑" onClick={closeLayerEditor}><X size={20} /></button>
                                </header>
                                {layerEditorImage?.content && onSaveImageLayerProject && onExportImageLayer && <ImageLayerEditor key={layerEditorImage.id + ':' + displayedImageVersionId(layerEditorImage)}
                                    src={layerEditorImage.content}
                                    project={layerEditorImage.imageLayerProject}
                                    cutoutMode={cutoutMode}
                                    onBackgroundFill={onCreateInpaintSelection ? (mask) => onCreateInpaintSelection(layerEditorImage, mask, true) : undefined}
                                    backgroundResult={canvasElements.findLast((node) => node.type === 'image' && node.content
                                        && node.generationMetadata?.imageActionKind === 'background-fill'
                                        && node.generationMetadata.sourceElementId === layerEditorImage.id
                                        && node.generationMetadata.sourceImageVersionId === displayedImageVersionId(layerEditorImage))}
                                    cutoutSource={{ projectId, nodeId: layerEditorImage.id, versionId: displayedImageVersionId(layerEditorImage) }}
                                    imageRuns={imageRuns}
                                    onDecomposeImageLayers={onDecomposeImageLayers ? options => onDecomposeImageLayers({ ...layerEditorImage,
                                      imageToolRequestId: canvasElements.find(node=>node.id===layerEditorImage.id)?.imageToolRequestId },options) : undefined}
                                    cutoutResult={canvasElements.findLast((node) => node.type === 'image' && node.content
                                        && node.generationMetadata?.imageActionKind === IMAGE_CUTOUT_ACTION
                                        && node.generationMetadata.sourceElementId === layerEditorImage.id
                                        && node.generationMetadata.sourceImageVersionId === displayedImageVersionId(layerEditorImage))}
                                    onDirtyChange={(dirty) => { layerEditorDirty.current = dirty; }}
                                    onSave={(project) => onSaveImageLayerProject(layerEditorImage, project)}
                                    onExport={(png, width, height, name) => { onExportImageLayer(layerEditorImage, png, width, height, name); layerEditorRef.current?.close(); }}
                                />}
                            </dialog>
                            <dialog ref={markerRef} aria-label="标记模式" onClose={() => { setMarkerSource(undefined); markerDirty.current = false; }} onCancel={(event) => { event.preventDefault(); closeMarkers(); }}
                                onKeyDown={(event) => event.stopPropagation()}
                                className="m-auto max-h-[92vh] w-[min(68rem,95vw)] overflow-auto rounded-xl bg-slate-950 p-4 text-white backdrop:bg-black/80">
                                <header className="mb-4 flex items-center justify-between">
                                    <h2 className="font-semibold">标记模式</h2>
                                    <button type="button" aria-label="关闭标记模式" onClick={closeMarkers}><X size={20} /></button>
                                </header>
                                {markerSource?.content && <ImageMarkerEditor key={markerSource.id + ':' + displayedImageVersionId(markerSource)} src={markerSource.content} initialMarkers={markerSource.imageMarkers} onDirtyChange={(dirty) => { markerDirty.current = dirty; }}
                                    onSave={(markers) => saveImageNotes(markerSource, { imageMarkers: markers })}
                                    onReference={onGenerateFromImage ? (prompt) => {
                                        markerRef.current?.close();
                                        onGenerateFromImage({ ...markerSource, type: 'image-generator', content: prompt });
                                    } : undefined} />}
                            </dialog>
                            <dialog ref={panoramaRef} aria-label="360 全景" onClose={() => setPanoramaSource(undefined)}
                                onKeyDown={(event) => event.stopPropagation()}
                                className="m-auto max-h-[92vh] w-[min(76rem,95vw)] overflow-auto rounded-xl bg-slate-950 p-4 text-white backdrop:bg-black/80">
                                <header className="mb-4 flex items-center justify-between">
                                    <h2 className="font-semibold">360 全景</h2>
                                    <button type="button" aria-label="关闭全景" onClick={() => panoramaRef.current?.close()}><X size={20} /></button>
                                </header>
                                {panoramaSource?.content && onExportImageLayer && <PanoramaCaptureEditor src={panoramaSource.content}
                                    onGeneratePanorama={onGeneratePanorama ? () => {
                                        panoramaRef.current?.close();
                                        onGeneratePanorama(panoramaSource);
                                    } : undefined}
                                    onExport={(png, width, height) => {
                                        onExportImageLayer(panoramaSource, png, width, height, '全景视角', 'panorama-capture');
                                        panoramaRef.current?.close();
                                    }} />}
                            </dialog>
                            <dialog ref={depthRef} aria-label="深度提取" onClose={() => setDepthSource(undefined)}
                                onKeyDown={(event) => event.stopPropagation()}
                                className="m-auto max-h-[92vh] w-[min(70rem,95vw)] overflow-auto rounded-xl bg-slate-950 p-4 text-white backdrop:bg-black/80">
                                <header className="mb-4 flex items-center justify-between">
                                    <h2 className="font-semibold">深度提取</h2>
                                    <button type="button" aria-label="关闭深度提取" onClick={() => depthRef.current?.close()}><X size={20} /></button>
                                </header>
                                {depthSource?.content && onExportImageLayer && <ImageDepthEditor key={depthSource.id + ':' + displayedImageVersionId(depthSource)} src={depthSource.content}
                                    onExport={(png, width, height) => {
                                        onExportImageLayer(depthSource, png, width, height, '相对深度图', 'depth');
                                        depthRef.current?.close();
                                    }} />}
                            </dialog>
                            <dialog ref={moodRef} aria-label="情绪调节" onClose={() => setMoodSource(undefined)}
                                onKeyDown={(event) => event.stopPropagation()}
                                className="m-auto max-h-[92vh] w-[min(64rem,95vw)] overflow-auto rounded-xl bg-slate-950 p-4 text-white backdrop:bg-black/80">
                                <header className="mb-4 flex items-center justify-between">
                                    <h2 className="font-semibold">情绪调节</h2>
                                    <button type="button" aria-label="关闭情绪调节" onClick={() => moodRef.current?.close()}><X size={20} /></button>
                                </header>
                                {moodSource?.content && onOpenImageEditMode && <ImageMoodEditor src={moodSource.content}
                                    onCreate={(prompt) => {
                                        const source = resolveImageReference(canvasElements, moodSource.id, displayedImageVersionId(moodSource));
                                        if (!source?.content) throw new Error('找不到用于情绪调节的图片版本。');
                                        moodRef.current?.close();
                                        onOpenImageEditMode(source, 'restyle', prompt);
                                    }} />}
                            </dialog>
                            <dialog ref={portraitRef} aria-label={portraitTitle} onClose={() => setPortrait(undefined)}
                                onKeyDown={(event) => event.stopPropagation()}
                                className="m-auto max-h-[92vh] w-[min(64rem,95vw)] overflow-auto rounded-xl bg-slate-950 p-4 text-white backdrop:bg-black/80">
                                <header className="mb-4 flex items-center justify-between">
                                    <h2 className="font-semibold">{portraitTitle}</h2>
                                    <button type="button" aria-label={'关闭' + portraitTitle} onClick={() => portraitRef.current?.close()}><X size={20} /></button>
                                </header>
                                {portrait?.source.content && onOpenImageEditMode && <PortraitEditor key={portrait.tool + ':' + portrait.source.id + ':' + displayedImageVersionId(portrait.source)} src={portrait.source.content}
                                    onCreate={(prompt) => {
                                        const source = resolveImageReference(canvasElements, portrait.source.id, displayedImageVersionId(portrait.source));
                                        if (!source?.content) throw new Error('找不到用于' + portraitTitle + '的图片版本。');
                                        portraitRef.current?.close();
                                        onOpenImageEditMode(source, 'enhance', prompt);
                                    }} />}
                            </dialog>
                            <dialog ref={textEditRef} aria-label="文字编辑" onClose={() => setTextEditSource(undefined)}
                                onKeyDown={(event) => event.stopPropagation()}
                                className="m-auto max-h-[92vh] w-[min(68rem,95vw)] overflow-auto rounded-xl bg-slate-950 p-4 text-white backdrop:bg-black/80">
                                <header className="mb-4 flex items-center justify-between">
                                    <h2 className="font-semibold">文字编辑</h2>
                                    <button type="button" aria-label="关闭文字编辑" onClick={() => textEditRef.current?.close()}><X size={20} /></button>
                                </header>
                                {textEditSource?.content && onCreateInpaintSelection && <ImageTextEditor src={textEditSource.content}
                                    onCreate={(mask, edit) => {
                                        const source = resolveImageReference(canvasElements, textEditSource.id, displayedImageVersionId(textEditSource));
                                        if (!source?.content) throw new Error('找不到待编辑的图片版本。');
                                        textEditRef.current?.close();
                                        onCreateInpaintSelection(source, mask, true, edit);
                                    }} />}
                            </dialog>
                            <dialog ref={moveRef} aria-label="移动对象" onClose={() => setMoveSource(undefined)}
                                onKeyDown={(event) => event.stopPropagation()}
                                className="m-auto max-h-[92vh] w-[min(68rem,95vw)] overflow-auto rounded-xl bg-slate-950 p-4 text-white backdrop:bg-black/80">
                                <header className="mb-4 flex items-center justify-between">
                                    <h2 className="font-semibold">移动对象</h2>
                                    <button type="button" aria-label="关闭移动对象" onClick={() => moveRef.current?.close()}><X size={20} /></button>
                                </header>
                                {moveSource?.content && onCreateInpaintSelection && <ImageMoveEditor src={moveSource.content}
                                    onCreate={(mask, move) => {
                                        const current = canvasElements.find((node) => node.id === moveSource.id);
                                        if (!current || current.content !== moveSource.content || displayedImageVersionId(current) !== displayedImageVersionId(moveSource)) {
                                            throw new Error('图片版本已变化，请重新打开移动对象。');
                                        }
                                        moveRef.current?.close();
                                        onCreateInpaintSelection(current, mask, true, move);
                                    }} />}
                            </dialog>
                            <dialog ref={expansionRef} aria-label="智能扩图" onClose={() => setExpansionSource(undefined)}
                                onKeyDown={(event) => event.stopPropagation()}
                                className="m-auto max-h-[92vh] w-[min(68rem,95vw)] overflow-auto rounded-xl bg-slate-950 p-4 text-white backdrop:bg-black/80">
                                <header className="mb-4 flex items-center justify-between">
                                    <h2 className="font-semibold">智能扩图</h2>
                                    <button type="button" aria-label="关闭智能扩图" onClick={() => expansionRef.current?.close()}><X size={20} /></button>
                                </header>
                                {expansionSource?.content && onCreateInpaintSelection && <ImageExpansionEditor src={expansionSource.content}
                                    onCreate={(output) => {
                                        const current = canvasElements.find((node) => node.id === expansionSource.id);
                                        if (!current || current.content !== expansionSource.content || displayedImageVersionId(current) !== displayedImageVersionId(expansionSource)) {
                                            throw new Error('图片版本已变化，请重新打开智能扩图。');
                                        }
                                        expansionRef.current?.close();
                                        onCreateInpaintSelection(current, output.mask, true, output);
                                    }} />}
                            </dialog>
                            <dialog ref={eraseRef} aria-label="橡皮擦" onClose={() => setEraseSource(undefined)}
                                onKeyDown={(event) => event.stopPropagation()}
                                className="m-auto max-h-[92vh] w-[min(68rem,95vw)] overflow-auto rounded-xl bg-slate-950 p-4 text-white backdrop:bg-black/80">
                                <header className="mb-4 flex items-center justify-between">
                                    <h2 className="font-semibold">橡皮擦</h2>
                                    <button type="button" aria-label="关闭橡皮擦" onClick={() => eraseRef.current?.close()}><X size={20} /></button>
                                </header>
                                {eraseSource?.content && onCreateInpaintSelection && <ImageAnnotationEditor key={eraseSource.id + ':' + displayedImageVersionId(eraseSource)} src={eraseSource.content}
                                    onMask={(mask) => {
                                        const current = canvasElements.find((node) => node.id === eraseSource.id);
                                        if (!current || displayedImageVersionId(current) !== displayedImageVersionId(eraseSource)) throw new Error('图片版本已变化，请重新打开橡皮擦。');
                                        eraseRef.current?.close();
                                        onCreateInpaintSelection(eraseSource, mask, true, { kind: 'erase' });
                                    }} />}
                            </dialog>
                            <dialog ref={annotationRef} aria-label="标注工具" onClose={() => { setAnnotationSource(undefined); annotationDirty.current = false; }} onCancel={(event) => { event.preventDefault(); closeAnnotations(); }}
                                onKeyDown={(event) => event.stopPropagation()}
                                className="m-auto max-h-[92vh] w-[min(68rem,95vw)] overflow-auto rounded-xl bg-slate-950 p-4 text-white backdrop:bg-black/80">
                                <header className="mb-4 flex items-center justify-between">
                                    <h2 className="font-semibold">标注工具</h2>
                                    <button type="button" aria-label="关闭标注工具" onClick={closeAnnotations}><X size={20} /></button>
                                </header>
                                {annotationSource?.content && onExportImageLayer && <ImageAnnotationEditor key={annotationSource.id + ':' + displayedImageVersionId(annotationSource)} src={annotationSource.content} initial={annotationSource.imageAnnotations} onDirtyChange={(dirty) => { annotationDirty.current = dirty; }}
                                    onSave={(annotations) => saveImageNotes(annotationSource, { imageAnnotations: annotations })}
                                    onExport={(png, width, height) => {
                                        onExportImageLayer(annotationSource, png, width, height, '标注图片', 'annotation');
                                        annotationRef.current?.close();
                                    }} />}
                            </dialog>
                            <dialog ref={gradeRef} aria-label={grading?.mode === 'lut-grade' ? 'LUT 调色' : '调色编辑'}
                                onClose={() => setGrading(undefined)} onKeyDown={(event) => event.stopPropagation()}
                                className="m-auto max-h-[92vh] w-[min(68rem,95vw)] overflow-auto rounded-xl bg-slate-950 p-4 text-white backdrop:bg-black/80">
                                <header className="mb-4 flex items-center justify-between">
                                    <h2 className="font-semibold">{grading?.mode === 'lut-grade' ? 'LUT 调色' : '调色编辑'}</h2>
                                    <button type="button" aria-label="关闭调色" onClick={() => gradeRef.current?.close()}><X size={20} /></button>
                                </header>
                                {grading?.source.content && onExportImageLayer && <ImageColorGrade key={grading.mode + ':' + grading.source.id + ':' + displayedImageVersionId(grading.source)} src={grading.source.content} mode={grading.mode} onExport={(png, width, height) => {
                                    onExportImageLayer(grading.source, png, width, height, grading.mode === 'lut-grade' ? 'LUT 调色' : '调色编辑', grading.mode);
                                    gradeRef.current?.close();
                                }} />}
                            </dialog>
                            <dialog ref={imagePreviewRef} aria-label="图片全屏预览" className="m-auto max-h-[95vh] max-w-[95vw] rounded-xl bg-slate-950 p-3 text-white backdrop:bg-black/80" onKeyDown={(event) => event.stopPropagation()}>
                                <div className="mb-2 flex justify-end"><button type="button" aria-label="关闭预览" onClick={() => imagePreviewRef.current?.close()}><X size={20} /></button></div>
                                {typeof actionableImage.content === 'string' && <img src={actionableImage.content} alt="当前画布图片" loading="lazy" className="max-h-[85vh] max-w-[90vw] object-contain" />}
                            </dialog>
                        </>
                    ) : <>
                    <div className="flex items-center gap-2 px-2 py-1 text-xs text-gray-600">
                        <span className="font-mono">
                            {Math.round(actionableImage?.originalWidth || element.originalWidth || element.width || 0)} × {Math.round(actionableImage?.originalHeight || element.originalHeight || element.height || 0)}
                        </span>
                        {element.requestedAspectRatio && (
                            <span className="px-1.5 py-0.5 rounded bg-gray-100 text-gray-500">
                                目标 {element.requestedAspectRatio}
                            </span>
                        )}
                        {isImageGenerator && (
                            <span className="px-1.5 py-0.5 rounded bg-violet-50 text-violet-600 dark:bg-violet-500/12 dark:text-violet-200">
                                {element.generatorKind === 'panorama' ? '全景生成器' : '图像生成器'}
                            </span>
                        )}
                    </div>

                    <div className="w-px h-6 bg-gray-200" />

                    <button
                        onClick={handleRemoveBackgroundClick}
                        onMouseEnter={() => setHoveredAction('remove-bg')}
                        onMouseLeave={() => setHoveredAction((current) => (current === 'remove-bg' ? null : current))}
                        className={`p-2 rounded-lg transition-colors relative ${
                            canUseImageActions && onRemoveBackground
                                ? 'hover:bg-gray-50 text-gray-700 dark:text-slate-200 dark:hover:bg-white/8'
                                : 'text-gray-300 cursor-not-allowed dark:text-slate-600'
                        }`}
                        title={canUseImageActions ? (isRemovingBg ? '去背景处理中...' : '去背景 · 3 积分') : '当前图像生成器未绑定可用参考图'}
                        disabled={!canUseImageActions || !onRemoveBackground || removingBackgroundBusy}
                    >
                        {isRemovingBg ? <Loader2 size={18} className="animate-spin" /> : <RemoveBackgroundIcon className="h-[18px] w-[18px]" />}
                    </button>

                    <button
                        onClick={() => {
                            if (!canUseImageActions || !onCrop) return;
                            setCropTarget('image');
                            setCropX(0);
                            setCropY(0);
                            setCropWidth(safeWidth);
                            setCropHeight(safeHeight);
                            setShowCropPanel((prev) => !prev);
                        }}
                        className={`rounded-lg p-2 transition-colors ${
                            canUseImageActions && onCrop
                                ? showCropPanel
                                    ? 'bg-gray-100 text-gray-900 hover:bg-gray-200 dark:bg-white/12 dark:text-white dark:hover:bg-white/16'
                                    : 'text-gray-700 hover:bg-gray-50 dark:text-slate-200 dark:hover:bg-white/8'
                                : 'cursor-not-allowed text-gray-300 dark:text-slate-600'
                        }`}
                        title={canUseImageActions ? '裁切' : '当前图像生成器未绑定可用参考图'}
                        disabled={!canUseImageActions || !onCrop || isCropping}
                    >
                        <CropIcon className="w-4 h-4" />
                    </button>

                    <button
                        onClick={() => {
                            if (!canUseImageActions || !onUpscale) return;
                            setShowUpscalePanel((prev) => !prev);
                        }}
                        onMouseEnter={() => setHoveredAction('upscale')}
                        onMouseLeave={() => setHoveredAction((current) => (current === 'upscale' ? null : current))}
                        className={`p-2 rounded-lg transition-colors ${
                            canUseImageActions && onUpscale
                                ? showUpscalePanel
                                    ? 'bg-gray-100 text-gray-900 dark:bg-white/12 dark:text-white'
                                    : 'hover:bg-gray-50 text-gray-700 dark:text-slate-200 dark:hover:bg-white/8'
                                : 'text-gray-300 cursor-not-allowed dark:text-slate-600'
                        }`}
                        title={canUseImageActions ? `超分 · ${getUpscaleCreditCost(selectedUpscale)} 积分起` : '当前图像生成器未绑定可用参考图'}
                        disabled={!canUseImageActions || !onUpscale || isUpscaling || imageToolBusy}
                    >
                        <UpscaleIcon className="w-4 h-4" />
                    </button>

                    {onOpenImageEditMode && actionableImage && (
                        <>
                            <button
                                onClick={() => onOpenImageEditMode(actionableImage, 'relight', actionableImage.prompt || element.prompt || '')}
                                className="p-2 rounded-lg text-gray-700 transition-colors hover:bg-gray-50 dark:text-slate-200 dark:hover:bg-white/8"
                                title="重打光"
                            >
                                <Lightbulb size={18} />
                            </button>
                            <button
                                onClick={() => onOpenImageEditMode(actionableImage, 'angle', actionableImage.prompt || element.prompt || '')}
                                className="p-2 rounded-lg text-gray-700 transition-colors hover:bg-gray-50 dark:text-slate-200 dark:hover:bg-white/8"
                                title="调整角度"
                            >
                                <RotateCcw size={18} />
                            </button>
                            <button type="button" onClick={() => onOpenImageEditMode(actionableImage, 'enhance', getPromptLibraryItem('portrait-texture-default')?.prompt || '')}
                                className="rounded-lg px-2 py-1 text-[11px] font-semibold text-gray-700 hover:bg-gray-50 dark:text-slate-200 dark:hover:bg-white/8" title="人像质感调节 · 生成前可修改要求">质感</button>
                            <button type="button" onClick={() => onOpenImageEditMode(actionableImage, 'restyle', getPromptLibraryItem('mood-adjust-default')?.prompt || '')}
                                className="rounded-lg px-2 py-1 text-[11px] font-semibold text-gray-700 hover:bg-gray-50 dark:text-slate-200 dark:hover:bg-white/8" title="情绪调节 · 生成前可修改要求">情绪</button>
                        </>
                    )}

                    {actionableImage && onCreateImageJson && <button type="button" onClick={() => onCreateImageJson(actionableImage)}
                        className="rounded-lg px-2 py-1 text-[11px] font-semibold text-gray-700 hover:bg-gray-50 dark:text-slate-200 dark:hover:bg-white/8" title="连接图片并创建 AI 文本节点，生成结构化 JSON">JSON</button>}

                    {actionableImage && onStartObjectAnnotation && (
                        <button
                            onClick={() => onStartObjectAnnotation(actionableImage)}
                            onMouseEnter={() => setHoveredAction('annotate')}
                            onMouseLeave={() => setHoveredAction((current) => (current === 'annotate' ? null : current))}
                            className="p-2 rounded-lg text-gray-700 transition-colors hover:bg-gray-50 dark:text-slate-200 dark:hover:bg-white/8"
                            title={`局部编辑 · ${CREDIT_COSTS.detectObject} 积分`}
                        >
                            <AnnotationEditIcon className="h-[18px] w-[18px]" />
                        </button>
                    )}

                    {hoveredAction && (
                        <div className="pointer-events-none absolute left-1/2 top-full z-30 mt-2 -translate-x-1/2 whitespace-nowrap rounded-full border border-gray-200 bg-gray-50 px-2.5 py-1 text-[10px] font-medium text-gray-600 shadow-[0_8px_24px_rgba(15,23,42,0.12)] dark:border-white/10 dark:bg-slate-950/92 dark:text-slate-200 dark:shadow-[0_12px_32px_rgba(0,0,0,0.45)]">
                            {hoveredAction === 'remove-bg' && `去背景 · ${CREDIT_COSTS.removeBackground} 积分`}
                            {hoveredAction === 'annotate' && `局部编辑 · ${CREDIT_COSTS.detectObject} 积分 · 进入后可框选局部再编辑`}
                            {hoveredAction === 'upscale' && `超分 · ${getUpscaleCreditCost(selectedUpscale)} 积分起`}
                        </div>
                    )}

                    {onGenerateFromImage && (
                        <button
                            onClick={() => {
                                setEditPrompt('');
                                setShowEditPanel((prev) => !prev);
                            }}
                            className={`p-2 rounded-lg transition-colors ${
                                showEditPanel
                                    ? 'bg-gray-100 text-gray-900 dark:bg-white/12 dark:text-white'
                                    : 'hover:bg-gray-50 text-gray-700 dark:text-slate-200 dark:hover:bg-white/8'
                            }`}
                            title="编辑 / 重新生成 · 3 积分起"
                        >
                            <Wand2 size={18} />
                        </button>
                    )}

                    {onConnectFlow && (
                        <button
                            onClick={() => onConnectFlow(element)}
                            className="p-2 rounded-lg text-gray-700 transition-colors hover:bg-gray-50 dark:text-slate-200 dark:hover:bg-white/8"
                            title="作为视频参考 / 进入分镜流程"
                        >
                            <ArrowRight size={16} />
                        </button>
                    )}

                    {onGeneratePanorama && (
                        <button
                            onClick={() => onGeneratePanorama(element)}
                            className="p-2 rounded-lg text-gray-700 transition-colors hover:bg-gray-50 dark:text-slate-200 dark:hover:bg-white/8"
                            title="基于当前图片生成 720° 全景图"
                        >
                            <PanoramaIcon className="h-[16px] w-[16px]" />
                        </button>
                    )}

                    <div className="w-px h-6 bg-gray-200" />

                    {onDuplicate && (
                        <button
                            onClick={() => {
                                onDuplicate(element);
                            }}
                            className="p-2 hover:bg-gray-50 rounded-lg text-gray-700 transition-colors dark:text-slate-200 dark:hover:bg-white/8"
                            title="复制图层"
                        >
                            <Copy size={18} />
                        </button>
                    )}

                    <button
                        onClick={handleCopyContent}
                        className="p-2 hover:bg-gray-50 rounded-lg text-gray-700 transition-colors dark:text-slate-200 dark:hover:bg-white/8"
                        title="复制内容"
                    >
                        <span className="text-[11px] font-semibold">文</span>
                    </button>

                    <button
                        onClick={handleDownload}
                        className="p-2 hover:bg-gray-50 rounded-lg text-gray-700 transition-colors dark:text-slate-200 dark:hover:bg-white/8"
                        title={actionableImage ? '下载参考图片' : '下载图片'}
                    >
                        <Download size={18} />
                    </button>

                    <button
                        onClick={() => onDelete(element.id)}
                        className="p-2 hover:bg-red-50 text-red-500 rounded-lg transition-colors"
                        title="删除"
                    >
                        <Trash2 size={18} />
                    </button>
                    </>}
                </div>

                {splitPanel && (
                    <div className={`${panelPosition} w-64 space-y-3 rounded-xl border border-gray-200 bg-white p-3 text-sm text-gray-800 shadow-xl dark:border-white/10 dark:bg-slate-900 dark:text-slate-100`} style={panelStyle}>
                        <div className="flex items-center justify-between">
                            <strong>{splitPanel === 'custom' ? '宫格切分' : '快速切分'}</strong>
                            <button type="button" aria-label="关闭切分" onClick={() => setSplitPanel(null)}><X size={15} /></button>
                        </div>
                        {splitPanel === 'custom' ? (
                            actionableImage?.content && <ImageGridEditor key={displayedImageVersionId(actionableImage)} src={actionableImage.content}
                                busy={isSplitting} onSplit={(rows, columns, options) => void submitSplit(rows, columns, options)} />
                        ) : <div className="flex flex-wrap gap-2">
                            {([[1, 2], [2, 1], [2, 2], [3, 3]] as const).map(([rows, columns]) => (
                                <button key={rows + ':' + columns} type="button" disabled={isSplitting} onClick={() => void submitSplit(rows, columns)} className="rounded border px-2 py-1 hover:bg-sky-100 disabled:opacity-50 dark:hover:bg-white/10" aria-label={rows + ' 行 ' + columns + ' 列'}>{rows} × {columns}</button>
                            ))}
                        </div>}
                        {isSplitting && <p role="status">正在切分图片…</p>}
                        {splitError && <p role="alert" className="text-red-500">{splitError}</p>}
                    </div>
                )}
                {showCropPanel && (
                    <div className={`${panelPosition} w-72 rounded-xl border border-gray-200 bg-white p-3 shadow-xl`} style={panelStyle}>
                        <div className="flex items-center justify-between mb-3">
                            <span className="text-sm font-semibold text-gray-800 flex items-center gap-1.5">
                                <CropIcon className="w-4 h-4 text-gray-700" />
                                {cropTarget === "inpaint" ? "框选裁剪区域" : cropTarget === "free" ? "自由裁切" : "裁切"}
                            </span>
                            <button
                                onClick={() => setShowCropPanel(false)}
                                className="p-0.5 hover:bg-gray-100 rounded text-gray-400"
                            >
                                <X size={14} />
                            </button>
                        </div>

                        {cropTarget === 'image' && <label className="mb-3 flex items-center justify-between gap-2 text-sm text-slate-700">
                            锁定裁切比例
                            <select className="rounded border border-slate-300 px-2 py-1" value={cropRatio} onChange={(event) => {
                                const value = event.target.value;
                                setCropRatio(value);
                                if (!value) return;
                                const [unitWidth, unitHeight] = value.split(':').map(Number);
                                const scale = Math.floor(Math.min(safeWidth / unitWidth, safeHeight / unitHeight));
                                const width = scale * unitWidth;
                                const height = scale * unitHeight;
                                setCropX(Math.floor((safeWidth - width) / 2));
                                setCropY(Math.floor((safeHeight - height) / 2));
                                setCropWidth(width);
                                setCropHeight(height);
                            }}>
                                <option value="">自由比例</option>
                                {['1:1', '4:3', '3:4', '3:2', '2:3', '16:9', '9:16'].map((ratio) => {
                                    const [width, height] = ratio.split(':').map(Number);
                                    return <option key={ratio} value={ratio} disabled={width > safeWidth || height > safeHeight}>{ratio}</option>;
                                })}
                            </select>
                        </label>}
                        {cropTarget === 'inpaint' && (
                            <div className="mb-3 flex gap-2 text-xs">
                                {(['rectangle', 'ellipse', 'polygon'] as const).map((shape) => (
                                    <button key={shape} type="button" aria-pressed={selectionShape === shape} className="rounded border px-2 py-1 text-slate-800 aria-pressed:border-sky-600 aria-pressed:bg-sky-100" onClick={() => setSelectionShape(shape)}>{shape === 'rectangle' ? '矩形选区' : shape === 'ellipse' ? '圆形选区' : '钢笔选区'}</button>
                                ))}
                            </div>
                        )}
                        <div className="mb-3 flex flex-col items-center">
                            <div
                                ref={cropPreviewRef}
                                className={`relative ring-1 ring-gray-200 rounded-lg overflow-hidden bg-gray-50 ${cropInteraction ? 'cursor-grabbing' : 'cursor-crosshair'}`}
                                style={{ width: previewWidth, height: previewHeight }}
                                onMouseDown={(e) => {
                                    if (e.target !== e.currentTarget || e.button !== 0) return;
                                    if (drawingPolygon) {
                                        const rect = e.currentTarget.getBoundingClientRect();
                                        const point = {
                                            x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
                                            y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
                                        };
                                        if (!isCropping && (editingCropOutline !== null || freeCropOutlines.length < 8)) setSelectionPoints((previous) => previous.length < 512 ? [...previous, point] : previous);
                                        return;
                                    }
                                    updateCropFromPointer(e.clientX, e.clientY);
                                }}
                                onMouseMove={(e) => {
                                    if (!cropInteraction) return;
                                    updateCropInteraction(e.clientX, e.clientY);
                                }}
                                onMouseUp={() => {
                                    setCropInteraction(null);
                                    cropDragStartRef.current = null;
                                }}
                                onMouseLeave={() => {
                                    setCropInteraction(null);
                                    cropDragStartRef.current = null;
                                }}
                            >
                                {actionableImage?.content && (
                                    <img
                                        src={actionableImage.content}
                                        alt="Crop preview"
                                        className="w-full h-full object-contain pointer-events-none select-none"
                                        draggable={false}
                                    />
                                )}

                                <div className="absolute inset-0 bg-black/35 pointer-events-none" />

                                {drawingPolygon ? (
                                    <svg aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full" viewBox={["0", "0", previewWidth, previewHeight].join(" ")}>
                                        {freeCropOutlines.map((outline, index) => <polygon key={index} points={outline.map(({x,y}) => [x * previewWidth, y * previewHeight].join(",")).join(" ")} fill={index === editingCropOutline ? "#fbbf2420" : "#38bdf855"} stroke={index === editingCropOutline ? "#fbbf24" : "#e0f2fe"} strokeWidth="2" />)}
                                        {selectionPoints.length > 1 && (
                                            <polyline points={selectionPoints.map(({ x, y }) => [x * previewWidth, y * previewHeight].join(",")).join(" ")} fill={selectionPoints.length > 2 ? "#38bdf855" : "none"} stroke="#e0f2fe" strokeWidth="2" />
                                        )}
                                        {selectionPoints.map(({ x, y }, index) => <circle key={index} cx={x * previewWidth} cy={y * previewHeight} r="2.5" fill="#fff" />)}
                                    </svg>
                                ) : <div
                                    className="absolute border-2 border-white shadow-[0_0_0_9999px_rgba(0,0,0,0.15)]"
                                    style={{
                                        borderRadius: cropTarget === "inpaint" && selectionShape === "ellipse" ? "50%" : undefined,
                                        left: `${(cropX / safeWidth) * previewWidth}px`,
                                        top: `${(cropY / safeHeight) * previewHeight}px`,
                                        width: `${(cropWidth / safeWidth) * previewWidth}px`,
                                        height: `${(cropHeight / safeHeight) * previewHeight}px`,
                                    }}
                                    onMouseDown={(e) => {
                                        e.stopPropagation();
                                        beginCropInteraction('move', e.clientX, e.clientY);
                                    }}
                                >
                                    {([
                                        ['nw', 'top-0 left-0 cursor-nwse-resize'],
                                        ['ne', 'top-0 right-0 cursor-nesw-resize'],
                                        ['sw', 'bottom-0 left-0 cursor-nesw-resize'],
                                        ['se', 'bottom-0 right-0 cursor-nwse-resize'],
                                    ] as const).map(([mode, position]) => (
                                        <button
                                            key={mode}
                                            type="button"
                                            className={`absolute -translate-x-1/2 -translate-y-1/2 w-3 h-3 rounded-full bg-white border border-black/20 ${position}`}
                                            onMouseDown={(e) => {
                                                e.stopPropagation();
                                                beginCropInteraction(mode, e.clientX, e.clientY);
                                            }}
                                        />
                                    ))}
                                </div>}
                            </div>
                            {drawingPolygon ? (
                                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-gray-600">
                                    <span>沿轮廓点击至少三个点。</span>
                                    {cropTarget === "free" && <>
                                        <button type="button" className="rounded border px-2 py-1 disabled:opacity-40"
                                            disabled={isCropping || selectionPoints.length < 3 || (editingCropOutline === null && freeCropOutlines.length >= 8)}
                                            onClick={() => {
                                                setFreeCropOutlines((outlines) => editingCropOutline === null
                                                    ? [...outlines, selectionPoints]
                                                    : outlines.map((outline, index) => index === editingCropOutline ? selectionPoints : outline));
                                                setEditingCropOutline(null);
                                                setSelectionPoints([]);
                                            }}>{editingCropOutline === null ? '加入选区' : '保存重画'}</button>
                                        {(editingCropOutline !== null || selectionPoints.length > 0) && <button type="button"
                                            className="rounded border px-2 py-1" disabled={isCropping}
                                            onClick={() => { setEditingCropOutline(null); setSelectionPoints([]); }}>取消当前选区</button>}
                                        <div className="w-full space-y-1">
                                            {freeCropOutlines.map((_, index) => (
                                                <div key={index} className="flex items-center gap-2">
                                                    <span className="mr-auto">{editingCropOutline === index ? '重画选区 ' : '选区 '}{index + 1}</span>
                                                    <button type="button" className="rounded border px-2 py-1 disabled:opacity-40"
                                                        aria-label={'重画选区 ' + (index + 1)}
                                                        disabled={isCropping || editingCropOutline !== null || selectionPoints.length > 0}
                                                        onClick={() => setEditingCropOutline(index)}>重画</button>
                                                    <button type="button" className="rounded border px-2 py-1 disabled:opacity-40"
                                                        aria-label={'删除选区 ' + (index + 1)}
                                                        disabled={isCropping || editingCropOutline !== null || selectionPoints.length > 0}
                                                        onClick={() => setFreeCropOutlines((outlines) => outlines.filter((_, position) => position !== index))}>删除</button>
                                                </div>
                                            ))}
                                        </div>
                                    </>}
                                    <button type="button" disabled={!selectionPoints.length} className="rounded border px-2 py-1 disabled:opacity-40" onClick={() => setSelectionPoints((previous) => previous.slice(0, -1))}>撤回选点</button>
                                </div>
                            ) : <p className="mt-2 text-center text-xs text-gray-400 dark:text-gray-500">
                                拖动选区可移动，拖四角圆点可缩放裁切框。
                            </p>}
                        </div>

                        {!drawingPolygon && <div className="grid grid-cols-2 gap-2 mb-3 text-sm">
                            <label className="flex flex-col gap-1 text-gray-600">
                                X
                                <input
                                    type="number"
                                    min={0}
                                    max={Math.max(0, safeWidth - 1)}
                                    value={cropX}
                                    onChange={(e) => setCropX(Math.min(Math.max(0, Number(e.target.value) || 0), Math.max(0, safeWidth - cropWidth)))}
                                    className="border border-gray-200 rounded-lg px-2 py-1.5 outline-none focus:border-black"
                                />
                            </label>
                            <label className="flex flex-col gap-1 text-gray-600">
                                Y
                                <input
                                    type="number"
                                    min={0}
                                    max={Math.max(0, safeHeight - 1)}
                                    value={cropY}
                                    onChange={(e) => setCropY(Math.min(Math.max(0, Number(e.target.value) || 0), Math.max(0, safeHeight - cropHeight)))}
                                    className="border border-gray-200 rounded-lg px-2 py-1.5 outline-none focus:border-black"
                                />
                            </label>
                            <label className="flex flex-col gap-1 text-gray-600">
                                宽度
                                <input
                                    type="number"
                                    min={1}
                                    max={Math.max(1, safeWidth - cropX)}
                                    value={cropWidth}
                                    onChange={(e) => changeCropDimension(Math.max(1, Math.round(Number(e.target.value) || 1)), 'width')}
                                    className="border border-gray-200 rounded-lg px-2 py-1.5 outline-none focus:border-black"
                                />
                            </label>
                            <label className="flex flex-col gap-1 text-gray-600">
                                高度
                                <input
                                    type="number"
                                    min={1}
                                    max={Math.max(1, safeHeight - cropY)}
                                    value={cropHeight}
                                    onChange={(e) => changeCropDimension(Math.max(1, Math.round(Number(e.target.value) || 1)), 'height')}
                                    className="border border-gray-200 rounded-lg px-2 py-1.5 outline-none focus:border-black"
                                />
                            </label>
                        </div>}

                        <button
                            onClick={handleCropConfirm}
                            disabled={isCropping || (drawingPolygon && selectionPoints.length < 3 && (editingCropOutline !== null || !freeCropOutlines.length || selectionPoints.length > 0))}
                            className="w-full px-3 py-2 text-sm bg-black text-white rounded-lg hover:bg-gray-900 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                        >
                            {isCropping ? '裁切处理中...' : cropTarget === 'inpaint' ? '创建局部重绘节点' : cropTarget === 'free' ? '输出透明 PNG' : '应用裁切'}
                        </button>
                    </div>
                )}

                {showUpscalePanel && (
                    <div className={`${panelPosition} w-56 rounded-xl border border-gray-200 bg-white p-3 shadow-xl`} style={panelStyle}>
                        <div className="flex items-center justify-between mb-3">
                            <span className="text-sm font-semibold text-gray-800 flex items-center gap-1.5">
                                <UpscaleIcon className="w-4 h-4 text-gray-700" />
                                Upscale
                            </span>
                            <button
                                onClick={() => setShowUpscalePanel(false)}
                                className="p-0.5 hover:bg-gray-100 rounded text-gray-400"
                            >
                                <X size={14} />
                            </button>
                        </div>

                        <div className="grid grid-cols-2 gap-2 mb-3">
                            {[2, 4].map((value) => {
                                const scale = value as 2 | 4;
                                return (
                                    <button
                                        key={value}
                                        onClick={() => setSelectedUpscale(scale)}
                                        className={`px-3 py-2 text-sm rounded-lg border transition-colors ${
                                            selectedUpscale === scale
                                                ? 'border-black bg-black text-white'
                                                : 'border-gray-200 hover:bg-gray-50 text-gray-700'
                                        }`}
                                    >
                                        {value}x · {getUpscaleCreditCost(scale)} 积分
                                    </button>
                                );
                            })}
                        </div>

                        <button
                            onClick={() => handleUpscaleConfirm()}
                            disabled={isUpscaling || imageToolBusy}
                            className="w-full px-3 py-2 text-sm bg-black text-white rounded-lg hover:bg-gray-900 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                        >
                            {isUpscaling ? '超分处理中...' : `开始 ${selectedUpscale}x 超分 · ${getUpscaleCreditCost(selectedUpscale)} 积分`}
                        </button>
                    </div>
                )}

                {/* Legacy reverse-prompt panel removed in favor of explicit prompt nodes.
                {showReversePromptPanel && (
                    <div className="absolute top-full left-1/2 z-50 mt-2 w-[28rem] -translate-x-1/2 rounded-xl border border-gray-200 bg-white p-3 shadow-xl dark:border-white/10 dark:bg-gray-950/96 dark:shadow-[0_24px_60px_rgba(0,0,0,0.4)]">
                        <div className="mb-3 flex items-center justify-between">
                            <span className="flex items-center gap-1.5 text-sm font-semibold text-gray-800">
                                <ReversePromptIcon className="h-[14px] w-[14px] text-purple-500" />
                                反推提示词
                            </span>
                            <button
                                onClick={() => setShowReversePromptPanel(false)}
                                className="rounded p-0.5 text-gray-400 hover:bg-gray-100"
                            >
                                <X size={14} />
                            </button>
                        </div>

                        {reversePromptResult ? (
                            <div className="space-y-3 text-sm">
                                <div>
                                    <div className="mb-1 text-[11px] font-medium text-gray-500">简洁 Prompt</div>
                                    <div className="rounded-lg border border-gray-200 bg-gray-50 p-2 text-gray-800">{reversePromptResult.concisePrompt}</div>
                                </div>
                                <div>
                                    <div className="mb-1 text-[11px] font-medium text-gray-500">详细 Prompt</div>
                                    <div className="whitespace-pre-line rounded-lg border border-gray-200 bg-gray-50 p-2 text-gray-800">{reversePromptResult.detailedPrompt}</div>
                                </div>
                                {reversePromptResult.negativePrompt && (
                                    <div>
                                        <div className="mb-1 text-[11px] font-medium text-gray-500">Negative Prompt</div>
                                        <div className="rounded-lg border border-gray-200 bg-gray-50 p-2 text-gray-800">{reversePromptResult.negativePrompt}</div>
                                    </div>
                                )}
                                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 text-xs">
                                    <div className="rounded-lg border border-gray-200 bg-gray-50 p-2"><div className="mb-1 font-medium text-gray-500">风格标签</div><div>{reversePromptResult.styleTags?.join('，') || '—'}</div></div>
                                    <div className="rounded-lg border border-gray-200 bg-gray-50 p-2"><div className="mb-1 font-medium text-gray-500">光照标签</div><div>{reversePromptResult.lightingTags?.join('，') || '—'}</div></div>
                                    <div className="rounded-lg border border-gray-200 bg-gray-50 p-2"><div className="mb-1 font-medium text-gray-500">镜头标签</div><div>{reversePromptResult.cameraTags?.join('，') || '—'}</div></div>
                                </div>
                                <div className="flex flex-wrap gap-2 pt-1">
                                    <button
                                        onClick={() => navigator.clipboard.writeText(reversePromptResult.concisePrompt)}
                                        className="rounded-lg bg-gray-100 px-3 py-1.5 text-xs text-gray-700 transition-colors hover:bg-gray-200 dark:bg-white/8 dark:text-slate-200 dark:hover:bg-white/12"
                                    >
                                        复制简版 Prompt
                                    </button>
                                    <button
                                        onClick={() => navigator.clipboard.writeText(reversePromptResult.detailedPrompt)}
                                        className="rounded-lg bg-gray-100 px-3 py-1.5 text-xs text-gray-700 transition-colors hover:bg-gray-200 dark:bg-white/8 dark:text-slate-200 dark:hover:bg-white/12"
                                    >
                                        复制详细 Prompt
                                    </button>
                                    {onOpenImageEditMode && (
                                        <button
                                            onClick={() => {
                                                onOpenImageEditMode(actionableImage || element, 'generate', reversePromptResult.detailedPrompt);
                                                setShowReversePromptPanel(false);
                                            }}
                                            className="rounded-lg bg-black px-3 py-1.5 text-xs text-white transition-colors hover:bg-gray-900 dark:bg-white dark:text-black dark:hover:bg-gray-100"
                                        >
                                            用它继续编辑
                                        </button>
                                    )}
                                </div>
                            </div>
                        ) : (
                            <div className="py-8 text-center text-sm text-gray-500">
                                {isReversingPrompt ? '正在分析图片并反推提示词…' : '暂无结果'}
                            </div>
                        )}
                    </div>
                )}
                */}

                {showEditPanel && (
                    <div className={`${panelPosition} w-80 rounded-xl border border-gray-200 bg-white p-3 shadow-xl dark:border-white/10 dark:bg-gray-950/96 dark:shadow-[0_24px_60px_rgba(0,0,0,0.4)]`} style={panelStyle}>
                        <div className="flex items-center justify-between mb-2">
                            <span className="text-sm font-semibold text-gray-800 flex items-center gap-1.5">
                                <Sparkles size={14} className="text-purple-500" />
                                重新生成图片
                            </span>
                            <button
                                onClick={() => setShowEditPanel(false)}
                                className="p-0.5 hover:bg-gray-100 rounded text-gray-400"
                            >
                                <X size={14} />
                            </button>
                        </div>
                        <textarea
                            autoFocus
                            className="w-full h-24 resize-none rounded-lg border border-gray-200 p-2 text-sm outline-none transition-all focus:border-purple-400 focus:ring-1 focus:ring-purple-200 dark:border-white/10 dark:bg-black dark:text-gray-100 dark:focus:border-purple-400 dark:focus:ring-purple-500/20"
                            placeholder="输入新的提示词，例如：A cute cat wearing a hat, photorealistic"
                            value={editPrompt}
                            onChange={(e) => setEditPrompt(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                                    handleEditConfirm();
                                }
                                e.stopPropagation();
                            }}
                        />
                        <div className="flex justify-between items-center mt-2">
                            <span className="text-xs text-gray-400">Ctrl + Enter 快速确认</span>
                            <div className="flex gap-2">
                                <button
                                    onClick={() => setShowEditPanel(false)}
                                    className="px-3 py-1.5 text-xs text-gray-600 hover:bg-gray-100 rounded-lg transition-colors"
                                >
                                    取消
                                </button>
                                <button
                                    onClick={handleEditConfirm}
                                    disabled={!editPrompt.trim() || isGenerating}
                                    className="px-3 py-1.5 text-xs bg-purple-600 text-white rounded-lg hover:bg-purple-700 disabled:opacity-40 disabled:cursor-not-allowed transition-colors flex items-center gap-1"
                                >
                                    <Sparkles size={12} />
                                    {isGenerating ? '生成中...' : '生成'}
                                </button>
                            </div>
                        </div>
                    </div>
                )}
            </div>
        );
    }

    return (
        <div
            className="bg-white dark:bg-gray-900 rounded-xl shadow-lg border border-gray-200 dark:border-gray-800 p-2 flex items-center gap-3"
            onMouseDown={(e) => e.stopPropagation()}
        >
            <div className="flex items-center gap-2">
                <div
                    className="w-8 h-8 rounded-full border border-gray-200 cursor-pointer relative overflow-hidden"
                    style={{
                        backgroundColor:
                            element.color || (element.type === 'text' ? '#000000' : '#9CA3AF'),
                    }}
                >
                    <input
                        type="color"
                        className="absolute inset-0 opacity-0 cursor-pointer w-full h-full"
                        value={element.color || (element.type === 'text' ? '#000000' : '#9CA3AF')}
                        onChange={(e) => onUpdate(element.id, { color: e.target.value })}
                    />
                </div>
            </div>

            <div className="w-px h-6 bg-gray-200" />

            {element.type === 'shape' && (
                <>
                    <div className="flex items-center gap-2">
                        <div className="flex items-center gap-1 bg-gray-50 px-2 py-1 rounded-md border border-gray-200">
                            <span className="text-xs text-gray-500">W</span>
                            <input
                                type="number"
                                className="w-12 bg-transparent text-sm outline-none"
                                value={Math.round(element.width || 0)}
                                onChange={(e) =>
                                    onUpdate(element.id, { width: parseInt(e.target.value) })
                                }
                            />
                        </div>
                        <div className="flex items-center gap-1 bg-gray-50 px-2 py-1 rounded-md border border-gray-200">
                            <span className="text-xs text-gray-500">H</span>
                            <input
                                type="number"
                                className="w-12 bg-transparent text-sm outline-none"
                                value={Math.round(element.height || 0)}
                                onChange={(e) =>
                                    onUpdate(element.id, { height: parseInt(e.target.value) })
                                }
                            />
                        </div>
                    </div>

                    <div className="w-px h-6 bg-gray-200" />
                </>
            )}

            <button
                onClick={() => onDelete(element.id)}
                className="p-2 hover:bg-red-50 text-red-500 rounded-lg transition-colors"
                title="删除"
            >
                <Trash2 size={18} />
            </button>
        </div>
    );
}
