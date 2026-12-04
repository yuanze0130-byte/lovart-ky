import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const sourcePath = path.join(root, 'src', 'lib', 'qdmy-project.ts');
const outputPath = path.join(root, 'tmp', 'qdmy-project.test.mjs');
const definitionsSourcePath = path.join(root, 'src', 'lib', 'node-definitions.ts');
const definitionsOutputPath = path.join(root, 'tmp', 'node-definitions.test.mjs');
const source = fs.readFileSync(sourcePath, 'utf8');
const definitionsSource = fs.readFileSync(definitionsSourcePath, 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ES2022,
  },
  fileName: sourcePath,
});
const definitionsCompiled = ts.transpileModule(definitionsSource, {
  compilerOptions: {
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ES2022,
  },
  fileName: definitionsSourcePath,
});
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(definitionsOutputPath, definitionsCompiled.outputText);
fs.writeFileSync(outputPath, compiled.outputText.replace(/from ['"]@\/lib\/node-definitions['"]/, "from './node-definitions.test.mjs'"));

try {
  const { exportQdmyProject, importQdmyProject, mergeQdmyElements } = await import(`${pathToFileURL(outputPath).href}?t=${Date.now()}`);
  assert.throws(() => importQdmyProject({}), /格式无效/);
  assert.throws(() => importQdmyProject({nodes:[{id:'same'},{id:'same'}]}), /重复编号/);
  for (const count of [100, 300, 500]) {
    const nodes = Array.from({length:count}, (_,i) => ({id:`node-${i}`,type:'image',x:(i%20)*360,y:Math.floor(i/20)*300,width:320,height:240,content:`https://example.invalid/fixture-${i}.png`}));
    const edges = nodes.slice(1).map((node,i)=>({id:`edge-${i}`,type:'connector',x:0,y:0,connectorFrom:nodes[i].id,connectorTo:node.id}));
    const restored = importQdmyProject(exportQdmyProject({title:`fixture-${count}`,elements:[...nodes,...edges]}));
    assert.equal(restored.elements.filter(e=>e.type==='image').length,count);
    assert.equal(restored.elements.filter(e=>e.type==='connector').length,count-1);
    assert.equal(new Set(restored.elements.filter(e=>e.type==='image').map(e=>e.content)).size,count);
    assert.deepEqual(restored.elements.filter(e=>e.type==='connector').map(e=>[e.connectorFrom,e.connectorTo]),edges.map(e=>[e.connectorFrom,e.connectorTo]));
  }
  const desktopProject = {
    appName: 'tuai',
    version: '3.4.4',
    title: '格式恢复验证',
    view: { zoom: 1.25, centerX: 640, centerY: 360 },
    nodes: [
      { id: 'text-1', type: 'text-node', x: 10, y: 20, width: 280, content: '产品摄影提示词' },
      { id: 'image-1', type: 'input-image', position: { x: 340, y: 20 }, url: 'data:image/png;base64,AA==' },
      {
        id: 'generate-1', type: 'gen-image', x: 700, y: 20, nodeName: '主视觉',
        settings: { prompt: '白色背景上的透明玻璃香水瓶', model: 'gpt-image-2', imageModelId: 'gpt-image-2', imageOutputCount: 4, imageExecutionMode: 'parallel', ratio: '4:5', resolution: '2K', platformGroup: 'openai' },
      },
      {
        id: 'video-1', type: 'gen-video', x: 1120, y: 20,
        settings: { prompt: '镜头缓慢推进', model: 'seedance-1.5-pro', ratio: '16:9', resolution: '1K' },
      },
      { id: 'agent-1', type: 'custom-agent', x: 10, y: 420, nodeName: '商品摄影 Agent', prompt: '分析参考图并生成三版方案' },
      { id: 'comfy-1', type: 'comfy-ui', x: 420, y: 420, nodeName: 'Comfy 工作流', settings: { prompt: '工作流提示词' } },
    ],
    connections: [
      { id: 'connection-1', fromNodeId: 'image-1', toNodeId: 'generate-1', style: 'dashed' },
      { id: 'connection-2', from: 'generate-1', to: 'video-1' },
    ],
    groups: [{ id: 'group-1', nodeIds: ['text-1', 'image-1'] }],
  };

  const imported = importQdmyProject(desktopProject);
  assert.equal(imported.title, desktopProject.title);
  assert.equal(imported.stats.nodes, 6);
  assert.equal(imported.stats.connections, 2);
  assert.equal(imported.stats.skipped, 0);
  assert.equal(imported.elements.length, 8);

  const defaultSizedTools = importQdmyProject({
    nodes: [
      { id: 'table-default', type: 'table-editor-node', position: { x: 12, y: 24 } },
      { id: 'script-default', type: 'script-writer', position: { x: 560, y: 24 } },
    ],
  });
  assert.deepEqual(
    defaultSizedTools.elements.filter((element) => element.type !== 'connector').map((element) => [element.width, element.height]),
    [[520, 430], [460, 600]],
  );
  assert.deepEqual(imported.view, desktopProject.view);

  const generator = imported.elements.find((element) => element.id === 'generate-1');
  assert.equal(generator?.type, 'image-generator');
  assert.equal(generator?.prompt, '白色背景上的透明玻璃香水瓶');
  assert.equal(generator?.requestedAspectRatio, '4:5');
  assert.equal(generator?.requestedResolution, '2K');
  assert.equal(generator?.generationMetadata?.model, 'gpt-image-2');
  assert.equal(generator?.generationMetadata?.desktopPlatformGroup, 'openai');
  assert.equal(generator?.imageModelId, 'gpt-image-2');
  assert.equal(generator?.imageOutputCount, 4);
  assert.equal(generator?.imageExecutionMode, 'parallel');
  assert.equal(imported.elements.find((element) => element.id === 'agent-1')?.type, 'ai-agent');
  assert.equal(imported.elements.find((element) => element.id === 'agent-1')?.aiInstruction, '分析参考图并生成三版方案');
  assert.equal(imported.elements.find((element) => element.id === 'comfy-1')?.type, 'image-generator');

  const exported = exportQdmyProject({
    title: imported.title,
    elements: imported.elements,
    view: imported.view,
  });
  assert.equal(exported.nodes.length, 6);
  assert.equal(exported.connections.length, 2);
  assert.equal(exported.groups.length, 1);
  assert.deepEqual(exported.groups[0].nodeIds.sort(), ['image-1', 'text-1']);

  const exportedGenerator = exported.nodes.find((node) => node.id === 'generate-1');
  assert.equal(exportedGenerator.settings.prompt, '白色背景上的透明玻璃香水瓶');
  assert.equal(exportedGenerator.settings.model, 'gpt-image-2');
  assert.equal(exportedGenerator.settings.ratio, '4:5');
  assert.equal(exportedGenerator.settings.resolution, '2K');
  assert.equal(exportedGenerator.settings.platformGroup, 'openai');
  assert.equal(exportedGenerator.settings.imageModelId, 'gpt-image-2');
  assert.equal(exportedGenerator.settings.imageOutputCount, 4);
  assert.equal(exportedGenerator.settings.imageExecutionMode, 'parallel');
  assert.deepEqual(exported.visibleModels, ['gpt-image-2']);
  assert.equal(exported.nodes.find((node) => node.id === 'agent-1').type, 'custom-agent');
  assert.equal(exported.nodes.find((node) => node.id === 'comfy-1').type, 'comfy-ui');

  const parityProject = exportQdmyProject({
    title: '节点状态往返',
    elements: [
      { id: 'ai-text-1', type: 'ai-text', x: 0, y: 0, aiModel: 'test-model', aiInstruction: '扩写', aiTextOutputFormat: 'json', content: '结果' },
      { id: 'ai-agent-1', type: 'ai-agent', x: 0, y: 0, aiModel: 'test-model', aiInstruction: '审核', aiSystemPrompt: '你是审核员', content: '审核结果' },
      { id: 'compare-1', type: 'image-compare', x: 0, y: 0, width: 420, height: 300, imageCompareSplit: 37, imageCompareSwapped: true, imageCompareMode: 'overlay', colorPins: ['4EA8FF'], colorPinLabels: { '4EA8FF': '方案对比' } },
      { id: 'inpaint-1', type: 'inpaint', x: 500, y: 0, width: 440, height: 360, prompt: '替换天空', inpaintBrushSize: 48, inpaintFeather: 7, inpaintMask: 'data:image/png;base64,TUFDSw==' },
      { id: 'global-1', type: 'global-view', x: 0, y: 450, width: 420, height: 390, globalViewZoom: 1.3, globalViewOffsetX: 0.1, globalViewOffsetY: -0.05, globalViewRotation: 22 },
      { id: 'motion-1', type: 'motion-transfer', x: 500, y: 450, width: 420, height: 580, prompt: '保持人物身份', motionModel: 'kling-3.0', motionMode: 'pro', motionKeepAudio: false, motionOrientation: 'video', motionWatermark: true },
      { id: 'table-1', type: 'table-editor', x: 1000, y: 0, width: 520, height: 430, tableColumns: ['镜头', '画面'], tableRows: [['1', '远景']], tableView: 'markdown', tableAutoHeight: false, tableMarkdown: '| 镜头 | 画面 |' },
      { id: 'frames-1', type: 'video-frames', x: 1000, y: 500, width: 440, height: 500, videoFrameCount: 8 },
      { id: 'breakdown-1', type: 'video-breakdown', x: 1500, y: 0, width: 440, height: 540, videoBreakdownSummary: '一段广告片', videoBreakdownRows: [{ timestamp: '00:00.0', shot: '镜头 1', visual: '产品特写', camera: '缓推', narration: '新品上市' }] },
      { id: 'script-1', type: 'script-writer', x: 1500, y: 600, width: 460, height: 600, scriptGenre: '广告片', scriptDurationMinutes: 2, scriptCharacters: '主角', scriptTitle: '新品', scriptLogline: '新品发布', scriptScenes: [{ scene: '场 1', location: '影棚', time: '日', visual: '产品入画', action: '镜头推近', dialogue: '新品上市', shot: '特写' }] },
    ],
  });
  const parityImported = importQdmyProject(parityProject);
  const compare = parityImported.elements.find((element) => element.id === 'compare-1');
  const inpaint = parityImported.elements.find((element) => element.id === 'inpaint-1');
  const globalView = parityImported.elements.find((element) => element.id === 'global-1');
  const motion = parityImported.elements.find((element) => element.id === 'motion-1');
  const table = parityImported.elements.find((element) => element.id === 'table-1');
  const frames = parityImported.elements.find((element) => element.id === 'frames-1');
  const breakdown = parityImported.elements.find((element) => element.id === 'breakdown-1');
  const script = parityImported.elements.find((element) => element.id === 'script-1');
  const aiText = parityImported.elements.find((element) => element.id === 'ai-text-1');
  const aiAgent = parityImported.elements.find((element) => element.id === 'ai-agent-1');
  assert.equal(aiText.type, 'ai-text');
  assert.equal(aiText.aiModel, 'test-model');
  assert.equal(aiText.aiInstruction, '扩写');
  assert.equal(aiText.aiTextOutputFormat, 'json');
  assert.equal(aiText.content, '结果');
  assert.equal(aiAgent.type, 'ai-agent');
  assert.equal(aiAgent.aiSystemPrompt, '你是审核员');
  assert.equal(aiAgent.content, '审核结果');
  assert.equal(compare?.imageCompareSplit, 37);
  assert.equal(compare?.imageCompareSwapped, true);
  assert.equal(compare?.imageCompareMode, 'overlay');
  assert.deepEqual(compare?.colorPins, ['4EA8FF']);
  assert.equal(compare?.colorPinLabels?.['4EA8FF'], '方案对比');
  assert.equal(inpaint?.inpaintBrushSize, 48);
  assert.equal(inpaint?.inpaintFeather, 7);
  assert.equal(inpaint?.inpaintMask, 'data:image/png;base64,TUFDSw==');
  assert.equal(globalView?.globalViewZoom, 1.3);
  assert.equal(globalView?.globalViewOffsetX, 0.1);
  assert.equal(globalView?.globalViewOffsetY, -0.05);
  assert.equal(globalView?.globalViewRotation, 22);
  assert.equal(motion?.motionModel, 'kling-3.0');
  assert.equal(motion?.motionMode, 'pro');
  assert.equal(motion?.motionKeepAudio, false);
  assert.equal(motion?.motionOrientation, 'video');
  assert.equal(motion?.motionWatermark, true);
  assert.deepEqual(table?.tableColumns, ['镜头', '画面']);
  assert.deepEqual(table?.tableRows, [['1', '远景']]);
  assert.equal(table?.tableView, 'markdown');
  assert.equal(table?.tableAutoHeight, false);
  assert.equal(frames?.videoFrameCount, 8);
  assert.equal(breakdown?.videoBreakdownSummary, '一段广告片');
  assert.equal(breakdown?.videoBreakdownRows?.[0]?.camera, '缓推');
  assert.equal(script?.scriptGenre, '广告片');
  assert.equal(script?.scriptDurationMinutes, 2);
  assert.equal(script?.scriptScenes?.[0]?.shot, '特写');

  const merged = mergeQdmyElements([
    { id: 'generate-1', type: 'text', x: 0, y: 0, content: 'existing' },
  ], imported.elements);
  const mergedGenerator = merged.elements.find((element) => element.id === 'generate-1-imported-2');
  const mergedConnection = merged.elements.find((element) => element.connectorTo === 'generate-1-imported-2');
  assert.equal(mergedGenerator?.x, generator.x + 80);
  assert.ok(mergedConnection, 'connection endpoint should follow a remapped duplicate node id');
  assert.equal(new Set(merged.elements.map((element) => element.id)).size, merged.elements.length);

  console.log('QDMY project compatibility: 6 nodes, 2 connections, and 1 group passed round-trip verification.');
} finally {
  fs.rmSync(outputPath, { force: true });
  fs.rmSync(definitionsOutputPath, { force: true });
}
