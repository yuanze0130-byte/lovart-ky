import {
  sourceToFile,
  queryRunningHubTask,
  submitRunningHubTask,
  uploadFileToRunningHub,
  waitForRunningHubTask,
} from '@/lib/runninghub';

export interface RemoveBackgroundResult {
  imageData: string;
}

function getRemoveBackgroundConfig() {
  const apiKey = process.env.RUNNINGHUB_API_KEY?.trim();
  const webappId = process.env.RUNNINGHUB_REMOVE_BG_WEBAPP_ID?.trim();
  const inputNodeId = process.env.RUNNINGHUB_REMOVE_BG_INPUT_NODE_ID?.trim();
  const inputFieldName = process.env.RUNNINGHUB_REMOVE_BG_INPUT_FIELD_NAME || 'image';
  const instanceType = process.env.RUNNINGHUB_REMOVE_BG_INSTANCE_TYPE === 'plus' ? 'plus' : 'default';
  return apiKey && webappId && inputNodeId ? { apiKey, webappId, inputNodeId, inputFieldName, instanceType } as const : null;
}

export function isRunningHubRemoveBackgroundConfigured() {
  return process.env.REMOVE_BG_PROVIDER === 'runninghub' && Boolean(getRemoveBackgroundConfig());
}

export async function submitRemoveBackgroundTask(file: File, signal?: AbortSignal, beforeSubmit?: () => Promise<void>) {
  const config = getRemoveBackgroundConfig();
  if (!config) throw new Error('抠图渠道配置不完整');
  const uploaded = await uploadFileToRunningHub(config.apiKey, file, signal);

  if (!uploaded.fileName) {
    throw new Error('RunningHub upload did not return fileName');
  }

  await beforeSubmit?.();
  return submitRunningHubTask(
    config.apiKey,
    config.webappId,
    [
      {
        nodeId: config.inputNodeId,
        fieldName: config.inputFieldName,
        fieldValue: uploaded.fileName,
      },
    ],
    config.instanceType,
    signal,
  );
}

export function queryRemoveBackgroundTask(taskId: string, signal?: AbortSignal) {
  const apiKey = process.env.RUNNINGHUB_API_KEY?.trim();
  if (!apiKey) throw new Error('抠图查询渠道不可用');
  return queryRunningHubTask(apiKey, taskId, signal);
}

async function removeBackgroundWithRunningHub(source: string): Promise<RemoveBackgroundResult> {
  const config = getRemoveBackgroundConfig();
  if (!config) throw new Error('抠图渠道配置不完整');
  const submitResult = await submitRemoveBackgroundTask(await sourceToFile(source, 'remove-bg-input.png'));

  if (!submitResult.taskId) {
    throw new Error('RunningHub did not return taskId');
  }

  const result = await waitForRunningHubTask(config.apiKey, submitResult.taskId);
  const output = result.results[0];

  if (!output?.fileUrl) {
    throw new Error('RunningHub task completed but no output image was returned');
  }

  return {
    imageData: output.fileUrl,
  };
}

export async function removeBackground(source: string): Promise<RemoveBackgroundResult> {
  if (isRunningHubRemoveBackgroundConfigured()) {
    return removeBackgroundWithRunningHub(source);
  }

  throw new Error('去背景渠道未配置或暂不可用');
}
